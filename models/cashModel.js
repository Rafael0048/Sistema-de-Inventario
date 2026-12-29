const { DataTypes, Op } = require('sequelize');
const createError = require('http-errors');
const sequelize = require('../db.js');
const { paginate } = require('../utils/pagination.js');
const { currencyForMethod } = require('../utils/paymentMethods.js');
const { OPERATING_EXPENSE_CATEGORIES, computeCashSessionSummary } = require('../utils/cashSummary.js');
const {
  toPositiveInt,
  toNonNegativeNumber,
  requireString,
  validateDate,
  oneOf,
  roundMoney,
} = require('../utils/validation.js');

const CashSession = sequelize.define('CashSession', {
  sessionId: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  openedBy: {
    type: DataTypes.INTEGER,
    allowNull: false,
  },
  closedBy: {
    type: DataTypes.INTEGER,
    allowNull: true,
  },
  openedAt: {
    type: DataTypes.DATE,
    allowNull: false,
  },
  closedAt: {
    type: DataTypes.DATE,
    allowNull: true,
  },
  openingUsd: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false,
    defaultValue: 0,
  },
  openingVes: {
    type: DataTypes.DECIMAL(16, 2),
    allowNull: false,
    defaultValue: 0,
  },
  expectedUsd: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: true,
  },
  expectedVes: {
    type: DataTypes.DECIMAL(16, 2),
    allowNull: true,
  },
  countedUsd: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: true,
  },
  countedVes: {
    type: DataTypes.DECIMAL(16, 2),
    allowNull: true,
  },
  differenceUsd: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: true,
  },
  differenceVes: {
    type: DataTypes.DECIMAL(16, 2),
    allowNull: true,
  },
  status: {
    type: DataTypes.STRING(20),
    allowNull: false,
    defaultValue: 'Abierta',
  },
  notes: {
    type: DataTypes.STRING(500),
    allowNull: true,
  },
}, { timestamps: false, tableName: 'cashsessions' });

const OperatingExpense = sequelize.define('OperatingExpense', {
  expenseId: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  sessionId: {
    type: DataTypes.INTEGER,
    allowNull: true,
  },
  category: {
    type: DataTypes.STRING(60),
    allowNull: false,
  },
  description: {
    type: DataTypes.STRING(255),
    allowNull: false,
  },
  method: {
    type: DataTypes.STRING(50),
    allowNull: false,
  },
  currency: {
    type: DataTypes.STRING(10),
    allowNull: true,
  },
  dolarValue: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false,
  },
  bsValue: {
    type: DataTypes.DECIMAL(16, 2),
    allowNull: false,
    defaultValue: 0,
  },
  exchangeRate: {
    type: DataTypes.DECIMAL(14, 4),
    allowNull: true,
  },
  date: {
    type: DataTypes.DATEONLY,
    allowNull: false,
  },
  userId: {
    type: DataTypes.INTEGER,
    allowNull: false,
  },
  deleted: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  },
}, { timestamps: false, tableName: 'operatingexpenses' });

const CashMovement = sequelize.define('CashMovement', {
  cashMovementId: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  },
  sessionId: {
    type: DataTypes.INTEGER,
    allowNull: false,
  },
  type: {
    type: DataTypes.STRING(20),
    allowNull: false,
  },
  method: {
    type: DataTypes.STRING(50),
    allowNull: false,
  },
  currency: {
    type: DataTypes.STRING(10),
    allowNull: true,
  },
  dolarValue: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false,
  },
  bsValue: {
    type: DataTypes.DECIMAL(16, 2),
    allowNull: false,
    defaultValue: 0,
  },
  exchangeRate: {
    type: DataTypes.DECIMAL(14, 4),
    allowNull: true,
  },
  motive: {
    type: DataTypes.STRING(255),
    allowNull: false,
  },
  userId: {
    type: DataTypes.INTEGER,
    allowNull: false,
  },
  createdAt: {
    type: DataTypes.DATE,
    allowNull: false,
    defaultValue: DataTypes.NOW,
  },
}, { timestamps: false, tableName: 'cashmovements' });

