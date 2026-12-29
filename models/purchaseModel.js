const sequelize  = require('../db.js');
const { paginate } = require('../utils/pagination.js');
const {DataTypes, Op} = require('sequelize');
const createError = require('http-errors');
const {Provider} = require('./providerModel.js')
const {Product, Lot, LotMovement} = require('./productsModel.js')
const { ExpenseGroup, ExpenseGroupItem } = require('./expenseGroupModel.js');
const {
  PAYMENT_ANNULLED,
  toPositiveInt,
  toNonNegativeNumber,
  validateDate,
  roundMoney,
  pickPaymentFields,
  assertActiveProducts
} = require('../utils/validation.js');
const {
  validateExpenseItems,
  validatePurchaseItems,
  allocatePurchaseExpenses
} = require('../utils/purchaseExpenses.js');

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
        type: DataTypes.DATEONLY,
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
        type: DataTypes.DATEONLY,
        allowNull: false},
    supplierInvoiceNumber: { type: DataTypes.STRING(40), allowNull: true },
    supplierControlNumber: { type: DataTypes.STRING(40), allowNull: true },
    supplierInvoiceDate: { type: DataTypes.STRING(8), allowNull: true },
    taxableBase: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    taxAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    deductibleTaxAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    nonDeductibleTaxAmount: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    expenseGroupId: { type: DataTypes.INTEGER, allowNull: true },
    expenseGroupName: { type: DataTypes.STRING, allowNull: true },
    expensesTotal: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    totalRealCost: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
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
    unitPrice : {
        type: DataTypes.DECIMAL(10, 2),
        allowNull: true
    },
    expensePerUnit : {
        type: DataTypes.DECIMAL(10, 2),
        allowNull: false,
        defaultValue: 0
    },
    realUnitPrice : {
        type: DataTypes.DECIMAL(10, 2),
        allowNull: true
    },
    applyExpenses : {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true
    },
    subTotal : {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false
    }
}, { timestamps: false });

const PurchaseExpense = sequelize.define('PurchaseExpense', {
    purchaseExpenseId: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true
    },
    purchaseId: {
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
}, { timestamps: false, tableName: 'purchaseexpenses' });

const isAnnulled = (purchase) => purchase.deleted || purchase.status === 'Anulada';

