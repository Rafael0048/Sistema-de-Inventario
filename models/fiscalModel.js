const sequelize = require('../db.js');
const { DataTypes } = require('sequelize');
const createError = require('http-errors');
const { requireString, toNonNegativeNumber, toNonNegativeInt, toPositiveInt, oneOf } = require('../utils/validation.js');
const { validateRif, DEFAULT_TIMEZONE } = require('../utils/fiscalFormat.js');
const { DEFAULT_RATES, rateFor } = require('../utils/taxes.js');
const { PAYMENT_METHODS } = require('../utils/paymentMethods.js');

const money = (allowNull = false) => ({ type: DataTypes.DECIMAL(14, 2), allowNull, defaultValue: allowNull ? null : 0 });

// ---------------------------------------------------------------------------
// Configuración fiscal del emisor (una sola fila, id = 1)
// ---------------------------------------------------------------------------
const FiscalSettings = sequelize.define('FiscalSettings', {
  id: { type: DataTypes.INTEGER, primaryKey: true },
  // Mientras esté desactivado las ventas no llevan IVA y no se pueden emitir facturas
  enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  businessName: { type: DataTypes.STRING(150), allowNull: true },
  rif: { type: DataTypes.STRING(20), allowNull: true },
  fiscalAddress: { type: DataTypes.STRING(300), allowNull: true },
  phone: { type: DataTypes.STRING(40), allowNull: true },
  email: { type: DataTypes.STRING(120), allowNull: true },
  // Ordinario: cobra IVA. Formal: no cobra IVA y lleva la leyenda "Contribuyentes Formales del IVA"
  taxpayerType: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'Ordinario' },
  generalRate: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: DEFAULT_RATES.generalRate },
  reducedRate: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: DEFAULT_RATES.reducedRate },
  luxuryRate: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: DEFAULT_RATES.luxuryRate },
  // Agente de percepción del IGTF
  igtfAgent: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  igtfRate: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: DEFAULT_RATES.igtfRate },
  timezone: { type: DataTypes.STRING(60), allowNull: false, defaultValue: DEFAULT_TIMEZONE },
  // Datos del proveedor digital / imprenta autorizada (se imprimen si están completos)
  printerName: { type: DataTypes.STRING(150), allowNull: true },
  printerRif: { type: DataTypes.STRING(20), allowNull: true },
  printerAuthorization: { type: DataTypes.STRING(120), allowNull: true },
  printerAuthorizationDate: { type: DataTypes.DATEONLY, allowNull: true },
  legalNotice: { type: DataTypes.STRING(300), allowNull: true },
}, { tableName: 'fiscal_settings', timestamps: false });

// ---------------------------------------------------------------------------
// Series de numeración por sucursal / punto de emisión y canal
// ---------------------------------------------------------------------------
const InvoiceSeries = sequelize.define('InvoiceSeries', {
  seriesId: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  // Vacío = correlativo centralizado único (sin prefijo "Serie")
  code: { type: DataTypes.STRING(10), allowNull: true },
  branchName: { type: DataTypes.STRING(100), allowNull: false },
  channel: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'Digital' },
  nextInvoiceNumber: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  nextCreditNoteNumber: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  nextDebitNoteNumber: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  nextDeliveryGuideNumber: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  // Rango de números de control autorizado (p. ej. "00-" desde 1 hasta 5000)
  controlPrefix: { type: DataTypes.STRING(10), allowNull: false, defaultValue: '00-' },
  nextControlNumber: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  controlRangeEnd: { type: DataTypes.INTEGER, allowNull: true },
  active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
}, { tableName: 'invoice_series', timestamps: false });

// ---------------------------------------------------------------------------
// Documentos fiscales: Factura, Nota de Crédito, Nota de Débito (inmutables)
// ---------------------------------------------------------------------------
const amountColumns = {};
for (const currency of ['', 'Ves']) {
  for (const name of ['exempt', 'baseGeneral', 'taxGeneral', 'baseReduced', 'taxReduced', 'baseLuxury', 'taxLuxury',
    'subtotal', 'taxTotal', 'total', 'igtfBase', 'igtfAmount', 'grandTotal']) {
    amountColumns[`${name}${currency}`] = money();
  }
}

