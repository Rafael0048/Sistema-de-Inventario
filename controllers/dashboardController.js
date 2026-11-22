const dashboardModel = require('../models/dashboardModel');

class dashboardController {
static async getDashboardInfo(query, role) {
    try{ 
        const dashboardInfo = await dashboardModel.getDashboardInfo(query, role);
        return dashboardInfo;
    } catch (error) {
        throw error;
    }
}
}
module.exports = dashboardController;