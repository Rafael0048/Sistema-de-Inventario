let express = require('express');
let router = express.Router();
const clientsController = require('../controllers/clientsController.js');
const { onlyAdmin, anyRole } = require('./requireRole.js');
const { sendError } = require('../utils/httpResponses.js');

// Ver, crear y editar clientes: cualquier rol. Eliminar: solo Administrador.
router.get('/:id?', anyRole, async function(req, res) {
    try{
        const clients = await clientsController.getClients(req.params.id, req.query);
        res.send(clients);
    } catch (error) {
        sendError(res, error, 'Error al obtener clientes');
    }
});
router.post('/', anyRole, async function(req, res) {
    try{
        const client = await clientsController.createClient(req.body);
        res.send(client);
    } catch (error) {
        sendError(res, error, 'Error al crear cliente');
    }
});
router.put('/:id', anyRole, async function(req, res) {
    try{
        const client = await clientsController.updateClient(req.params.id, req.body);
        res.send(client);
    } catch (error) {
        sendError(res, error, 'Error al actualizar cliente');
    }
});
router.delete('/:id', onlyAdmin, async function(req, res) {
    try{
        const client = await clientsController.deleteClient(req.params.id);
        res.send(client);
    } catch (error) {
        sendError(res, error, 'Error al eliminar cliente');
    }
});
module.exports = router;