const FiscalDocument = sequelize.define('FiscalDocument', {
  documentId: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  docType: { type: DataTypes.STRING(20), allowNull: false }, // FACTURA | NOTA_CREDITO | NOTA_DEBITO
  seriesId: { type: DataTypes.INTEGER, allowNull: false },
  seriesCode: { type: DataTypes.STRING(10), allowNull: true },
  channel: { type: DataTypes.STRING(20), allowNull: false },
  number: { type: DataTypes.INTEGER, allowNull: false },
  documentNumber: { type: DataTypes.STRING(40), allowNull: false },
  controlNumber: { type: DataTypes.STRING(40), allowNull: false },
  issuedAt: { type: DataTypes.DATE, allowNull: false },
  issuedOn: { type: DataTypes.DATEONLY, allowNull: false }, // día fiscal (zona del emisor), para filtrar
  issueDate: { type: DataTypes.STRING(8), allowNull: false }, // DDMMAAAA
  issueTime: { type: DataTypes.STRING(16), allowNull: false }, // HH.MM.SS a.m./p.m.
  saleId: { type: DataTypes.INTEGER, allowNull: true },
  // Notas: documento afectado (copia de sus datos clave)
  relatedDocumentId: { type: DataTypes.INTEGER, allowNull: true },
  relatedDocumentNumber: { type: DataTypes.STRING(40), allowNull: true },
  relatedControlNumber: { type: DataTypes.STRING(40), allowNull: true },
  relatedIssueDate: { type: DataTypes.STRING(8), allowNull: true },
  noteKind: { type: DataTypes.STRING(20), allowNull: true }, // DEVOLUCION | DESCUENTO | ANULACION | RECARGO
  reason: { type: DataTypes.STRING(300), allowNull: true },
  // Copia de los datos del emisor y del receptor al momento de emitir
  issuerName: { type: DataTypes.STRING(150), allowNull: false },
  issuerRif: { type: DataTypes.STRING(20), allowNull: false },
  issuerAddress: { type: DataTypes.STRING(300), allowNull: false },
  issuerTaxpayerType: { type: DataTypes.STRING(20), allowNull: false },
  receiverName: { type: DataTypes.STRING(200), allowNull: false },
  receiverIdType: { type: DataTypes.STRING(12), allowNull: false },
  receiverId: { type: DataTypes.STRING(25), allowNull: false },
  receiverAddress: { type: DataTypes.STRING(300), allowNull: true },
  receiverPhone: { type: DataTypes.STRING(40), allowNull: true },
  receiverEmail: { type: DataTypes.STRING(120), allowNull: true },
  printerInfo: { type: DataTypes.TEXT, allowNull: true }, // JSON con datos de la imprenta / proveedor
  // Moneda de la operación y tasa oficial aplicada
  currency: { type: DataTypes.STRING(5), allowNull: false, defaultValue: 'USD' },
  exchangeRate: { type: DataTypes.DECIMAL(14, 4), allowNull: false },
  currencyToUsdRate: { type: DataTypes.DECIMAL(14, 6), allowNull: true },
  exchangeRateSource: { type: DataTypes.STRING(120), allowNull: false },
  rateGeneral: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
  rateReduced: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
  rateLuxury: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
  igtfRate: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 0 },
  ...amountColumns,
  issuedBy: { type: DataTypes.INTEGER, allowNull: true },
}, {
  tableName: 'fiscal_documents',
  timestamps: false,
  indexes: [
    { unique: true, fields: ['seriesId', 'docType', 'number'] },
    { unique: true, fields: ['controlNumber'] },
  ],
});

