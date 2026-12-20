const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateExpenseItems,
  validatePurchaseItems,
  expensesTotal,
  allocatePurchaseExpenses
} = require('../../utils/purchaseExpenses.js');
const { computePricing } = require('../../utils/pricing.js');

const expect400 = (fn, pattern) => assert.throws(fn, (error) => error.status === 400 && pattern.test(error.message));

test('validateExpenseItems valida y normaliza renglones de gastos', () => {
  const items = validateExpenseItems([
    { description: '  Peaje San Antonio  ', amount: '100' },
    { description: 'Descarga del camión', amount: 60.5 }
  ]);
  assert.deepEqual(items, [
    { description: 'Peaje San Antonio', amount: 100 },
    { description: 'Descarga del camión', amount: 60.5 }
  ]);
  assert.equal(expensesTotal(items), 160.5);

  expect400(() => validateExpenseItems([]), /al menos un gasto/);
  expect400(() => validateExpenseItems([{ description: '', amount: 10 }]), /description/);
  expect400(() => validateExpenseItems([{ description: 'Flete', amount: -5 }]), /amount/);
  assert.deepEqual(validateExpenseItems([], { required: false }), []);
});

test('allocatePurchaseExpenses divide gastos entre unidades compradas y da el precio real', () => {
  // Ejemplo: Grupo gastos Valencia: Peaje San Antonio $100 + Descarga $60 = $160
  // 100 unidades a $10 -> $1.60/ud de gastos -> costo real $11.60/ud
  const result = allocatePurchaseExpenses(
    [{ productId: 1, quantity: 100, price: 10, applyExpenses: true }],
    [
      { description: 'Peaje San Antonio', amount: 100 },
      { description: 'Descarga del camión', amount: 60 }
    ]
  );

  assert.equal(result.totalPurchase, 1000);
  assert.equal(result.expensesTotal, 160);
  assert.equal(result.totalRealCost, 1160);
  assert.equal(result.eligibleUnits, 100);
  assert.equal(result.unitExpense, 1.6);
  assert.equal(result.items[0].unitPrice, 10);
  assert.equal(result.items[0].expensePerUnit, 1.6);
  assert.equal(result.items[0].realUnitPrice, 11.6);
  assert.equal(result.items[0].subTotal, 1000);
  assert.equal(result.items[0].realSubTotal, 1160);

  // Al pasar ese lote a computePricing, el precio recomendado usa el costo real ($11.60)
  const pricing = computePricing({ marginPercent: 30 }, [
    { lotId: 1, price: result.items[0].realUnitPrice, basePrice: result.items[0].unitPrice, actualQuantity: 100, date: '2026-12-04' }
  ]);
  assert.equal(pricing.lastBaseCost, 10);
  assert.equal(pricing.lastCost, 11.6);
  assert.equal(pricing.baseCost, 11.6);
  assert.equal(pricing.recommendedPrice, 15.08); // 11.60 * 1.30 = 15.08
});

test('allocatePurchaseExpenses permite aplicar gastos solo a productos seleccionados', () => {
  const result = allocatePurchaseExpenses(
    [
      { productId: 1, quantity: 40, price: 10, applyExpenses: true },
      { productId: 2, quantity: 60, price: 20, applyExpenses: true },
      { productId: 3, quantity: 50, price: 5, applyExpenses: false }
    ],
    [{ description: 'Flete Valencia', amount: 200 }]
  );

  // Solo 40 + 60 = 100 unidades reciben gastos -> $2.00/ud
  assert.equal(result.eligibleUnits, 100);
  assert.equal(result.unitExpense, 2);
  assert.equal(result.totalPurchase, 1850); // 400 + 1200 + 250
  assert.equal(result.expensesTotal, 200);
  assert.equal(result.totalRealCost, 2050);

  assert.equal(result.items[0].realUnitPrice, 12);
  assert.equal(result.items[1].realUnitPrice, 22);
  assert.equal(result.items[2].expensePerUnit, 0);
  assert.equal(result.items[2].realUnitPrice, 5);
});

test('allocatePurchaseExpenses rechaza gastos > 0 si ningún producto está marcado', () => {
  expect400(
    () => allocatePurchaseExpenses(
      [{ productId: 1, quantity: 10, price: 5, applyExpenses: false }],
      [{ description: 'Peaje', amount: 50 }]
    ),
    /al menos un producto/
  );
});

test('validatePurchaseItems conserva applyExpenses con default true', () => {
  const items = validatePurchaseItems([
    { productId: '1', quantity: '5', price: '10' },
    { productId: '2', quantity: '3', price: '4', applyExpenses: false }
  ]);
  assert.deepEqual(items, [
    { productId: 1, quantity: 5, price: 10, applyExpenses: true },
    { productId: 2, quantity: 3, price: 4, applyExpenses: false }
  ]);
});
