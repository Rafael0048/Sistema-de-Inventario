const { currencyForMethod } = require('./paymentMethods.js');

const OPERATING_EXPENSE_CATEGORIES = [
  'Alquiler',
  'Nómina',
  'Servicios',
  'Transporte / Combustible',
  'Mantenimiento',
  'Impuestos',
  'Otros',
];

const roundMoney = (value) => Math.round(Number(value || 0) * 100) / 100;

function ensureMethodBucket(map, method, currency) {
  const key = method || 'Efectivo';
  if (!map.has(key)) {
    map.set(key, {
      method: key,
      currency: currency || currencyForMethod(key) || 'USD',
      inflowsUsd: 0,
      inflowsVes: 0,
      outflowsUsd: 0,
      outflowsVes: 0,
      netUsd: 0,
      netVes: 0,
    });
  }
  return map.get(key);
}

// Consolida apertura, pagos de ventas, pagos a proveedores, gastos operativos y movimientos manuales
// de una sesión de caja, separando los saldos esperados en USD y en Bs. (VES).
function computeCashSessionSummary({
  session,
  salePayments = [],
  providerPayments = [],
  operatingExpenses = [],
  cashMovements = [],
}) {
  const openingUsd = roundMoney(session?.openingUsd);
  const openingVes = roundMoney(session?.openingVes);

  const methodMap = new Map();
  let salesTotalUsd = 0;
  let providerPaymentsTotalUsd = 0;
  let operatingExpensesTotalUsd = 0;
  let manualInflowsUsd = 0;
  let manualOutflowsUsd = 0;

  let nonVesInflowsUsd = 0;
  let nonVesOutflowsUsd = 0;
  let vesInflowsVes = 0;
  let vesOutflowsVes = 0;

  const recordInflow = (row) => {
    const usd = roundMoney(row.dolarValue);
    const ves = roundMoney(row.bsValue);
    const currency = row.currency || currencyForMethod(row.method) || 'USD';
    const bucket = ensureMethodBucket(methodMap, row.method, currency);
    bucket.inflowsUsd = roundMoney(bucket.inflowsUsd + usd);
    bucket.inflowsVes = roundMoney(bucket.inflowsVes + ves);
    if (currency === 'VES') {
      vesInflowsVes = roundMoney(vesInflowsVes + ves);
    } else {
      nonVesInflowsUsd = roundMoney(nonVesInflowsUsd + usd);
    }
    return usd;
  };

  const recordOutflow = (row) => {
    const usd = roundMoney(row.dolarValue);
    const ves = roundMoney(row.bsValue);
    const currency = row.currency || currencyForMethod(row.method) || 'USD';
    const bucket = ensureMethodBucket(methodMap, row.method, currency);
    bucket.outflowsUsd = roundMoney(bucket.outflowsUsd + usd);
    bucket.outflowsVes = roundMoney(bucket.outflowsVes + ves);
    if (currency === 'VES') {
      vesOutflowsVes = roundMoney(vesOutflowsVes + ves);
    } else {
      nonVesOutflowsUsd = roundMoney(nonVesOutflowsUsd + usd);
    }
    return usd;
  };

  for (const payment of salePayments) {
    salesTotalUsd = roundMoney(salesTotalUsd + recordInflow(payment));
  }

  for (const payment of providerPayments) {
    providerPaymentsTotalUsd = roundMoney(providerPaymentsTotalUsd + recordOutflow(payment));
  }

  for (const expense of operatingExpenses) {
    operatingExpensesTotalUsd = roundMoney(operatingExpensesTotalUsd + recordOutflow(expense));
  }

  for (const movement of cashMovements) {
    if (movement.type === 'INGRESO') {
      manualInflowsUsd = roundMoney(manualInflowsUsd + recordInflow(movement));
    } else {
      manualOutflowsUsd = roundMoney(manualOutflowsUsd + recordOutflow(movement));
    }
  }

  const byMethod = [...methodMap.values()].map((bucket) => ({
    ...bucket,
    netUsd: roundMoney(bucket.inflowsUsd - bucket.outflowsUsd),
    netVes: roundMoney(bucket.inflowsVes - bucket.outflowsVes),
  }));

  const totalInflowsUsd = roundMoney(salesTotalUsd + manualInflowsUsd);
  const totalOutflowsUsd = roundMoney(providerPaymentsTotalUsd + operatingExpensesTotalUsd + manualOutflowsUsd);

  return {
    openingUsd,
    openingVes,
    expectedUsd: roundMoney(openingUsd + nonVesInflowsUsd - nonVesOutflowsUsd),
    expectedVes: roundMoney(openingVes + vesInflowsVes - vesOutflowsVes),
    salesTotalUsd,
    providerPaymentsTotalUsd,
    operatingExpensesTotalUsd,
    manualInflowsUsd,
    manualOutflowsUsd,
    totalInflowsUsd,
    totalOutflowsUsd,
    netFlowUsd: roundMoney(totalInflowsUsd - totalOutflowsUsd),
    byMethod,
  };
}

module.exports = {
  OPERATING_EXPENSE_CATEGORIES,
  computeCashSessionSummary,
};
