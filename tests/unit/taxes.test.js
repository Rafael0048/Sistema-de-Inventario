const test = require('node:test');
const assert = require('node:assert/strict');
const { computeTaxBreakdown, computeIgtf, toVes } = require('../../utils/taxes.js');
const { salesModel } = require('../../models/salesModel.js');
require('../../models/associations.js');
const { Sale } = require('../../models/salesModel.js');
const {
  formatFiscalDate,
  formatFiscalTime,
  formatDocumentNumber,
  validateIdentification,
} = require('../../utils/fiscalFormat.js');

test('las ventas cargan sus documentos fiscales asociados', () => {
  assert.ok(Sale.associations.fiscalDocuments);
  assert.equal(Sale.associations.fiscalDocuments.target.name, 'FiscalDocument');
});

test('el recibo solo selecciona campos existentes del producto', async () => {
  const originalFindByPk = Sale.findByPk;
  let queryOptions;
  Sale.findByPk = async (_saleId, options) => {
    queryOptions = options;
    return {
      payments: [],
      productosAsociados: [],
      client: null,
      totalSale: 0,
      subtotal: 0,
      taxAmount: 0,
      adjustment: 0,
      status: 'Pendiente',
      deleted: false,
    };
  };

  try {
    await salesModel.getReceipt(1);
    assert.deepEqual(queryOptions.include[0].include[0].attributes, ['name']);
  } finally {
    Sale.findByPk = originalFindByPk;
  }
});

test('desglosa IVA por alícuota y separa los montos exentos', () => {
  const result = computeTaxBreakdown([
    { amount: 100, taxType: 'G', taxRate: 16 },
    { amount: 50, taxType: 'R', taxRate: 8 },
    { amount: 20, taxType: 'E', taxRate: 0 },
  ]);
  assert.equal(result.exempt, 20);
  assert.equal(result.general.tax, 16);
  assert.equal(result.reduced.tax, 4);
  assert.equal(result.total, 190);
});

test('limita IGTF a lo efectivamente pagado en divisas y convierte a VES', () => {
  assert.deepEqual(computeIgtf(100, 150, 3), { base: 100, rate: 3, amount: 3 });
  assert.deepEqual(computeIgtf(100, 40, 3), { base: 40, rate: 3, amount: 1.2 });
  const ves = toVes(
    computeTaxBreakdown([{ amount: 100, taxType: 'G', taxRate: 16 }]),
    { base: 40, rate: 3, amount: 1.2 },
    36.5,
  );
  assert.equal(ves.igtfBase, 1460);
  assert.equal(ves.igtfAmount, 43.8);
});

test('IGTF solo se calcula para pagos confirmados en moneda extranjera y agente activo', () => {
  const settings = { enabled: true, igtfAgent: true, igtfRate: 3 };
  assert.deepEqual(salesModel.igtfFor({
    currency: 'USD', status: 'Confirmado', dolarValue: 80, bsValue: 2920, exchangeRate: 36.5,
  }, settings, 50), { amount: 1.5, amountVes: 54.75, amountCurrency: 1.5 });
  assert.deepEqual(salesModel.igtfFor({
    currency: 'USD', status: 'Pendiente', dolarValue: 80,
  }, settings, 100), { amount: 0, amountVes: 0, amountCurrency: 0 });
  assert.deepEqual(salesModel.igtfFor({
    currency: 'VES', status: 'Confirmado', dolarValue: 80,
  }, settings, 100), { amount: 0, amountVes: 0, amountCurrency: 0 });
  assert.deepEqual(salesModel.igtfFor({
    currency: 'EUR', currencyToUsdRate: 1.08, status: 'Confirmado', dolarValue: 108, currencyAmount: 100,
  }, settings, 54), { amount: 1.62, amountVes: 0, amountCurrency: 1.5 });
});

test('usa formatos fiscales exactos y permite CI/pasaporte del receptor', () => {
  const date = new Date('2026-11-22T18:35:10.000Z');
  assert.match(formatFiscalDate(date, 'UTC'), /^\d{8}$/);
  assert.equal(formatFiscalTime(date, 'UTC'), '06.35.10 p.m.');
  assert.equal(formatDocumentNumber('A', 123), 'Serie A-0000123');
  assert.deepEqual(validateIdentification('CI', 'V-12345678'), {
    identificationType: 'CI',
    identification: 'V-12345678',
  });
  assert.equal(validateIdentification('PASAPORTE', 'AB123456').identification, 'AB123456');
});
