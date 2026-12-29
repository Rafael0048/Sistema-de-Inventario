const createError = require('http-errors');
const { CURRENCIES, currencyForMethod } = require('./paymentMethods.js');

const PAYMENT_STATUSES = ['Pendiente', 'Confirmado'];
const PAYMENT_ANNULLED = 'Anulado';
const USER_ROLES = ['Administrador', 'Vendedor'];

const isEmpty = (value) => value === undefined || value === null || value === '';

function toPositiveInt(value, field) {
  const number = Number(value);
  if (isEmpty(value) || !Number.isInteger(number) || number <= 0) {
    throw createError(400, `${field} debe ser un número entero mayor que 0`);
  }
  return number;
}

function toNonNegativeInt(value, field) {
  const number = Number(value);
  if (isEmpty(value) || !Number.isInteger(number) || number < 0) {
    throw createError(400, `${field} debe ser un número entero mayor o igual a 0`);
  }
  return number;
}

function toNonNegativeNumber(value, field, { required = true } = {}) {
  if (isEmpty(value)) {
    if (required) throw createError(400, `${field} es obligatorio`);
    return undefined;
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    throw createError(400, `${field} debe ser un número mayor o igual a 0`);
  }
  return number;
}

function requireString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw createError(400, `${field} es obligatorio`);
  }
  return value.trim();
}

function validateDate(value, field, { required = true } = {}) {
  if (isEmpty(value)) {
    if (required) throw createError(400, `${field} es obligatoria`);
    return undefined;
  }
  if (Number.isNaN(Date.parse(value))) {
    throw createError(400, `${field} no es una fecha válida`);
  }
  return value;
}

function oneOf(value, field, options) {
  if (!options.includes(value)) {
    throw createError(400, `${field} debe ser uno de: ${options.join(', ')}`);
  }
  return value;
}

// Normaliza la lista de productos de una venta o compra.
function validateItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw createError(400, 'Debe incluir al menos un producto');
  }
  return items.map((item, index) => ({
    productId: toPositiveInt(item?.productId, `items[${index}].productId`),
    quantity: toPositiveInt(item?.quantity, `items[${index}].quantity`),
    price: toNonNegativeNumber(item?.price, `items[${index}].price`)
  }));
}

const roundMoney = (value) => Math.round(Number(value) * 100) / 100;

const itemsTotal = (items) => roundMoney(
  items.reduce((total, item) => total + item.quantity * item.price, 0)
);

