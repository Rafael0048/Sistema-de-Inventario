// Migración idempotente del esquema: se puede ejecutar varias veces, solo aplica lo que falta.
// Uso: npm run migrate
require('../models/associations.js');
const { DataTypes } = require('sequelize');
const sequelize = require('../db.js');

const { Product, Lot, Payment, ProviderPayment } = sequelize.models;

const columnsToAdd = [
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

const { Client, Provider, Sale, Purchase, SaleMovement, PurchaseMovement } = sequelize.models;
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
