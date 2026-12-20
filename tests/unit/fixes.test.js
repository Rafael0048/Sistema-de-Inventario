const test = require('node:test');
const assert = require('node:assert/strict');
const createError = require('http-errors');

require('../../models/associations.js');
const sequelize = require('../../db.js');
const { sendError } = require('../../utils/httpResponses.js');
const { Purchase } = require('../../models/purchaseModel.js');
const { Sale, Payment, salesModel } = require('../../models/salesModel.js');
const { fiscalModel, FiscalDocument, FiscalDocumentLine } = require('../../models/fiscalModel.js');
const { fiscalOperationsModel } = require('../../models/fiscalOperationsModel.js');

test('sendError oculta detalles internos en errores 500 y preserva mensajes 4xx', () => {
  const makeRes = () => {
    const res = { statusCode: null, body: null };
    res.status = (code) => {
      res.statusCode = code;
      return res;
    };
    res.send = (payload) => {
      res.body = payload;
      return res;
    };
    return res;
  };

  const originalErrorLog = console.error;
  console.error = () => {};
  try {
    const res500 = makeRes();
    sendError(res500, new Error('ER_ACCESS_DENIED_ERROR: secret'), 'Error interno genérico');
    assert.equal(res500.statusCode, 500);
    assert.deepEqual(res500.body, {
      message: 'Error interno genérico',
      error: 'Error interno genérico',
    });

    const res400 = makeRes();
    sendError(res400, createError(400, 'Dato inválido'), 'Fallback');
    assert.equal(res400.statusCode, 400);
    assert.deepEqual(res400.body, {
      message: 'Dato inválido',
      error: 'Dato inválido',
    });
  } finally {
    console.error = originalErrorLog;
  }
});

test('purchaseBook excluye compras anuladas (deleted: false)', async () => {
  const originalFindAll = Purchase.findAll;
  const originalWithholdingFindAll = require('../../models/fiscalModel.js').FiscalWithholding.findAll;
  let capturedWhere;

  Purchase.findAll = async (options) => {
    capturedWhere = options.where;
    return [];
  };
  require('../../models/fiscalModel.js').FiscalWithholding.findAll = async () => [];

  try {
    const result = await fiscalOperationsModel.purchaseBook({});
    assert.equal(capturedWhere.deleted, false);
    assert.deepEqual(result.rows, []);
  } finally {
    Purchase.findAll = originalFindAll;
    require('../../models/fiscalModel.js').FiscalWithholding.findAll = originalWithholdingFindAll;
  }
});

test('refreshSaleStatus marca Pagado con tolerancia de redondeo de 0.005', async () => {
  const originalSum = Payment.sum;
  let updatedStatus = null;
  Payment.sum = async () => 99.996;
  const fakeSale = {
    saleId: 42,
    totalSale: 100.0,
    async update(fields) {
      updatedStatus = fields.status;
    },
  };

  try {
    await salesModel.refreshSaleStatus(fakeSale, {});
    assert.equal(updatedStatus, 'Pagado');
  } finally {
    Payment.sum = originalSum;
  }
});

