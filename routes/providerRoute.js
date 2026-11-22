let express = require('express');
let router = express.Router();
const providerController = require('../controllers/providerController.js');
const { onlyAdmin, anyRole } = require('./requireRole.js');
const { sendError } = require('../utils/httpResponses.js');

// Listar proveedores: cualquier rol (se usa al agregar lotes). Escritura: solo Administrador.
router.get('/:id?', anyRole, async function(req, res) {
    try{
        const providers = await providerController.getProvider(req.params.id, req.query);
        res.send(providers);
    } catch (error) {
        sendError(res, error, 'Error al obtener proveedores');
    }
});
router.post('/', onlyAdmin, async function(req, res) {
    try{
        const provider = await providerController.createProvider(req.body);
        res.send(provider);
    } catch (error) {
        sendError(res, error, 'Error al crear proveedor');
    }
});
router.put('/:id', onlyAdmin, async function(req, res) {
    try{
        const provider = await providerController.updateProvider(req.params.id, req.body);
        res.send(provider);
    } catch (error) {
        sendError(res, error, 'Error al actualizar proveedor');
    }
});
router.delete('/:id', onlyAdmin, async function(req, res) {
    try{
        const provider = await providerController.deleteProvider(req.params.id);
        res.send(provider);
    } catch (error) {
        sendError(res, error, 'Error al eliminar proveedor');
    }
});
module.exports = router;
