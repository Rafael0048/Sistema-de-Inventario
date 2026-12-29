const sequelize = require('../db.js');
const { paginate } = require('../utils/pagination.js');
const { DataTypes, Op } = require('sequelize');
const createError = require('http-errors');
const { Product, Lot, LotMovement, productsModels } = require('./productsModel.js');
const { Client } = require('./clientsModel.js');
const { fiscalModel, FiscalDocument } = require('./fiscalModel.js');
const { computeTaxBreakdown, computeIgtf, round2 } = require('../utils/taxes.js');
const { isForeignCurrency } = require('../utils/paymentMethods.js');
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
  // Total a cobrar = subtotal (bases) + IVA + ajustes de notas de crédito/débito
  totalSale: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false
  },
  subtotal: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: true
  },
  taxAmount: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: true
  },
  // Descuentos (negativos) y recargos (positivos) aplicados por notas de crédito y débito, con IVA
  adjustment: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false,
    defaultValue: 0
  },
  // true si se registró con el módulo fiscal activo (lleva IVA y se puede facturar)
  taxable: {
    type: DataTypes.BOOLEAN,
    allowNull: true
  },
  date: {
    type: DataTypes.DATEONLY,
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
  // Base imponible de la línea (precio sin IVA × cantidad)
  subTotal: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false
  },
  // Tipo y alícuota de IVA vigentes al vender (no cambian si luego cambia la configuración)
  taxType: {
    type: DataTypes.STRING(2),
    allowNull: true
  },
  taxRate: {
    type: DataTypes.DECIMAL(5, 2),
    allowNull: true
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
  // Monto aplicado a la venta, expresado en USD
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
    type: DataTypes.DATEONLY,
    allowNull: false
  },
  // Tasa Bs/USD usada en el pago
  exchangeRate: {
    type: DataTypes.DECIMAL(14, 4),
    allowNull: true
  },
  // Moneda en que se recibió (VES, USD, EUR, CRIPTO)
  currency: {
    type: DataTypes.STRING(10),
    allowNull: true
  },
  currencyAmount: {
    type: DataTypes.DECIMAL(14, 4),
    allowNull: true
  },
  currencyToUsdRate: {
    type: DataTypes.DECIMAL(14, 6),
    allowNull: true
  },
  // IGTF percibido sobre este pago (adicional al monto aplicado)
  igtfAmount: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false,
    defaultValue: 0
  },
  igtfAmountVes: {
    type: DataTypes.DECIMAL(16, 2),
    allowNull: false,
    defaultValue: 0
  },
  igtfAmountCurrency: {
    type: DataTypes.DECIMAL(14, 4),
    allowNull: false,
    defaultValue: 0
  }
}, { timestamps: false });

// Relaciones en associations.js

const isAnnulled = (sale) => sale.deleted || sale.status === 'Anulada';

