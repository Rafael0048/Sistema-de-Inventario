const createError = require('http-errors');
const {
  toPositiveInt,
  toNonNegativeNumber,
  requireString,
  roundMoney
} = require('./validation.js');

// Valida y normaliza una lista de renglones de gastos ({ description, amount }).
function validateExpenseItems(items, { required = true } = {}) {
  if (items === undefined || items === null) {
    if (required) throw createError(400, 'Debe incluir al menos un gasto');
    return [];
  }
  if (!Array.isArray(items)) {
    throw createError(400, 'Los gastos deben enviarse como una lista');
  }
  if (required && items.length === 0) {
    throw createError(400, 'Debe incluir al menos un gasto');
  }
  return items.map((item, index) => ({
    description: requireString(item?.description, `gastos[${index}].description`),
    amount: roundMoney(toNonNegativeNumber(item?.amount, `gastos[${index}].amount`))
  }));
}

// Normaliza los productos de una compra conservando si se les aplican los gastos varios.
function validatePurchaseItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw createError(400, 'Debe incluir al menos un producto');
  }
  return items.map((item, index) => ({
    productId: toPositiveInt(item?.productId, `items[${index}].productId`),
    quantity: toPositiveInt(item?.quantity, `items[${index}].quantity`),
    price: toNonNegativeNumber(item?.price, `items[${index}].price`),
    applyExpenses: item?.applyExpenses === undefined ? true : Boolean(item.applyExpenses)
  }));
}

const expensesTotal = (expenses = []) => roundMoney(
  expenses.reduce((total, expense) => total + Number(expense?.amount || 0), 0)
);

// Prorratea el total de gastos varios entre las unidades de los productos marcados
// y calcula el precio real de compra unitario de cada producto.
//
//   gasto por unidad      = total gastos ÷ Σ unidades aplicables (redondeado a 2 decimales)
//   precio real unitario  = costo proveedor unitario + gasto por unidad (si aplica)
//   totalPurchase         = Σ (cantidad × costo proveedor)  [deuda con el proveedor]
//   totalRealCost         = totalPurchase + total gastos    [costo real total de la compra]
function allocatePurchaseExpenses(items = [], expenses = []) {
  const totalPurchase = roundMoney(
    items.reduce((sum, item) => sum + Number(item.quantity) * Number(item.price), 0)
  );
  const totalExpenses = expensesTotal(expenses);
  const eligibleUnits = items.reduce(
    (sum, item) => sum + (item.applyExpenses !== false ? Number(item.quantity) : 0),
    0
  );

  if (totalExpenses > 0 && eligibleUnits <= 0) {
    throw createError(400, 'Debe seleccionar al menos un producto para aplicar los gastos varios');
  }

  const unitExpense = totalExpenses > 0 && eligibleUnits > 0
    ? roundMoney(totalExpenses / eligibleUnits)
    : 0;

  const allocatedItems = items.map(item => {
    const unitPrice = roundMoney(item.price);
    const applyExpenses = item.applyExpenses !== false;
    const itemExpensePerUnit = totalExpenses > 0 && applyExpenses ? unitExpense : 0;
    const realUnitPrice = roundMoney(unitPrice + itemExpensePerUnit);
    return {
      ...item,
      unitPrice,
      applyExpenses,
      expensePerUnit: itemExpensePerUnit,
      realUnitPrice,
      subTotal: roundMoney(Number(item.quantity) * unitPrice),
      realSubTotal: roundMoney(Number(item.quantity) * realUnitPrice)
    };
  });

  return {
    totalPurchase,
    expensesTotal: totalExpenses,
    totalRealCost: roundMoney(totalPurchase + totalExpenses),
    eligibleUnits,
    unitExpense,
    items: allocatedItems
  };
}

module.exports = {
  validateExpenseItems,
  validatePurchaseItems,
  expensesTotal,
  allocatePurchaseExpenses
};
