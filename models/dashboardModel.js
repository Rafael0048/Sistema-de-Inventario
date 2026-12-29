const sequelize = require('../db.js');
const { Op } = require('sequelize');
const { validateDate } = require('../utils/validation.js');

// Filtro de fechas para consultas con el ORM (columna `date` sin ambigüedad).
const buildDateFilter = (startDate, endDate) => {
    const conditions = [];
    if (startDate) conditions.push(sequelize.where(sequelize.cast(sequelize.col('date'), 'DATE'), { [Op.gte]: startDate }));
    if (endDate) conditions.push(sequelize.where(sequelize.cast(sequelize.col('date'), 'DATE'), { [Op.lte]: endDate }));
    return conditions.length ? { [Op.and]: conditions } : {};
};

// Filtro de fechas para SQL crudo sobre una columna calificada (p. ej. `s.date`).
const sqlDateFilter = (column, startDate, endDate) => {
    let sql = '';
    if (startDate) sql += ` AND CAST(${column} AS DATE) >= :startDate`;
    if (endDate) sql += ` AND CAST(${column} AS DATE) <= :endDate`;
    return sql;
};

const table = (model) => sequelize.getQueryInterface().queryGenerator.quoteTable(model.getTableName());
const toNumber = (value) => Math.round(Number(value || 0) * 100) / 100;

class dashboardModel {
    static parseRange(query) {
        return {
            startDate: validateDate(query.startDate, 'startDate', { required: false }),
            endDate: validateDate(query.endDate, 'endDate', { required: false })
        };
    }

    static async getDashboardInfo(query, role) {
        if (role !== 'Administrador') {
            return dashboardModel.getSellerDashboard(query);
        }
        return dashboardModel.getAdminDashboard(query);
    }

    // Top 5 por unidades de ventas no anuladas. Los ingresos solo se incluyen para el Administrador.
    static async topSellingProducts(range, { includeRevenue }) {
        const { Sale, SaleMovement, Product } = sequelize.models;
        const attributes = [
            [sequelize.col('SaleMovement.productId'), 'productId'],
            [sequelize.fn('SUM', sequelize.col('SaleMovement.quantity')), 'totalQuantitySold']
        ];
        if (includeRevenue) attributes.push([sequelize.fn('SUM', sequelize.col('SaleMovement.subTotal')), 'totalRevenue']);

        return SaleMovement.findAll({
            attributes,
            include: [
                { model: Sale, attributes: [], where: { deleted: false, ...buildDateFilter(range.startDate, range.endDate) } },
                { model: Product, as: 'product', attributes: ['productId', 'name'] }
            ],
            group: [
                sequelize.col('SaleMovement.productId'),
                sequelize.col('product.productId'),
                sequelize.col('product.name')
            ],
            order: [[sequelize.literal('"totalQuantitySold"'), 'DESC']],
            limit: 5
        });
    }

    // Productos activos cuyo stock total (lotes no eliminados) está en o por debajo de su stock mínimo
    static async countLowStockProducts() {
        const { Product, Lot } = sequelize.models;
        const [row] = await sequelize.query(`
            SELECT COUNT(*) AS total FROM (
                SELECT p."productId", p."minStock", COALESCE(SUM(l."actualQuantity"), 0) AS stock
                FROM ${table(Product)} p
                LEFT JOIN ${table(Lot)} l ON l."productId" = p."productId" AND l.deleted = false
                WHERE p.deleted = false
                GROUP BY p."productId", p."minStock"
            ) x WHERE x.stock <= x."minStock"`, { type: sequelize.QueryTypes.SELECT });
        return Number(row.total);
    }

