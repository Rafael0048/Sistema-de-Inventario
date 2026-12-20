// Cálculo de IVA e IGTF.
//
// Tipos de IVA por producto / línea:
//   G = alícuota general (16 %)   R = reducida (8 %)
//   A = general + adicional por bienes suntuarios (31 %)   E = exento o exonerado
// Los montos de las líneas son bases imponibles (precios SIN IVA).

const TAX_TYPES = {
  G: { key: 'general', label: 'Alícuota general' },
  R: { key: 'reduced', label: 'Alícuota reducida' },
  A: { key: 'luxury', label: 'Alícuota general + adicional' },
  E: { key: 'exempt', label: 'Exento / exonerado' },
};

const DEFAULT_RATES = { generalRate: 16, reducedRate: 8, luxuryRate: 31, igtfRate: 3 };

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

function rateFor(taxType, settings = DEFAULT_RATES) {
  switch (taxType) {
    case 'G': return Number(settings.generalRate ?? DEFAULT_RATES.generalRate);
    case 'R': return Number(settings.reducedRate ?? DEFAULT_RATES.reducedRate);
    case 'A': return Number(settings.luxuryRate ?? DEFAULT_RATES.luxuryRate);
    default: return 0;
  }
}

const emptyBucket = () => ({ base: 0, rate: null, tax: 0 });

// lines: [{ amount, taxType, taxRate }] → desglose por alícuota.
// El IVA se calcula por alícuota sobre la suma de bases (no línea por línea) para evitar
// diferencias de redondeo.
function computeTaxBreakdown(lines) {
  const result = {
    exempt: 0,
    general: emptyBucket(),
    reduced: emptyBucket(),
    luxury: emptyBucket(),
  };

  for (const line of lines) {
    const amount = Number(line.amount) || 0;
    const rate = Number(line.taxRate) || 0;
    const type = TAX_TYPES[line.taxType] ? line.taxType : 'E';
    if (type === 'E' || rate === 0) {
      result.exempt += amount;
      continue;
    }
    const bucket = result[TAX_TYPES[type].key];
    if (bucket.rate !== null && bucket.rate !== rate) {
      throw new Error(`Hay dos tasas distintas (${bucket.rate}% y ${rate}%) para la ${TAX_TYPES[type].label.toLowerCase()}`);
    }
    bucket.rate = rate;
    bucket.base += amount;
  }

  result.exempt = round2(result.exempt);
  for (const key of ['general', 'reduced', 'luxury']) {
    const bucket = result[key];
    bucket.base = round2(bucket.base);
    bucket.tax = bucket.rate ? round2(bucket.base * bucket.rate / 100) : 0;
  }

  result.subtotal = round2(result.exempt + result.general.base + result.reduced.base + result.luxury.base);
  result.taxTotal = round2(result.general.tax + result.reduced.tax + result.luxury.tax);
  result.total = round2(result.subtotal + result.taxTotal);
  return result;
}

// IGTF: solo sobre la porción del total pagada en divisas o criptoactivos (no sobre lo pagado en Bs).
function computeIgtf(operationTotal, foreignPaid, igtfRate) {
  const base = round2(Math.min(Math.max(Number(foreignPaid) || 0, 0), Number(operationTotal) || 0));
  const rate = Number(igtfRate) || 0;
  const amount = round2(base * rate / 100);
  return { base, rate, amount };
}

// Expresa en VES un desglose en divisa. Las bases se convierten y el IVA se recalcula sobre la
// base en VES, para que en Bs también se cumpla base × alícuota = impuesto y la suma cuadre.
function toVes(breakdown, igtf, exchangeRate) {
  const rate = Number(exchangeRate);
  const convert = (value) => round2(Number(value) * rate);
  const bucket = (b) => {
    const base = convert(b.base);
    return { base, rate: b.rate, tax: b.rate ? round2(base * b.rate / 100) : 0 };
  };
  const ves = {
    exempt: convert(breakdown.exempt),
    general: bucket(breakdown.general),
    reduced: bucket(breakdown.reduced),
    luxury: bucket(breakdown.luxury),
  };
  ves.subtotal = round2(ves.exempt + ves.general.base + ves.reduced.base + ves.luxury.base);
  ves.taxTotal = round2(ves.general.tax + ves.reduced.tax + ves.luxury.tax);
  ves.total = round2(ves.subtotal + ves.taxTotal);
  ves.igtfBase = convert(igtf.base);
  ves.igtfAmount = round2(ves.igtfBase * igtf.rate / 100);
  ves.grandTotal = round2(ves.total + ves.igtfAmount);
  return ves;
}

module.exports = { TAX_TYPES, DEFAULT_RATES, rateFor, computeTaxBreakdown, computeIgtf, toVes, round2 };