test('createNote actualiza Sale.adjustment en DESCUENTO y anula venta en ANULACION', async () => {
  const origTx = sequelize.transaction;
  const origGetSettings = fiscalModel.getSettings;
  const origValidateChannel = fiscalOperationsModel.validateChannel;
  const origReserveNumber = fiscalOperationsModel.reserveNumber;
  const origGetDoc = fiscalOperationsModel.getDocument;
  const origFindDoc = FiscalDocument.findByPk;
  const origCreateDoc = FiscalDocument.create;
  const origBulkLines = FiscalDocumentLine.bulkCreate;
  const origSumDoc = FiscalDocument.sum;
  const origFindSale = Sale.findByPk;
  const origRecompute = salesModel.recomputeTotals;
  const origRefresh = salesModel.refreshSaleStatus;
  const origAnnul = salesModel.annulSale;

  const fakeTx = {
    LOCK: { UPDATE: 'UPDATE' },
    async commit() {},
    async rollback() {},
  };

  let saleUpdatePayload = null;
  let annulledCalled = false;

  sequelize.transaction = async () => fakeTx;
  fiscalModel.getSettings = async () => ({
    enabled: true,
    timezone: 'America/Caracas',
    generalRate: 16,
    reducedRate: 8,
    luxuryRate: 31,
    igtfAgent: false,
    igtfRate: 3,
  });
  fiscalOperationsModel.validateChannel = () => 'Digital';
  fiscalOperationsModel.reserveNumber = async () => ({ series: { seriesId: 1, code: 'A', channel: 'Digital' }, number: 5 });
  fiscalOperationsModel.getDocument = async (id) => ({ documentId: id });
  FiscalDocument.findByPk = async () => ({
    documentId: 10,
    docType: 'FACTURA',
    saleId: 77,
    documentNumber: 'Serie A-0000001',
    controlNumber: '00-0001',
    issueDate: '28112026',
    total: 116,
    currency: 'USD',
    exchangeRate: 36.5,
    currencyToUsdRate: null,
    exchangeRateSource: 'BCV',
    issuerName: 'Empresa',
    issuerRif: 'J-12345678-9',
    issuerAddress: 'Caracas',
    issuerTaxpayerType: 'Ordinario',
    receiverName: 'Cliente',
    receiverIdType: 'CI',
    receiverId: 'V-12345678',
    receiverAddress: 'Caracas',
    receiverPhone: '04141234567',
    receiverEmail: null,
    printerInfo: '{}',
    rateGeneral: 16,
    rateReduced: 8,
    rateLuxury: 31,
  });
  FiscalDocument.sum = async () => 0;
  FiscalDocument.create = async (data) => ({ documentId: 99, ...data });
  FiscalDocumentLine.bulkCreate = async () => [];
  salesModel.recomputeTotals = async () => ({});
  salesModel.refreshSaleStatus = async () => {};
  salesModel.annulSale = async () => { annulledCalled = true; };
  Sale.findByPk = async () => ({
    saleId: 77,
    deleted: false,
    adjustment: 0,
    async update(fields) {
      saleUpdatePayload = fields;
    },
  });

  try {
    await fiscalOperationsModel.createNote(10, {
      docType: 'NOTA_CREDITO',
      noteKind: 'DESCUENTO',
      reason: 'Descuento comercial',
      seriesId: 1,
      channel: 'Digital',
      controlNumber: '00-0002',
      lines: [{ description: 'Descuento', amount: 10, taxType: 'E', taxRate: 0 }],
    }, 1);

    assert.deepEqual(saleUpdatePayload, { adjustment: -10 });
    assert.equal(annulledCalled, false);

    await fiscalOperationsModel.createNote(10, {
      docType: 'NOTA_CREDITO',
      noteKind: 'ANULACION',
      reason: 'Anulación total',
      seriesId: 1,
      channel: 'Digital',
      controlNumber: '00-0003',
      lines: [{ description: 'Anulación', amount: 100, taxType: 'G', taxRate: 16 }],
    }, 1);

    assert.equal(annulledCalled, true);
  } finally {
    sequelize.transaction = origTx;
    fiscalModel.getSettings = origGetSettings;
    fiscalOperationsModel.validateChannel = origValidateChannel;
    fiscalOperationsModel.reserveNumber = origReserveNumber;
    fiscalOperationsModel.getDocument = origGetDoc;
    FiscalDocument.findByPk = origFindDoc;
    FiscalDocument.create = origCreateDoc;
    FiscalDocumentLine.bulkCreate = origBulkLines;
    FiscalDocument.sum = origSumDoc;
    Sale.findByPk = origFindSale;
    salesModel.recomputeTotals = origRecompute;
    salesModel.refreshSaleStatus = origRefresh;
    salesModel.annulSale = origAnnul;
  }
});
