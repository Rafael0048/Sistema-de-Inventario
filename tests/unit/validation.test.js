const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateItems, itemsTotal, pickPaymentFields, toPositiveInt, validateDate,
} = require('../../utils/validation.js');
const { paginate } = require('../../utils/pagination.js');

const expect400 = (fn, pattern) => assert.throws(fn, (error) => error.status === 400 && pattern.test(error.message));

test('validateItems normaliza y rechaza cantidades y precios inválidos', () => {
  assert.deepEqual(validateItems([{ productId: '3', quantity: '2', price: '4.5' }]), [{ productId: 3, quantity: 2, price: 4.5 }]);
  expect400(() => validateItems([]), /al menos un producto/);
  expect400(() => validateItems([{ productId: 1, quantity: 0, price: 1 }]), /quantity/);
  expect400(() => validateItems([{ productId: 1, quantity: 1.5, price: 1 }]), /quantity/);
  expect400(() => validateItems([{ productId: 1, quantity: 1, price: -1 }]), /price/);
});

test('itemsTotal suma con redondeo a céntimos', () => {
  assert.equal(itemsTotal([{ quantity: 3, price: 0.1 }, { quantity: 1, price: 0.2 }]), 0.5);
});

test('pickPaymentFields descarta campos extra y deduce la tasa', () => {
  const payment = pickPaymentFields({
    method: 'Efectivo', dolarValue: 10, bsValue: 365, status: 'Confirmado', date: '2026-11-22',
    saleId: 99, paymentId: 5, deleted: 0,
  });
  assert.deepEqual(payment, { method: 'Efectivo', dolarValue: 10, bsValue: 365, status: 'Confirmado', date: '2026-11-22', currency: null, exchangeRate: 36.5 });
  expect400(() => pickPaymentFields({ method: 'Efectivo', dolarValue: 1, status: 'Parcial', date: '2026-11-22' }), /status/);
  expect400(() => pickPaymentFields({ dolarValue: 1, status: 'Confirmado', date: '2026-11-22' }), /method/);
});

test('pickPaymentFields parcial solo incluye lo enviado', () => {
  assert.deepEqual(pickPaymentFields({ status: 'Pendiente' }, { partial: true }), { status: 'Pendiente' });
});

test('pickPaymentFields convierte pagos EUR a USD equivalente con la tasa aportada', () => {
  const payment = pickPaymentFields({
    method: 'Efectivo EUR',
    currencyAmount: 100,
    currencyToUsdRate: 1.08,
    exchangeRate: 36.5,
    status: 'Confirmado',
    date: '2026-11-22',
  });
  assert.equal(payment.currency, 'EUR');
  assert.equal(payment.currencyAmount, 100);
  assert.equal(payment.dolarValue, 108);
  assert.equal(payment.bsValue, 3942);
});

test('pickPaymentFields calcula pagos en VES y rechaza pagos sin tasa válida', () => {
  const payment = pickPaymentFields({
    method: 'Efectivo Bs',
    currencyAmount: 365,
    currencyToUsdRate: 1 / 36.5,
    exchangeRate: 36.5,
    status: 'Confirmado',
    date: '2026-11-22',
  });
  assert.equal(payment.currency, 'VES');
  assert.equal(payment.dolarValue, 10);
  assert.equal(payment.bsValue, 365);

  expect400(() => pickPaymentFields({
    method: 'Efectivo Bs',
    currencyAmount: 365,
    dolarValue: 10,
    status: 'Confirmado',
    date: '2026-11-22',
  }), /tasa VES\/USD/);
});

test('toPositiveInt y validateDate', () => {
  assert.equal(toPositiveInt('7', 'id'), 7);
  expect400(() => toPositiveInt('abc', 'id'), /id/);
  assert.equal(validateDate(undefined, 'fecha', { required: false }), undefined);
  expect400(() => validateDate('no-es-fecha', 'fecha'), /fecha/);
});

test('paginate: por defecto 10, -1 = todos, tope de 500', () => {
  assert.deepEqual(paginate({}), { limit: 10, offset: 0 });
  assert.deepEqual(paginate({ page: '3', itemsPerPage: '20' }), { limit: 20, offset: 40 });
  assert.deepEqual(paginate({ itemsPerPage: '-1' }), {});
  assert.deepEqual(paginate({ itemsPerPage: '100000' }), { limit: 500, offset: 0 });
  assert.deepEqual(paginate({ page: '-4' }), { limit: 10, offset: 0 });
});