const FiscalDocumentLine = sequelize.define('FiscalDocumentLine', {
  lineId: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  documentId: { type: DataTypes.INTEGER, allowNull: false },
  lineNumber: { type: DataTypes.INTEGER, allowNull: false },
  productId: { type: DataTypes.INTEGER, allowNull: true },
  code: { type: DataTypes.STRING(40), allowNull: true },
  description: { type: DataTypes.STRING(300), allowNull: false },
  quantity: { type: DataTypes.DECIMAL(12, 3), allowNull: true }, // NULL en servicios / cargos
  unitPrice: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
  amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false }, // base imponible de la línea
  taxType: { type: DataTypes.STRING(2), allowNull: false },
  taxRate: { type: DataTypes.DECIMAL(5, 2), allowNull: false },
}, { tableName: 'fiscal_document_lines', timestamps: false });

FiscalDocument.hasMany(FiscalDocumentLine, { foreignKey: 'documentId', as: 'lines' });
FiscalDocumentLine.belongsTo(FiscalDocument, { foreignKey: 'documentId' });

const DeliveryGuide = sequelize.define('DeliveryGuide', {
  guideId: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  seriesId: { type: DataTypes.INTEGER, allowNull: false },
  seriesCode: { type: DataTypes.STRING(10), allowNull: true },
  number: { type: DataTypes.INTEGER, allowNull: false },
  documentNumber: { type: DataTypes.STRING(40), allowNull: false },
  controlNumber: { type: DataTypes.STRING(40), allowNull: false, unique: true },
  channel: { type: DataTypes.STRING(20), allowNull: false },
  issuedAt: { type: DataTypes.DATE, allowNull: false },
  issueDate: { type: DataTypes.STRING(8), allowNull: false },
  issueTime: { type: DataTypes.STRING(16), allowNull: false },
  issuerName: { type: DataTypes.STRING(150), allowNull: false },
  issuerRif: { type: DataTypes.STRING(20), allowNull: false },
  issuerAddress: { type: DataTypes.STRING(300), allowNull: false },
  issuerTaxpayerType: { type: DataTypes.STRING(20), allowNull: false },
  receiverName: { type: DataTypes.STRING(200), allowNull: false },
  receiverIdType: { type: DataTypes.STRING(12), allowNull: false },
  receiverId: { type: DataTypes.STRING(25), allowNull: false },
  receiverAddress: { type: DataTypes.STRING(300), allowNull: false },
  reason: { type: DataTypes.STRING(300), allowNull: false },
  saleId: { type: DataTypes.INTEGER, allowNull: true },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'PENDIENTE_FACTURA' },
  printerInfo: { type: DataTypes.TEXT, allowNull: true },
}, {
  tableName: 'delivery_guides',
  timestamps: false,
  indexes: [{ unique: true, fields: ['seriesId', 'number'] }],
});

const DeliveryGuideLine = sequelize.define('DeliveryGuideLine', {
  lineId: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  guideId: { type: DataTypes.INTEGER, allowNull: false },
  lineNumber: { type: DataTypes.INTEGER, allowNull: false },
  productId: { type: DataTypes.INTEGER, allowNull: true },
  code: { type: DataTypes.STRING(40), allowNull: true },
  description: { type: DataTypes.STRING(300), allowNull: false },
  quantity: { type: DataTypes.DECIMAL(12, 3), allowNull: false },
  capacity: { type: DataTypes.STRING(100), allowNull: true },
  weight: { type: DataTypes.STRING(100), allowNull: true },
  volume: { type: DataTypes.STRING(100), allowNull: true },
}, { tableName: 'delivery_guide_lines', timestamps: false });

DeliveryGuide.hasMany(DeliveryGuideLine, { foreignKey: 'guideId', as: 'lines' });
DeliveryGuideLine.belongsTo(DeliveryGuide, { foreignKey: 'guideId' });

const FiscalContingency = sequelize.define('FiscalContingency', {
  contingencyId: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  internalId: { type: DataTypes.STRING(40), allowNull: false, unique: true },
  reason: { type: DataTypes.STRING(30), allowNull: false },
  startedAt: { type: DataTypes.DATE, allowNull: false },
  recoveredAt: { type: DataTypes.DATE, allowNull: true },
  paperDocumentNumber: { type: DataTypes.STRING(40), allowNull: false },
  controlNumber: { type: DataTypes.STRING(40), allowNull: false },
  issuedAt: { type: DataTypes.DATE, allowNull: false },
  payload: { type: DataTypes.TEXT('long'), allowNull: false },
  status: { type: DataTypes.STRING(24), allowNull: false, defaultValue: 'PENDIENTE' },
  batchId: { type: DataTypes.INTEGER, allowNull: true },
}, { tableName: 'fiscal_contingencies', timestamps: false });

