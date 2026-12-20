// Cálculo del precio de venta recomendado de un producto a partir de sus lotes.
//
//   costo promedio = Σ(cantidad actual × costo) / Σ cantidad actual   (solo lotes con stock)
//   último costo   = costo del lote más reciente (por fecha y luego por ID)
//   costo base     = el mayor de los dos: cubre lo que costó el stock actual
//                    y lo que costará reponerlo si el proveedor subió el precio
//   recomendado    = costo base × (1 + margen / 100), redondeado hacia arriba al céntimo
//   efectivo       = precio de venta manual si existe; si no, el recomendado

const DEFAULT_MARGIN_PERCENT = 30;

const roundMoney = (value) => Math.round(Number(value) * 100) / 100;
// Redondeo hacia arriba al céntimo, evitando errores de coma flotante (p. ej. 1.1 × 100)
const ceilMoney = (value) => Math.ceil(Math.round(Number(value) * 10000) / 100) / 100;

function computePricing(product, lots = []) {
  const withStock = lots.filter(lot => Number(lot.actualQuantity) > 0);
  const stock = withStock.reduce((total, lot) => total + Number(lot.actualQuantity), 0);
  const stockCost = withStock.reduce((total, lot) => total + Number(lot.actualQuantity) * Number(lot.price), 0);
  const averageCost = stock > 0 ? roundMoney(stockCost / stock) : null;

  const latestLot = [...lots].sort((a, b) =>
    String(b.date || '').localeCompare(String(a.date || '')) || Number(b.lotId) - Number(a.lotId)
  )[0];
  const lastCost = latestLot ? roundMoney(latestLot.price) : null;
  const lastBaseCost = latestLot
    ? roundMoney(latestLot.basePrice !== null && latestLot.basePrice !== undefined ? latestLot.basePrice : latestLot.price)
    : null;

  const costs = [averageCost, lastCost].filter(cost => cost !== null);
  const baseCost = costs.length ? Math.max(...costs) : null;

  const marginPercent = product.marginPercent !== null && product.marginPercent !== undefined
    ? Number(product.marginPercent)
    : DEFAULT_MARGIN_PERCENT;
  const recommendedPrice = baseCost !== null ? ceilMoney(baseCost * (1 + marginPercent / 100)) : null;

  const salePrice = product.salePrice !== null && product.salePrice !== undefined && product.salePrice !== ''
    ? roundMoney(product.salePrice)
    : null;
  const effectivePrice = salePrice ?? recommendedPrice;

  return {
    stock,
    // Valor del stock actual a costo (Σ cantidad × costo de cada lote)
    stockValue: roundMoney(stockCost),
    averageCost,
    lastCost,
    lastBaseCost,
    baseCost,
    marginPercent,
    recommendedPrice,
    salePrice,
    effectivePrice,
    priceSource: salePrice !== null ? 'manual' : (recommendedPrice !== null ? 'recomendado' : null),
    // El precio efectivo no cubre el costo: se vendería con pérdida
    belowCost: effectivePrice !== null && baseCost !== null && effectivePrice < baseCost,
    lowStock: stock <= Number(product.minStock ?? 0)
  };
}

module.exports = { computePricing, DEFAULT_MARGIN_PERCENT, ceilMoney };