class salesModel {
  static async getSales(saleId, query = {}) {
    const include = [{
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
    }, {
      model: FiscalDocument,
      as: 'fiscalDocuments',
      attributes: ['documentId', 'docType', 'documentNumber', 'controlNumber', 'issueDate', 'grandTotal']
    }];

    if (saleId) {
      const id = toPositiveInt(saleId, 'saleId');
      const sale = await Sale.findByPk(id, { include });
      if (!sale) throw createError(404, 'Venta no encontrada');
      return sale;
    }

    // annulled=true lista las ventas anuladas (historial); por defecto, las activas
    const whereCondition = { deleted: query.annulled === 'true' || query.annulled === true };

    // La venta no tiene nombre: se busca por ID de venta o por nombre del cliente
    const search = query.search || '';
    if (search) {
      const clients = await Client.findAll({
        attributes: ['clientId'],
        where: {
          [Op.or]: [
            { name: { [Op.iLike]: `%${search}%` } },
            { lastName: { [Op.iLike]: `%${search}%` } }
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
      include,
      order: [['saleId', 'DESC']]
    });
  }

  // Productos de la venta agrupados (una venta puede salir de varios lotes)
  static groupItems(movements) {
    const items = new Map();
    for (const movement of movements) {
      const item = items.get(movement.productId) || {
        productId: movement.productId,
        name: movement.product?.name || `Producto #${movement.productId}`,
        code: movement.product?.code || null,
        taxType: movement.taxType,
        taxRate: movement.taxRate,
        quantity: 0,
        subTotal: 0
      };
      item.quantity += Number(movement.quantity);
      item.subTotal = roundMoney(item.subTotal + Number(movement.subTotal));
      items.set(movement.productId, item);
    }
    return [...items.values()].map(item => ({
      ...item,
      unitPrice: item.quantity > 0 ? roundMoney(item.subTotal / item.quantity) : 0
    }));
  }

  // Datos para el recibo imprimible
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
      items: salesModel.groupItems(sale.productosAsociados),
      payments,
      subtotal: sale.subtotal !== null ? roundMoney(sale.subtotal) : total,
      taxAmount: roundMoney(sale.taxAmount || 0),
      adjustment: roundMoney(sale.adjustment || 0),
      total,
      paid,
      igtf: roundMoney(payments.reduce((t, p) => t + Number(p.igtfAmount || 0), 0)),
      igtfVes: roundMoney(payments.reduce((t, p) => t + Number(p.igtfAmountVes || 0), 0)),
      pending: roundMoney(Math.max(total - paid, 0))
    };
  }

  static async assertActiveClient(clientId, transaction) {
    const client = await Client.findOne({ where: { clientId, deleted: false }, transaction });
    if (!client) throw createError(400, 'El cliente no existe o fue eliminado');
  }

  // Una venta facturada no se edita ni se anula: se corrige con notas de crédito o débito
  static async assertNotInvoiced(saleId, action, transaction) {
    const invoice = await FiscalDocument.findOne({ where: { saleId, docType: 'FACTURA' }, transaction });
    if (invoice) {
      throw createError(409, `La venta #${saleId} ya tiene la factura ${invoice.documentNumber}: no se puede ${action}; emita una nota de crédito o de débito`);
    }
  }

  // Tipo y alícuota de IVA de cada producto según la configuración vigente
  static async productTaxInfo(productIds, settings, transaction) {
    const products = await Product.findAll({ where: { productId: [...new Set(productIds)] }, attributes: ['productId', 'taxType'], transaction });
    return new Map(products.map(product => [product.productId, fiscalModel.taxFor(product.taxType, settings)]));
  }

  // IGTF de un pago: solo si el emisor es agente de percepción y el pago es en divisas o cripto
  static igtfFor(payment, settings, remainingOperationTotal = payment.dolarValue) {
    if (!settings.enabled || !settings.igtfAgent || payment.status !== 'Confirmado' || !isForeignCurrency(payment.currency)) {
      return { amount: 0, amountVes: 0, amountCurrency: 0 };
    }
    const igtf = computeIgtf(remainingOperationTotal, payment.dolarValue, settings.igtfRate);
    const exchangeRate = Number(payment.exchangeRate) || (
      Number(payment.dolarValue) > 0 ? Number(payment.bsValue || 0) / Number(payment.dolarValue) : 0
    );
    return {
      amount: igtf.amount,
      amountVes: round2(igtf.amount * exchangeRate),
      amountCurrency: round2(igtf.amount / (Number(payment.currencyToUsdRate) || 1))
    };
  }

  // Descuenta stock por orden de antigüedad de lote (FIFO), bloqueando los lotes usados.
  static async takeStock({ saleId, productId, quantity, price, taxType = null, taxRate = 0, userId, movementType, motive, transaction }) {
    const lotes = await Lot.findAll({
      where: {
        productId,
        status: 'Disponible',
        deleted: false,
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
        subTotal: roundMoney(cantidadAExtraer * price),
        taxType,
        taxRate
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

  // Ajusta los productos de una venta a la lista `items` ({ productId, quantity, price }):
  // devuelve stock de lo que se quita (último lote primero) y descuenta por FIFO lo que se agrega.
  // La usan la edición de ventas y las notas de crédito por devolución.
  static async reconcileItems(sale, items, { userId, settings, label, transaction }) {
    const existingMovements = await SaleMovement.findAll({ where: { saleId: sale.saleId }, transaction });

    const oldMovementsByProduct = new Map();
    for (const movement of existingMovements) {
      const movements = oldMovementsByProduct.get(movement.productId) || [];
      movements.push(movement);
      oldMovementsByProduct.set(movement.productId, movements);
    }

    const newItemsByProduct = new Map();
    for (const item of items) {
      const current = newItemsByProduct.get(item.productId) || { productId: item.productId, quantity: 0, price: item.price };
      current.quantity += item.quantity;
      current.price = item.price;
      newItemsByProduct.set(item.productId, current);
    }

    const productIds = [...new Set([...oldMovementsByProduct.keys(), ...newItemsByProduct.keys()])];
    const taxInfo = await salesModel.productTaxInfo(productIds, settings, transaction);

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

      if (difference === 0) continue;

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
            motive: `Ajuste positivo por ${label}`.slice(0, 50),
            userId,
            timeStamp: new Date()
          }, { transaction });

          const remainingMovementQuantity = Number(movement.quantity) - restoredQuantity;
          if (remainingMovementQuantity === 0) {
            await movement.destroy({ transaction });
          } else {
            await movement.update({
              quantity: remainingMovementQuantity,
              subTotal: roundMoney(remainingMovementQuantity * Number(movement.subTotal) / Number(movement.quantity))
            }, { transaction });
          }

          quantityToRestore -= restoredQuantity;
        }
        continue;
      }

      // Las líneas nuevas toman el IVA vigente (las existentes conservan el que tenían)
      const tax = oldMovements[0]
        ? { taxType: oldMovements[0].taxType, taxRate: oldMovements[0].taxRate }
        : (sale.taxable ? taxInfo.get(productId) : { taxType: null, taxRate: 0 });
      await salesModel.takeStock({
        saleId: sale.saleId,
        productId,
        quantity: difference,
        price,
        taxType: tax?.taxType ?? null,
        taxRate: tax?.taxRate ?? 0,
        userId,
        movementType: 'AJUSTE NEGATIVO',
        motive: `Ajuste negativo por ${label}`.slice(0, 50),
        transaction
      });
    }
  }

