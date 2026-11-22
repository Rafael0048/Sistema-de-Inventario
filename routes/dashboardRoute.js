let express = require('express');
let router = express.Router();
const dashboardController = require('../controllers/dashboardController.js');
const { anyRole } = require('./requireRole.js');
const { sendError } = require('../utils/httpResponses.js');

// El dashboard es la página de inicio de ambos roles.
router.get('/', anyRole, async function(req, res) {
    try{
        const dashboardInfo = await dashboardController.getDashboardInfo(req.query, req.usuario.role);
        res.send(dashboardInfo);
    }catch (error) {
        sendError(res, error, 'Error al obtener información del dashboard');
    }
})
module.exports = router;
