const test = require('node:test');
const assert = require('node:assert/strict');
const { computePricing, ceilMoney } = require('../../utils/pricing.js');

const lot = (lotId, price, actualQuantity, date) => ({ lotId, price, actualQuantity, date });

test('costo base = el mayor entre costo promedio del stock y último costo', () => {
  // Stock: 10 a $20 y 20 a $10 → promedio $13.33; el último lote costó $10
  const pricing = computePricing({ marginPercent: 30 }, [
    lot(1, 20, 10, '2026-01-01'),
    lot(2, 10, 20, '2026-02-01'),
  ]);
  assert.equal(pricing.averageCost, 13.33);
  assert.equal(pricing.lastCost, 10);
  assert.equal(pricing.baseCost, 13.33);
  assert.equal(pricing.recommendedPrice, 17.33); // 13.33 × 1.30 = 17.329 → hacia arriba
  assert.equal(pricing.stock, 30);
  assert.equal(pricing.stockValue, 400);
});

test('si el proveedor subió el precio, manda el último costo', () => {
  const pricing = computePricing({ marginPercent: 50 }, [
    lot(1, 10, 5, '2026-01-01'),
    lot(2, 14, 0, '2026-03-01'), // agotado, pero es la compra más reciente
  ]);
  assert.equal(pricing.averageCost, 10);
  assert.equal(pricing.lastCost, 14);
  assert.equal(pricing.baseCost, 14);
  assert.equal(pricing.recommendedPrice, 21);
});

test('el último lote se decide por fecha y, si empatan, por ID', () => {
  const pricing = computePricing({}, [lot(7, 9, 1, '2026-05-01'), lot(8, 11, 1, '2026-05-01'), lot(3, 50, 1, '2026-04-01')]);
  assert.equal(pricing.lastCost, 11);
});

test('el precio manual tiene prioridad y se detecta la venta bajo costo', () => {
  const pricing = computePricing({ marginPercent: 30, salePrice: 8 }, [lot(1, 10, 3, '2026-01-01')]);
  assert.equal(pricing.recommendedPrice, 13);
  assert.equal(pricing.effectivePrice, 8);
  assert.equal(pricing.priceSource, 'manual');
  assert.equal(pricing.belowCost, true);
});

test('sin margen definido se usa 30% y sin lotes no hay precio recomendado', () => {
  assert.equal(computePricing({ marginPercent: null }, [lot(1, 10, 1, '2026-01-01')]).recommendedPrice, 13);
  const empty = computePricing({ marginPercent: 30 }, []);
  assert.equal(empty.recommendedPrice, null);
  assert.equal(empty.effectivePrice, null);
  assert.equal(empty.priceSource, null);
});

test('stock bajo: en o por debajo del mínimo del producto', () => {
  assert.equal(computePricing({ minStock: 5 }, [lot(1, 1, 5, '2026-01-01')]).lowStock, true);
  assert.equal(computePricing({ minStock: 5 }, [lot(1, 1, 6, '2026-01-01')]).lowStock, false);
});

test('ceilMoney redondea hacia arriba sin errores de coma flotante', () => {
  assert.equal(ceilMoney(1.1 * 100 / 100), 1.1); // 1.1 no debe convertirse en 1.11
  assert.equal(ceilMoney(17.329), 17.33);
  assert.equal(ceilMoney(13), 13);
});
