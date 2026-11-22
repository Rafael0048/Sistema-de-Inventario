const sequelize = require('../db.js');
const createError = require('http-errors');
const { validateDate } = require('../utils/validation.js');
const { productsModels } = require('./productsModel.js');

const table = (model) => sequelize.getQueryInterface().queryGenerator.quoteTable(model.getTableName());
const money = (value) => Math.round(Number(value || 0) * 100) / 100;

const parseRange = (query) => ({
  startDate: validateDate(query.startDate, 'startDate', { required: false }),
  endDate: validateDate(query.endDate, 'endDate', { required: false })
});

const sqlDateFilter = (column, range) => {
  let sql = '';
  if (range.startDate) sql += ` AND DATE(${column}) >= :startDate`;
  if (range.endDate) sql += ` AND DATE(${column}) <= :endDate`;
  return sql;
};

const select = (sql, replacements) => sequelize.query(sql, { replacements, type: sequelize.QueryTypes.SELECT });

class reportsModel {
  // Cuentas por cobrar agrupadas por cliente (ventas no anuladas del período)
  static async receivables(query) {
    const { Sale, Payment, Client } = sequelize.models;
    const range = parseRange(query);
    const onlyPending = query.onlyPending !== 'false';

    const rows = await select(`
      SELECT c.clientId, c.name, c.lastName, c.identification, c.phone,
             COUNT(*) AS salesCount,
             SUM(s.totalSale) AS total,
             SUM(LEAST(COALESCE(p.paid, 0), s.totalSale)) AS paid,
             SUM(GREATEST(s.totalSale - COALESCE(p.paid, 0), 0)) AS pending,
             SUM(CASE WHEN s.totalSale - COALESCE(p.paid, 0) > 0.005 THEN 1 ELSE 0 END) AS pendingSales,
             DATE_FORMAT(MIN(CASE WHEN s.totalSale - COALESCE(p.paid, 0) > 0.005 THEN s.date END), '%Y-%m-%d') AS oldestPendingDate
      FROM ${table(Sale)} s
      JOIN ${table(Client)} c ON c.clientId = s.clientId
      LEFT JOIN (
        SELECT saleId, SUM(dolarValue) AS paid FROM ${table(Payment)}
        WHERE status = 'Confirmado' GROUP BY saleId
      ) p ON p.saleId = s.saleId
      WHERE s.deleted = 0 ${sqlDateFilter('s.date', range)}
      GROUP BY c.clientId, c.name, c.lastName, c.identification, c.phone
      ${onlyPending ? 'HAVING pending > 0.005' : ''}
      ORDER BY pending DESC, total DESC`, range);

    const data = rows.map(row => ({
      ...row,
      salesCount: Number(row.salesCount),
      pendingSales: Number(row.pendingSales),
      total: money(row.total),
      paid: money(row.paid),
      pending: money(row.pending)
    }));
    return { rows: data, totals: reportsModel.sumTotals(data, ['total', 'paid', 'pending']) };
  }

  // Cuentas por pagar agrupadas por proveedor (compras no anuladas del período)
  static async payables(query) {
    const { Purchase, ProviderPayment, Provider } = sequelize.models;
    const range = parseRange(query);
    const onlyPending = query.onlyPending !== 'false';

    const rows = await select(`
      SELECT pr.providerId, pr.name, pr.phone,
             COUNT(*) AS purchasesCount,
             SUM(pu.totalPurchase) AS total,
             SUM(LEAST(COALESCE(pp.paid, 0), pu.totalPurchase)) AS paid,
             SUM(GREATEST(pu.totalPurchase - COALESCE(pp.paid, 0), 0)) AS pending,
             SUM(CASE WHEN pu.totalPurchase - COALESCE(pp.paid, 0) > 0.005 THEN 1 ELSE 0 END) AS pendingPurchases,
             DATE_FORMAT(MIN(CASE WHEN pu.totalPurchase - COALESCE(pp.paid, 0) > 0.005 THEN pu.date END), '%Y-%m-%d') AS oldestPendingDate
      FROM ${table(Purchase)} pu
      JOIN ${table(Provider)} pr ON pr.providerId = pu.providerId
      LEFT JOIN (
        SELECT purchaseId, SUM(dolarValue) AS paid FROM ${table(ProviderPayment)}
        WHERE status = 'Confirmado' GROUP BY purchaseId
      ) pp ON pp.purchaseId = pu.purchaseId
      WHERE pu.deleted = 0 ${sqlDateFilter('pu.date', range)}
      GROUP BY pr.providerId, pr.name, pr.phone
      ${onlyPending ? 'HAVING pending > 0.005' : ''}
      ORDER BY pending DESC, total DESC`, range);

    const data = rows.map(row => ({
      ...row,
      purchasesCount: Number(row.purchasesCount),
      pendingPurchases: Number(row.pendingPurchases),
      total: money(row.total),
      paid: money(row.paid),
      pending: money(row.pending)
    }));
    return { rows: data, totals: reportsModel.sumTotals(data, ['total', 'paid', 'pending']) };
  }

