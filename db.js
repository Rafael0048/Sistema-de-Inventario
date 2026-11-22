const { Sequelize } = require('sequelize');
require('dotenv').config();
const sequelize = new Sequelize(process.env.Db_NAME, process.env.Db_USER, process.env.Db_PASSWORD, {
  host: process.env.Db_HOST,
  dialect: 'mysql',
  logging: false,
  // DECIMAL llega como número (por defecto mysql2 lo devuelve como texto)
  dialectOptions: { decimalNumbers: true },
});

module.exports = sequelize;