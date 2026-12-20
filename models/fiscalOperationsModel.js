const crypto = require('node:crypto');
const sequelize = require('../db.js');
const { Op } = require('sequelize');
const createError = require('http-errors');
const {
  fiscalModel, InvoiceSeries, FiscalDocument, FiscalDocumentLine,
  DeliveryGuide, DeliveryGuideLine, FiscalContingency, FiscalContingencyBatch,
  FiscalWithholdingRule, FiscalWithholding, FiscalWithholdingSequence, FiscalArtifact,
} = require('./fiscalModel.js');
const { Sale, SaleMovement, Payment, salesModel } = require('./salesModel.js');
const { Product } = require('./productsModel.js');
const { Client } = require('./clientsModel.js');
const { computeTaxBreakdown, toVes, round2, computeIgtf } = require('../utils/taxes.js');
const { validateRif, validateIdentification, formatFiscalDate, formatFiscalTime, fiscalDay, formatDocumentNumber } = require('../utils/fiscalFormat.js');
const { requireString, oneOf, toPositiveInt, toNonNegativeNumber, validateDate } = require('../utils/validation.js');

const NOTE_KINDS = ['DEVOLUCION', 'DESCUENTO', 'ANULACION', 'RECARGO'];
const CURRENCIES = ['VES', 'USD', 'EUR'];
const CONTINGENCY_REASONS = ['FALLA_ELECTRICA', 'FALLA_INTERNET', 'PROVEEDOR_INOPERANTE', 'OTRO'];
const roundMoney = round2;

function assertControlNumber(value) {
  const control = requireString(value, 'Número de control');
  if (control.length > 40) throw createError(400, 'Número de control demasiado largo');
  return control;
}

function dateFilter(query) {
  const startDate = validateDate(query.startDate, 'startDate', { required: false });
  const endDate = validateDate(query.endDate, 'endDate', { required: false });
  for (const [label, value] of [['startDate', startDate], ['endDate', endDate]]) {
    if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw createError(400, `${label} debe tener formato AAAA-MM-DD`);
  }
  if (startDate && endDate && startDate > endDate) throw createError(400, 'startDate no puede ser posterior a endDate');
  return { startDate, endDate };
}

function validateIssueTime(value) {
  const time = String(value || '');
  if (!/^(0[1-9]|1[0-2])\.(0[0-5]\d)\.(0[0-5]\d) (a\.m\.|p\.m\.)$/.test(time)) {
    throw createError(400, 'La hora debe tener formato HH.MM.SS a.m./p.m.');
  }
  return time;
}

function moneyFields(breakdown, ves, igtf, igtfVes) {
  return {
    exempt: breakdown.exempt,
    baseGeneral: breakdown.general.base,
    taxGeneral: breakdown.general.tax,
    baseReduced: breakdown.reduced.base,
    taxReduced: breakdown.reduced.tax,
    baseLuxury: breakdown.luxury.base,
    taxLuxury: breakdown.luxury.tax,
    subtotal: breakdown.subtotal,
    taxTotal: breakdown.taxTotal,
    total: breakdown.total,
    igtfBase: igtf.base,
    igtfAmount: igtf.amount,
    grandTotal: roundMoney(breakdown.total + igtf.amount),
    exemptVes: ves.exempt,
    baseGeneralVes: ves.general.base,
    taxGeneralVes: ves.general.tax,
    baseReducedVes: ves.reduced.base,
    taxReducedVes: ves.reduced.tax,
    baseLuxuryVes: ves.luxury.base,
    taxLuxuryVes: ves.luxury.tax,
    subtotalVes: ves.subtotal,
    taxTotalVes: ves.taxTotal,
    totalVes: ves.total,
    igtfBaseVes: igtfVes.base,
    igtfAmountVes: igtfVes.amount,
    grandTotalVes: roundMoney(ves.total + igtfVes.amount),
  };
}

function convertUsdAmount(amount, currency, currencyToUsdRate, exchangeRate) {
  if (currency === 'VES') return roundMoney(amount * exchangeRate);
  if (currency === 'EUR') return roundMoney(amount / currencyToUsdRate);
  return roundMoney(amount);
}

class fiscalOperationsModel {
  static async getSettings() {
    return fiscalModel.getSettings();
  }

  static async updateSettings(data) {
    return fiscalModel.updateSettings(data);
  }

  static async listSeries() {
    return fiscalModel.listSeries();
  }

  static async createSeries(data) {
    return fiscalModel.createSeries(data);
  }

  static async updateSeries(seriesId, data) {
    return fiscalModel.updateSeries(seriesId, data);
  }