const toLocalDateStr = (value) => {
  const date = value ? new Date(value) : new Date();
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

class cashModel {
  static async buildSessionSummary(session, transaction) {
    const { Payment, Sale, ProviderPayment, Purchase, User } = sequelize.models;
    const startDay = toLocalDateStr(session.openedAt);
    const endDay = toLocalDateStr(session.closedAt || new Date());

    const [salePayments, providerPayments, operatingExpenses, cashMovements] = await Promise.all([
      Payment.findAll({
        where: {
          status: 'Confirmado',
          [Op.and]: [
            sequelize.where(sequelize.cast(sequelize.col('Payment.date'), 'DATE'), { [Op.gte]: startDay }),
            sequelize.where(sequelize.cast(sequelize.col('Payment.date'), 'DATE'), { [Op.lte]: endDay }),
          ],
        },
        include: [{ model: Sale, as: 'sale', attributes: [], where: { deleted: false } }],
        raw: true,
        transaction,
      }),
      ProviderPayment.findAll({
        where: {
          status: 'Confirmado',
          [Op.and]: [
            sequelize.where(sequelize.cast(sequelize.col('ProviderPayment.date'), 'DATE'), { [Op.gte]: startDay }),
            sequelize.where(sequelize.cast(sequelize.col('ProviderPayment.date'), 'DATE'), { [Op.lte]: endDay }),
          ],
        },
        include: [{ model: Purchase, as: 'purchase', attributes: [], where: { deleted: false } }],
        raw: true,
        transaction,
      }),
      OperatingExpense.findAll({
        where: { sessionId: session.sessionId, deleted: false },
        raw: true,
        transaction,
      }),
      CashMovement.findAll({
        where: { sessionId: session.sessionId },
        include: [{ model: User, as: 'user', attributes: ['userName'] }],
        order: [['cashMovementId', 'DESC']],
        transaction,
      }),
    ]);

    const summary = computeCashSessionSummary({
      session,
      salePayments,
      providerPayments,
      operatingExpenses,
      cashMovements: cashMovements.map((m) => (m.get ? m.get({ plain: true }) : m)),
    });

    return { summary, movements: cashMovements };
  }

  static async getActiveSession() {
    const { User } = sequelize.models;
    const session = await CashSession.findOne({
      where: { status: 'Abierta' },
      include: [{ model: User, as: 'opener', attributes: ['userName'] }],
      order: [['sessionId', 'DESC']],
    });
    if (!session) {
      return { session: null, summary: null, movements: [] };
    }
    const { summary, movements } = await cashModel.buildSessionSummary(session);
    return { session, summary, movements };
  }

  static async openSession(data) {
    const openingUsd = toNonNegativeNumber(data?.openingUsd ?? 0, 'openingUsd');
    const openingVes = toNonNegativeNumber(data?.openingVes ?? 0, 'openingVes');
    const notes = typeof data?.notes === 'string' && data.notes.trim() ? data.notes.trim().slice(0, 500) : null;
    const userId = toPositiveInt(data?.userId, 'userId');

    const transaction = await sequelize.transaction();
    try {
      const existing = await CashSession.findOne({
        where: { status: 'Abierta' },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (existing) {
        throw createError(409, 'Ya existe una caja abierta');
      }

      await CashSession.create({
        openedBy: userId,
        openedAt: new Date(),
        openingUsd,
        openingVes,
        status: 'Abierta',
        notes,
      }, { transaction });

      await transaction.commit();
      return await cashModel.getActiveSession();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async closeSession(sessionId, data) {
    const id = toPositiveInt(sessionId, 'sessionId');
    const countedUsd = toNonNegativeNumber(data?.countedUsd ?? 0, 'countedUsd');
    const countedVes = toNonNegativeNumber(data?.countedVes ?? 0, 'countedVes');
    const notes = typeof data?.notes === 'string' && data.notes.trim() ? data.notes.trim().slice(0, 500) : undefined;
    const userId = toPositiveInt(data?.userId, 'userId');

    const transaction = await sequelize.transaction();
    try {
      const session = await CashSession.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!session) throw createError(404, 'Sesión de caja no encontrada');
      if (session.status !== 'Abierta') throw createError(409, 'La sesión de caja ya fue cerrada');

      const { summary } = await cashModel.buildSessionSummary(session, transaction);
      const differenceUsd = roundMoney(countedUsd - summary.expectedUsd);
      const differenceVes = roundMoney(countedVes - summary.expectedVes);

      await session.update({
        closedBy: userId,
        closedAt: new Date(),
        expectedUsd: summary.expectedUsd,
        expectedVes: summary.expectedVes,
        countedUsd,
        countedVes,
        differenceUsd,
        differenceVes,
        status: 'Cerrada',
        ...(notes !== undefined ? { notes } : {}),
      }, { transaction });

      await transaction.commit();
      return { session, summary };
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async getSessions(query = {}) {
    const { User } = sequelize.models;
    return CashSession.findAndCountAll({
      ...paginate(query),
      include: [
        { model: User, as: 'opener', attributes: ['userName'] },
        { model: User, as: 'closer', attributes: ['userName'] },
      ],
      order: [['sessionId', 'DESC']],
    });
  }

  static async getSessionById(sessionId) {
    const id = toPositiveInt(sessionId, 'sessionId');
    const { User } = sequelize.models;
    const session = await CashSession.findByPk(id, {
      include: [
        { model: User, as: 'opener', attributes: ['userName'] },
        { model: User, as: 'closer', attributes: ['userName'] },
      ],
    });
    if (!session) throw createError(404, 'Sesión de caja no encontrada');
    const { summary, movements } = await cashModel.buildSessionSummary(session);
    return { session, summary, movements };
  }

  static async createCashMovement(data) {
    const type = oneOf(data?.type, 'type', ['INGRESO', 'RETIRO']);
    const method = requireString(data?.method, 'method');
    const dolarValue = toNonNegativeNumber(data?.dolarValue, 'dolarValue');
    if (dolarValue <= 0) throw createError(400, 'dolarValue debe ser mayor que 0');
    const bsValue = toNonNegativeNumber(data?.bsValue, 'bsValue', { required: false }) ?? 0;
    const exchangeRate = toNonNegativeNumber(data?.exchangeRate, 'exchangeRate', { required: false }) ?? null;
    const motive = requireString(data?.motive, 'motive').slice(0, 255);
    const userId = toPositiveInt(data?.userId, 'userId');

    const transaction = await sequelize.transaction();
    try {
      const active = await CashSession.findOne({
        where: { status: 'Abierta' },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!active) throw createError(409, 'Debes abrir la caja antes de registrar movimientos');

      const movement = await CashMovement.create({
        sessionId: active.sessionId,
        type,
        method,
        currency: currencyForMethod(method),
        dolarValue: roundMoney(dolarValue),
        bsValue: roundMoney(bsValue),
        exchangeRate,
        motive,
        userId,
        createdAt: new Date(),
      }, { transaction });

      await transaction.commit();
      return movement;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async getOperatingExpenses(query = {}) {
    const { User } = sequelize.models;
    const whereCondition = { deleted: false };

    const startDate = validateDate(query.startDate, 'startDate', { required: false });
    const endDate = validateDate(query.endDate, 'endDate', { required: false });
    if (startDate || endDate) {
      whereCondition.date = {};
      if (startDate) whereCondition.date[Op.gte] = startDate;
      if (endDate) whereCondition.date[Op.lte] = endDate;
    }
    if (query.category) {
      whereCondition.category = String(query.category).trim();
    }
    if (query.search && String(query.search).trim()) {
      const term = `%${String(query.search).trim()}%`;
      whereCondition[Op.or] = [
        { description: { [Op.iLike]: term } },
        { category: { [Op.iLike]: term } },
      ];
    }

    const [result, totalUsd, totalBs] = await Promise.all([
      OperatingExpense.findAndCountAll({
        where: whereCondition,
        ...paginate(query),
        include: [{ model: User, as: 'user', attributes: ['userName'] }],
        order: [['date', 'DESC'], ['expenseId', 'DESC']],
      }),
      OperatingExpense.sum('dolarValue', { where: whereCondition }),
      OperatingExpense.sum('bsValue', { where: whereCondition }),
    ]);

    return {
      rows: result.rows,
      count: result.count,
      totals: {
        totalUsd: roundMoney(totalUsd || 0),
        totalBs: roundMoney(totalBs || 0),
      },
    };
  }

  static async createOperatingExpense(data) {
    const category = oneOf(data?.category, 'category', OPERATING_EXPENSE_CATEGORIES);
    const description = requireString(data?.description, 'description').slice(0, 255);
    const method = requireString(data?.method, 'method');
    const dolarValue = toNonNegativeNumber(data?.dolarValue, 'dolarValue');
    if (dolarValue <= 0) throw createError(400, 'dolarValue debe ser mayor que 0');
    const bsValue = toNonNegativeNumber(data?.bsValue, 'bsValue', { required: false }) ?? 0;
    const exchangeRate = toNonNegativeNumber(data?.exchangeRate, 'exchangeRate', { required: false }) ?? null;
    const date = validateDate(data?.date || toLocalDateStr(new Date()), 'date');
    const userId = toPositiveInt(data?.userId, 'userId');

    const active = await CashSession.findOne({ where: { status: 'Abierta' }, order: [['sessionId', 'DESC']] });

    return OperatingExpense.create({
      sessionId: active ? active.sessionId : null,
      category,
      description,
      method,
      currency: currencyForMethod(method),
      dolarValue: roundMoney(dolarValue),
      bsValue: roundMoney(bsValue),
      exchangeRate,
      date,
      userId,
      deleted: false,
    });
  }

  static async updateOperatingExpense(expenseId, data) {
    const id = toPositiveInt(expenseId, 'expenseId');
    const expense = await OperatingExpense.findOne({ where: { expenseId: id, deleted: false } });
    if (!expense) throw createError(404, 'Gasto operativo no encontrado');

    const changes = {};
    if (data?.category !== undefined) changes.category = oneOf(data.category, 'category', OPERATING_EXPENSE_CATEGORIES);
    if (data?.description !== undefined) changes.description = requireString(data.description, 'description').slice(0, 255);
    if (data?.method !== undefined) {
      changes.method = requireString(data.method, 'method');
      changes.currency = currencyForMethod(changes.method);
    }
    if (data?.dolarValue !== undefined) {
      const val = toNonNegativeNumber(data.dolarValue, 'dolarValue');
      if (val <= 0) throw createError(400, 'dolarValue debe ser mayor que 0');
      changes.dolarValue = roundMoney(val);
    }
    if (data?.bsValue !== undefined) changes.bsValue = roundMoney(toNonNegativeNumber(data.bsValue, 'bsValue'));
    if (data?.exchangeRate !== undefined) {
      changes.exchangeRate = data.exchangeRate === null || data.exchangeRate === ''
        ? null
        : toNonNegativeNumber(data.exchangeRate, 'exchangeRate');
    }
    if (data?.date !== undefined) changes.date = validateDate(data.date, 'date');

    await expense.update(changes);
    return expense;
  }

  static async deleteOperatingExpense(expenseId) {
    const id = toPositiveInt(expenseId, 'expenseId');
    const [updated] = await OperatingExpense.update(
      { deleted: true },
      { where: { expenseId: id, deleted: false } }
    );
    if (!updated) throw createError(404, 'Gasto operativo no encontrado');
    return { expenseId: id, deleted: true };
  }
}

module.exports = { cashModel, CashSession, OperatingExpense, CashMovement };
