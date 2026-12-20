const express = require('express');
const router = express.Router();
const cashController = require('../controllers/cashController.js');
const { onlyAdmin } = require('./requireRole.js');
const { sendError } = require('../utils/httpResponses.js');

// Módulo de caja y gastos operativos: solo Administrador.
// El userId siempre se toma del token JWT.
router.use(onlyAdmin);

router.get('/activa', async function(req, res) {
  try {
    res.send(await cashController.getActiveSession());
  } catch (error) {
    sendError(res, error, 'Error al obtener caja activa');
  }
});

router.post('/abrir', async function(req, res) {
  try {
    res.send(await cashController.openSession({ ...req.body, userId: req.usuario.userId }));
  } catch (error) {
    sendError(res, error, 'Error al abrir caja');
  }
});

router.post('/:id/cerrar', async function(req, res) {
  try {
    res.send(await cashController.closeSession(req.params.id, { ...req.body, userId: req.usuario.userId }));
  } catch (error) {
    sendError(res, error, 'Error al cerrar caja');
  }
});

router.get('/sesiones', async function(req, res) {
  try {
    res.send(await cashController.getSessions(req.query));
  } catch (error) {
    sendError(res, error, 'Error al obtener historial de caja');
  }
});

router.get('/sesiones/:id', async function(req, res) {
  try {
    res.send(await cashController.getSessionById(req.params.id));
  } catch (error) {
    sendError(res, error, 'Error al obtener sesión de caja');
  }
});

router.post('/movimientos', async function(req, res) {
  try {
    res.send(await cashController.createCashMovement({ ...req.body, userId: req.usuario.userId }));
  } catch (error) {
    sendError(res, error, 'Error al registrar movimiento de caja');
  }
});

router.get('/gastos-operativos', async function(req, res) {
  try {
    res.send(await cashController.getOperatingExpenses(req.query));
  } catch (error) {
    sendError(res, error, 'Error al obtener gastos operativos');
  }
});

router.post('/gastos-operativos', async function(req, res) {
  try {
    res.send(await cashController.createOperatingExpense({ ...req.body, userId: req.usuario.userId }));
  } catch (error) {
    sendError(res, error, 'Error al registrar gasto operativo');
  }
});

router.put('/gastos-operativos/:id', async function(req, res) {
  try {
    res.send(await cashController.updateOperatingExpense(req.params.id, req.body));
  } catch (error) {
    sendError(res, error, 'Error al actualizar gasto operativo');
  }
});

router.delete('/gastos-operativos/:id', async function(req, res) {
  try {
    res.send({ message: 'Gasto operativo eliminado correctamente', ...(await cashController.deleteOperatingExpense(req.params.id)) });
  } catch (error) {
    sendError(res, error, 'Error al eliminar gasto operativo');
  }
});

module.exports = router;
