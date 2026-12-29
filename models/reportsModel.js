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
  if (range.startDate) sql += ` AND CAST(${column} AS DATE) >= :startDate`;
  if (range.endDate) sql += ` AND CAST(${column} AS DATE) <= :endDate`;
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
      SELECT c."clientId", c.name, c."lastName", c.identification, c.phone,
             COUNT(*) AS "salesCount",
             SUM(s."totalSale") AS total,
             SUM(LEAST(COALESCE(p.paid, 0), s."totalSale")) AS paid,
             SUM(GREATEST(s."totalSale" - COALESCE(p.paid, 0), 0)) AS pending,
             SUM(CASE WHEN s."totalSale" - COALESCE(p.paid, 0) > 0.005 THEN 1 ELSE 0 END) AS "pendingSales",
             TO_CHAR(MIN(CASE WHEN s."totalSale" - COALESCE(p.paid, 0) > 0.005 THEN s.date END), 'YYYY-MM-DD') AS "oldestPendingDate"
      FROM ${table(Sale)} s
      JOIN ${table(Client)} c ON c."clientId" = s."clientId"
      LEFT JOIN (
        SELECT "saleId", SUM("dolarValue") AS paid FROM ${table(Payment)}
        WHERE status = 'Confirmado' GROUP BY "saleId"
      ) p ON p."saleId" = s."saleId"
      WHERE s.deleted = false ${sqlDateFilter('s.date', range)}
      GROUP BY c."clientId", c.name, c."lastName", c.identification, c.phone
      ${onlyPending ? 'HAVING SUM(GREATEST(s."totalSale" - COALESCE(p.paid, 0), 0)) > 0.005' : ''}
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
      SELECT pr."providerId", pr.name, pr.phone,
             COUNT(*) AS "purchasesCount",
             SUM(pu."totalPurchase") AS total,
             SUM(LEAST(COALESCE(pp.paid, 0), pu."totalPurchase")) AS paid,
             SUM(GREATEST(pu."totalPurchase" - COALESCE(pp.paid, 0), 0)) AS pending,
             SUM(CASE WHEN pu."totalPurchase" - COALESCE(pp.paid, 0) > 0.005 THEN 1 ELSE 0 END) AS "pendingPurchases",
             TO_CHAR(MIN(CASE WHEN pu."totalPurchase" - COALESCE(pp.paid, 0) > 0.005 THEN pu.date END), 'YYYY-MM-DD') AS "oldestPendingDate"
      FROM ${table(Purchase)} pu
      JOIN ${table(Provider)} pr ON pr."providerId" = pu."providerId"
      LEFT JOIN (
        SELECT "purchaseId", SUM("dolarValue") AS paid FROM ${table(ProviderPayment)}
        WHERE status = 'Confirmado' GROUP BY "purchaseId"
      ) pp ON pp."purchaseId" = pu."purchaseId"
      WHERE pu.deleted = false ${sqlDateFilter('pu.date', range)}
      GROUP BY pr."providerId", pr.name, pr.phone
      ${onlyPending ? 'HAVING SUM(GREATEST(pu."totalPurchase" - COALESCE(pp.paid, 0), 0)) > 0.005' : ''}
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
    const products = await Product.findAll({ where: { deleted: false }, order: [['name', 'ASC']] });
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

  // Historial de pagos de ventas, compras y/o gastos operativos del período
  static async payments(query) {
    const { Sale, Payment, Client, Purchase, ProviderPayment, Provider, OperatingExpense } = sequelize.models;
    const range = parseRange(query);
    const type = query.type || 'todos';
    if (!['ventas', 'compras', 'gastos', 'todos'].includes(type)) {
      throw createError(400, 'type debe ser ventas, compras, gastos o todos');
    }

    const parts = [];
    if (type === 'todos' || type === 'ventas') {
      parts.push(`
        SELECT 'Venta' AS type, p."paymentId" AS "paymentId", p."saleId" AS "documentId",
               TRIM(CONCAT(COALESCE(c.name, ''), ' ', COALESCE(c."lastName", ''))) AS party,
               p.method, p."dolarValue", p."bsValue", p."exchangeRate", p.status,
               TO_CHAR(p.date, 'YYYY-MM-DD') AS date
        FROM ${table(Payment)} p
        JOIN ${table(Sale)} s ON s."saleId" = p."saleId"
        LEFT JOIN ${table(Client)} c ON c."clientId" = s."clientId"
        WHERE 1 = 1 ${sqlDateFilter('p.date', range)}`);
    }
    if (type === 'todos' || type === 'compras') {
      parts.push(`
        SELECT 'Compra' AS type, pp."providerPaymentId" AS "paymentId", pp."purchaseId" AS "documentId",
               pr.name AS party,
               pp.method, pp."dolarValue", pp."bsValue", pp."exchangeRate", pp.status,
               TO_CHAR(pp.date, 'YYYY-MM-DD') AS date
        FROM ${table(ProviderPayment)} pp
        JOIN ${table(Purchase)} pu ON pu."purchaseId" = pp."purchaseId"
        LEFT JOIN ${table(Provider)} pr ON pr."providerId" = pp."providerId"
        WHERE 1 = 1 ${sqlDateFilter('pp.date', range)}`);
    }
    if (type === 'todos' || type === 'gastos') {
      parts.push(`
        SELECT 'Gasto operativo' AS type, oe."expenseId" AS "paymentId", oe."expenseId" AS "documentId",
               CONCAT(oe.category, ' — ', oe.description) AS party,
               oe.method, oe."dolarValue", oe."bsValue", oe."exchangeRate", 'Confirmado' AS status,
               TO_CHAR(oe.date, 'YYYY-MM-DD') AS date
        FROM ${table(OperatingExpense)} oe
        WHERE oe.deleted = false ${sqlDateFilter('oe.date', range)}`);
    }

    const rows = (await select(`${parts.join(' UNION ALL ')} ORDER BY date DESC, "paymentId" DESC`, range))
      .map(row => ({
        ...row,
        dolarValue: money(row.dolarValue),
        bsValue: money(row.bsValue),
        exchangeRate: row.exchangeRate !== null ? Number(row.exchangeRate) : null
      }));

    const confirmed = rows.filter(row => row.status === 'Confirmado');
    const received = money(confirmed.filter(r => r.type === 'Venta').reduce((t, r) => t + r.dolarValue, 0));
    const paidOut = money(confirmed.filter(r => r.type === 'Compra').reduce((t, r) => t + r.dolarValue, 0));
    const operatingExpenses = money(confirmed.filter(r => r.type === 'Gasto operativo').reduce((t, r) => t + r.dolarValue, 0));
    return {
      rows,
      totals: {
        received,
        paidOut,
        operatingExpenses,
        netCashFlow: money(received - paidOut - operatingExpenses)
      }
    };
  }

  // Compras directas vs. gastos varios prorrateados y costo real total por compra
  static async purchasesAndExpenses(query) {
    const { Purchase, PurchaseMovement, Provider } = sequelize.models;
    const range = parseRange(query);
    const params = { ...range };
    let extraFilter = '';
    if (query.provider && String(query.provider).trim()) {
      params.provider = `%${String(query.provider).trim()}%`;
      extraFilter += ' AND pr.name ILIKE :provider';
    }
    if (query.expenseGroup && String(query.expenseGroup).trim()) {
      params.expenseGroup = `%${String(query.expenseGroup).trim()}%`;
      extraFilter += ' AND pu."expenseGroupName" ILIKE :expenseGroup';
    }

    const rows = (await select(`
      SELECT pu."purchaseId",
             TO_CHAR(pu.date, 'YYYY-MM-DD') AS date,
             pr.name AS "providerName",
             pu."supplierInvoiceNumber",
             COALESCE(m.units, 0) AS units,
             pu."totalPurchase" AS "directTotal",
             pu."expenseGroupName",
             COALESCE(pu."expensesTotal", 0) AS "expensesTotal",
             (pu."totalPurchase" + COALESCE(pu."expensesTotal", 0)) AS "realTotal",
             pu.status
      FROM ${table(Purchase)} pu
      JOIN ${table(Provider)} pr ON pr."providerId" = pu."providerId"
      LEFT JOIN (
        SELECT "purchaseId", SUM(quantity) AS units
        FROM ${table(PurchaseMovement)}
        GROUP BY "purchaseId"
      ) m ON m."purchaseId" = pu."purchaseId"
      WHERE pu.deleted = false ${sqlDateFilter('pu.date', range)} ${extraFilter}
      ORDER BY pu.date DESC, pu."purchaseId" DESC`, params))
      .map(row => {
        const units = Number(row.units || 0);
        const expensesTotal = money(row.expensesTotal);
        return {
          ...row,
          units,
          directTotal: money(row.directTotal),
          expensesTotal,
          realTotal: money(row.realTotal),
          avgExpensePerUnit: units > 0 ? money(expensesTotal / units) : 0
        };
      });

    return {
      rows,
      totals: {
        purchasesCount: rows.length,
        ...reportsModel.sumTotals(rows, ['units', 'directTotal', 'expensesTotal', 'realTotal'])
      }
    };
  }

  // Gastos operativos del período (alquiler, nómina, servicios, etc.)
  static async operatingExpenses(query) {
    const { OperatingExpense, User } = sequelize.models;
    const range = parseRange(query);
    const params = { ...range };
    let extraFilter = '';
    if (query.category && String(query.category).trim()) {
      params.category = String(query.category).trim();
      extraFilter += ' AND oe.category = :category';
    }

    const rows = (await select(`
      SELECT oe."expenseId",
             TO_CHAR(oe.date, 'YYYY-MM-DD') AS date,
             oe.category,
             oe.description,
             oe.method,
             oe."dolarValue",
             oe."bsValue",
             oe."exchangeRate",
             u."userName"
      FROM ${table(OperatingExpense)} oe
      LEFT JOIN ${table(User)} u ON u."userId" = oe."userId"
      WHERE oe.deleted = false ${sqlDateFilter('oe.date', range)} ${extraFilter}
      ORDER BY oe.date DESC, oe."expenseId" DESC`, params))
      .map(row => ({
        ...row,
        dolarValue: money(row.dolarValue),
        bsValue: money(row.bsValue),
        exchangeRate: row.exchangeRate !== null ? Number(row.exchangeRate) : null
      }));

    return {
      rows,
      totals: {
        count: rows.length,
        ...reportsModel.sumTotals(rows, ['dolarValue', 'bsValue'])
      }
    };
  }

  static sumTotals(rows, keys) {
    return Object.fromEntries(keys.map(key => [key, money(rows.reduce((total, row) => total + Number(row[key] || 0), 0))]));
  }
}

module.exports = reportsModel;