class purchaseModel{
  static async getPurchases(purchaseId, query = {}) {
    if (purchaseId) {
      const id = toPositiveInt(purchaseId, 'purchaseId');
      const purchase = await Purchase.findByPk(id, {
        include: [{
          model: PurchaseMovement,
          as: 'movements',
          include: [
            { model: Product, as: 'product' },
            { model: Lot, as: 'lot' }
          ]
        }, {
          model: Provider,
          as: 'provider'
        }, {
          model: ProviderPayment,
          as: 'payments'
        }, {
          model: PurchaseExpense,
          as: 'expenses'
        }]
      });
      if (!purchase) throw createError(404, 'Compra no encontrada');
      return purchase;
    }

    const productSearch = query.product || ''
    const providerSearch = query.provider || ''
    // annulled=true lista las compras anuladas (historial); por defecto, las activas
    const whereCondition = { deleted: query.annulled === 'true' || query.annulled === true }
    const whereConditionProvider = {}
    whereConditionProvider.name = { [Op.iLike]: `%${providerSearch}%` };
    const whereConditionProduct = {}
    whereConditionProduct.name = { [Op.iLike]: `%${productSearch}%` };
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
      }, {
        model: PurchaseExpense,
        as: 'expenses'
      }],
      order: [['purchaseId', 'DESC']],
    });
  }

  static async assertActiveProvider(providerId, transaction) {
    const provider = await Provider.findOne({ where: { providerId, deleted: false }, transaction });
    if (!provider) throw createError(400, 'El proveedor no existe o fue eliminado');
  }

  // Recalcula el estado de la compra a partir de los pagos confirmados.
  static async refreshPurchaseStatus(purchase, transaction) {
    const totalPaid = await ProviderPayment.sum('dolarValue', {
      where: { purchaseId: purchase.purchaseId, status: 'Confirmado' },
      transaction
    }) || 0;

    let newStatus = 'Pendiente';
    if (totalPaid + 0.005 >= Number(purchase.totalPurchase)) {
      newStatus = 'Pagado';
    } else if (totalPaid > 0) {
      newStatus = 'Parcial';
    }
    await purchase.update({ status: newStatus }, { transaction });
  }

  static async resolvePurchaseExpenses(purchaseData, transaction) {
    const hasGroupId = purchaseData.expenseGroupId !== undefined
      && purchaseData.expenseGroupId !== null
      && purchaseData.expenseGroupId !== '';

    if (hasGroupId) {
      const groupId = toPositiveInt(purchaseData.expenseGroupId, 'expenseGroupId');
      const group = await ExpenseGroup.findOne({
        where: { expenseGroupId: groupId, deleted: false },
        include: [{ model: ExpenseGroupItem, as: 'items' }],
        transaction
      });
      if (!group) throw createError(400, 'El grupo de gastos no existe o fue eliminado');

      const expenses = purchaseData.expenses !== undefined
        ? validateExpenseItems(purchaseData.expenses, { required: false })
        : (group.items || []).map(item => ({
            description: item.description,
            amount: roundMoney(item.amount)
          }));
      const customName = typeof purchaseData.expenseGroupName === 'string' && purchaseData.expenseGroupName.trim()
        ? purchaseData.expenseGroupName.trim()
        : null;

      return {
        expenseGroupId: group.expenseGroupId,
        expenseGroupName: customName || group.name,
        expenses
      };
    }

    if (purchaseData.expenses !== undefined) {
      const expenses = validateExpenseItems(purchaseData.expenses, { required: false });
      const customName = typeof purchaseData.expenseGroupName === 'string' && purchaseData.expenseGroupName.trim()
        ? purchaseData.expenseGroupName.trim()
        : null;
      return {
        expenseGroupId: null,
        expenseGroupName: expenses.length > 0 ? customName : null,
        expenses
      };
    }

    return { expenseGroupId: null, expenseGroupName: null, expenses: [] };
  }

  static async createPurchase(purchaseData) {
    const items = validatePurchaseItems(purchaseData.items);
    const providerId = toPositiveInt(purchaseData.providerId, 'providerId');
    const date = validateDate(purchaseData.date, 'date');
    const dolarValue = toNonNegativeNumber(purchaseData.dolarValue, 'dolarValue', { required: false }) ?? 0;
    const payment = dolarValue > 0
      ? pickPaymentFields({ ...purchaseData, dolarValue, date })
      : null;
    const userId = purchaseData.userId;
    const supplierInvoiceNumber = purchaseData.supplierInvoiceNumber ? String(purchaseData.supplierInvoiceNumber).trim() : null;
    const supplierControlNumber = purchaseData.supplierControlNumber ? String(purchaseData.supplierControlNumber).trim() : null;
    const supplierInvoiceDate = purchaseData.supplierInvoiceDate ? String(purchaseData.supplierInvoiceDate).trim() : null;
    if (supplierInvoiceNumber && (!supplierControlNumber || !/^\d{8}$/.test(supplierInvoiceDate || ''))) {
      throw createError(400, 'La factura del proveedor requiere número de control y fecha DDMMAAAA');
    }
    const taxAmount = toNonNegativeNumber(purchaseData.taxAmount, 'taxAmount', { required: false }) ?? 0;
    const deductibleTaxAmount = toNonNegativeNumber(purchaseData.deductibleTaxAmount, 'deductibleTaxAmount', { required: false }) ?? 0;
    const nonDeductibleTaxAmount = toNonNegativeNumber(purchaseData.nonDeductibleTaxAmount, 'nonDeductibleTaxAmount', { required: false }) ?? 0;
    if (deductibleTaxAmount + nonDeductibleTaxAmount > taxAmount + 0.01) {
      throw createError(400, 'El crédito fiscal deducible y no deducible no puede superar el IVA causado');
    }

    const transaction = await sequelize.transaction();

    try {
      await purchaseModel.assertActiveProvider(providerId, transaction);
      await assertActiveProducts(Product, items.map(item => item.productId), transaction);

      const resolvedExpenses = await purchaseModel.resolvePurchaseExpenses(purchaseData, transaction);
      const allocation = allocatePurchaseExpenses(items, resolvedExpenses.expenses);
      const totalPurchase = allocation.totalPurchase;
      const taxableBase = purchaseData.taxableBase === undefined
        ? totalPurchase
        : toNonNegativeNumber(purchaseData.taxableBase, 'taxableBase');

      const purchase = await Purchase.create({
        providerId,
        totalPurchase,
        expenseGroupId: resolvedExpenses.expenseGroupId,
        expenseGroupName: resolvedExpenses.expenseGroupName,
        expensesTotal: allocation.expensesTotal,
        totalRealCost: allocation.totalRealCost,
        supplierInvoiceNumber,
        supplierControlNumber,
        supplierInvoiceDate,
        taxableBase,
        taxAmount,
        deductibleTaxAmount,
        nonDeductibleTaxAmount,
        status: 'Pendiente',
        date,
        deleted: false
      }, { transaction });

      if (resolvedExpenses.expenses.length > 0) {
        await PurchaseExpense.bulkCreate(
          resolvedExpenses.expenses.map(expense => ({
            purchaseId: purchase.purchaseId,
            description: expense.description,
            amount: expense.amount
          })),
          { transaction }
        );
      }

      if (payment) {
        await ProviderPayment.create({
          purchaseId: purchase.purchaseId,
          providerId,
          ...payment
        }, { transaction });
      }
      await purchaseModel.refreshPurchaseStatus(purchase, transaction);

      for (const item of allocation.items) {
        // El lote almacena el precio real de compra (costo proveedor + gastos prorrateados)
        const lote = await Lot.create({
          productId: item.productId,
          providerId,
          initialQuantity: item.quantity,
          actualQuantity: item.quantity,
          price: item.realUnitPrice,
          basePrice: item.unitPrice,
          expensePerUnit: item.expensePerUnit,
          status: 'Disponible',
          date
        }, { transaction });

        await PurchaseMovement.create({
          purchaseId: purchase.purchaseId,
          productId: item.productId,
          lotId: lote.lotId,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          expensePerUnit: item.expensePerUnit,
          realUnitPrice: item.realUnitPrice,
          applyExpenses: item.applyExpenses,
          subTotal: item.subTotal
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
      return await Purchase.findByPk(purchase.purchaseId, {
        include: [
          { model: PurchaseMovement, as: 'movements' },
          { model: ProviderPayment, as: 'payments' },
          { model: PurchaseExpense, as: 'expenses' }
        ]
      });
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async updatePurchase(purchaseId, purchaseData) {
    const items = purchaseData.items !== undefined ? validatePurchaseItems(purchaseData.items) : undefined;
    const hasExpenseInput = purchaseData.expenses !== undefined
      || purchaseData.expenseGroupId !== undefined
      || purchaseData.expenseGroupName !== undefined;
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

      const existingExpenses = await PurchaseExpense.findAll({ where: { purchaseId }, transaction });
      const resolvedExpenses = hasExpenseInput
        ? await purchaseModel.resolvePurchaseExpenses(purchaseData, transaction)
        : {
            expenseGroupId: purchase.expenseGroupId,
            expenseGroupName: purchase.expenseGroupName,
            expenses: existingExpenses.map(expense => ({
              description: expense.description,
              amount: roundMoney(expense.amount)
            }))
          };

      let nextTotalPurchase = Number(purchase.totalPurchase);
      let nextExpensesTotal = Number(purchase.expensesTotal || 0);
      let nextTotalRealCost = Number(purchase.totalRealCost || purchase.totalPurchase);

      // Si se envían items, se reconcilian cantidades y se recalcula el costo real con gastos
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
            price: item.price,
            applyExpenses: item.applyExpenses
          };
          current.quantity += item.quantity;
          current.price = item.price;
          current.applyExpenses = item.applyExpenses;
          newItemsByProduct.set(item.productId, current);
        }

        const allocation = allocatePurchaseExpenses([...newItemsByProduct.values()], resolvedExpenses.expenses);
        nextTotalPurchase = allocation.totalPurchase;
        nextExpensesTotal = allocation.expensesTotal;
        nextTotalRealCost = allocation.totalRealCost;

        const allocatedByProduct = new Map(allocation.items.map(item => [item.productId, item]));
        const productIds = new Set([
          ...oldMovementsByProduct.keys(),
          ...allocatedByProduct.keys()
        ]);

        for (const productId of productIds) {
          const oldMovements = oldMovementsByProduct.get(productId) || [];
          const newItem = allocatedByProduct.get(productId);
          const oldQuantity = oldMovements.reduce((total, movement) => total + Number(movement.quantity), 0);
          const newQuantity = newItem?.quantity || 0;
          const difference = newQuantity - oldQuantity;
          const unitPrice = newItem?.unitPrice || 0;
          const expensePerUnit = newItem?.expensePerUnit || 0;
          const realUnitPrice = newItem?.realUnitPrice || 0;
          const applyExpenses = newItem?.applyExpenses ?? true;

          if (newItem) {
            for (const movement of oldMovements) {
              await movement.update({
                unitPrice,
                expensePerUnit,
                realUnitPrice,
                applyExpenses,
                subTotal: roundMoney(Number(movement.quantity) * unitPrice)
              }, { transaction });
            }
          }

          if (difference === 0) {
            for (const movement of oldMovements) {
              const lot = await Lot.findByPk(movement.lotId, { transaction, lock: transaction.LOCK.UPDATE });
              if (lot && newItem) {
                await lot.update({
                  price: realUnitPrice,
                  basePrice: unitPrice,
                  expensePerUnit,
                  providerId: providerId ?? lot.providerId
                }, { transaction });
              }
            }
            continue;
          }

          if (difference < 0) {
            let quantityToRemove = Math.abs(difference);
            for (const movement of [...oldMovements].reverse()) {
              const lot = await Lot.findByPk(movement.lotId, { transaction, lock: transaction.LOCK.UPDATE });
              if (!lot) throw createError(404, `Lote ${movement.lotId} no encontrado`);

              if (quantityToRemove <= 0) {
                if (newItem) {
                  await lot.update({
                    price: realUnitPrice,
                    basePrice: unitPrice,
                    expensePerUnit,
                    providerId: providerId ?? lot.providerId
                  }, { transaction });
                }
                continue;
              }

              const removableQuantity = Math.min(Number(movement.quantity), quantityToRemove);
              if (Number(lot.actualQuantity) < removableQuantity) {
                throw createError(409,
                  `No se puede reducir la compra del producto ${productId}: el lote ${lot.lotId} ya tiene ${Number(lot.actualQuantity)} unidades disponibles`
                );
              }

              const nextQuantity = Number(lot.actualQuantity) - removableQuantity;
              const remainingMovementQuantity = Number(movement.quantity) - removableQuantity;
              await lot.update({
                actualQuantity: nextQuantity,
                initialQuantity: Math.max(0, Number(lot.initialQuantity) - removableQuantity),
                ...(newItem && remainingMovementQuantity > 0 ? {
                  price: realUnitPrice,
                  basePrice: unitPrice,
                  expensePerUnit,
                  providerId: providerId ?? lot.providerId
                } : {}),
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

              if (remainingMovementQuantity === 0) {
                await movement.destroy({ transaction });
              } else {
                await movement.update({
                  quantity: remainingMovementQuantity,
                  unitPrice,
                  expensePerUnit,
                  realUnitPrice,
                  applyExpenses,
                  subTotal: roundMoney(remainingMovementQuantity * unitPrice)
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
              price: realUnitPrice,
              basePrice: unitPrice,
              expensePerUnit,
              status: 'Disponible',
              date: date || purchase.date
            }, { transaction });
          }

          const nextQuantity = Number(lot.actualQuantity) + difference;
          await lot.update({
            actualQuantity: nextQuantity,
            initialQuantity: Number(lot.initialQuantity) + difference,
            price: realUnitPrice,
            basePrice: unitPrice,
            expensePerUnit,
            providerId: providerId ?? lot.providerId,
            date: date || lot.date,
            status: 'Disponible'
          }, { transaction });

          // Actualizar también otros lotes antiguos del mismo producto si existen
          for (const movement of oldMovements) {
            if (movement.lotId === lot.lotId) continue;
            const otherLot = await Lot.findByPk(movement.lotId, { transaction, lock: transaction.LOCK.UPDATE });
            if (otherLot) {
              await otherLot.update({
                price: realUnitPrice,
                basePrice: unitPrice,
                expensePerUnit,
                providerId: providerId ?? otherLot.providerId
              }, { transaction });
            }
          }

          await PurchaseMovement.create({
            purchaseId,
            productId,
            lotId: lot.lotId,
            quantity: difference,
            unitPrice,
            expensePerUnit,
            realUnitPrice,
            applyExpenses,
            subTotal: roundMoney(difference * unitPrice)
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
      } else if (hasExpenseInput) {
        // Se modificaron solo los gastos varios: recalcular el costo real de movimientos y lotes existentes
        const existingMovements = await PurchaseMovement.findAll({ where: { purchaseId }, transaction });
        const movementItems = existingMovements.map(movement => {
          const qty = Number(movement.quantity);
          const derivedUnitPrice = movement.unitPrice !== null && movement.unitPrice !== undefined
            ? Number(movement.unitPrice)
            : (qty > 0 ? roundMoney(Number(movement.subTotal) / qty) : 0);
          return {
            movement,
            productId: movement.productId,
            quantity: qty,
            price: derivedUnitPrice,
            applyExpenses: movement.applyExpenses !== false
          };
        });
        const allocation = allocatePurchaseExpenses(movementItems, resolvedExpenses.expenses);
        nextTotalPurchase = allocation.totalPurchase;
        nextExpensesTotal = allocation.expensesTotal;
        nextTotalRealCost = allocation.totalRealCost;

        for (const allocated of allocation.items) {
          await allocated.movement.update({
            unitPrice: allocated.unitPrice,
            expensePerUnit: allocated.expensePerUnit,
            realUnitPrice: allocated.realUnitPrice,
            applyExpenses: allocated.applyExpenses
          }, { transaction });

          const lot = await Lot.findByPk(allocated.movement.lotId, { transaction, lock: transaction.LOCK.UPDATE });
          if (lot) {
            await lot.update({
              price: allocated.realUnitPrice,
              basePrice: allocated.unitPrice,
              expensePerUnit: allocated.expensePerUnit
            }, { transaction });
          }
        }
      }

      if (hasExpenseInput) {
        await PurchaseExpense.destroy({ where: { purchaseId }, transaction });
        if (resolvedExpenses.expenses.length > 0) {
          await PurchaseExpense.bulkCreate(
            resolvedExpenses.expenses.map(expense => ({
              purchaseId,
              description: expense.description,
              amount: expense.amount
            })),
            { transaction }
          );
        }
      }

      await purchase.update({
        providerId: providerId ?? purchase.providerId,
        totalPurchase: nextTotalPurchase,
        expenseGroupId: resolvedExpenses.expenseGroupId,
        expenseGroupName: resolvedExpenses.expenseGroupName,
        expensesTotal: nextExpensesTotal,
        totalRealCost: nextTotalRealCost,
        date: date || purchase.date,
        supplierInvoiceNumber: purchaseData.supplierInvoiceNumber ?? purchase.supplierInvoiceNumber,
        supplierControlNumber: purchaseData.supplierControlNumber ?? purchase.supplierControlNumber,
        supplierInvoiceDate: purchaseData.supplierInvoiceDate ?? purchase.supplierInvoiceDate,
        taxableBase: purchaseData.taxableBase === undefined ? purchase.taxableBase : toNonNegativeNumber(purchaseData.taxableBase, 'taxableBase'),
        taxAmount: purchaseData.taxAmount === undefined ? purchase.taxAmount : toNonNegativeNumber(purchaseData.taxAmount, 'taxAmount'),
        deductibleTaxAmount: purchaseData.deductibleTaxAmount === undefined ? purchase.deductibleTaxAmount : toNonNegativeNumber(purchaseData.deductibleTaxAmount, 'deductibleTaxAmount'),
        nonDeductibleTaxAmount: purchaseData.nonDeductibleTaxAmount === undefined
          ? purchase.nonDeductibleTaxAmount
          : toNonNegativeNumber(purchaseData.nonDeductibleTaxAmount, 'nonDeductibleTaxAmount')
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
          { model: ProviderPayment, as: 'payments' },
          { model: PurchaseExpense, as: 'expenses' }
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
module.exports = {purchaseModel, Purchase, PurchaseMovement, ProviderPayment, PurchaseExpense};