  // Recalcula subtotal, IVA y total de la venta a partir de sus líneas y ajustes
  static async recomputeTotals(sale, transaction) {
    const movements = await SaleMovement.findAll({ where: { saleId: sale.saleId }, transaction });
    const breakdown = computeTaxBreakdown(movements.map(m => ({ amount: m.subTotal, taxType: m.taxType, taxRate: m.taxRate })));
    await sale.update({
      subtotal: breakdown.subtotal,
      taxAmount: breakdown.taxTotal,
      totalSale: round2(breakdown.total + Number(sale.adjustment || 0))
    }, { transaction });
    return breakdown;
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
    const newStatus = totalPaid + 0.005 >= Number(sale.totalSale) ? 'Pagado' : 'Pendiente';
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
      const settings = await fiscalModel.getSettings(transaction);

      // Solo el Administrador puede fijar el precio; al Vendedor se le aplica el precio
      // efectivo del producto (precio de venta manual o, si no hay, el recomendado)
      if (saleData.role !== 'Administrador') {
        for (const item of items) {
          item.price = await productsModels.getEffectivePrice(item.productId, transaction);
        }
      }

      const sale = await Sale.create({
        date,
        totalSale: itemsTotal(items),
        clientId,
        status: 'Pendiente',
        adjustment: 0,
        taxable: Boolean(settings.enabled),
        deleted: false
      }, { transaction });

      const taxInfo = await salesModel.productTaxInfo(items.map(item => item.productId), settings, transaction);
      for (const item of items) {
        const tax = taxInfo.get(item.productId);
        await salesModel.takeStock({
          saleId: sale.saleId,
          productId: item.productId,
          quantity: item.quantity,
          price: item.price,
          taxType: tax.taxType,
          taxRate: tax.taxRate,
          userId,
          movementType: 'VENTA',
          motive: `Venta #${sale.saleId}`,
          transaction
        });
      }
      // Total con IVA (precios sin IVA + impuesto por alícuota)
      await salesModel.recomputeTotals(sale, transaction);

      if (payment) {
        const igtf = salesModel.igtfFor(payment, settings, sale.totalSale);
        await Payment.create({
          saleId: sale.saleId,
          ...payment,
          igtfAmount: igtf.amount,
          igtfAmountVes: igtf.amountVes,
          igtfAmountCurrency: igtf.amountCurrency,
        }, { transaction });
      }
      await salesModel.refreshSaleStatus(sale, transaction);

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
    for (const key of ['method', 'dolarValue', 'bsValue', 'currency', 'currencyAmount', 'currencyToUsdRate', 'exchangeRate']) {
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
      await salesModel.assertNotInvoiced(existingSale.saleId, 'editar', transaction);
      if (clientId !== undefined) {
        await salesModel.assertActiveClient(clientId, transaction);
      }
      const settings = await fiscalModel.getSettings(transaction);

      if (items) {
        await assertActiveProducts(Product, items.map(item => item.productId), transaction);
        await salesModel.reconcileItems(existingSale, items, {
          userId, settings, label: `edición de venta #${saleId}`, transaction
        });
      }

      await existingSale.update({
        date: date || existingSale.date,
        clientId: clientId ?? existingSale.clientId
      }, { transaction });
      await salesModel.recomputeTotals(existingSale, transaction);

      if (Object.keys(paymentChanges).length > 0) {
        const existingPayment = await Payment.findOne({
          where: { saleId, status: { [Op.ne]: PAYMENT_ANNULLED } },
          order: [['paymentId', 'ASC']],
          transaction
        });
        if (existingPayment) {
          const merged = { ...existingPayment.get({ plain: true }), ...paymentChanges };
          const otherForeignPaid = await Payment.sum('dolarValue', {
            where: { saleId, status: 'Confirmado', currency: { [Op.in]: ['USD', 'EUR', 'CRIPTO'] }, paymentId: { [Op.ne]: existingPayment.paymentId } },
            transaction
          }) || 0;
          const igtf = salesModel.igtfFor(merged, settings, Math.max(Number(existingSale.totalSale) - Number(otherForeignPaid), 0));
          await existingPayment.update({
            ...paymentChanges,
            igtfAmount: igtf.amount,
            igtfAmountVes: igtf.amountVes,
            igtfAmountCurrency: igtf.amountCurrency,
          }, { transaction });
        } else if (paymentChanges.dolarValue > 0) {
          // Venta a crédito que recibe su primer pago al editarla
          const newPayment = pickPaymentFields({ ...paymentChanges, date: paymentChanges.date || existingSale.date });
          const confirmedPaid = await Payment.sum('dolarValue', {
            where: { saleId, status: 'Confirmado', currency: { [Op.in]: ['USD', 'EUR', 'CRIPTO'] } },
            transaction
          }) || 0;
          const igtf = salesModel.igtfFor(newPayment, settings, Math.max(Number(existingSale.totalSale) - Number(confirmedPaid), 0));
          await Payment.create({
            saleId: existingSale.saleId,
            ...newPayment,
            igtfAmount: igtf.amount,
            igtfAmountVes: igtf.amountVes,
            igtfAmountCurrency: igtf.amountCurrency,
          }, { transaction });
        }
      }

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

  // Anula la venta: devuelve el stock y anula sus pagos (dentro de la transacción recibida)
  static async annulSale(sale, userId, transaction) {
    await salesModel.restoreSaleStock(sale.saleId, transaction, userId);
    await Payment.update({ status: PAYMENT_ANNULLED }, { where: { saleId: sale.saleId }, transaction });
    await sale.update({ deleted: true, status: 'Anulada' }, { transaction });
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
      await salesModel.assertNotInvoiced(sale.saleId, 'anular', transaction);

      await salesModel.annulSale(sale, userId, transaction);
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
      const settings = await fiscalModel.getSettings(transaction);

      const alreadyPaid = await Payment.sum('dolarValue', {
        where: { saleId, status: 'Confirmado', currency: { [Op.in]: ['USD', 'EUR', 'CRIPTO'] } },
        transaction
      }) || 0;
      const igtf = salesModel.igtfFor(paymentFields, settings, Math.max(Number(sale.totalSale) - Number(alreadyPaid), 0));
      const payment = await Payment.create({
        saleId,
        ...paymentFields,
        igtfAmount: igtf.amount,
        igtfAmountVes: igtf.amountVes,
        igtfAmountCurrency: igtf.amountCurrency,
      }, { transaction });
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
      const settings = await fiscalModel.getSettings(transaction);
      const merged = { ...payment.get({ plain: true }), ...changes };

      const otherForeignPaid = await Payment.sum('dolarValue', {
        where: { saleId: payment.saleId, status: 'Confirmado', currency: { [Op.in]: ['USD', 'EUR', 'CRIPTO'] }, paymentId: { [Op.ne]: payment.paymentId } },
        transaction
      }) || 0;
      const igtf = salesModel.igtfFor(merged, settings, Math.max(Number(sale?.totalSale || 0) - Number(otherForeignPaid), 0));
      await payment.update({
        ...changes,
        igtfAmount: igtf.amount,
        igtfAmountVes: igtf.amountVes,
        igtfAmountCurrency: igtf.amountCurrency,
      }, { transaction });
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

module.exports = { salesModel, Payment, Sale, SaleMovement, isAnnulled };
