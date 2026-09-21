let express = require('express');
let router = express.Router();
const dashboardController = require('../controllers/dashboardController.js');


router.get('/', async function(req, res) {
    try{
        const dashboardInfo = await dashboardController.getDashboardInfo(req.query);
        res.send(dashboardInfo);

    }catch (error) {
        res.status(500).send({ error: error.message });
    }
})
module.exports = router;