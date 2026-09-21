const dashboardModel = require('../models/dashboardModel');

class dashboardController {
static async getDashboardInfo(query) {
    try{ 
        const dashboardInfo = await dashboardModel.getDashboardInfo(query);
        return dashboardInfo;
    } catch (error) {
        throw error;
    }
}
}
module.exports = dashboardController;