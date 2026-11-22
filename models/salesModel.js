const sequelize = require('../db.js');
const { paginate } = require('../utils/pagination.js');
const { DataTypes, Op } = require('sequelize');
const createError = require('http-errors');
const { Product, Lot, LotMovement, productsModels } = require('./productsModel.js');
const { Client } = require('./clientsModel.js');
const {
  PAYMENT_ANNULLED,
  toPositiveInt,
  toNonNegativeNumber,
  validateDate,
  validateItems,
  roundMoney,
  itemsTotal,
  pickPaymentFields,
  assertActiveProducts
} = require('../utils/validation.js');

const Sale = sequelize.define('Sale', {
  totalSale: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false
  },
  date: {
    type: DataTypes.DATE,
    allowNull: false
  },
  clientId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  saleId: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  status: {
    type: DataTypes.STRING,
    allowNull: false
  },
  deleted: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  }
}, { timestamps: false });

const SaleMovement = sequelize.define('SaleMovement', {
  saleMid: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  productId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  saleId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  quantity: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  lotId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  subTotal: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false
  }
}, { tableName: "salesmovement", timestamps: false });

const Payment = sequelize.define('Payment', {
  paymentId: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  saleId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  method: {
    type: DataTypes.STRING,
    allowNull: false
  },
  dolarValue: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false
  },
  bsValue: {
    type: DataTypes.DECIMAL(16, 2),
    allowNull: false
  },
  status: {
    type: DataTypes.STRING,
    allowNull: false
  },
  date: {
    type: DataTypes.DATE,
    allowNull: false
  },
  // Tasa Bs/USD usada en el pago
  exchangeRate: {
    type: DataTypes.DECIMAL(14, 4),
    allowNull: true
  }
}, { timestamps: false });

// Relaciones en associations.js

const isAnnulled = (sale) => sale.deleted || sale.status === 'Anulada';

class salesModel {
  static async getSales(saleId, query) {
    const search = query.search || '';
    // annulled=true lista las ventas anuladas (historial); por defecto, las activas
    const whereCondition = { deleted: query.annulled === 'true' || query.annulled === true };

    // La venta no tiene nombre: se busca por ID de venta o por nombre del cliente
    if (search) {
      const clients = await Client.findAll({
        attributes: ['clientId'],
        where: {
          [Op.or]: [
            { name: { [Op.like]: `%${search}%` } },
            { lastName: { [Op.like]: `%${search}%` } }
          ]
        }
      });
      const orConditions = [{ clientId: clients.map(c => c.clientId) }];
      if (/^\d+$/.test(search)) orConditions.push({ saleId: Number(search) });
      whereCondition[Op.or] = orConditions;
    }

    return Sale.findAndCountAll({
      where: whereCondition,
      ...paginate(query),
      distinct: true,
      include: [{
        model: SaleMovement,
        as: 'productosAsociados',
        include: [{
          model: Product,
          as: 'product'
        },
        {
          model: Lot,
          as: 'lot'
        }]
      }, {
        model: Client,
        as: 'client'
      }, {
        model: Payment,
        as: 'payments'
      }],
      order: [['saleId', 'DESC']]
    });
  }

  // Datos para el recibo imprimible: productos agrupados (una venta puede salir de varios lotes)
  static async getReceipt(saleId) {
    const id = toPositiveInt(saleId, 'saleId');
    const sale = await Sale.findByPk(id, {
      include: [
        { model: SaleMovement, as: 'productosAsociados', include: [{ model: Product, as: 'product', attributes: ['name'] }] },
        { model: Client, as: 'client' },
        { model: Payment, as: 'payments' }
      ]
    });
    if (!sale) throw createError(404, 'Venta no encontrada');

    const items = new Map();
    for (const movement of sale.productosAsociados) {
      const item = items.get(movement.productId) || {
        productId: movement.productId,
        name: movement.product?.name || `Producto #${movement.productId}`,
        quantity: 0,
        subTotal: 0
      };
      item.quantity += Number(movement.quantity);
      item.subTotal = roundMoney(item.subTotal + Number(movement.subTotal));
      items.set(movement.productId, item);
    }

    const payments = sale.payments.filter(payment => payment.status !== PAYMENT_ANNULLED);
    const paid = roundMoney(payments
      .filter(payment => payment.status === 'Confirmado')
      .reduce((total, payment) => total + Number(payment.dolarValue), 0));
    const total = roundMoney(sale.totalSale);

    return {
      saleId: sale.saleId,
      date: sale.date,
      status: sale.status,
      annulled: isAnnulled(sale),
      client: sale.client,
      items: [...items.values()].map(item => ({
        ...item,
        unitPrice: item.quantity > 0 ? roundMoney(item.subTotal / item.quantity) : 0
      })),
      payments,
      total,
      paid,
      pending: roundMoney(Math.max(total - paid, 0))
    };
  }

