const { withContext } = require('../utils/httpResponses.js');
const { expenseGroupModel } = require('../models/expenseGroupModel.js');

class expenseGroupController {
  static async getExpenseGroups(expenseGroupId, query) {
    try {
      return await expenseGroupModel.getExpenseGroups(expenseGroupId, query);
    } catch (error) {
      throw withContext('Error al obtener grupos de gastos', error);
    }
  }

  static async createExpenseGroup(data) {
    try {
      return await expenseGroupModel.createExpenseGroup(data);
    } catch (error) {
      throw withContext('Error al crear grupo de gastos', error);
    }
  }

  static async updateExpenseGroup(expenseGroupId, data) {
    try {
      return await expenseGroupModel.updateExpenseGroup(expenseGroupId, data);
    } catch (error) {
      throw withContext('Error al actualizar grupo de gastos', error);
    }
  }

  static async deleteExpenseGroup(expenseGroupId) {
    try {
      return await expenseGroupModel.deleteExpenseGroup(expenseGroupId);
    } catch (error) {
      throw withContext('Error al eliminar grupo de gastos', error);
    }
  }
}

module.exports = expenseGroupController;
