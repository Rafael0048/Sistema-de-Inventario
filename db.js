const { Sequelize } = require('sequelize');
const pg = require('pg');
require('dotenv').config();

// DECIMAL/NUMERIC llega como número (por defecto pg lo devuelve como texto)
pg.types.setTypeParser(1700, (value) => (value === null ? null : parseFloat(value)));
// DATE llega como texto 'YYYY-MM-DD' sin hora ni zona horaria
pg.types.setTypeParser(1082, (value) => value);

const dbUrl = process.env.DATABASE_URL || '';
const isLocalUrl = /localhost|127\.0\.0\.1/.test(dbUrl);
const sslDisabledInUrl = /sslmode=disable/i.test(dbUrl);
const useSsl = process.env.DB_SSL === 'true'
  || (process.env.DB_SSL !== 'false' && Boolean(dbUrl) && !isLocalUrl && !sslDisabledInUrl);

const commonOptions = {
  dialect: 'postgres',
  logging: false,
  dialectOptions: useSsl
    ? { ssl: { require: true, rejectUnauthorized: false } }
    : {},
};

const sequelize = dbUrl
  ? new Sequelize(dbUrl, commonOptions)
  : new Sequelize(process.env.Db_NAME, process.env.Db_USER, process.env.Db_PASSWORD, {
      ...commonOptions,
      host: process.env.Db_HOST || 'localhost',
      port: Number(process.env.Db_PORT || 5432),
    });

module.exports = sequelize;
