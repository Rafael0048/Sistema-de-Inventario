// Migración idempotente del esquema: se puede ejecutar varias veces, solo aplica lo que falta.
// Uso: npm run migrate
require('../models/associations.js');
const { DataTypes } = require('sequelize');
const sequelize = require('../db.js');

const {
  Product, Lot, Payment, ProviderPayment, Client, Provider, Sale, Purchase,
  SaleMovement, PurchaseMovement, PurchaseExpense, ExpenseGroup, ExpenseGroupItem,
  CashSession, OperatingExpense, CashMovement
} = sequelize.models;
const fiscalModels = require('../models/fiscalModel.js');

const columnsToAdd = [
  [Product, 'taxType', { type: DataTypes.STRING(2), allowNull: false, defaultValue: 'G' }],
  [Sale, 'subtotal', { type: DataTypes.DECIMAL(12, 2), allowNull: true }],
  [Sale, 'taxAmount', { type: DataTypes.DECIMAL(12, 2), allowNull: true }],
  [Sale, 'adjustment', { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 }],
  [Sale, 'taxable', { type: DataTypes.BOOLEAN, allowNull: true }],
  [SaleMovement, 'taxType', { type: DataTypes.STRING(2), allowNull: true }],
  [SaleMovement, 'taxRate', { type: DataTypes.DECIMAL(5, 2), allowNull: true }],
  [Payment, 'currency', { type: DataTypes.STRING(10), allowNull: true }],
  [Payment, 'currencyAmount', { type: DataTypes.DECIMAL(14, 4), allowNull: true }],
  [Payment, 'currencyToUsdRate', { type: DataTypes.DECIMAL(14, 6), allowNull: true }],
  [Payment, 'igtfAmount', { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 }],
  [Payment, 'igtfAmountVes', { type: DataTypes.DECIMAL(16, 2), allowNull: false, defaultValue: 0 }],
  [Payment, 'igtfAmountCurrency', { type: DataTypes.DECIMAL(14, 4), allowNull: false, defaultValue: 0 }],
  [Provider, 'rif', { type: DataTypes.STRING(20), allowNull: true }],
  [Purchase, 'supplierInvoiceNumber', { type: DataTypes.STRING(40), allowNull: true }],
  [Purchase, 'supplierControlNumber', { type: DataTypes.STRING(40), allowNull: true }],
  [Purchase, 'supplierInvoiceDate', { type: DataTypes.STRING(8), allowNull: true }],
  [Purchase, 'taxableBase', { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 }],
  [Purchase, 'taxAmount', { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 }],
  [Purchase, 'deductibleTaxAmount', { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 }],
  [Purchase, 'nonDeductibleTaxAmount', { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 }],
  [Purchase, 'expenseGroupId', { type: DataTypes.INTEGER, allowNull: true }],
  [Purchase, 'expenseGroupName', { type: DataTypes.STRING, allowNull: true }],
  [Purchase, 'expensesTotal', { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 }],
  [Purchase, 'totalRealCost', { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 }],
  [PurchaseMovement, 'unitPrice', { type: DataTypes.DECIMAL(10, 2), allowNull: true }],
  [PurchaseMovement, 'expensePerUnit', { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 }],
  [PurchaseMovement, 'realUnitPrice', { type: DataTypes.DECIMAL(10, 2), allowNull: true }],
  [PurchaseMovement, 'applyExpenses', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }],
  [Lot, 'basePrice', { type: DataTypes.DECIMAL(10, 2), allowNull: true }],
  [Lot, 'expensePerUnit', { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 }],
  [fiscalModels.InvoiceSeries, 'nextDeliveryGuideNumber', { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 }],
  [fiscalModels.FiscalDocument, 'currencyToUsdRate', { type: DataTypes.DECIMAL(14, 6), allowNull: true }],
  [fiscalModels.FiscalWithholding, 'direction', { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'EMITIDA' }],
  // Precio de venta manual (si es NULL se usa el precio recomendado)
  [Product, 'salePrice', { type: DataTypes.DECIMAL(10, 2), allowNull: true }],
  // Margen sobre el costo para calcular el precio recomendado
  [Product, 'marginPercent', { type: DataTypes.DECIMAL(6, 2), allowNull: false, defaultValue: 30 }],
  // Umbral de stock bajo por producto
  [Product, 'minStock', { type: DataTypes.INTEGER, allowNull: false, defaultValue: 10 }],
  // Tasa Bs/USD usada en cada pago
  [Payment, 'exchangeRate', { type: DataTypes.DECIMAL(14, 4), allowNull: true }],
  [ProviderPayment, 'exchangeRate', { type: DataTypes.DECIMAL(14, 4), allowNull: true }],
];