  static async assertActiveClient(clientId, transaction) {
    const client = await Client.findOne({ where: { clientId, deleted: 0 }, transaction });
    if (!client) throw createError(400, 'El cliente no existe o fue eliminado');
  }

  // Descuenta stock por orden de antigüedad de lote (FIFO), bloqueando los lotes usados.
  static async takeStock({ saleId, productId, quantity, price, userId, movementType, motive, transaction }) {
    const lotes = await Lot.findAll({
      where: {
        productId,
        status: 'Disponible',
        deleted: 0,
        actualQuantity: { [Op.gt]: 0 }
      },
      order: [
        ['date', 'ASC'],
        ['lotId', 'ASC']
      ],
      lock: transaction.LOCK.UPDATE,
      transaction
    });

    const totalStockDisponible = lotes.reduce((acc, l) => acc + Number(l.actualQuantity), 0);
    if (totalStockDisponible < quantity) {
      throw createError(409,
        `Stock insuficiente para el producto ID ${productId}. Requerido: ${quantity}, Disponible: ${totalStockDisponible}`
      );
    }

    let cantidadPendiente = quantity;
    for (const lote of lotes) {
      if (cantidadPendiente <= 0) break;

      const cantidadAExtraer = Math.min(Number(lote.actualQuantity), cantidadPendiente);
      const nuevaCantidadLote = Number(lote.actualQuantity) - cantidadAExtraer;

      await lote.update({
        actualQuantity: nuevaCantidadLote,
        status: nuevaCantidadLote === 0 ? 'Vendido' : 'Disponible'
      }, { transaction });

      await SaleMovement.create({
        saleId,
        productId,
        lotId: lote.lotId,
        quantity: cantidadAExtraer,
        subTotal: roundMoney(cantidadAExtraer * price)
      }, { transaction });

      await LotMovement.create({
        lotId: lote.lotId,
        movementType,
        quantity: -cantidadAExtraer,
        motive,
        userId,
        timeStamp: new Date()
      }, { transaction });

      cantidadPendiente -= cantidadAExtraer;
    }
  }

  static async restoreSaleStock(saleId, transaction, userId) {
    const movements = await SaleMovement.findAll({ where: { saleId }, transaction });

    for (const movement of movements) {
      const lot = await Lot.findByPk(movement.lotId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!lot) continue;

      const restoredQuantity = Number(movement.quantity) || 0;
      const nextQuantity = Number(lot.actualQuantity) + restoredQuantity;

      await lot.update({
        actualQuantity: nextQuantity,
        status: nextQuantity > 0 ? 'Disponible' : 'Vendido'
      }, { transaction });

      await LotMovement.create({
        lotId: movement.lotId,
        movementType: 'AJUSTE POSITIVO',
        quantity: restoredQuantity,
        motive: `Reingreso por venta #${saleId}`,
        userId,
        timeStamp: new Date()
      }, { transaction });
    }
  }

  // Recalcula el estado de la venta a partir de los pagos confirmados.
  static async refreshSaleStatus(sale, transaction) {
    const totalPaid = await Payment.sum('dolarValue', {
      where: { saleId: sale.saleId, status: 'Confirmado' },
      transaction
    }) || 0;
    const newStatus = totalPaid >= Number(sale.totalSale) ? 'Pagado' : 'Pendiente';
    await sale.update({ status: newStatus }, { transaction });
  }

