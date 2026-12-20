// Formatos y validaciones de datos fiscales venezolanos.
const createError = require('http-errors');

const RIF_REGEX = /^[JGVEPC]-\d{8}-\d$/;
const CEDULA_REGEX = /^[VE]-\d{6,9}$/;
const PASSPORT_REGEX = /^[A-Z0-9]{5,20}$/;

const ID_TYPES = ['RIF', 'CI', 'PASAPORTE'];
const DEFAULT_TIMEZONE = 'America/Caracas';

// Quita espacios y pasa a mayúsculas: " j-12345678-9 " → "J-12345678-9"
const normalizeId = (value) => String(value ?? '').trim().toUpperCase().replace(/\s+/g, '');

function validateRif(value, field = 'RIF') {
  const rif = normalizeId(value);
  if (!RIF_REGEX.test(rif)) {
    throw createError(400, `${field} inválido: debe tener el formato J-12345678-9 (letra J, G, V, E, P o C)`);
  }
  return rif;
}

// Identificación del receptor: RIF, cédula (V-/E-) o pasaporte
function validateIdentification(type, value) {
  const idType = String(type || '').toUpperCase();
  if (!ID_TYPES.includes(idType)) {
    throw createError(400, `Tipo de identificación inválido: use ${ID_TYPES.join(', ')}`);
  }
  const id = normalizeId(value);
  if (idType === 'RIF') return { identificationType: idType, identification: validateRif(id) };
  if (idType === 'CI' && !CEDULA_REGEX.test(id)) {
    throw createError(400, 'Cédula inválida: debe tener el formato V-12345678 o E-12345678');
  }
  if (idType === 'PASAPORTE' && !PASSPORT_REGEX.test(id)) {
    throw createError(400, 'Pasaporte inválido: solo letras y números (5 a 20 caracteres)');
  }
  return { identificationType: idType, identification: id };
}

const pad = (value, length) => String(value).padStart(length, '0');

// Partes de fecha/hora en la zona horaria fiscal (por defecto, Venezuela)
function dateParts(date, timeZone = DEFAULT_TIMEZONE) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(date);
  const get = (type) => parts.find(part => part.type === type).value;
  return { year: get('year'), month: get('month'), day: get('day'), hour: Number(get('hour')) % 24, minute: get('minute'), second: get('second') };
}

// Fecha fiscal de 8 dígitos DDMMAAAA
function formatFiscalDate(date, timeZone) {
  const p = dateParts(date, timeZone);
  return `${p.day}${p.month}${p.year}`;
}

// Hora fiscal HH.MM.SS a.m./p.m. (12 horas)
function formatFiscalTime(date, timeZone) {
  const p = dateParts(date, timeZone);
  const suffix = p.hour < 12 ? 'a.m.' : 'p.m.';
  const hour12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  return `${pad(hour12, 2)}.${p.minute}.${p.second} ${suffix}`;
}

// Fecha YYYY-MM-DD en la zona fiscal (para filtrar por período)
function fiscalDay(date, timeZone) {
  const p = dateParts(date, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

// "Serie A-0000123" o, sin serie (correlativo centralizado), "0000123"
function formatDocumentNumber(seriesCode, number) {
  const digits = pad(number, 7);
  return seriesCode ? `Serie ${seriesCode}-${digits}` : digits;
}

// "00-00000123": prefijo del rango de la serie + 8 dígitos
function formatControlNumber(prefix, number) {
  return `${prefix || ''}${pad(number, 8)}`;
}

module.exports = {
  RIF_REGEX, ID_TYPES, DEFAULT_TIMEZONE,
  normalizeId, validateRif, validateIdentification,
  formatFiscalDate, formatFiscalTime, fiscalDay, formatDocumentNumber, formatControlNumber,
};