  // Inventario valorizado: stock, costo, precios y valor a costo / a precio de venta
  static async inventory() {
    const { Product } = sequelize.models;
    const products = await Product.findAll({ where: { deleted: 0 }, order: [['name', 'ASC']] });
    await productsModels.attachPricing(products);

    const rows = products.map(product => {
      const pricing = product.dataValues.pricing;
      return {
        productId: product.productId,
        name: product.name,
        minStock: product.minStock,
        stock: pricing.stock,
        lowStock: pricing.lowStock,
        averageCost: pricing.averageCost,
        lastCost: pricing.lastCost,
        baseCost: pricing.baseCost,
        marginPercent: pricing.marginPercent,
        recommendedPrice: pricing.recommendedPrice,
        salePrice: pricing.salePrice,
        effectivePrice: pricing.effectivePrice,
        belowCost: pricing.belowCost,
        stockValue: pricing.stockValue,
        saleValue: money(pricing.stock * (pricing.effectivePrice || 0))
      };
    });
    return {
      rows,
      totals: {
        ...reportsModel.sumTotals(rows, ['stock', 'stockValue', 'saleValue']),
        lowStockCount: rows.filter(row => row.lowStock).length
      }
    };
  }

  // Historial de pagos de ventas y/o compras del período
  static async payments(query) {
    const { Sale, Payment, Client, Purchase, ProviderPayment, Provider } = sequelize.models;
    const range = parseRange(query);
    const type = query.type || 'todos';
    if (!['ventas', 'compras', 'todos'].includes(type)) {
      throw createError(400, 'type debe ser ventas, compras o todos');
    }

    const parts = [];
    if (type !== 'compras') {
      parts.push(`
        SELECT 'Venta' AS type, p.paymentId AS paymentId, p.saleId AS documentId,
               TRIM(CONCAT(COALESCE(c.name, ''), ' ', COALESCE(c.lastName, ''))) AS party,
               p.method, p.dolarValue, p.bsValue, p.exchangeRate, p.status,
               DATE_FORMAT(p.date, '%Y-%m-%d') AS date
        FROM ${table(Payment)} p
        JOIN ${table(Sale)} s ON s.saleId = p.saleId
        LEFT JOIN ${table(Client)} c ON c.clientId = s.clientId
        WHERE 1 = 1 ${sqlDateFilter('p.date', range)}`);
    }
    if (type !== 'ventas') {
      parts.push(`
        SELECT 'Compra' AS type, pp.providerPaymentId AS paymentId, pp.purchaseId AS documentId,
               pr.name AS party,
               pp.method, pp.dolarValue, pp.bsValue, pp.exchangeRate, pp.status,
               DATE_FORMAT(pp.date, '%Y-%m-%d') AS date
        FROM ${table(ProviderPayment)} pp
        JOIN ${table(Purchase)} pu ON pu.purchaseId = pp.purchaseId
        LEFT JOIN ${table(Provider)} pr ON pr.providerId = pp.providerId
        WHERE 1 = 1 ${sqlDateFilter('pp.date', range)}`);
    }

    const rows = (await select(`${parts.join(' UNION ALL ')} ORDER BY date DESC, paymentId DESC`, range))
      .map(row => ({
        ...row,
        dolarValue: money(row.dolarValue),
        bsValue: money(row.bsValue),
        exchangeRate: row.exchangeRate !== null ? Number(row.exchangeRate) : null
      }));

    const confirmed = rows.filter(row => row.status === 'Confirmado');
    return {
      rows,
      totals: {
        received: money(confirmed.filter(r => r.type === 'Venta').reduce((t, r) => t + r.dolarValue, 0)),
        paidOut: money(confirmed.filter(r => r.type === 'Compra').reduce((t, r) => t + r.dolarValue, 0))
      }
    };
  }

  static sumTotals(rows, keys) {
    return Object.fromEntries(keys.map(key => [key, money(rows.reduce((total, row) => total + Number(row[key] || 0), 0))]));
  }
}

module.exports = reportsModel;