  static async createSale(saleData) {
    const items = validateItems(saleData.items);
    const clientId = toPositiveInt(saleData.clientId, 'clientId');
    const date = validateDate(saleData.date, 'date');
    // Un monto de 0 significa venta a crédito: no se registra pago
    const dolarValue = toNonNegativeNumber(saleData.dolarValue, 'dolarValue', { required: false }) ?? 0;
    const payment = dolarValue > 0
      ? pickPaymentFields({ ...saleData, dolarValue, date })
      : null;
    const userId = saleData.userId;

    const transaction = await sequelize.transaction();
    try {
      await salesModel.assertActiveClient(clientId, transaction);
      await assertActiveProducts(Product, items.map(item => item.productId), transaction);

      // Solo el Administrador puede fijar el precio; al Vendedor se le aplica el precio
      // efectivo del producto (precio de venta manual o, si no hay, el recomendado)
      if (saleData.role !== 'Administrador') {
        for (const item of items) {
          item.price = await productsModels.getEffectivePrice(item.productId, transaction);
        }
      }
      const totalSale = itemsTotal(items);

      const sale = await Sale.create({
        date,
        totalSale,
        clientId,
        status: 'Pendiente',
        deleted: false
      }, { transaction });

      if (payment) {
        await Payment.create({ saleId: sale.saleId, ...payment }, { transaction });
      }
      await salesModel.refreshSaleStatus(sale, transaction);

      for (const item of items) {
        await salesModel.takeStock({
          saleId: sale.saleId,
          productId: item.productId,
          quantity: item.quantity,
          price: item.price,
          userId,
          movementType: 'VENTA',
          motive: `Venta #${sale.saleId}`,
          transaction
        });
      }

      await transaction.commit();
      return sale;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async updateSale(saleId, saleData) {
    const items = saleData.items !== undefined ? validateItems(saleData.items) : undefined;
    const clientId = saleData.clientId !== undefined ? toPositiveInt(saleData.clientId, 'clientId') : undefined;
    const date = validateDate(saleData.date, 'date', { required: false });

    const paymentInput = {};
    for (const key of ['method', 'dolarValue', 'bsValue']) {
      if (saleData[key] !== undefined) paymentInput[key] = saleData[key];
    }
    if (saleData.paymentStatus !== undefined) paymentInput.status = saleData.paymentStatus;
    if (date) paymentInput.date = date;
    const paymentChanges = pickPaymentFields(paymentInput, { partial: true });

    const userId = saleData.userId;
    const transaction = await sequelize.transaction();

    try {
      const existingSale = await Sale.findByPk(saleId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!existingSale) {
        throw createError(404, 'Venta no encontrada');
      }
      if (isAnnulled(existingSale)) {
        throw createError(409, `La venta #${saleId} está anulada y no se puede editar`);
      }
      if (clientId !== undefined) {
        await salesModel.assertActiveClient(clientId, transaction);
      }

      if (items) {
        await assertActiveProducts(Product, items.map(item => item.productId), transaction);
        const existingMovements = await SaleMovement.findAll({ where: { saleId }, transaction });

        const oldMovementsByProduct = new Map();
        for (const movement of existingMovements) {
          const movements = oldMovementsByProduct.get(movement.productId) || [];
          movements.push(movement);
          oldMovementsByProduct.set(movement.productId, movements);
        }

        const newItemsByProduct = new Map();
        for (const item of items) {
          const current = newItemsByProduct.get(item.productId) || {
            productId: item.productId,
            quantity: 0,
            price: item.price
          };
          current.quantity += item.quantity;
          current.price = item.price;
          newItemsByProduct.set(item.productId, current);
        }

        const productIds = new Set([
          ...oldMovementsByProduct.keys(),
          ...newItemsByProduct.keys()
        ]);

        for (const productId of productIds) {
          const oldMovements = oldMovementsByProduct.get(productId) || [];
          const newItem = newItemsByProduct.get(productId);
          const oldQuantity = oldMovements.reduce((total, movement) => total + Number(movement.quantity), 0);
          const newQuantity = newItem?.quantity || 0;
          const difference = newQuantity - oldQuantity;
          const price = newItem?.price || 0;

          if (newItem) {
            for (const movement of oldMovements) {
              await movement.update({
                subTotal: roundMoney(Number(movement.quantity) * price)
              }, { transaction });
            }
          }

          if (difference === 0) {
            continue;
          }

          if (difference < 0) {
            let quantityToRestore = Math.abs(difference);

            for (const movement of [...oldMovements].reverse()) {
              if (quantityToRestore <= 0) break;

              const restoredQuantity = Math.min(Number(movement.quantity), quantityToRestore);
              const lot = await Lot.findByPk(movement.lotId, { transaction, lock: transaction.LOCK.UPDATE });
              if (!lot) {
                throw createError(404, `Lote ${movement.lotId} no encontrado`);
              }

              const nextQuantity = Number(lot.actualQuantity) + restoredQuantity;
              await lot.update({
                actualQuantity: nextQuantity,
                status: nextQuantity > 0 ? 'Disponible' : 'Vendido'
              }, { transaction });

              await LotMovement.create({
                lotId: movement.lotId,
                movementType: 'AJUSTE POSITIVO',
                quantity: restoredQuantity,
                motive: `Ajuste positivo por edición de venta #${saleId}`,
                userId,
                timeStamp: new Date()
              }, { transaction });

              const remainingMovementQuantity = Number(movement.quantity) - restoredQuantity;
              if (remainingMovementQuantity === 0) {
                await movement.destroy({ transaction });
              } else {
                await movement.update({
                  quantity: remainingMovementQuantity,
                  subTotal: roundMoney(remainingMovementQuantity * price)
                }, { transaction });
              }

              quantityToRestore -= restoredQuantity;
            }
            continue;
          }

          await salesModel.takeStock({
            saleId: existingSale.saleId,
            productId,
            quantity: difference,
            price,
            userId,
            movementType: 'AJUSTE NEGATIVO',
            motive: `Ajuste negativo por edición de venta #${saleId}`,
            transaction
          });
        }
      }

      const updatePayload = {
        date: date || existingSale.date,
        totalSale: items ? itemsTotal(items) : existingSale.totalSale,
        clientId: clientId ?? existingSale.clientId
      };

      if (Object.keys(paymentChanges).length > 0) {
        const existingPayment = await Payment.findOne({
          where: { saleId, status: { [Op.ne]: PAYMENT_ANNULLED } },
          order: [['paymentId', 'ASC']],
          transaction
        });
        if (existingPayment) {
          await existingPayment.update(paymentChanges, { transaction });
        } else if (paymentChanges.dolarValue > 0) {
          // Venta a crédito que recibe su primer pago al editarla
          const newPayment = pickPaymentFields({ ...paymentChanges, date: paymentChanges.date || updatePayload.date });
          await Payment.create({ saleId: existingSale.saleId, ...newPayment }, { transaction });
        }
      }

      await existingSale.update(updatePayload, { transaction });
      // El estado se deriva de los pagos confirmados, no de lo que envíe el cliente
      await salesModel.refreshSaleStatus(existingSale, transaction);
      await transaction.commit();

      return await Sale.findByPk(saleId, {
        include: [{
          model: SaleMovement,
          as: 'productosAsociados'
        }, {
          model: Payment,
          as: 'payments'
        }]
      });
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async deleteSale(saleId, userId) {
    const transaction = await sequelize.transaction();

    try {
      // El bloqueo evita que dos peticiones simultáneas anulen la misma venta
      const sale = await Sale.findByPk(saleId, { transaction, lock: transaction.LOCK.UPDATE });

      if (!sale) {
        throw createError(404, 'Venta no encontrada');
      }
      if (isAnnulled(sale)) {
        throw createError(409, `La venta #${saleId} ya fue anulada`);
      }

      await salesModel.restoreSaleStock(sale.saleId, transaction, userId);
      await Payment.update({ status: PAYMENT_ANNULLED }, { where: { saleId: sale.saleId }, transaction });
      await sale.update({ deleted: true, status: 'Anulada' }, { transaction });
      await transaction.commit();

      return { saleId: sale.saleId, undone: true };
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async createPayment(paymentData) {
    const saleId = toPositiveInt(paymentData.saleId, 'saleId');
    const paymentFields = pickPaymentFields(paymentData);
    const transaction = await sequelize.transaction();

    try {
      const sale = await Sale.findByPk(saleId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!sale) {
        throw createError(404, 'Venta no encontrada');
      }
      if (isAnnulled(sale)) {
        throw createError(409, 'No se pueden registrar pagos en una venta anulada');
      }

      const payment = await Payment.create({ saleId, ...paymentFields }, { transaction });
      await salesModel.refreshSaleStatus(sale, transaction);

      await transaction.commit();
      return payment;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async updatePayment(paymentId, paymentData) {
    const changes = pickPaymentFields(paymentData, { partial: true });
    const transaction = await sequelize.transaction();

    try {
      const payment = await Payment.findByPk(paymentId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!payment) {
        throw createError(404, 'Pago no encontrado');
      }
      if (payment.status === PAYMENT_ANNULLED) {
        throw createError(409, 'El pago está anulado y no se puede modificar');
      }

      const sale = await Sale.findByPk(payment.saleId, { transaction, lock: transaction.LOCK.UPDATE });
      if (sale && isAnnulled(sale)) {
        throw createError(409, 'No se pueden modificar pagos de una venta anulada');
      }

      await payment.update(changes, { transaction });
      if (sale) {
        await salesModel.refreshSaleStatus(sale, transaction);
      }

      await transaction.commit();
      return payment;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }
}

module.exports = {salesModel, Payment, Sale, SaleMovement};
