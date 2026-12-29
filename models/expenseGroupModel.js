const { DataTypes, Op } = require('sequelize');
const createError = require('http-errors');
const sequelize = require('../db.js');
const { paginate } = require('../utils/pagination.js');
const { toPositiveInt, requireString } = require('../utils/validation.js');
const { validateExpenseItems, expensesTotal } = require('../utils/purchaseExpenses.js');

const ExpenseGroup = sequelize.define('ExpenseGroup', {
  expenseGroupId: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  name: {
    type: DataTypes.STRING,
    allowNull: false
  },
  description: {
    type: DataTypes.STRING,
    allowNull: true
  },
  deleted: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  }
}, { timestamps: false, tableName: 'expensegroups' });

const ExpenseGroupItem = sequelize.define('ExpenseGroupItem', {
  expenseGroupItemId: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  expenseGroupId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  description: {
    type: DataTypes.STRING,
    allowNull: false
  },
  amount: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false
  }
}, { timestamps: false, tableName: 'expensegroupitems' });

function attachTotal(group) {
  if (!group) return group;
  const items = group.items || [];
  const totalAmount = expensesTotal(items);
  if (group.dataValues) group.dataValues.totalAmount = totalAmount;
  else group.totalAmount = totalAmount;
  return group;
}

class expenseGroupModel {
  static async getExpenseGroups(expenseGroupId, query = {}) {
    if (expenseGroupId) {
      const id = toPositiveInt(expenseGroupId, 'expenseGroupId');
      const group = await ExpenseGroup.findOne({
        where: { expenseGroupId: id, deleted: false },
        include: [{
          model: ExpenseGroupItem,
          as: 'items'
        }],
        order: [[{ model: ExpenseGroupItem, as: 'items' }, 'expenseGroupItemId', 'ASC']]
      });
      if (!group) throw createError(404, 'Grupo de gastos no encontrado');
      return attachTotal(group);
    }

    const search = typeof query.search === 'string' ? query.search.trim() : '';
    const whereCondition = { deleted: false };
    if (search) {
      whereCondition[Op.or] = [
        { name: { [Op.iLike]: `%${search}%` } },
        { description: { [Op.iLike]: `%${search}%` } }
      ];
    }

    const result = await ExpenseGroup.findAndCountAll({
      where: whereCondition,
      ...paginate(query),
      distinct: true,
      include: [{
        model: ExpenseGroupItem,
        as: 'items'
      }],
      order: [
        ['expenseGroupId', 'DESC'],
        [{ model: ExpenseGroupItem, as: 'items' }, 'expenseGroupItemId', 'ASC']
      ]
    });

    for (const row of result.rows) attachTotal(row);
    return result;
  }

  static async createExpenseGroup(data) {
    const name = requireString(data?.name, 'Nombre del grupo');
    const description = typeof data?.description === 'string' && data.description.trim()
      ? data.description.trim()
      : null;
    const items = validateExpenseItems(data?.items, { required: true });

    const transaction = await sequelize.transaction();
    try {
      const group = await ExpenseGroup.create({
        name,
        description,
        deleted: false
      }, { transaction });

      await ExpenseGroupItem.bulkCreate(
        items.map(item => ({
          expenseGroupId: group.expenseGroupId,
          description: item.description,
          amount: item.amount
        })),
        { transaction }
      );

      await transaction.commit();
      return await expenseGroupModel.getExpenseGroups(group.expenseGroupId);
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async updateExpenseGroup(expenseGroupId, data) {
    const id = toPositiveInt(expenseGroupId, 'expenseGroupId');
    const changes = {};
    if (data?.name !== undefined) {
      changes.name = requireString(data.name, 'Nombre del grupo');
    }
    if (data?.description !== undefined) {
      changes.description = typeof data.description === 'string' && data.description.trim()
        ? data.description.trim()
        : null;
    }
    const items = data?.items !== undefined
      ? validateExpenseItems(data.items, { required: true })
      : undefined;

    const transaction = await sequelize.transaction();
    try {
      const group = await ExpenseGroup.findOne({
        where: { expenseGroupId: id, deleted: false },
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!group) throw createError(404, 'Grupo de gastos no encontrado');

      if (Object.keys(changes).length > 0) {
        await group.update(changes, { transaction });
      }

      if (items) {
        await ExpenseGroupItem.destroy({ where: { expenseGroupId: id }, transaction });
        await ExpenseGroupItem.bulkCreate(
          items.map(item => ({
            expenseGroupId: id,
            description: item.description,
            amount: item.amount
          })),
          { transaction }
        );
      }

      await transaction.commit();
      return await expenseGroupModel.getExpenseGroups(id);
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async deleteExpenseGroup(expenseGroupId) {
    const id = toPositiveInt(expenseGroupId, 'expenseGroupId');
    const [updated] = await ExpenseGroup.update(
      { deleted: true },
      { where: { expenseGroupId: id, deleted: false } }
    );
    if (!updated) throw createError(404, 'Grupo de gastos no encontrado');
    return { expenseGroupId: id, deleted: true };
  }
}

module.exports = { expenseGroupModel, ExpenseGroup, ExpenseGroupItem };