// Campos de pago permitidos; descarta cualquier otro campo enviado en el body.
function pickPaymentFields(data, { partial = false } = {}) {
  const payment = {};
  const required = !partial;
  if (!partial || data.method !== undefined) payment.method = requireString(data.method, 'method');
  const hasCurrencyAmount = data.currencyAmount !== undefined && data.currencyAmount !== null && data.currencyAmount !== '';
  const hasCurrencyRate = data.currencyToUsdRate !== undefined && data.currencyToUsdRate !== null && data.currencyToUsdRate !== '';
  if (!partial || data.dolarValue !== undefined) {
    payment.dolarValue = toNonNegativeNumber(data.dolarValue, 'dolarValue', { required: required && !hasCurrencyAmount });
  }
  if (!partial || data.bsValue !== undefined) {
    payment.bsValue = toNonNegativeNumber(data.bsValue, 'bsValue', { required: false }) ?? 0;
  }
  if (!partial || data.status !== undefined) payment.status = oneOf(data.status, 'status', PAYMENT_STATUSES);
  if (!partial || data.date !== undefined) payment.date = validateDate(data.date, 'date', { required });

  // Moneda en que se recibió el pago (define el IGTF): la enviada o la del método de pago
  if (data.currency !== undefined && data.currency !== null && data.currency !== '') {
    payment.currency = oneOf(data.currency, 'currency', CURRENCIES);
  } else if (payment.method !== undefined) {
    payment.currency = currencyForMethod(payment.method);
  }

  // Tasa Bs/USD del pago: la enviada o, si falta, la que resulta de Bs ÷ USD.
  if (data.exchangeRate !== undefined && data.exchangeRate !== null && data.exchangeRate !== '') {
    const rate = toNonNegativeNumber(data.exchangeRate, 'exchangeRate');
    payment.exchangeRate = rate > 0 ? rate : null;
  } else if (!partial && Number(payment.dolarValue) > 0 && Number(payment.bsValue) > 0) {
    payment.exchangeRate = Math.round((payment.bsValue / payment.dolarValue) * 10000) / 10000;
  }

  if (payment.currency === 'USD') {
    if (hasCurrencyAmount) {
      payment.currencyAmount = toNonNegativeNumber(data.currencyAmount, 'currencyAmount');
      payment.dolarValue = payment.currencyAmount;
    } else if (!partial && payment.dolarValue !== undefined) {
      payment.currencyAmount = payment.dolarValue;
    }
    payment.currencyToUsdRate = 1;
    if (data.bsValue === undefined && Number(payment.exchangeRate) > 0) {
      payment.bsValue = Math.round(payment.dolarValue * payment.exchangeRate * 100) / 100;
    }
  } else if (payment.currency === 'VES') {
    const amount = hasCurrencyAmount
      ? toNonNegativeNumber(data.currencyAmount, 'currencyAmount')
      : (payment.bsValue !== undefined ? payment.bsValue : undefined);
    if (amount !== undefined) payment.currencyAmount = amount;
    const exchangeRate = Number(payment.exchangeRate) || (
      Number(payment.dolarValue) > 0 && Number(payment.bsValue) > 0
        ? Number(payment.bsValue) / Number(payment.dolarValue)
        : 0
    );
    if (!partial && (!Number.isFinite(amount) || amount <= 0)) {
      throw createError(400, 'El monto recibido en VES debe ser mayor que 0');
    }
    if (!partial && exchangeRate <= 0) {
      throw createError(400, 'Se requiere una tasa VES/USD válida para registrar un pago en bolívares');
    }
    if (exchangeRate > 0) {
      payment.currencyToUsdRate = 1 / exchangeRate;
      if (amount !== undefined) {
        payment.dolarValue = Math.round((amount / exchangeRate) * 100) / 100;
        payment.bsValue = amount;
      }
    }
  } else if (payment.currency === 'EUR' || payment.currency === 'CRIPTO') {
    if (hasCurrencyAmount || hasCurrencyRate) {
      if (!hasCurrencyAmount || !hasCurrencyRate) {
        throw createError(400, 'currencyAmount y currencyToUsdRate son obligatorios para pagos en EUR o cripto');
      }
      payment.currencyAmount = toNonNegativeNumber(data.currencyAmount, 'currencyAmount');
      payment.currencyToUsdRate = toNonNegativeNumber(data.currencyToUsdRate, 'currencyToUsdRate');
      if (payment.currencyToUsdRate <= 0) throw createError(400, 'currencyToUsdRate debe ser mayor que 0');
      payment.dolarValue = Math.round(payment.currencyAmount * payment.currencyToUsdRate * 100) / 100;
      if (Number(payment.exchangeRate) > 0) {
        payment.bsValue = Math.round(payment.dolarValue * payment.exchangeRate * 100) / 100;
      }
    } else if (!partial) {
      throw createError(400, 'Indique el monto en moneda extranjera y su equivalente en USD');
    }
  }
  return payment;
}

// Comprueba que todos los productos existan y no estén eliminados.
async function assertActiveProducts(Product, productIds, transaction) {
  const uniqueIds = [...new Set(productIds)];
  const found = await Product.count({
    where: { productId: uniqueIds, deleted: false },
    transaction
  });
  if (found !== uniqueIds.length) {
    throw createError(400, 'Uno o más productos no existen o fueron eliminados');
  }
}

module.exports = {
  PAYMENT_STATUSES,
  PAYMENT_ANNULLED,
  USER_ROLES,
  toPositiveInt,
  toNonNegativeInt,
  toNonNegativeNumber,
  requireString,
  validateDate,
  oneOf,
  validateItems,
  roundMoney,
  itemsTotal,
  pickPaymentFields,
  assertActiveProducts
};
