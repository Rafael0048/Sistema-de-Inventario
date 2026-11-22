const { withContext } = require('../utils/httpResponses.js');
const {providerModel} = require('../models/providerModel.js');
class providerController {
    static async getProvider(providerId, query) {
        try {
            const provider = await providerModel.getProvider(providerId, query);
            return provider;
        } catch (error) {
            throw withContext('Error al obtener proveedores', error);
        }
     }
     static async createProvider(providerData) {
        try {
            const provider = await providerModel.createProvider(providerData);
            return provider;
        } catch (error) {
            throw withContext('Error al crear proveedor', error);
        }
     }
     static async updateProvider(providerId, providerData) {
        try {
            const provider = await providerModel.updateProvider(providerId, providerData);
            return provider;
        } catch (error) {
            throw withContext('Error al actualizar proveedor', error);
        }
     }
     static async deleteProvider(providerId) {
        try {
            const provider = await providerModel.deleteProvider(providerId);
            return provider;
        } catch (error) {
            throw withContext('Error al eliminar proveedor', error);
        }
     }
}
module.exports = providerController;