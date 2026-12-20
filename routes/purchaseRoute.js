let express = require('express');
let router = express.Router();
const purchaseController = require('../controllers/purchaseController.js');
const { onlyAdmin } = require('./requireRole.js');
const { sendError } = require('../utils/httpResponses.js');

// Todo el módulo de compras es solo para Administrador.
// El userId de los movimientos siempre sale del token, nunca del body.
router.use(onlyAdmin);

router.get('/:id?', async function(req, res) {
    try{
        const purchases = await purchaseController.getPurchases(req.params.id, req.query);
        res.send(purchases);
    } catch (error) {
        sendError(res, error, 'Error al obtener compras');
    }
});
router.post('/', async function(req, res) {
    try{
        const purchase = await purchaseController.createPurchase({ ...req.body, userId: req.usuario.userId });
        res.send(purchase);
    } catch (error) {
        sendError(res, error, 'Error al crear compra');
    }
});
router.post('/payment', async function(req, res){
    try{
        const payment = await purchaseController.createProviderPayment(req.body);
        res.send(payment);
    }catch(error){
        sendError(res, error, 'Error al crear pago');
    }
})
router.put('/payment/:id', async function(req, res){
    try{
        const payment = await purchaseController.updateProviderPayment(req.params.id, req.body);
        res.send(payment);
    }catch(error){
        sendError(res, error, 'Error al actualizar pago');
    }
})
router.put('/:id', async function(req, res) {
    try{
        const purchase = await purchaseController.updatePurchase(req.params.id, { ...req.body, userId: req.usuario.userId });
        res.send(purchase);
    } catch (error) {
        sendError(res, error, 'Error al actualizar compra');
    }
});
router.post('/undo/:id', async function(req, res) {
    try{
        const purchase = await purchaseController.deletePurchase(req.params.id, req.usuario.userId);
        res.send({ message: 'Compra deshecha correctamente', ...purchase });
    } catch (error) {
        sendError(res, error, 'Error al deshacer compra');
    }
});
router.delete('/:id', async function(req, res) {
    try{
        const purchase = await purchaseController.deletePurchase(req.params.id, req.usuario.userId);
        res.send({ message: 'Compra deshecha correctamente', ...purchase });
    } catch (error) {
        sendError(res, error, 'Error al deshacer compra');
    }
});
module.exports = router;