  static async reserveNumber(seriesId, field, transaction) {
    const series = await InvoiceSeries.findByPk(toPositiveInt(seriesId, 'seriesId'), {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!series || !series.active) throw createError(400, 'Serie inexistente o inactiva');
    const number = Number(series[field]);
    if (!Number.isInteger(number) || number < 1) throw createError(409, `Contador ${field} inválido`);
    if (field === 'nextControlNumber' && series.controlRangeEnd && number > series.controlRangeEnd) {
      throw createError(409, 'Se agotó el rango de números de control de la serie');
    }
    await series.update({ [field]: number + 1 }, { transaction });
    return { series, number };
  }

  static validateChannel(data, settings) {
    const channel = oneOf(data.channel || 'Digital', 'channel', ['Digital', 'MaquinaFiscal']);
    if (!settings.enabled) throw createError(409, 'Active el módulo fiscal antes de registrar documentos');
    if (channel === 'Digital' && (!settings.printerName || !settings.printerRif || !settings.printerAuthorization || !settings.printerAuthorizationDate)) {
      throw createError(503, 'El proveedor digital no está configurado; no se puede afirmar una emisión digital');
    }
    if (channel === 'MaquinaFiscal' && !data.machineSerial) {
      throw createError(400, 'machineSerial es obligatorio al registrar una emisión de máquina fiscal');
    }
    return channel;
  }

  static receiverData(data, client) {
    const receiverName = requireString(data.receiverName || `${client.name || ''} ${client.lastName || ''}`.trim(), 'Nombre del receptor');
    const receiverIdType = oneOf(data.receiverIdType, 'receiverIdType', ['RIF', 'CI', 'PASAPORTE']);
    const receiverId = requireString(data.receiverId || client.identification, 'Identificación del receptor');
    const identification = validateIdentification(receiverIdType, receiverId);
    const receiverAddress = requireString(data.receiverAddress || client.address, 'Domicilio fiscal del receptor');
    const receiverPhone = data.receiverPhone || client.phone || null;
    const receiverEmail = data.receiverEmail || null;
    if (data.channel === 'Digital' && !receiverPhone && !receiverEmail) {
      throw createError(400, 'Indique teléfono o correo electrónico para el envío digital');
    }
    return {
      receiverName,
      receiverIdType: identification.identificationType,
      receiverId: identification.identification,
      receiverAddress,
      receiverPhone,
      receiverEmail,
    };
  }

  static async issueSaleInvoice(saleId, data, issuedBy) {
    const transaction = await sequelize.transaction();
    try {
      const settings = await fiscalModel.getSettings(transaction);
      const channel = fiscalOperationsModel.validateChannel(data, settings);
      const sale = await Sale.findByPk(toPositiveInt(saleId, 'saleId'), {
        transaction,
        lock: transaction.LOCK.UPDATE,
        include: [
          { model: SaleMovement, as: 'productosAsociados', include: [{ model: Product, as: 'product' }] },
          { model: Client, as: 'client' },
          { model: Payment, as: 'payments' },
        ],
      });
      if (!sale || sale.deleted) throw createError(404, 'Venta no encontrada o anulada');
      const existing = await FiscalDocument.findOne({ where: { saleId: sale.saleId, docType: 'FACTURA' }, transaction });
      if (existing) throw createError(409, `La venta ya tiene la factura ${existing.documentNumber}`);
      const { series, number } = await fiscalOperationsModel.reserveNumber(data.seriesId, 'nextInvoiceNumber', transaction);
      if (series.channel !== channel) throw createError(400, 'El canal no coincide con la serie seleccionada');

      const currency = oneOf(data.currency || 'USD', 'currency', CURRENCIES);
      const exchangeRate = toNonNegativeNumber(data.exchangeRate, 'exchangeRate');
      if (exchangeRate <= 0) throw createError(400, 'exchangeRate debe ser mayor que 0');
      const currencyToUsdRate = currency === 'EUR'
        ? toNonNegativeNumber(data.currencyToUsdRate, 'currencyToUsdRate')
        : null;
      if (currency === 'EUR' && currencyToUsdRate <= 0) throw createError(400, 'currencyToUsdRate debe ser mayor que 0 para EUR');
      const exchangeRateSource = requireString(data.exchangeRateSource, 'Fuente del tipo de cambio');
      const issuedAt = data.issuedAt ? new Date(data.issuedAt) : new Date();
      if (Number.isNaN(issuedAt.getTime())) throw createError(400, 'issuedAt inválido');
      const receiver = fiscalOperationsModel.receiverData(data, sale.client || {});
      const linesInUsd = sale.productosAsociados.map(movement => ({
        amount: Number(movement.subTotal),
        taxType: movement.taxType || 'E',
        taxRate: Number(movement.taxRate || 0),
        movement,
      }));
      const lines = linesInUsd.map(line => ({
        ...line,
        amount: convertUsdAmount(line.amount, currency, currencyToUsdRate, exchangeRate),
        taxRate: Number(line.taxRate),
      }));
      const breakdown = computeTaxBreakdown(lines);
      const vesRate = currency === 'VES' ? 1 : exchangeRate;
      const currencyIgtfBase = convertUsdAmount(
        Math.min(Number(sale.totalSale), sale.payments
          .filter(payment => payment.status === 'Confirmado' && ['USD', 'EUR', 'CRIPTO'].includes(payment.currency))
          .reduce((sum, payment) => sum + Number(payment.dolarValue), 0)),
        currency, currencyToUsdRate, exchangeRate
      );
      const eligibleIgtfBase = settings.igtfAgent ? currencyIgtfBase : 0;
      const igtf = computeIgtf(breakdown.total, eligibleIgtfBase, settings.igtfRate);
      const igtfVes = {
        base: roundMoney(eligibleIgtfBase * vesRate),
        amount: roundMoney(eligibleIgtfBase * vesRate * Number(settings.igtfRate) / 100),
      };
      const ves = toVes(breakdown, igtf, vesRate);
      const documentNumber = formatDocumentNumber(series.code, number);
      const controlNumber = assertControlNumber(data.controlNumber);
      const providerData = channel === 'Digital'
        ? { providerName: settings.printerName, providerRif: settings.printerRif, authorization: settings.printerAuthorization,
          authorizationDate: settings.printerAuthorizationDate, assignment: data.providerAssignment || null }
        : { machineSerial: requireString(data.machineSerial, 'machineSerial'), machineNumber: controlNumber };
      const doc = await FiscalDocument.create({
        docType: 'FACTURA',
        seriesId: series.seriesId,
        seriesCode: series.code,
        channel,
        number,
        documentNumber,
        controlNumber,
        issuedAt,
        issuedOn: fiscalDay(issuedAt, settings.timezone),
        issueDate: formatFiscalDate(issuedAt, settings.timezone),
        issueTime: formatFiscalTime(issuedAt, settings.timezone),
        saleId: sale.saleId,
        issuerName: settings.businessName,
        issuerRif: validateRif(settings.rif),
        issuerAddress: settings.fiscalAddress,
        issuerTaxpayerType: settings.taxpayerType,
        ...receiver,
        printerInfo: JSON.stringify(providerData),
        currency,
        exchangeRate,
        currencyToUsdRate,
        exchangeRateSource,
        rateGeneral: settings.generalRate,
        rateReduced: settings.reducedRate,
        rateLuxury: settings.luxuryRate,
        igtfRate: settings.igtfAgent ? settings.igtfRate : 0,
        ...moneyFields(breakdown, ves, igtf, igtfVes),
        issuedBy,
      }, { transaction });
      await FiscalDocumentLine.bulkCreate(lines.map((line, index) => ({
        documentId: doc.documentId,
        lineNumber: index + 1,
        productId: line.movement.productId,
        code: line.movement.product?.code || String(line.movement.productId),
        description: `${line.movement.product?.name || 'Producto'}${line.taxType === 'E' ? ' (E)' : ''}`,
        quantity: line.movement.quantity,
        unitPrice: Number(line.movement.quantity) > 0 ? roundMoney(line.amount / Number(line.movement.quantity)) : null,
        amount: line.amount,
        taxType: line.taxType,
        taxRate: line.taxRate,
      })), { transaction });
      await transaction.commit();
      return fiscalOperationsModel.getDocument(doc.documentId);
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async createNote(originalId, data, issuedBy) {
    const transaction = await sequelize.transaction();
    try {
      const settings = await fiscalModel.getSettings(transaction);
      const channel = fiscalOperationsModel.validateChannel(data, settings);
      const original = await FiscalDocument.findByPk(toPositiveInt(originalId, 'originalDocumentId'), {
        transaction,
        lock: transaction.LOCK.UPDATE,
        include: [{ model: FiscalDocumentLine, as: 'lines' }],
      });
      if (!original || original.docType !== 'FACTURA') throw createError(404, 'Factura original no encontrada');
      const docType = oneOf(data.docType, 'docType', ['NOTA_CREDITO', 'NOTA_DEBITO']);
      const noteKind = oneOf(data.noteKind, 'noteKind', docType === 'NOTA_CREDITO'
        ? ['DEVOLUCION', 'DESCUENTO', 'ANULACION'] : ['RECARGO']);
      const reason = requireString(data.reason, 'Motivo');
      const inputLines = data.lines;
      if (!Array.isArray(inputLines) || !inputLines.length) throw createError(400, 'Debe incluir al menos una línea');
      const lines = inputLines.map((line, index) => {
        const amount = toNonNegativeNumber(line.amount, `lines[${index}].amount`);
        const taxType = oneOf(line.taxType, `lines[${index}].taxType`, ['G', 'R', 'A', 'E']);
        const taxRate = taxType === 'E' ? 0 : toNonNegativeNumber(line.taxRate, `lines[${index}].taxRate`);
        if (taxRate > 100) throw createError(400, 'La alícuota no puede superar 100%');
        return { ...line, amount, taxType, taxRate };
      });
      const breakdown = computeTaxBreakdown(lines);
      if (docType === 'NOTA_CREDITO') {
        const previousCredits = await FiscalDocument.sum('total', {
          where: { relatedDocumentId: original.documentId, docType: 'NOTA_CREDITO' },
          transaction,
        }) || 0;
        if (Number(previousCredits) + breakdown.total > Number(original.total) + 0.01) {
          throw createError(409, 'La nota de crédito supera el saldo disponible de la factura original');
        }
      }
      const { series, number } = await fiscalOperationsModel.reserveNumber(
        data.seriesId, docType === 'NOTA_CREDITO' ? 'nextCreditNoteNumber' : 'nextDebitNoteNumber', transaction
      );
      if (series.channel !== channel) throw createError(400, 'El canal no coincide con la serie seleccionada');
      const issuedAt = data.issuedAt ? new Date(data.issuedAt) : new Date();
      if (Number.isNaN(issuedAt.getTime())) throw createError(400, 'issuedAt inválido');
      const controlNumber = assertControlNumber(data.controlNumber);
      const igtf = { base: 0, rate: 0, amount: 0 };
      const vesRate = original.currency === 'VES' ? 1 : Number(original.exchangeRate);
      const ves = toVes(breakdown, igtf, vesRate);
      const note = await FiscalDocument.create({
        docType,
        seriesId: series.seriesId,
        seriesCode: series.code,
        channel,
        number,
        documentNumber: formatDocumentNumber(series.code, number),
        controlNumber,
        issuedAt,
        issuedOn: fiscalDay(issuedAt, settings.timezone),
        issueDate: formatFiscalDate(issuedAt, settings.timezone),
        issueTime: formatFiscalTime(issuedAt, settings.timezone),
        saleId: original.saleId,
        relatedDocumentId: original.documentId,
        relatedDocumentNumber: original.documentNumber,
        relatedControlNumber: original.controlNumber,
        relatedIssueDate: original.issueDate,
        noteKind,
        reason,
        issuerName: original.issuerName,
        issuerRif: original.issuerRif,
        issuerAddress: original.issuerAddress,
        issuerTaxpayerType: original.issuerTaxpayerType,
        receiverName: original.receiverName,
        receiverIdType: original.receiverIdType,
        receiverId: original.receiverId,
        receiverAddress: original.receiverAddress,
        receiverPhone: original.receiverPhone,
        receiverEmail: original.receiverEmail,
        printerInfo: channel === 'MaquinaFiscal'
          ? JSON.stringify({ machineSerial: requireString(data.machineSerial, 'machineSerial'), machineNumber: controlNumber })
          : original.printerInfo,
        currency: original.currency,
        exchangeRate: original.exchangeRate,
        currencyToUsdRate: original.currencyToUsdRate,
        exchangeRateSource: original.exchangeRateSource,
        rateGeneral: original.rateGeneral,
        rateReduced: original.rateReduced,
        rateLuxury: original.rateLuxury,
        igtfRate: 0,
        ...moneyFields(breakdown, ves, igtf, { base: 0, amount: 0 }),
        issuedBy,
      }, { transaction });
      await FiscalDocumentLine.bulkCreate(lines.map((line, index) => ({
        documentId: note.documentId,
        lineNumber: index + 1,
        productId: line.productId || null,
        code: line.code || null,
        description: requireString(line.description, `lines[${index}].description`),
        quantity: line.quantity === undefined ? null : toNonNegativeNumber(line.quantity, `lines[${index}].quantity`),
        unitPrice: line.unitPrice === undefined ? null : toNonNegativeNumber(line.unitPrice, `lines[${index}].unitPrice`),
        amount: line.amount,
        taxType: line.taxType,
        taxRate: line.taxRate,
      })), { transaction });

      if (original.saleId) {
        const sale = await Sale.findByPk(original.saleId, { transaction, lock: transaction.LOCK.UPDATE });
        if (sale && !sale.deleted) {
          let impactUsd = roundMoney(breakdown.total);
          if (original.currency === 'VES') {
            impactUsd = roundMoney(breakdown.total / Number(original.exchangeRate));
          } else if (original.currency === 'EUR') {
            impactUsd = roundMoney(breakdown.total * Number(original.currencyToUsdRate));
          }

          if (docType === 'NOTA_CREDITO' && noteKind === 'ANULACION') {
            await salesModel.annulSale(sale, issuedBy, transaction);
          } else if (docType === 'NOTA_CREDITO' && noteKind === 'DEVOLUCION' && lines.some(l => l.productId && Number(l.quantity) > 0)) {
            const currentMovements = await SaleMovement.findAll({
              where: { saleId: sale.saleId },
              include: [{ model: Product, as: 'product', attributes: ['name'] }],
              transaction,
            });
            const grouped = salesModel.groupItems(currentMovements);
            const returnedByProduct = new Map();
            for (const line of lines) {
              if (line.productId && Number(line.quantity) > 0) {
                const pid = Number(line.productId);
                returnedByProduct.set(pid, (returnedByProduct.get(pid) || 0) + Number(line.quantity));
              }
            }
            const remainingItems = grouped
              .map(item => {
                const returned = returnedByProduct.get(Number(item.productId)) || 0;
                const remainingQty = Math.max(0, Number(item.quantity) - returned);
                return {
                  productId: Number(item.productId),
                  quantity: remainingQty,
                  price: Number(item.unitPrice),
                };
              })
              .filter(item => item.quantity > 0);

            await salesModel.reconcileItems(sale, remainingItems, {
              userId: issuedBy,
              settings,
              label: `nota de crédito ${note.documentNumber}`,
              transaction,
            });
            await salesModel.recomputeTotals(sale, transaction);
            await salesModel.refreshSaleStatus(sale, transaction);
          } else {
            const delta = docType === 'NOTA_CREDITO' ? -impactUsd : impactUsd;
            await sale.update({
              adjustment: roundMoney(Number(sale.adjustment || 0) + delta),
            }, { transaction });
            await salesModel.recomputeTotals(sale, transaction);
            await salesModel.refreshSaleStatus(sale, transaction);
          }
        }
      }

      await transaction.commit();
      return fiscalOperationsModel.getDocument(note.documentId);
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async createDeliveryGuide(data, issuedBy) {
    const transaction = await sequelize.transaction();
    try {
      const settings = await fiscalModel.getSettings(transaction);
      const channel = fiscalOperationsModel.validateChannel(data, settings);
      const lines = data.lines;
      if (!Array.isArray(lines) || !lines.length) throw createError(400, 'Debe incluir al menos un bien trasladado');
      const normalized = lines.map((line, index) => {
        const detail = ['capacity', 'weight', 'volume'].some(key => line[key] && String(line[key]).trim());
        if (!detail) throw createError(400, `La línea ${index + 1} debe incluir capacidad, peso o volumen`);
        return {
          productId: line.productId || null,
          code: line.code ? String(line.code) : null,
          description: requireString(line.description, `lines[${index}].description`),
          quantity: toNonNegativeNumber(line.quantity, `lines[${index}].quantity`),
          capacity: line.capacity || null,
          weight: line.weight || null,
          volume: line.volume || null,
        };
      });
      const { series, number } = await fiscalOperationsModel.reserveNumber(data.seriesId, 'nextDeliveryGuideNumber', transaction);
      if (series.channel !== channel) throw createError(400, 'El canal no coincide con la serie seleccionada');
      const issuedAt = data.issuedAt ? new Date(data.issuedAt) : new Date();
      if (Number.isNaN(issuedAt.getTime())) throw createError(400, 'issuedAt inválido');
      const controlNumber = assertControlNumber(data.controlNumber);
      const identification = validateIdentification(data.receiverIdType, data.receiverId);
      const receiver = {
        receiverName: requireString(data.receiverName, 'Nombre del receptor'),
        receiverIdType: identification.identificationType,
        receiverId: identification.identification,
        receiverAddress: requireString(data.receiverAddress, 'Domicilio del receptor'),
      };
      const guide = await DeliveryGuide.create({
        seriesId: series.seriesId,
        seriesCode: series.code,
        number,
        documentNumber: formatDocumentNumber(series.code, number),
        controlNumber,
        channel,
        issuedAt,
        issueDate: formatFiscalDate(issuedAt, settings.timezone),
        issueTime: formatFiscalTime(issuedAt, settings.timezone),
        issuerName: settings.businessName,
        issuerRif: validateRif(settings.rif),
        issuerAddress: settings.fiscalAddress,
        issuerTaxpayerType: settings.taxpayerType,
        ...receiver,
        reason: requireString(data.reason, 'Motivo del traslado'),
        saleId: data.saleId ? toPositiveInt(data.saleId, 'saleId') : null,
        printerInfo: channel === 'MaquinaFiscal'
          ? JSON.stringify({ machineSerial: requireString(data.machineSerial, 'machineSerial'), machineNumber: controlNumber })
          : JSON.stringify({ providerName: settings.printerName, providerRif: settings.printerRif }),
      }, { transaction });
      await DeliveryGuideLine.bulkCreate(normalized.map((line, index) => ({ ...line, guideId: guide.guideId, lineNumber: index + 1 })), { transaction });
      await transaction.commit();
      return DeliveryGuide.findByPk(guide.guideId, { include: [{ model: DeliveryGuideLine, as: 'lines' }] });
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async listDocuments(query) {
    const where = {};
    if (query.docType) where.docType = oneOf(query.docType, 'docType', ['FACTURA', 'NOTA_CREDITO', 'NOTA_DEBITO']);
    if (query.channel) where.channel = oneOf(query.channel, 'channel', ['Digital', 'MaquinaFiscal']);
    if (query.startDate || query.endDate) {
      const { startDate, endDate } = dateFilter(query);
      where.issuedOn = {};
      if (startDate) where.issuedOn[Op.gte] = startDate;
      if (endDate) where.issuedOn[Op.lte] = endDate;
    }
    return FiscalDocument.findAll({
      where,
      include: [{ model: FiscalDocumentLine, as: 'lines' }],
      order: [['issuedAt', 'ASC'], ['documentId', 'ASC']],
    });
  }

  static async getDocument(documentId) {
    const doc = await FiscalDocument.findByPk(toPositiveInt(documentId, 'documentId'), {
      include: [{ model: FiscalDocumentLine, as: 'lines' }],
    });
    if (!doc) throw createError(404, 'Documento fiscal no encontrado');
    return doc;
  }

  static async listDeliveryGuides(query) {
    const where = {};
    if (query.startDate || query.endDate) {
      const { startDate, endDate } = dateFilter(query);
      where.issuedAt = {};
      if (startDate) where.issuedAt[Op.gte] = new Date(`${startDate}T00:00:00.000Z`);
      if (endDate) where.issuedAt[Op.lte] = new Date(`${endDate}T23:59:59.999Z`);
    }
    return DeliveryGuide.findAll({
      where,
      include: [{ model: DeliveryGuideLine, as: 'lines' }],
      order: [['issuedAt', 'ASC'], ['guideId', 'ASC']],
    });
  }

  static async storeArtifact(documentId, data) {
    const document = await FiscalDocument.findByPk(toPositiveInt(documentId, 'documentId'));
    if (!document) throw createError(404, 'Documento fiscal no encontrado');
    const artifactType = oneOf(data.artifactType, 'artifactType', ['XML_FIRMADO', 'JSON_FIRMADO', 'PDF']);
    const fileName = requireString(data.fileName, 'fileName');
    const contentType = requireString(data.contentType, 'contentType');
    const content = Buffer.from(requireString(data.base64, 'base64'), 'base64');
    if (!content.length || content.length > 10 * 1024 * 1024) throw createError(400, 'El archivo debe tener entre 1 byte y 10 MB');
    const retainUntil = new Date(document.issuedAt);
    retainUntil.setFullYear(retainUntil.getFullYear() + 10);
    return FiscalArtifact.create({
      documentId: document.documentId,
      artifactType,
      fileName,
      contentType,
      sha256: crypto.createHash('sha256').update(content).digest('hex'),
      content,
      createdAt: new Date(),
      retainUntil,
    });
  }

  static async getArtifact(artifactId) {
    const artifact = await FiscalArtifact.findByPk(toPositiveInt(artifactId, 'artifactId'));
    if (!artifact) throw createError(404, 'Archivo fiscal no encontrado');
    return artifact;
  }

  static async createContingency(data) {
    const settings = await fiscalModel.getSettings();
    const reason = oneOf(data.reason, 'reason', CONTINGENCY_REASONS);
    const startedAt = new Date(data.startedAt || Date.now());
    const issuedAt = new Date(data.issuedAt || Date.now());
    if (Number.isNaN(startedAt.getTime()) || Number.isNaN(issuedAt.getTime())) throw createError(400, 'Fecha de contingencia inválida');
    const physicalDocumentNumber = requireString(data.paperDocumentNumber, 'paperDocumentNumber');
    const controlNumber = assertControlNumber(data.controlNumber);
    const record = await FiscalContingency.create({
      internalId: `CONTINGENCIA-${crypto.randomUUID()}`,
      reason,
      startedAt,
      recoveredAt: null,
      paperDocumentNumber: physicalDocumentNumber,
      controlNumber,
      issuedAt,
      payload: JSON.stringify(data.document || {}),
      status: 'PENDIENTE',
    });
    return { ...record.get({ plain: true }), issueDate: formatFiscalDate(issuedAt, settings.timezone) };
  }

  static async recoverContingencies(data) {
    const recoveredAt = new Date(data.recoveredAt || Date.now());
    if (Number.isNaN(recoveredAt.getTime())) throw createError(400, 'recoveredAt inválido');
    const pending = await FiscalContingency.findAll({ where: { status: 'PENDIENTE' } });
    if (pending.length) {
      await FiscalContingency.update({ status: 'RECUPERADA', recoveredAt }, {
        where: { contingencyId: pending.map(item => item.contingencyId) },
      });
    }
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const candidates = await FiscalContingency.findAll({
      where: { status: 'RECUPERADA', recoveredAt: { [Op.lt]: startOfToday } },
      order: [['issuedAt', 'ASC'], ['contingencyId', 'ASC']],
    });
    if (!candidates.length) {
      return { status: 'ESPERANDO_DIA_SIGUIENTE', documents: pending };
    }
    const batch = await FiscalContingencyBatch.create({
      createdAt: new Date(),
      recoveredAt: candidates[0].recoveredAt,
      status: 'PENDIENTE_PROVEEDOR',
      documentIds: JSON.stringify(candidates.map(item => item.contingencyId)),
    });
    await FiscalContingency.update({ status: 'LOTE_PREPARADO', batchId: batch.batchId }, {
      where: { contingencyId: candidates.map(item => item.contingencyId) },
    });
    return { ...batch.get({ plain: true }), documents: candidates };
  }

  static async listContingencies(query) {
    const where = {};
    if (query.status) where.status = oneOf(query.status, 'status', ['PENDIENTE', 'RECUPERADA', 'LOTE_PREPARADO', 'SINCRONIZADA']);
    return FiscalContingency.findAll({ where, order: [['issuedAt', 'DESC']] });
  }

  static async createWithholdingRule(data) {
    const taxType = oneOf(data.taxType, 'taxType', ['IVA', 'ISLR']);
    const concept = requireString(data.concept, 'concept');
    const rate = data.rate === null || data.rate === '' || data.rate === undefined
      ? null
      : toNonNegativeNumber(data.rate, 'rate');
    if (rate !== null && rate > 100) throw createError(400, 'rate no puede superar 100%');
    if (taxType === 'IVA' && rate !== null && ![75, 100].includes(rate)) {
      throw createError(400, 'La retención de IVA debe ser 75% o 100%');
    }
    return FiscalWithholdingRule.create({ taxType, concept, rate, active: data.active !== false });
  }

  static async listWithholdingRules() {
    return FiscalWithholdingRule.findAll({ order: [['taxType', 'ASC'], ['concept', 'ASC']] });
  }

  static async updateWithholdingRule(ruleId, data) {
    const rule = await FiscalWithholdingRule.findByPk(toPositiveInt(ruleId, 'ruleId'));
    if (!rule) throw createError(404, 'Regla de retención no encontrada');
    const fields = {};
    if (data.taxType !== undefined) fields.taxType = oneOf(data.taxType, 'taxType', ['IVA', 'ISLR']);
    if (data.concept !== undefined) fields.concept = requireString(data.concept, 'concept');
    if (data.rate !== undefined) {
      fields.rate = data.rate === null || data.rate === '' ? null : toNonNegativeNumber(data.rate, 'rate');
      if (fields.rate !== null && fields.rate > 100) throw createError(400, 'rate no puede superar 100%');
    }
    if (data.active !== undefined) fields.active = data.active === true || data.active === 'true';
    const taxType = fields.taxType || rule.taxType;
    const rate = fields.rate === undefined ? Number(rule.rate) : fields.rate;
    if (taxType === 'IVA' && rate !== null && ![75, 100].includes(rate)) {
      throw createError(400, 'La retención de IVA debe ser 75% o 100%');
    }
    await rule.update(fields);
    return rule;
  }

  static async createWithholding(data, userId) {
    const transaction = await sequelize.transaction();
    try {
      const taxType = oneOf(data.taxType, 'taxType', ['IVA', 'ISLR']);
      const direction = oneOf(data.direction || 'EMITIDA', 'direction', ['EMITIDA', 'RECIBIDA']);
      const period = requireString(data.period, 'period');
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw createError(400, 'period debe tener formato AAAA-MM');
      const rule = await FiscalWithholdingRule.findByPk(toPositiveInt(data.ruleId, 'ruleId'), {
        transaction, lock: transaction.LOCK.UPDATE,
      });
      if (!rule || !rule.active || rule.taxType !== taxType || rule.rate === null) {
        throw createError(409, 'La regla no existe, está inactiva o no tiene una alícuota legal configurada');
      }
      if (taxType === 'IVA' && ![75, 100].includes(Number(rule.rate))) {
        throw createError(409, 'La regla de IVA debe tener retención de 75% o 100%');
      }
      const [year, month] = period.split('-');
      const periodKey = `${year}${month}`;
      const settings = await fiscalModel.getSettings(transaction);
      let number;
      if (direction === 'EMITIDA') {
        await FiscalWithholdingSequence.findOrCreate({
          where: { period: periodKey },
          defaults: { period: periodKey, nextNumber: 1 },
          transaction,
        });
        const sequence = await FiscalWithholdingSequence.findByPk(periodKey, { transaction, lock: transaction.LOCK.UPDATE });
        if (sequence.nextNumber > 99999999) throw createError(409, 'Se agotó el correlativo de comprobantes del período');
        number = `${periodKey}${String(sequence.nextNumber).padStart(8, '0')}`;
        await sequence.update({ nextNumber: sequence.nextNumber + 1 }, { transaction });
      } else {
        number = requireString(data.number, 'number');
        if (!/^\d{14}$/.test(number) || !number.startsWith(periodKey)) {
          throw createError(400, 'El número recibido debe tener 14 dígitos y corresponder al período AAAAMM');
        }
      }
      const taxableBase = toNonNegativeNumber(data.taxableBase, 'taxableBase');
      const taxAmount = toNonNegativeNumber(data.taxAmount, 'taxAmount');
      const totalAmount = toNonNegativeNumber(data.totalAmount, 'totalAmount');
      const rate = Number(rule.rate);
      const withheldAmount = roundMoney(taxType === 'IVA' ? taxAmount * rate / 100 : taxableBase * rate / 100);
      const invoiceDate = String(data.invoiceDate || '');
      if (!/^\d{8}$/.test(invoiceDate)) throw createError(400, 'invoiceDate debe tener 8 dígitos DDMMAAAA');
      const certificate = await FiscalWithholding.create({
        taxType,
        direction,
        number,
        period,
        issuedAt: new Date(),
        agentName: direction === 'EMITIDA' && settings.businessName
          ? settings.businessName : requireString(data.agentName, 'agentName'),
        agentRif: direction === 'EMITIDA' && settings.rif
          ? validateRif(settings.rif) : validateRif(data.agentRif, 'RIF del agente'),
        subjectName: direction === 'RECIBIDA' && settings.businessName
          ? settings.businessName : requireString(data.subjectName, 'subjectName'),
        subjectRif: direction === 'RECIBIDA' && settings.rif
          ? validateRif(settings.rif) : validateRif(data.subjectRif, 'RIF del sujeto retenido'),
        invoiceNumber: requireString(data.invoiceNumber, 'invoiceNumber'),
        invoiceControlNumber: assertControlNumber(data.invoiceControlNumber),
        invoiceDate,
        totalAmount,
        taxableBase,
        taxAmount,
        rate,
        withheldAmount,
        ruleId: rule.ruleId,
        createdBy: userId,
      }, { transaction });
      await transaction.commit();
      return certificate;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async listWithholdings(query) {
    const where = {};
    if (query.period) where.period = String(query.period);
    if (query.taxType) where.taxType = oneOf(query.taxType, 'taxType', ['IVA', 'ISLR']);
    if (query.direction) where.direction = oneOf(query.direction, 'direction', ['EMITIDA', 'RECIBIDA']);
    return FiscalWithholding.findAll({ where, order: [['period', 'ASC'], ['number', 'ASC']] });
  }

  static async withholdingExport(query) {
    const rows = await fiscalOperationsModel.listWithholdings({ ...query, direction: 'EMITIDA' });
    if (query.taxType === 'ISLR') {
      const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
      const xml = `<?xml version="1.0" encoding="UTF-8"?><RetencionesISLR>${rows.map(row =>
        `<Retencion><Numero>${esc(row.number)}</Numero><Periodo>${esc(row.period)}</Periodo><AgenteRIF>${esc(row.agentRif)}</AgenteRIF><SujetoRIF>${esc(row.subjectRif)}</SujetoRIF><Factura>${esc(row.invoiceNumber)}</Factura><Base>${row.taxableBase}</Base><Tasa>${row.rate}</Tasa><Monto>${row.withheldAmount}</Monto></Retencion>`
      ).join('')}</RetencionesISLR>`;
      return { contentType: 'application/xml; charset=utf-8', fileName: 'retenciones-islr.xml', content: xml };
    }
    const header = ['Numero', 'Periodo', 'AgenteRIF', 'SujetoRIF', 'Factura', 'Control', 'FechaFactura', 'Total', 'Base', 'Impuesto', 'Porcentaje', 'Retenido'];
    const content = [header, ...rows.map(row => [
      row.number, row.period, row.agentRif, row.subjectRif, row.invoiceNumber, row.invoiceControlNumber, row.invoiceDate,
      row.totalAmount, row.taxableBase, row.taxAmount, row.rate, row.withheldAmount,
    ])].map(columns => columns.map(value => String(value ?? '').replace(/\t|\r?\n/g, ' ')).join('\t')).join('\r\n');
    return { contentType: 'text/plain; charset=utf-8', fileName: 'retenciones-iva.txt', content };
  }

  static async salesBook(query) {
    const documents = await fiscalOperationsModel.listDocuments(query);
    const invoiceNumbers = documents.map(doc => doc.documentNumber);
    const withholdings = invoiceNumbers.length
      ? await FiscalWithholding.findAll({
        where: { taxType: 'IVA', direction: 'RECIBIDA', invoiceNumber: { [Op.in]: invoiceNumbers } },
      })
      : [];
    const retainedByInvoice = new Map();
    for (const withholding of withholdings) {
      retainedByInvoice.set(withholding.invoiceNumber,
        roundMoney((retainedByInvoice.get(withholding.invoiceNumber) || 0) + Number(withholding.withheldAmount)));
    }
    const rows = documents.map(doc => ({
      date: doc.issueDate,
      rif: doc.receiverId,
      customer: doc.receiverName,
      documentNumber: doc.documentNumber,
      controlNumber: doc.controlNumber,
      noteNumber: ['NOTA_CREDITO', 'NOTA_DEBITO'].includes(doc.docType) ? doc.documentNumber : '',
      affectedInvoice: doc.relatedDocumentNumber || '',
      documentType: doc.docType,
      channel: doc.channel,
      total: Number(doc.total) * (doc.docType === 'NOTA_CREDITO' ? -1 : 1),
      exempt: Number(doc.exempt) * (doc.docType === 'NOTA_CREDITO' ? -1 : 1),
      baseGeneral: Number(doc.baseGeneral) * (doc.docType === 'NOTA_CREDITO' ? -1 : 1),
      baseReduced: Number(doc.baseReduced) * (doc.docType === 'NOTA_CREDITO' ? -1 : 1),
      baseLuxury: Number(doc.baseLuxury) * (doc.docType === 'NOTA_CREDITO' ? -1 : 1),
      taxGeneral: Number(doc.taxGeneral) * (doc.docType === 'NOTA_CREDITO' ? -1 : 1),
      taxReduced: Number(doc.taxReduced) * (doc.docType === 'NOTA_CREDITO' ? -1 : 1),
      taxLuxury: Number(doc.taxLuxury) * (doc.docType === 'NOTA_CREDITO' ? -1 : 1),
      retainedVat: Number(retainedByInvoice.get(doc.documentNumber) || 0),
      igtf: Number(doc.igtfAmount) * (doc.docType === 'NOTA_CREDITO' ? -1 : 1),
      currency: doc.currency,
      totalVes: Number(doc.totalVes) * (doc.docType === 'NOTA_CREDITO' ? -1 : 1),
    }));
    return { rows, totals: rows.reduce((totals, row) => {
      for (const key of ['total', 'exempt', 'baseGeneral', 'baseReduced', 'baseLuxury', 'taxGeneral', 'taxReduced', 'taxLuxury', 'retainedVat', 'igtf', 'totalVes']) {
        totals[key] = roundMoney((totals[key] || 0) + row[key]);
      }
      return totals;
    }, {}) };
  }

  static async purchaseBook(query) {
    const { Purchase, PurchaseMovement, ProviderPayment, Provider } = sequelize.models;
    const where = { deleted: false };
    if (query.startDate || query.endDate) {
      const { startDate, endDate } = dateFilter(query);
      where.date = {};
      if (startDate) where.date[Op.gte] = new Date(`${startDate}T00:00:00`);
      if (endDate) where.date[Op.lte] = new Date(`${endDate}T23:59:59.999`);
    }
    const purchases = await Purchase.findAll({
      where,
      include: [
        { model: Provider, as: 'provider' },
        { model: PurchaseMovement, as: 'movements', include: [{ model: Product, as: 'product' }] },
        { model: ProviderPayment, as: 'payments' },
      ],
      order: [['date', 'ASC'], ['purchaseId', 'ASC']],
    });
    const invoiceNumbers = purchases.map(purchase => purchase.supplierInvoiceNumber).filter(Boolean);
    const retentions = invoiceNumbers.length
      ? await FiscalWithholding.findAll({
        where: { taxType: 'IVA', direction: 'EMITIDA', invoiceNumber: { [Op.in]: invoiceNumbers } },
      })
      : [];
    const retentionByInvoice = new Map();
    for (const retention of retentions) {
      const current = retentionByInvoice.get(retention.invoiceNumber) || [];
      current.push(retention);
      retentionByInvoice.set(retention.invoiceNumber, current);
    }
    const rows = purchases.map(purchase => ({
      date: purchase.date,
      provider: purchase.provider?.name || '',
      rif: purchase.provider?.rif || '',
      purchaseNumber: purchase.supplierInvoiceNumber || purchase.purchaseId,
      controlNumber: purchase.supplierControlNumber || '',
      invoiceDate: purchase.supplierInvoiceDate || '',
      total: roundMoney(Number(purchase.taxableBase || purchase.totalPurchase) + Number(purchase.taxAmount || 0)),
      base: Number(purchase.taxableBase || purchase.totalPurchase),
      tax: Number(purchase.taxAmount || 0),
      withholdingNumber: (retentionByInvoice.get(purchase.supplierInvoiceNumber) || []).map(item => item.number).join(', '),
      withholdingDate: (retentionByInvoice.get(purchase.supplierInvoiceNumber) || []).map(item => item.issuedAt).join(', '),
      deductibleCredit: Number(purchase.deductibleTaxAmount || 0),
      nonDeductibleCredit: Number(purchase.nonDeductibleTaxAmount || 0),
      currency: 'USD',
    }));
    const totals = rows.reduce((result, row) => {
      for (const key of ['total', 'base', 'tax', 'deductibleCredit', 'nonDeductibleCredit']) result[key] = roundMoney((result[key] || 0) + row[key]);
      return result;
    }, {});
    return { rows, totals };
  }
}

module.exports = {
  fiscalOperationsModel,
  validateIssueTime,
  NOTE_KINDS,
  CONTINGENCY_REASONS,
};
