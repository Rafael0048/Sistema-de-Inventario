const { fiscalOperationsModel } = require('../models/fiscalOperationsModel.js');

class fiscalController {
  static getSettings() { return fiscalOperationsModel.getSettings(); }
  static updateSettings(data) { return fiscalOperationsModel.updateSettings(data); }
  static listSeries() { return fiscalOperationsModel.listSeries(); }
  static createSeries(data) { return fiscalOperationsModel.createSeries(data); }
  static updateSeries(id, data) { return fiscalOperationsModel.updateSeries(id, data); }
  static listDocuments(query) { return fiscalOperationsModel.listDocuments(query); }
  static getDocument(id) { return fiscalOperationsModel.getDocument(id); }
  static issueInvoice(id, data, userId) { return fiscalOperationsModel.issueSaleInvoice(id, data, userId); }
  static createNote(id, data, userId) { return fiscalOperationsModel.createNote(id, data, userId); }
  static createDeliveryGuide(data, userId) { return fiscalOperationsModel.createDeliveryGuide(data, userId); }
  static listDeliveryGuides(query) { return fiscalOperationsModel.listDeliveryGuides(query); }
  static storeArtifact(id, data) { return fiscalOperationsModel.storeArtifact(id, data); }
  static getArtifact(id) { return fiscalOperationsModel.getArtifact(id); }
  static createContingency(data) { return fiscalOperationsModel.createContingency(data); }
  static recoverContingencies(data) { return fiscalOperationsModel.recoverContingencies(data); }
  static listContingencies(query) { return fiscalOperationsModel.listContingencies(query); }
  static createWithholdingRule(data) { return fiscalOperationsModel.createWithholdingRule(data); }
  static updateWithholdingRule(id, data) { return fiscalOperationsModel.updateWithholdingRule(id, data); }
  static listWithholdingRules() { return fiscalOperationsModel.listWithholdingRules(); }
  static createWithholding(data, userId) { return fiscalOperationsModel.createWithholding(data, userId); }
  static listWithholdings(query) { return fiscalOperationsModel.listWithholdings(query); }
  static withholdingExport(query) { return fiscalOperationsModel.withholdingExport(query); }
  static salesBook(query) { return fiscalOperationsModel.salesBook(query); }
  static purchaseBook(query) { return fiscalOperationsModel.purchaseBook(query); }
}

module.exports = fiscalController;
