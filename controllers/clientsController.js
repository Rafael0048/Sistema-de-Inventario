const { withContext } = require('../utils/httpResponses.js');
const {clientsModel} = require('../models/clientsModel.js');
class clientsController {
    static async getClients(clientId, query) {
        try {
            const clients = await clientsModel.getClients(clientId, query);
            return clients;
        } catch (error) {
            throw withContext('Error al obtener clientes', error);
        }
     }
     static async createClient(clientData) {
        try {
            const client = await clientsModel.createClient(clientData);
            return client;
        } catch (error) {
            throw withContext('Error al crear cliente', error);
        }
     }
     static async updateClient(clientId, clientData) {
        try {
            const client = await clientsModel.updateClient(clientId, clientData);
            return client;
        } catch (error) {
            throw withContext('Error al actualizar cliente', error);
        }
     }
     static async deleteClient(clientId) {
        try {
            const client = await clientsModel.deleteClient(clientId);
            return client;
        } catch (error) {
            throw withContext('Error al eliminar cliente', error);
        }
     }
}
module.exports = clientsController;