const FiscalContingencyBatch = sequelize.define('FiscalContingencyBatch', {
  batchId: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  createdAt: { type: DataTypes.DATE, allowNull: false },
  recoveredAt: { type: DataTypes.DATE, allowNull: false },
  status: { type: DataTypes.STRING(24), allowNull: false, defaultValue: 'PENDIENTE_PROVEEDOR' },
  documentIds: { type: DataTypes.TEXT('long'), allowNull: false },
}, { tableName: 'fiscal_contingency_batches', timestamps: false });

const FiscalWithholdingRule = sequelize.define('FiscalWithholdingRule', {
  ruleId: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  taxType: { type: DataTypes.STRING(10), allowNull: false },
  concept: { type: DataTypes.STRING(200), allowNull: false },
  rate: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
  active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
}, { tableName: 'fiscal_withholding_rules', timestamps: false });

const FiscalWithholding = sequelize.define('FiscalWithholding', {
  withholdingId: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  taxType: { type: DataTypes.STRING(10), allowNull: false },
  direction: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'EMITIDA' },
  number: { type: DataTypes.STRING(14), allowNull: false, unique: true },
  period: { type: DataTypes.STRING(7), allowNull: false },
  issuedAt: { type: DataTypes.DATE, allowNull: false },
  agentName: { type: DataTypes.STRING(150), allowNull: false },
  agentRif: { type: DataTypes.STRING(20), allowNull: false },
  subjectName: { type: DataTypes.STRING(200), allowNull: false },
  subjectRif: { type: DataTypes.STRING(20), allowNull: false },
  invoiceNumber: { type: DataTypes.STRING(40), allowNull: false },
  invoiceControlNumber: { type: DataTypes.STRING(40), allowNull: false },
  invoiceDate: { type: DataTypes.STRING(8), allowNull: false },
  totalAmount: money(),
  taxableBase: money(),
  taxAmount: money(),
  rate: { type: DataTypes.DECIMAL(5, 2), allowNull: false },
  withheldAmount: money(),
  ruleId: { type: DataTypes.INTEGER, allowNull: true },
  createdBy: { type: DataTypes.INTEGER, allowNull: true },
}, { tableName: 'fiscal_withholdings', timestamps: false });

const FiscalWithholdingSequence = sequelize.define('FiscalWithholdingSequence', {
  period: { type: DataTypes.STRING(6), primaryKey: true },
  nextNumber: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
}, { tableName: 'fiscal_withholding_sequences', timestamps: false });

const FiscalArtifact = sequelize.define('FiscalArtifact', {
  artifactId: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  documentId: { type: DataTypes.INTEGER, allowNull: false },
  artifactType: { type: DataTypes.STRING(20), allowNull: false },
  fileName: { type: DataTypes.STRING(255), allowNull: false },
  contentType: { type: DataTypes.STRING(100), allowNull: false },
  sha256: { type: DataTypes.STRING(64), allowNull: false },
  content: { type: DataTypes.BLOB('long'), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false },
  retainUntil: { type: DataTypes.DATE, allowNull: false },
}, { tableName: 'fiscal_artifacts', timestamps: false });

// Los documentos fiscales y sus archivos se conservan; las correcciones se emiten como notas.
const immutable = () => { throw createError(409, 'Los documentos fiscales emitidos no se pueden modificar ni eliminar; emita una nota de crédito o débito'); };
for (const model of [FiscalDocument, FiscalDocumentLine, DeliveryGuide, DeliveryGuideLine, FiscalWithholding, FiscalArtifact]) {
  model.addHook('beforeUpdate', immutable);
  model.addHook('beforeBulkUpdate', immutable);
  model.addHook('beforeDestroy', immutable);
  model.addHook('beforeBulkDestroy', immutable);
}