const money = (allowNull = false) => ({ type: DataTypes.DECIMAL(12, 2), allowNull });
const bolivares = { type: DataTypes.DECIMAL(16, 2), allowNull: false };
const phone = { type: DataTypes.STRING(20), allowNull: true };

// [modelo, columna, nueva definición, patrón que indica que ya está migrada]
const columnsToChange = [
  // Costos y montos: FLOAT pierde precisión y algunos eran INT (redondeaban los decimales)
  [Lot, 'price', { type: DataTypes.DECIMAL(10, 2), allowNull: false }, /DECIMAL/i],
  [Sale, 'totalSale', money(), /DECIMAL/i],
  [Purchase, 'totalPurchase', money(), /DECIMAL/i],
  [SaleMovement, 'subTotal', money(), /DECIMAL/i],
  [PurchaseMovement, 'subTotal', money(), /DECIMAL/i],
  [Payment, 'dolarValue', money(), /DECIMAL/i],
  [Payment, 'bsValue', bolivares, /DECIMAL/i],
  [ProviderPayment, 'dolarValue', money(), /DECIMAL/i],
  [ProviderPayment, 'bsValue', bolivares, /DECIMAL/i],
  // Teléfonos como INT: perdían el 0 inicial y los de 11 dígitos se desbordaban
  [Client, 'phone', phone, /CHAR/i],
  [Provider, 'phone', phone, /CHAR/i],
];

async function migrate() {
  const qi = sequelize.getQueryInterface();

  const tablesToSync = [
    ExpenseGroup,
    ExpenseGroupItem,
    PurchaseExpense,
    CashSession,
    OperatingExpense,
    CashMovement,
    fiscalModels.FiscalSettings,
    fiscalModels.InvoiceSeries,
    fiscalModels.FiscalDocument,
    fiscalModels.FiscalDocumentLine,
    fiscalModels.DeliveryGuide,
    fiscalModels.DeliveryGuideLine,
    fiscalModels.FiscalContingencyBatch,
    fiscalModels.FiscalContingency,
    fiscalModels.FiscalWithholdingRule,
    fiscalModels.FiscalWithholding,
    fiscalModels.FiscalWithholdingSequence,
    fiscalModels.FiscalArtifact,
  ];
  for (const model of tablesToSync) {
    await model.sync();
  }

  for (const [model, column, definition] of columnsToAdd) {
    const table = model.getTableName();
    const description = await qi.describeTable(table);
    if (description[column]) {
      console.log(`= ${table}.${column} ya existe`);
      continue;
    }
    await qi.addColumn(table, column, definition);
    console.log(`+ ${table}.${column} agregada`);
  }
  await Purchase.update(
    { taxableBase: sequelize.literal('totalPurchase') },
    { where: { taxableBase: 0 } }
  );
  await Purchase.update(
    { totalRealCost: sequelize.literal('totalPurchase + expensesTotal') },
    { where: { totalRealCost: 0 } }
  );
  await Lot.update(
    { basePrice: sequelize.literal('price') },
    { where: { basePrice: null } }
  );
  await PurchaseMovement.update(
    {
      unitPrice: sequelize.literal('ROUND(subTotal / NULLIF(quantity, 0), 2)'),
      realUnitPrice: sequelize.literal('ROUND(subTotal / NULLIF(quantity, 0), 2)')
    },
    { where: { unitPrice: null } }
  );

  for (const [model, column, definition, targetPattern] of columnsToChange) {
    const table = model.getTableName();
    const description = await qi.describeTable(table);
    const current = description[column]?.type;
    if (!current) throw new Error(`No existe la columna ${table}.${column}`);
    if (targetPattern.test(current)) {
      console.log(`= ${table}.${column} ya es ${current}`);
      continue;
    }
    await qi.changeColumn(table, column, definition);
    console.log(`~ ${table}.${column} cambiada de ${current} a ${definition.type.toSql ? definition.type.toSql() : definition.type}`);
  }
}

migrate()
  .then(() => console.log('Migración completada'))
  .catch((error) => {
    console.error('Error en la migración:', error.message);
    process.exitCode = 1;
  })
  .finally(() => sequelize.close());
