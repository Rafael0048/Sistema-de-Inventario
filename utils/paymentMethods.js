// Métodos de pago y la moneda en que se reciben. La moneda determina el IGTF:
// se percibe sobre lo pagado en divisas (USD, EUR) o criptoactivos, nunca sobre lo pagado en Bs.
const PAYMENT_METHODS = [
  { name: 'Efectivo Bs', currency: 'VES' },
  { name: 'Pago móvil', currency: 'VES' },
  { name: 'Transferencia Bs', currency: 'VES' },
  { name: 'Punto de venta', currency: 'VES' },
  { name: 'Efectivo USD', currency: 'USD' },
  { name: 'Zelle', currency: 'USD' },
  { name: 'Transferencia USD', currency: 'USD' },
  { name: 'Efectivo EUR', currency: 'EUR' },
  { name: 'Criptoactivo', currency: 'CRIPTO' },
];

// Nombres usados antes del módulo fiscal (sin moneda definida)
const LEGACY_METHODS = { 'Transferencia': 'VES', 'Efectivo': null, 'Crédito': null };

const CURRENCIES = ['VES', 'USD', 'EUR', 'CRIPTO'];
const FOREIGN_CURRENCIES = ['USD', 'EUR', 'CRIPTO'];

function currencyForMethod(method) {
  const known = PAYMENT_METHODS.find(item => item.name === method);
  if (known) return known.currency;
  return LEGACY_METHODS[method] ?? null;
}

const isForeignCurrency = (currency) => FOREIGN_CURRENCIES.includes(currency);

module.exports = { PAYMENT_METHODS, CURRENCIES, FOREIGN_CURRENCIES, currencyForMethod, isForeignCurrency };
