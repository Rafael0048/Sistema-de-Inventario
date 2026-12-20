const { withContext } = require('../utils/httpResponses.js');
const { purchaseModel } = require('../models/purchaseModel.js');
class purchaseController {
    static async getPurchases(purchaseId, query) {
        try {
            const purchases = await purchaseModel.getPurchases(purchaseId, query);
            return purchases;
        } catch (error) {
            throw withContext('Error al obtener compras', error);
        }
     }
     static async createPurchase(purchaseData) {
        try {
            const purchase = await purchaseModel.createPurchase(purchaseData);
            return purchase;
        } catch (error) {
            throw withContext('Error al crear compra', error);
        }
     }
     static async updatePurchase(purchaseId, purchaseData) {
        try {
            const purchase = await purchaseModel.updatePurchase(purchaseId, purchaseData);
            return purchase;
        } catch (error) {
            throw withContext('Error al actualizar compra', error);
        }
     }
     static async deletePurchase(purchaseId, userId) {
        try {
            const purchase = await purchaseModel.deletePurchase(purchaseId, userId);
            return purchase;
        } catch (error) {
            throw withContext('Error al deshacer compra', error);
        }
     }
     static async createProviderPayment(paymentData) {
        try {
            const payment = await purchaseModel.createProviderPayment(paymentData);
            return payment;
        } catch (error) {
            throw withContext('Error al crear pago', error);
        }
     }
     static async updateProviderPayment(paymentId, paymentData) {
        try {
            const payment = await purchaseModel.updateProviderPayment(paymentId, paymentData);
            return payment;
        } catch (error) {
            throw withContext('Error al actualizar pago', error);
        }
     }
}
module.exports = purchaseController;