// ---------------------------------------------------------------------------
// Lógica de configuración y series
// ---------------------------------------------------------------------------
const TAXPAYER_TYPES = ['Ordinario', 'Formal'];
const CHANNELS = ['Digital', 'MaquinaFiscal'];

class fiscalModel {
  static async getSettings(transaction) {
    const settings = await FiscalSettings.findByPk(1, { transaction });
    return settings ? settings.get({ plain: true }) : { ...FiscalSettings.build({ id: 1 }).get({ plain: true }) };
  }

  // Tipo y alícuota de IVA que corresponde a un producto según la configuración vigente.
  // Con el módulo desactivado, o si el emisor es contribuyente formal, no hay IVA.
  static taxFor(productTaxType, settings) {
    if (!settings.enabled) return { taxType: null, taxRate: 0 };
    if (settings.taxpayerType === 'Formal') return { taxType: 'E', taxRate: 0 };
    const taxType = ['G', 'R', 'A', 'E'].includes(productTaxType) ? productTaxType : 'G';
    return { taxType, taxRate: rateFor(taxType, settings) };
  }

  static async updateSettings(data) {
    const current = await fiscalModel.getSettings();
    const changes = {};
    const text = (key, label, { required = false, max } = {}) => {
      if (data[key] === undefined) return;
      const value = data[key] === null ? '' : String(data[key]).trim();
      if (!value) {
        if (required) throw createError(400, `${label} es obligatorio`);
        changes[key] = null;
        return;
      }
      if (max && value.length > max) throw createError(400, `${label} admite hasta ${max} caracteres`);
      changes[key] = value;
    };
    text('businessName', 'La razón social', { max: 150 });
    text('fiscalAddress', 'El domicilio fiscal', { max: 300 });
    text('phone', 'El teléfono', { max: 40 });
    text('email', 'El correo', { max: 120 });
    text('printerName', 'La razón social de la imprenta', { max: 150 });
    text('printerAuthorization', 'La providencia de autorización', { max: 120 });
    text('legalNotice', 'La leyenda legal', { max: 300 });
    text('timezone', 'La zona horaria', { max: 60 });
    if (data.rif !== undefined) changes.rif = data.rif ? validateRif(data.rif) : null;
    if (data.printerRif !== undefined) changes.printerRif = data.printerRif ? validateRif(data.printerRif, 'RIF de la imprenta') : null;
    if (data.printerAuthorizationDate !== undefined) changes.printerAuthorizationDate = data.printerAuthorizationDate || null;
    if (data.taxpayerType !== undefined) changes.taxpayerType = oneOf(data.taxpayerType, 'taxpayerType', TAXPAYER_TYPES);
    for (const key of ['generalRate', 'reducedRate', 'luxuryRate', 'igtfRate']) {
      if (data[key] !== undefined) {
        const rate = toNonNegativeNumber(data[key], key);
        if (rate > 100) throw createError(400, `${key} no puede superar 100`);
        changes[key] = rate;
      }
    }
    for (const key of ['enabled', 'igtfAgent']) {
      if (data[key] !== undefined) changes[key] = data[key] === true || data[key] === 'true';
    }

    const merged = { ...current, ...changes };
    if (merged.timezone) {
      try { new Intl.DateTimeFormat('es', { timeZone: merged.timezone }); } catch { throw createError(400, 'Zona horaria inválida'); }
    }
    // Para activar el módulo el emisor debe estar identificado
    if (merged.enabled && (!merged.businessName || !merged.rif || !merged.fiscalAddress)) {
      throw createError(400, 'Para activar el módulo fiscal complete razón social, RIF y domicilio fiscal');
    }

    await FiscalSettings.upsert({ ...merged, id: 1 });
    return fiscalModel.getSettings();
  }

  static async listSeries() {
    return InvoiceSeries.findAll({ order: [['seriesId', 'ASC']] });
  }