    // Vista reducida para Vendedor: sin montos, deudas, ganancias ni datos de proveedores.
    static async getSellerDashboard(query) {
        const { Client, Sale } = sequelize.models;
        const range = dashboardModel.parseRange(query);

        const [totalClients, lowStockProductsCount, salesCount, topSellingProducts] = await Promise.all([
            Client.count({ where: { deleted: false } }),
            dashboardModel.countLowStockProducts(),
            Sale.count({ where: { deleted: false, ...buildDateFilter(range.startDate, range.endDate) } }),
            dashboardModel.topSellingProducts(range, { includeRevenue: false })
        ]);

        return {
            scope: 'seller',
            kpis: { totalClients, lowStockProductsCount, salesCount },
            topSellingProducts
        };
    }

    static async getAdminDashboard(query) {
        const { Client, Provider, Purchase, ProviderPayment, Lot, Sale, Payment, SaleMovement, OperatingExpense } = sequelize.models;
        const range = dashboardModel.parseRange(query);
        const select = (sql) => sequelize.query(sql, { replacements: range, type: sequelize.QueryTypes.SELECT });

        // Ventas del período (no anuladas) y lo cobrado/pendiente de esas mismas ventas
        const salesSql = `
            SELECT COUNT(*) AS "salesCount",
                   COALESCE(SUM(s."totalSale"), 0) AS "totalSales",
                   COALESCE(SUM(LEAST(COALESCE(p.paid, 0), s."totalSale")), 0) AS collected,
                   COALESCE(SUM(GREATEST(s."totalSale" - COALESCE(p.paid, 0), 0)), 0) AS pending
            FROM ${table(Sale)} s
            LEFT JOIN (
                SELECT "saleId", SUM("dolarValue") AS paid FROM ${table(Payment)}
                WHERE status = 'Confirmado' GROUP BY "saleId"
            ) p ON p."saleId" = s."saleId"
            WHERE s.deleted = false ${sqlDateFilter('s.date', range.startDate, range.endDate)}`;

        // Compras del período (no anuladas) y lo pagado/adeudado de esas mismas compras
        const purchasesSql = `
            SELECT COALESCE(SUM(pu."totalPurchase"), 0) AS "totalPurchases",
                   COALESCE(SUM(pu."expensesTotal"), 0) AS "totalExpenses",
                   COALESCE(SUM(pu."totalPurchase" + COALESCE(pu."expensesTotal", 0)), 0) AS "totalRealPurchases",
                   COALESCE(SUM(LEAST(COALESCE(pp.paid, 0), pu."totalPurchase")), 0) AS paid,
                   COALESCE(SUM(GREATEST(pu."totalPurchase" - COALESCE(pp.paid, 0), 0)), 0) AS debt,
                   COUNT(DISTINCT CASE WHEN pu."totalPurchase" - COALESCE(pp.paid, 0) > 0.005 THEN pu."providerId" END) AS "providersWithDebt"
            FROM ${table(Purchase)} pu
            LEFT JOIN (
                SELECT "purchaseId", SUM("dolarValue") AS paid FROM ${table(ProviderPayment)}
                WHERE status = 'Confirmado' GROUP BY "purchaseId"
            ) pp ON pp."purchaseId" = pu."purchaseId"
            WHERE pu.deleted = false ${sqlDateFilter('pu.date', range.startDate, range.endDate)}`;

        // Costo de lo vendido: unidades vendidas × costo del lote del que salieron
        const profitSql = `
            SELECT COALESCE(SUM(sm."subTotal"), 0) AS revenue,
                   COALESCE(SUM(sm.quantity * l.price), 0) AS "costOfGoodsSold"
            FROM ${table(SaleMovement)} sm
            JOIN ${table(Sale)} s ON s."saleId" = sm."saleId"
            JOIN ${table(Lot)} l ON l."lotId" = sm."lotId"
            WHERE s.deleted = false ${sqlDateFilter('s.date', range.startDate, range.endDate)}`;

        const historySql = (model, alias, totalColumn) => `
            SELECT TO_CHAR(${alias}.date, 'YYYY-MM-DD') AS day, SUM(${alias}."${totalColumn}") AS total
            FROM ${table(model)} ${alias}
            WHERE ${alias}.deleted = false ${sqlDateFilter(`${alias}.date`, range.startDate, range.endDate)}
            GROUP BY day
            ORDER BY day ASC`;

        const realPurchasesHistorySql = `
            SELECT TO_CHAR(pu.date, 'YYYY-MM-DD') AS day,
                   SUM(pu."totalPurchase" + COALESCE(pu."expensesTotal", 0)) AS total
            FROM ${table(Purchase)} pu
            WHERE pu.deleted = false ${sqlDateFilter('pu.date', range.startDate, range.endDate)}
            GROUP BY day
            ORDER BY day ASC`;

        const operatingExpensesSql = `
            SELECT COALESCE(SUM(oe."dolarValue"), 0) AS "totalOperatingExpenses"
            FROM ${table(OperatingExpense)} oe
            WHERE oe.deleted = false ${sqlDateFilter('oe.date', range.startDate, range.endDate)}`;

        const [
            [sales], [purchases], [profit], [operatingExpensesRow], salesHistory, purchasesHistory, realPurchasesHistory,
            totalClients, totalProviders, lowStockProductsCount, topSellingProducts
        ] = await Promise.all([
            select(salesSql),
            select(purchasesSql),
            select(profitSql),
            select(operatingExpensesSql),
            select(historySql(Sale, 's', 'totalSale')),
            select(historySql(Purchase, 'pu', 'totalPurchase')),
            select(realPurchasesHistorySql),
            Client.count({ where: { deleted: false } }),
            Provider.count({ where: { deleted: false } }),
            dashboardModel.countLowStockProducts(),
            dashboardModel.topSellingProducts(range, { includeRevenue: true })
        ]);

        const revenue = toNumber(profit.revenue);
        const costOfGoodsSold = toNumber(profit.costOfGoodsSold);
        const totalProfit = toNumber(revenue - costOfGoodsSold);
        const totalOperatingExpenses = toNumber(operatingExpensesRow?.totalOperatingExpenses);
        const netProfit = toNumber(totalProfit - totalOperatingExpenses);

        return {
            scope: 'admin',
            kpis: {
                totalClients,
                totalProviders,
                lowStockProductsCount,
                salesCount: Number(sales.salesCount),
                // Ventas y cuentas por cobrar
                totalSalesAmount: toNumber(sales.totalSales),
                totalPaymentsAmount: toNumber(sales.collected),
                totalPendingPayments: toNumber(sales.pending),
                // Compras y cuentas por pagar
                totalPurchasesAmount: toNumber(purchases.totalPurchases),
                totalPurchaseExpenses: toNumber(purchases.totalExpenses),
                totalRealPurchasesAmount: toNumber(purchases.totalRealPurchases),
                totalPaymentsProviderAmount: toNumber(purchases.paid),
                totalDebt: toNumber(purchases.debt),
                pendingProvidersCount: Number(purchases.providersWithDebt),
                // Ganancia bruta = ingresos − costo de lo vendido; ganancia neta = bruta − gastos operativos
                costOfGoodsSold,
                totalProfit,
                profitMargin: revenue > 0 ? toNumber((totalProfit / revenue) * 100) : 0,
                totalOperatingExpenses,
                netProfit,
                netMargin: revenue > 0 ? toNumber((netProfit / revenue) * 100) : 0,
                salesData: salesHistory.map(h => toNumber(h.total)),
                salesDates: salesHistory.map(h => h.day),
                purchasesData: purchasesHistory.map(h => toNumber(h.total)),
                purchasesDates: purchasesHistory.map(h => h.day),
                realPurchasesData: realPurchasesHistory.map(h => toNumber(h.total)),
                realPurchasesDates: realPurchasesHistory.map(h => h.day)
            },
            topSellingProducts
        };
    }
}
module.exports = dashboardModel;
