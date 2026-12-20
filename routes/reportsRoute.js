let express = require('express');
let router = express.Router();
const reportsModel = require('../models/reportsModel.js');
const { onlyAdmin } = require('./requireRole.js');
const { sendError } = require('../utils/httpResponses.js');

// Los reportes contienen información financiera: solo Administrador.
router.use(onlyAdmin);

const handlers = {
  '/cuentas-por-cobrar': [reportsModel.receivables, 'Error al generar cuentas por cobrar'],
  '/cuentas-por-pagar': [reportsModel.payables, 'Error al generar cuentas por pagar'],
  '/inventario': [reportsModel.inventory, 'Error al generar el inventario'],
  '/pagos': [reportsModel.payments, 'Error al generar el historial de pagos'],
  '/compras-gastos': [reportsModel.purchasesAndExpenses, 'Error al generar reporte de compras y gastos'],
  '/gastos-operativos': [reportsModel.operatingExpenses, 'Error al generar reporte de gastos operativos']
};

for (const [path, [handler, errorMessage]] of Object.entries(handlers)) {
  router.get(path, async function(req, res) {
    try {
      res.send(await handler.call(reportsModel, req.query));
    } catch (error) {
      sendError(res, error, errorMessage);
    }
  });
}

module.exports = router;