  static pickSeriesFields(data, { partial = false } = {}) {
    const fields = {};
    if (!partial || data.branchName !== undefined) fields.branchName = requireString(data.branchName, 'Sucursal');
    if (!partial || data.code !== undefined) {
      const code = String(data.code ?? '').trim().toUpperCase();
      if (code && !/^[A-Z0-9]{1,10}$/.test(code)) throw createError(400, 'El código de serie solo admite letras y números (máx. 10)');
      fields.code = code || null;
    }
    if (!partial || data.channel !== undefined) fields.channel = oneOf(data.channel ?? 'Digital', 'channel', CHANNELS);
    if (data.controlPrefix !== undefined) fields.controlPrefix = String(data.controlPrefix ?? '').trim().slice(0, 10);
    if (data.controlRangeEnd !== undefined) {
      fields.controlRangeEnd = data.controlRangeEnd === null || data.controlRangeEnd === '' ? null : toPositiveInt(data.controlRangeEnd, 'Fin del rango de control');
    }
    if (data.active !== undefined) fields.active = data.active === true || data.active === 'true';
    return fields;
  }

  static async createSeries(data) {
    const fields = fiscalModel.pickSeriesFields(data);
    for (const key of ['nextInvoiceNumber', 'nextCreditNoteNumber', 'nextDebitNoteNumber', 'nextControlNumber']) {
      if (data[key] !== undefined && data[key] !== '') fields[key] = toPositiveInt(data[key], key);
    }
    await fiscalModel.assertUniqueSeriesCode(fields.code);
    return InvoiceSeries.create(fields);
  }

  // Los contadores no se pueden retroceder una vez emitidos documentos (evita números repetidos)
  static async updateSeries(seriesId, data) {
    const series = await InvoiceSeries.findByPk(seriesId);
    if (!series) throw createError(404, 'Serie no encontrada');
    const fields = fiscalModel.pickSeriesFields(data, { partial: true });
    const used = await FiscalDocument.count({ where: { seriesId: series.seriesId } });
    if (used > 0 && fields.code !== undefined && fields.code !== series.code) {
      throw createError(409, 'No se puede cambiar el código de una serie que ya emitió documentos');
    }
    for (const key of ['nextInvoiceNumber', 'nextCreditNoteNumber', 'nextDebitNoteNumber', 'nextControlNumber']) {
      if (data[key] === undefined || data[key] === '') continue;
      const value = toPositiveInt(data[key], key);
      if (used > 0 && value < series[key]) throw createError(409, `${key} no puede retroceder: ya hay documentos emitidos`);
      fields[key] = value;
    }
    if (fields.code !== undefined && fields.code !== series.code) await fiscalModel.assertUniqueSeriesCode(fields.code);
    await series.update(fields);
    return series;
  }

  static async assertUniqueSeriesCode(code) {
    const existing = await InvoiceSeries.findOne({ where: { code } });
    if (existing) throw createError(409, code ? `Ya existe la serie ${code}` : 'Ya existe una serie sin código (correlativo centralizado)');
  }

  // Configuración pública para el frontend (métodos de pago, alícuotas, estado)
  static async publicConfig() {
    const settings = await fiscalModel.getSettings();
    const series = await InvoiceSeries.findAll({ where: { active: true }, order: [['seriesId', 'ASC']] });
    return {
      enabled: settings.enabled,
      taxpayerType: settings.taxpayerType,
      igtfAgent: settings.igtfAgent,
      rates: {
        G: settings.generalRate, R: settings.reducedRate, A: settings.luxuryRate, E: 0, igtf: settings.igtfRate,
      },
      paymentMethods: PAYMENT_METHODS,
      series: series.map(s => ({ seriesId: s.seriesId, code: s.code, branchName: s.branchName, channel: s.channel })),
    };
  }
}

module.exports = {
  fiscalModel, FiscalSettings, InvoiceSeries, FiscalDocument, FiscalDocumentLine, TAXPAYER_TYPES, CHANNELS,
  DeliveryGuide, DeliveryGuideLine, FiscalContingency, FiscalContingencyBatch, FiscalWithholdingRule,
  FiscalWithholding, FiscalWithholdingSequence, FiscalArtifact, toNonNegativeInt,
};
