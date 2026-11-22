let express = require('express');
let router = express.Router();
const salesController = require('../controllers/salesController.js');
const { onlyAdmin, anyRole } = require('./requireRole.js');
const { sendError } = require('../utils/httpResponses.js');

// Registrar una venta: cualquier rol. Consultar, editar, anular y pagos: solo Administrador.
// El userId de los movimientos siempre sale del token, nunca del body.

// Recibo de una venta: también para el Vendedor (lo imprime al terminar la venta)
router.get('/:id/recibo', anyRole, async function(req, res) {
    try{
        res.send(await salesController.getReceipt(req.params.id));
    } catch (error) {
        sendError(res, error, 'Error al obtener el recibo');
    }
});
router.get('/:id?', onlyAdmin, async function(req, res) {
    try{
        const sales = await salesController.getSales(req.params.id, req.query);
        res.send(sales);
    } catch (error) {
        sendError(res, error, 'Error al obtener ventas');
    }
});
router.post('/', anyRole, async function(req, res) {
    try{
        const sale = await salesController.createSale({ ...req.body, userId: req.usuario.userId, role: req.usuario.role });
        res.send(sale);
    } catch (error) {
        sendError(res, error, 'Error al crear venta');
    }
});
router.post('/payment', onlyAdmin, async function(req, res){
    try{
        const payment = await salesController.createPayment(req.body);
        res.send(payment);
    }catch(error){
        sendError(res, error, 'Error al crear pago');
    }
})
router.put('/payment/:id', onlyAdmin, async function(req, res){
    try{
        const payment = await salesController.updatePayment(req.params.id, req.body);
        res.send(payment);
    }catch(error){
        sendError(res, error, 'Error al actualizar pago');
    }
})
router.put('/:id', onlyAdmin, async function(req, res) {
    try{
        const sale = await salesController.updateSale(req.params.id, { ...req.body, userId: req.usuario.userId });
        res.send(sale);
    } catch (error) {
        sendError(res, error, 'Error al actualizar venta');
    }
});
router.post('/undo/:id', onlyAdmin, async function(req, res) {
    try{
        const sale = await salesController.undoSale(req.params.id, req.usuario.userId);
        res.send({ message: 'Venta deshecha correctamente', ...sale });
    } catch (error) {
        sendError(res, error, 'Error al deshacer venta');
    }
});
router.delete('/:id', onlyAdmin, async function(req, res) {
    try{
        const sale = await salesController.deleteSale(req.params.id, req.usuario.userId);
        res.send({ message: 'Venta deshecha correctamente', ...sale });
    } catch (error) {
        sendError(res, error, 'Error al deshacer venta');
    }
});
module.exports = router;
