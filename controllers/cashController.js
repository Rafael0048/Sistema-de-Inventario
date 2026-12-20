const { withContext } = require('../utils/httpResponses.js');
const { cashModel } = require('../models/cashModel.js');

class cashController {
  static async getActiveSession() {
    try {
      return await cashModel.getActiveSession();
    } catch (error) {
      throw withContext('Error al obtener caja activa', error);
    }
  }

  static async openSession(data) {
    try {
      return await cashModel.openSession(data);
    } catch (error) {
      throw withContext('Error al abrir caja', error);
    }
  }

  static async closeSession(sessionId, data) {
    try {
      return await cashModel.closeSession(sessionId, data);
    } catch (error) {
      throw withContext('Error al cerrar caja', error);
    }
  }

  static async getSessions(query) {
    try {
      return await cashModel.getSessions(query);
    } catch (error) {
      throw withContext('Error al obtener historial de caja', error);
    }
  }

  static async getSessionById(sessionId) {
    try {
      return await cashModel.getSessionById(sessionId);
    } catch (error) {
      throw withContext('Error al obtener sesión de caja', error);
    }
  }

  static async createCashMovement(data) {
    try {
      return await cashModel.createCashMovement(data);
    } catch (error) {
      throw withContext('Error al registrar movimiento de caja', error);
    }
  }

  static async getOperatingExpenses(query) {
    try {
      return await cashModel.getOperatingExpenses(query);
    } catch (error) {
      throw withContext('Error al obtener gastos operativos', error);
    }
  }

  static async createOperatingExpense(data) {
    try {
      return await cashModel.createOperatingExpense(data);
    } catch (error) {
      throw withContext('Error al registrar gasto operativo', error);
    }
  }

  static async updateOperatingExpense(expenseId, data) {
    try {
      return await cashModel.updateOperatingExpense(expenseId, data);
    } catch (error) {
      throw withContext('Error al actualizar gasto operativo', error);
    }
  }

  static async deleteOperatingExpense(expenseId) {
    try {
      return await cashModel.deleteOperatingExpense(expenseId);
    } catch (error) {
      throw withContext('Error al eliminar gasto operativo', error);
    }
  }
}

module.exports = cashController;
