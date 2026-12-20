const express = require('express');
const router = express.Router();
const expenseGroupController = require('../controllers/expenseGroupController.js');
const { onlyAdmin } = require('./requireRole.js');
const { sendError } = require('../utils/httpResponses.js');

// Gestión de grupos de gastos varios (solo Administrador).
router.use(onlyAdmin);

router.get('/:id?', async function(req, res) {
  try {
    const groups = await expenseGroupController.getExpenseGroups(req.params.id, req.query);
    res.send(groups);
  } catch (error) {
    sendError(res, error, 'Error al obtener grupos de gastos');
  }
});

router.post('/', async function(req, res) {
  try {
    const group = await expenseGroupController.createExpenseGroup(req.body);
    res.send(group);
  } catch (error) {
    sendError(res, error, 'Error al crear grupo de gastos');
  }
});

router.put('/:id', async function(req, res) {
  try {
    const group = await expenseGroupController.updateExpenseGroup(req.params.id, req.body);
    res.send(group);
  } catch (error) {
    sendError(res, error, 'Error al actualizar grupo de gastos');
  }
});

router.delete('/:id', async function(req, res) {
  try {
    const result = await expenseGroupController.deleteExpenseGroup(req.params.id);
    res.send({ message: 'Grupo de gastos eliminado correctamente', ...result });
  } catch (error) {
    sendError(res, error, 'Error al eliminar grupo de gastos');
  }
});

module.exports = router;
