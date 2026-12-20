const test = require('node:test');
const assert = require('node:assert/strict');
const { computeCashSessionSummary } = require('../../utils/cashSummary.js');

test('computeCashSessionSummary separa USD y VES y consolida entradas y salidas', () => {
  const summary = computeCashSessionSummary({
    session: { openingUsd: 100, openingVes: 1000 },
    salePayments: [
      { method: 'Efectivo USD', currency: 'USD', dolarValue: 50, bsValue: 0 },
      { method: 'Pago móvil', currency: 'VES', dolarValue: 20, bsValue: 730 },
    ],
    providerPayments: [
      { method: 'Zelle', currency: 'USD', dolarValue: 30, bsValue: 0 },
    ],
    operatingExpenses: [
      { method: 'Efectivo Bs', currency: 'VES', dolarValue: 10, bsValue: 365 },
      { method: 'Efectivo USD', currency: 'USD', dolarValue: 15, bsValue: 0 },
    ],
    cashMovements: [
      { type: 'INGRESO', method: 'Efectivo USD', currency: 'USD', dolarValue: 25, bsValue: 0 },
      { type: 'RETIRO', method: 'Efectivo USD', currency: 'USD', dolarValue: 10, bsValue: 0 },
    ],
  });

  // Esperado USD: 100 (apertura) + 50 (venta) + 25 (ingreso) - 30 (prov) - 15 (gasto) - 10 (retiro) = 120
  assert.equal(summary.expectedUsd, 120);
  // Esperado Bs.: 1000 (apertura) + 730 (pago móvil) - 365 (gasto en Bs) = 1365
  assert.equal(summary.expectedVes, 1365);
  assert.equal(summary.salesTotalUsd, 70);
  assert.equal(summary.providerPaymentsTotalUsd, 30);
  assert.equal(summary.operatingExpensesTotalUsd, 25);
  assert.equal(summary.manualInflowsUsd, 25);
  assert.equal(summary.manualOutflowsUsd, 10);
  assert.equal(summary.totalInflowsUsd, 95);
  assert.equal(summary.totalOutflowsUsd, 65);
  assert.equal(summary.netFlowUsd, 30);
  assert.equal(summary.byMethod.length, 4);

  const pagoMovil = summary.byMethod.find(m => m.method === 'Pago móvil');
  assert.equal(pagoMovil.inflowsVes, 730);
  assert.equal(pagoMovil.netVes, 730);
});
