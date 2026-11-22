var express = require('express');
var router = express.Router();
const productsController = require('../controllers/productsController.js');
const { onlyAdmin, anyRole } = require('./requireRole.js');
const { sendError } = require('../utils/httpResponses.js');

// La autenticación (verificationToken) se aplica globalmente en app.js.
// Lectura: cualquier rol. Escritura de productos y lotes: solo Administrador.

router.get('/stock/movements', onlyAdmin, async function(req, res) {
    try {
        const movements = await productsController.getMovementsByLot(req.query);
        res.send(movements);
    } catch (error) {
        sendError(res, error, 'Error obteniendo el historial de movimientos');
    }
});

router.get('/stock/:id?', anyRole, async function(req, res) {
    try {
        let lots = await productsController.getLot(req.params.id);
        res.send(lots);
    } catch (error) {
        sendError(res, error, 'Error obteniendo los lotes');
    }
});

router.post('/stock', onlyAdmin, async function(req, res){
    try{
        await productsController.addStock({ ...req.body, userId: req.usuario.userId });
        res.send({message: 'Stock agregado correctamente'});
    } catch (error) {
        sendError(res, error, 'Error agregando el stock');
    }
});

router.put('/stock/:lotId', onlyAdmin, async function(req, res){
    try{
        await productsController.modifyStock(req.params.lotId, { ...req.body, userId: req.usuario.userId });
        res.send({message: 'Stock modificado correctamente'});
    } catch (error) {
        sendError(res, error, 'Error modificando el stock');
    }
});

router.delete('/stock/:lotId', onlyAdmin, async function(req, res){
    try{
        await productsController.deleteStock(req.params.lotId, req.usuario.userId);
        res.send({message: 'Stock eliminado correctamente'});
    } catch (error) {
        sendError(res, error, 'Error eliminando el stock');
    }
});

router.post('/stock/adjust/:lotId', onlyAdmin, async function(req, res) {
    try {
        const result = await productsController.adjustStock(req.params.lotId, { ...req.body, userId: req.usuario.userId });
        res.send({message: 'Ajuste de stock realizado correctamente', data: result});
    } catch (error) {
        sendError(res, error, 'Error realizando el ajuste de stock');
    }
});

/* GET products listing. */
router.get('/:id?', anyRole, async function(req, res) {
    try {
        const products = await productsController.getProducts(req.params.id, req.query);
        res.send(products);
    } catch (error) {
        sendError(res, error, 'Error obteniendo los productos');
    }
});

router.post('/', onlyAdmin, async function(req, res){
    try{
        await productsController.addProduct({ ...req.body, userId: req.usuario.userId });
        res.send({message: 'Producto agregado correctamente'});
    } catch (error) {
        sendError(res, error, 'Error agregando el producto');
    }
});

router.put('/:productId', onlyAdmin, async function(req, res){
    try{
        await productsController.modifyProduct(req.params.productId, req.body);
        res.send({message: 'Producto modificado correctamente'});
    } catch (error) {
        sendError(res, error, 'Error modificando el producto');
    }
});

router.delete('/:productId', onlyAdmin, async function(req, res){
    try{
        await productsController.deleteProduct(req.params.productId);
        res.send({message: 'Producto eliminado correctamente'});
    } catch (error) {
        sendError(res, error, 'Error eliminando el producto');
    }
});

module.exports = router;
