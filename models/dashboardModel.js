const sequelize = require('../db.js');
const { DataTypes, Op, where } = require('sequelize');

class dashboardModel {
    static async getDashboardInfo(query) {
        const transaction = await sequelize.transaction();

        try {
            const { Client, Provider, Purchase, ProviderPayment, Lot, Sale, Payment, SaleMovement, Product } = sequelize.models;
            const { startDate, endDate } = query;
            const dateFilter = {};
            if (startDate && endDate) {
    if (startDate === endDate) {
        dateFilter[Op.and] = [
            sequelize.where(sequelize.fn('DATE', sequelize.col('date')), startDate)
        ];
    } else {
        dateFilter[Op.and] = [
            sequelize.where(sequelize.fn('DATE', sequelize.col('date')), {
                [Op.between]: [startDate, endDate]
            })
        ];
    }
}
            const totalClients = await Client.count({ transaction });
const totalProviders = await Provider.count({ transaction });

const totalPurchasesAmount = await Purchase.sum('totalPurchase', { 
    where: dateFilter, 
    transaction 
}) || 0;

const totalPaymentsProviderAmount = await ProviderPayment.sum('dolarValue', {
    where: { status: 'Confirmado', ...dateFilter },
    transaction
}) || 0;

const totalSalesAmount = await Sale.sum('totalSale', { 
    where: dateFilter, 
    transaction 
}) || 0;

const totalPaymentsAmount = await Payment.sum('dolarValue', {
    where: { status: 'Confirmado', ...dateFilter },
    transaction
}) || 0;

const pendingProvidersCount = await Purchase.count({
    distinct: true,
    col: 'providerId',
    where: {
        status: { [Op.in]: ['Pendiente', 'Parcial'] },
        ...dateFilter
    },
    transaction
});
const salesHistory = await Sale.findAll({
                attributes: [
                    [sequelize.fn('DATE', sequelize.col('date')), 'date'],
                    [sequelize.fn('SUM', sequelize.col('totalSale')), 'total']
                ],
                where: dateFilter,
                group: [sequelize.fn('DATE', sequelize.col('date'))],
                order: [[sequelize.fn('DATE', sequelize.col('date')), 'ASC']],
                raw: true,
                transaction
            });

            const purchasesHistory = await Purchase.findAll({
                attributes: [
                    [sequelize.fn('DATE', sequelize.col('date')), 'date'],
                    [sequelize.fn('SUM', sequelize.col('totalPurchase')), 'total']
                ],
                where: dateFilter,
                group: [sequelize.fn('DATE', sequelize.col('date'))],
                order: [[sequelize.fn('DATE', sequelize.col('date')), 'ASC']],
                raw: true,
                transaction
            });

const lowStockLotsCount = await Lot.count({
    where: {
        actualQuantity: { [Op.lte]: 10 },
        status: 'Disponible'
    },
    transaction
});
const topSellingProducts = await SaleMovement.findAll({
    attributes: [
        'productId',
        [sequelize.fn('SUM', sequelize.col('quantity')), 'totalQuantitySold'],
        [sequelize.fn('SUM', sequelize.col('subtotal')), 'totalRevenue']
    ],
    include: [
        {
            model: Sale,
            attributes: [],
            where: {
                status: 'Pagado', // O el estado de venta completada en tu sistema
                ...dateFilter
            },
            transaction
        },
        {
            model: Product,
            as: 'product',
            attributes: ['productId', 'name']
        }
    ],
    group: ['productId'],
    order: [[sequelize.literal('totalQuantitySold'), 'DESC']],
    limit: 5, 
    transaction
});
console.log(topSellingProducts)

await transaction.commit();

const salesData = salesHistory.map(h => Number(h.total));
const purchasesData = purchasesHistory.map(h => Number(h.total));
const totalDebt = Math.max(0, totalPurchasesAmount - totalPaymentsProviderAmount); 
const totalPendingPayments = Math.max(0, totalSalesAmount - totalPaymentsAmount);    
const totalProfit = totalSalesAmount - totalPurchasesAmount;                        

return {
    kpis: {
        totalClients,
        totalProviders,
        totalPurchasesAmount,
        totalPaymentsProviderAmount,
        totalDebt,
        pendingProvidersCount,
        lowStockLotsCount,
        totalSalesAmount,
        totalPaymentsAmount,
        totalProfit,
        totalPendingPayments,
        salesData,
        purchasesData
    },
     topSellingProducts
};

        } catch (error) {
            console.error('Error al obtener información del dashboard:', error);
            await transaction.rollback();
            throw new Error('Error al obtener información del dashboard: ' + error.message);
        }
    }
}
module.exports = dashboardModel;
