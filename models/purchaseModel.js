const sequelize  = require('../db.js');
const { paginate } = require('../utils/pagination.js');
const {DataTypes, Op} = require('sequelize');
const createError = require('http-errors');
const {Provider} = require('./providerModel.js')
const {Product, Lot, LotMovement} = require('./productsModel.js')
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

const ProviderPayment = sequelize.define('ProviderPayment',{
    providerPaymentId : {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true
    },
    providerId : {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    dolarValue : {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false
    },
    bsValue : {
        type: DataTypes.DECIMAL(16, 2),
        allowNull: false
    },
    method : {
        type: DataTypes.STRING,
        allowNull: false
    },
    status : {
        type: DataTypes.STRING,
        allowNull: false
    },
    date : {
        type: DataTypes.DATE,
        allowNull: false
    },
    purchaseId : {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    // Tasa Bs/USD usada en el pago
    exchangeRate : {
        type: DataTypes.DECIMAL(14, 4),
        allowNull: true
    }
}, { timestamps: false });
const Purchase = sequelize.define('Purchase',{
    purchaseId : {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true
    },
    providerId : {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    totalPurchase : {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false
    },
    date : {
        type: DataTypes.DATE,
        allowNull: false},
    status : {
        type: DataTypes.STRING,
        allowNull: false
    },
    deleted: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false
    }
}, { timestamps: false });

const PurchaseMovement = sequelize.define('PurchaseMovement',{
    purchaseMid : {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true
    },
    purchaseId : {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    productId : {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    quantity : {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    lotId : {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    subTotal : {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false
    }
}, { timestamps: false });

const isAnnulled = (purchase) => purchase.deleted || purchase.status === 'Anulada';

class purchaseModel{
  static async getPurchases(query) {
    const productSearch = query.product || ''
    const providerSearch = query.provider || ''
    // annulled=true lista las compras anuladas (historial); por defecto, las activas
    const whereCondition = { deleted: query.annulled === 'true' || query.annulled === true }
    const whereConditionProvider = {}
    whereConditionProvider.name = { [Op.like]: `%${providerSearch}%` };
    const whereConditionProduct = {}
    whereConditionProduct.name = { [Op.like]: `%${productSearch}%` };
    if(query.providerId){
      whereCondition.providerId = query.providerId;
    }
    return Purchase.findAndCountAll({
      where: whereCondition,
      ...paginate(query),
      distinct: true,
      include: [{
        model: PurchaseMovement,
        as: 'movements',
        include: [{
          model: Product,
          as: 'product',
          required: !!productSearch,
          where: whereConditionProduct
        },
        {
          model: Lot,
          as: 'lot'
        }]
      }, {
        model: Provider,
        as: 'provider',
        required: !!providerSearch,
        where: whereConditionProvider
      }, {
        model: ProviderPayment,
        as: 'payments'
      }],
      order: [['purchaseId', 'DESC']],
    });
  }

  static async assertActiveProvider(providerId, transaction) {
    const provider = await Provider.findOne({ where: { providerId, deleted: 0 }, transaction });
    if (!provider) throw createError(400, 'El proveedor no existe o fue eliminado');
  }

  // Recalcula el estado de la compra a partir de los pagos confirmados.
  static async refreshPurchaseStatus(purchase, transaction) {
    const totalPaid = await ProviderPayment.sum('dolarValue', {
      where: { purchaseId: purchase.purchaseId, status: 'Confirmado' },
      transaction
    }) || 0;

    let newStatus = 'Pendiente';
    if (totalPaid >= Number(purchase.totalPurchase)) {
      newStatus = 'Pagado';
    } else if (totalPaid > 0) {
      newStatus = 'Parcial';
    }
    await purchase.update({ status: newStatus }, { transaction });
  }

  static async createPurchase(purchaseData) {
    const items = validateItems(purchaseData.items);
    const providerId = toPositiveInt(purchaseData.providerId, 'providerId');
    const date = validateDate(purchaseData.date, 'date');
    const dolarValue = toNonNegativeNumber(purchaseData.dolarValue, 'dolarValue', { required: false }) ?? 0;
    const payment = dolarValue > 0
      ? pickPaymentFields({ ...purchaseData, dolarValue, date })
      : null;
    const totalPurchase = itemsTotal(items);
    const userId = purchaseData.userId;

    const transaction = await sequelize.transaction();

    try {
      await purchaseModel.assertActiveProvider(providerId, transaction);
      await assertActiveProducts(Product, items.map(item => item.productId), transaction);

      const purchase = await Purchase.create({
        providerId,
        totalPurchase,
        status: 'Pendiente',
        date,
        deleted: false
      }, { transaction });

      if (payment) {
        await ProviderPayment.create({
          purchaseId: purchase.purchaseId,
          providerId,
          ...payment
        }, { transaction });
      }
      await purchaseModel.refreshPurchaseStatus(purchase, transaction);

      for (const item of items) {
        const lote = await Lot.create({
          productId: item.productId,
          providerId,
          initialQuantity: item.quantity,
          actualQuantity: item.quantity,
          price: item.price,
          status: 'Disponible',
          date
        }, { transaction });

        await PurchaseMovement.create({
          purchaseId: purchase.purchaseId,
          productId: item.productId,
          lotId: lote.lotId,
          quantity: item.quantity,
          subTotal: roundMoney(item.quantity * item.price)
        }, { transaction });

        await LotMovement.create({
          lotId: lote.lotId,
          movementType: 'ENTRADA',
          quantity: item.quantity,
          motive: `Compra #${purchase.purchaseId}`,
          userId,
          timeStamp: new Date()
        }, { transaction });
      }

      await transaction.commit();
      return purchase;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async updatePurchase(purchaseId, purchaseData) {
    const items = purchaseData.items !== undefined ? validateItems(purchaseData.items) : undefined;
    const providerId = purchaseData.providerId !== undefined
      ? toPositiveInt(purchaseData.providerId, 'providerId')
      : undefined;
    const date = validateDate(purchaseData.date, 'date', { required: false });

    const paymentInput = {};
    for (const key of ['method', 'dolarValue', 'bsValue']) {
      if (purchaseData[key] !== undefined) paymentInput[key] = purchaseData[key];
    }
    const paymentStatus = purchaseData.paymentStatus ?? purchaseData.status;
    if (paymentStatus !== undefined) paymentInput.status = paymentStatus;
    if (date) paymentInput.date = date;
    const paymentChanges = pickPaymentFields(paymentInput, { partial: true });

    const userId = purchaseData.userId;
    const transaction = await sequelize.transaction();

    try {
      const purchase = await Purchase.findByPk(purchaseId, { transaction, lock: transaction.LOCK.UPDATE });

      if (!purchase) {
        throw createError(404, 'Compra no encontrada');
      }
      if (isAnnulled(purchase)) {
        throw createError(409, `La compra #${purchaseId} está anulada y no se puede editar`);
      }
      if (providerId !== undefined) {
        await purchaseModel.assertActiveProvider(providerId, transaction);
      }

      // Si no se envían items, los productos de la compra no se tocan
      if (items) {
        await assertActiveProducts(Product, items.map(item => item.productId), transaction);
        const existingMovements = await PurchaseMovement.findAll({ where: { purchaseId }, transaction });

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
            for (const movement of oldMovements) {
              const lot = await Lot.findByPk(movement.lotId, { transaction, lock: transaction.LOCK.UPDATE });
              if (lot && newItem) {
                await lot.update({
                  price,
                  providerId: providerId ?? lot.providerId
                }, { transaction });
              }
            }
            continue;
          }

          if (difference < 0) {
            let quantityToRemove = Math.abs(difference);
            for (const movement of [...oldMovements].reverse()) {
              if (quantityToRemove <= 0) break;

              const lot = await Lot.findByPk(movement.lotId, { transaction, lock: transaction.LOCK.UPDATE });
              if (!lot) throw createError(404, `Lote ${movement.lotId} no encontrado`);

              const removableQuantity = Math.min(Number(movement.quantity), quantityToRemove);
              if (Number(lot.actualQuantity) < removableQuantity) {
                throw createError(409,
                  `No se puede reducir la compra del producto ${productId}: el lote ${lot.lotId} ya tiene ${Number(lot.actualQuantity)} unidades disponibles`
                );
              }

              const nextQuantity = Number(lot.actualQuantity) - removableQuantity;
              await lot.update({
                actualQuantity: nextQuantity,
                initialQuantity: Math.max(0, Number(lot.initialQuantity) - removableQuantity),
                status: nextQuantity > 0 ? 'Disponible' : 'Vendido'
              }, { transaction });

              await LotMovement.create({
                lotId: lot.lotId,
                movementType: 'AJUSTE NEGATIVO',
                quantity: -removableQuantity,
                motive: `Ajuste negativo por edición de compra #${purchaseId}`,
                userId,
                timeStamp: new Date()
              }, { transaction });

              const remainingMovementQuantity = Number(movement.quantity) - removableQuantity;
              if (remainingMovementQuantity === 0) {
                await movement.destroy({ transaction });
              } else {
                await movement.update({
                  quantity: remainingMovementQuantity,
                  subTotal: roundMoney(remainingMovementQuantity * price)
                }, { transaction });
              }

              quantityToRemove -= removableQuantity;
            }
            continue;
          }

          const referenceMovement = oldMovements[0];
          let lot;
          if (referenceMovement) {
            lot = await Lot.findByPk(referenceMovement.lotId, { transaction, lock: transaction.LOCK.UPDATE });
          }

          if (!lot) {
            lot = await Lot.create({
              productId,
              providerId: providerId ?? purchase.providerId,
              initialQuantity: 0,
              actualQuantity: 0,
              price,
              status: 'Disponible',
              date: date || purchase.date
            }, { transaction });
          }

          const nextQuantity = Number(lot.actualQuantity) + difference;
          await lot.update({
            actualQuantity: nextQuantity,
            initialQuantity: Number(lot.initialQuantity) + difference,
            price,
            providerId: providerId ?? lot.providerId,
            date: date || lot.date,
            status: 'Disponible'
          }, { transaction });

          await PurchaseMovement.create({
            purchaseId,
            productId,
            lotId: lot.lotId,
            quantity: difference,
            subTotal: roundMoney(difference * price)
          }, { transaction });

          await LotMovement.create({
            lotId: lot.lotId,
            movementType: 'AJUSTE POSITIVO',
            quantity: difference,
            motive: `Ajuste positivo por edición de compra #${purchaseId}`,
            userId,
            timeStamp: new Date()
          }, { transaction });
        }
      }

      await purchase.update({
        providerId: providerId ?? purchase.providerId,
        totalPurchase: items ? itemsTotal(items) : purchase.totalPurchase,
        date: date || purchase.date
      }, { transaction });

      if (Object.keys(paymentChanges).length > 0 || providerId !== undefined) {
        const payment = await ProviderPayment.findOne({
          where: { purchaseId, status: { [Op.ne]: PAYMENT_ANNULLED } },
          order: [['providerPaymentId', 'ASC']],
          transaction
        });
        if (payment) {
          await payment.update({
            ...paymentChanges,
            providerId: providerId ?? payment.providerId
          }, { transaction });
        } else if (paymentChanges.dolarValue > 0) {
          // Compra a crédito que recibe su primer pago al editarla
          const newPayment = pickPaymentFields({ ...paymentChanges, date: paymentChanges.date || purchase.date });
          await ProviderPayment.create({
            purchaseId: purchase.purchaseId,
            providerId: providerId ?? purchase.providerId,
            ...newPayment
          }, { transaction });
        }
      }

      // El estado se deriva de los pagos confirmados, no de lo que envíe el cliente
      await purchaseModel.refreshPurchaseStatus(purchase, transaction);

      await transaction.commit();
      return await Purchase.findByPk(purchaseId, {
        include: [
          { model: PurchaseMovement, as: 'movements' },
          { model: ProviderPayment, as: 'payments' }
        ]
      });
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async deletePurchase(purchaseId, userId) {
    const transaction = await sequelize.transaction();

    try {
      // El bloqueo evita que dos peticiones simultáneas anulen la misma compra
      const purchase = await Purchase.findByPk(purchaseId, { transaction, lock: transaction.LOCK.UPDATE });

      if (!purchase) {
        throw createError(404, 'Compra no encontrada');
      }
      if (isAnnulled(purchase)) {
        throw createError(409, `La compra #${purchaseId} ya fue anulada`);
      }

      const movements = await PurchaseMovement.findAll({ where: { purchaseId: purchase.purchaseId }, transaction });
      const reversalSummary = [];
      for (const movement of movements) {
        const lot = await Lot.findByPk(movement.lotId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!lot) continue;

        const quantityToRemove = Number(movement.quantity);
        const availableQuantity = Number(lot.actualQuantity);
        const removedQuantity = Math.min(availableQuantity, quantityToRemove);
        const consumedQuantity = quantityToRemove - removedQuantity;

        if (removedQuantity <= 0) {
          reversalSummary.push({
            lotId: lot.lotId,
            requestedQuantity: quantityToRemove,
            removedQuantity: 0,
            consumedQuantity
          });
          continue;
        }

        const nextQuantity = availableQuantity - removedQuantity;
        await lot.update({
          actualQuantity: nextQuantity,
          status: nextQuantity > 0 ? 'Disponible' : 'Vendido'
        }, { transaction });

        await LotMovement.create({
          lotId: lot.lotId,
          movementType: 'AJUSTE NEGATIVO',
          quantity: -removedQuantity,
          motive: `Reversión de compra #${purchaseId}`,
          userId,
          timeStamp: new Date()
        }, { transaction });

        reversalSummary.push({
          lotId: lot.lotId,
          requestedQuantity: quantityToRemove,
          removedQuantity,
          consumedQuantity
        });
      }

      await ProviderPayment.update(
        { status: PAYMENT_ANNULLED },
        { where: { purchaseId: purchase.purchaseId }, transaction }
      );
      await purchase.update({ deleted: true, status: 'Anulada' }, { transaction });
      await transaction.commit();
      return {
        purchaseId: purchase.purchaseId,
        undone: true,
        partial: reversalSummary.some(item => item.consumedQuantity > 0),
        reversalSummary
      };
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async createProviderPayment(paymentData) {
    const purchaseId = toPositiveInt(paymentData.purchaseId, 'purchaseId');
    const paymentFields = pickPaymentFields(paymentData);
    const transaction = await sequelize.transaction();

    try {
      const purchase = await Purchase.findByPk(purchaseId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!purchase) {
        throw createError(404, 'Compra no encontrada');
      }
      if (isAnnulled(purchase)) {
        throw createError(409, 'No se pueden registrar pagos en una compra anulada');
      }

      // El proveedor se toma de la compra, no del body
      const payment = await ProviderPayment.create({
        purchaseId,
        providerId: purchase.providerId,
        ...paymentFields
      }, { transaction });
      await purchaseModel.refreshPurchaseStatus(purchase, transaction);

      await transaction.commit();
      return payment;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async updateProviderPayment(providerPaymentId, paymentData) {
    const changes = pickPaymentFields(paymentData, { partial: true });
    const transaction = await sequelize.transaction();

    try {
      const payment = await ProviderPayment.findByPk(providerPaymentId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!payment) {
        throw createError(404, 'Pago a proveedor no encontrado');
      }
      if (payment.status === PAYMENT_ANNULLED) {
        throw createError(409, 'El pago está anulado y no se puede modificar');
      }

      const purchase = await Purchase.findByPk(payment.purchaseId, { transaction, lock: transaction.LOCK.UPDATE });
      if (purchase && isAnnulled(purchase)) {
        throw createError(409, 'No se pueden modificar pagos de una compra anulada');
      }

      await payment.update(changes, { transaction });
      if (purchase) {
        await purchaseModel.refreshPurchaseStatus(purchase, transaction);
      }

      await transaction.commit();
      return payment;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }
}
module.exports = {purchaseModel, Purchase, PurchaseMovement, ProviderPayment};
