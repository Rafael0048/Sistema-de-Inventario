const { withContext } = require('../utils/httpResponses.js');
const {salesModel} = require('../models/salesModel.js');
class salesController {
    static async getSales(saleId, query) {
        try {
            const sales = await salesModel.getSales(saleId, query);
            return sales;
        } catch (error) {
            throw withContext('Error al obtener ventas', error);
        }
     }
     static async getReceipt(saleId) {
        try {
            return await salesModel.getReceipt(saleId);
        } catch (error) {
            throw withContext('Error al obtener el recibo', error);
        }
     }
     static async createSale(saleData) {
        try {
            const sale = await salesModel.createSale(saleData);
            return sale;
        } catch (error) {
            throw withContext('Error al crear venta', error);
        }
     }
     static async updateSale(saleId, saleData) {
        try {
            const sale = await salesModel.updateSale(saleId, saleData);
            return sale;
        } catch (error) {
            throw withContext('Error al actualizar venta', error);
        }
     }
     static async deleteSale(saleId, userId) {
        try {
            const sale = await salesModel.deleteSale(saleId, userId);
            return sale;
        } catch (error) {
            throw withContext('Error al deshacer venta', error);
        }
     }
     static async undoSale(saleId, userId) {
        try {
            const sale = await salesModel.deleteSale(saleId, userId);
            return sale;
        } catch (error) {
            throw withContext('Error al deshacer venta', error);
        }
     }
     static async createPayment(paymentData) {
        try {
            const payment = await salesModel.createPayment(paymentData);
            return payment;
        } catch (error) {
            throw withContext('Error al crear pago', error);
        }
     }
     static async updatePayment(paymentId, paymentData) {
        try {
            const payment = await salesModel.updatePayment(paymentId, paymentData);
            return payment;
        } catch (error) {
            throw withContext('Error al actualizar pago', error);
        }
     }
}
module.exports = salesController;