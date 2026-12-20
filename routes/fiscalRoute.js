const express = require('express');
const router = express.Router();
const fiscalController = require('../controllers/fiscalController.js');
const { onlyAdmin, anyRole } = require('./requireRole.js');
const { sendError } = require('../utils/httpResponses.js');

function handle(handler, message) {
  return async (req, res) => {
    try {
      res.send(await handler(req));
    } catch (error) {
      sendError(res, error, message);
    }
  };
}

router.get('/rates', anyRole, handle(async () => {
  const settings = await fiscalController.getSettings();
  return {
    enabled: Boolean(settings.enabled),
    taxpayerType: settings.taxpayerType,
    generalRate: Number(settings.generalRate),
    reducedRate: Number(settings.reducedRate),
    luxuryRate: Number(settings.luxuryRate),
    igtfAgent: Boolean(settings.igtfAgent),
    igtfRate: Number(settings.igtfRate),
  };
}, 'Error al obtener las alícuotas fiscales'));

router.use(onlyAdmin);

router.get('/config', handle(() => fiscalController.getSettings(), 'Error al obtener la configuración fiscal'));
router.put('/config', handle(req => fiscalController.updateSettings(req.body), 'Error al actualizar la configuración fiscal'));

router.get('/series', handle(() => fiscalController.listSeries(), 'Error al obtener las series'));
router.post('/series', handle(req => fiscalController.createSeries(req.body), 'Error al crear la serie'));
router.put('/series/:id', handle(req => fiscalController.updateSeries(req.params.id, req.body), 'Error al actualizar la serie'));

router.get('/documents', handle(req => fiscalController.listDocuments(req.query), 'Error al obtener los documentos fiscales'));
router.get('/documents/:id', handle(req => fiscalController.getDocument(req.params.id), 'Error al obtener el documento fiscal'));
router.post('/sales/:id/invoice', handle(req => fiscalController.issueInvoice(req.params.id, req.body, req.usuario.userId), 'Error al registrar la factura emitida'));
router.post('/documents/:id/notes', handle(req => fiscalController.createNote(req.params.id, req.body, req.usuario.userId), 'Error al registrar la nota fiscal'));
router.post('/documents/:id/artifacts', express.json({ limit: '15mb' }), handle(req => fiscalController.storeArtifact(req.params.id, req.body), 'Error al almacenar el archivo fiscal'));
router.get('/artifacts/:id', async (req, res) => {
  try {
    const artifact = await fiscalController.getArtifact(req.params.id);
    res.setHeader('Content-Type', artifact.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${artifact.fileName.replace(/["\r\n]/g, '')}"`);
    res.send(artifact.content);
  } catch (error) {
    sendError(res, error, 'Error al descargar el archivo fiscal');
  }
});
router.post('/delivery-guides', handle(req => fiscalController.createDeliveryGuide(req.body, req.usuario.userId), 'Error al crear la guía de despacho'));
router.get('/delivery-guides', handle(req => fiscalController.listDeliveryGuides(req.query), 'Error al obtener las guías de despacho'));

router.get('/contingencies', handle(req => fiscalController.listContingencies(req.query), 'Error al obtener las contingencias'));
router.post('/contingencies', handle(req => fiscalController.createContingency(req.body), 'Error al registrar el documento de contingencia'));
router.post('/contingencies/recover', handle(req => fiscalController.recoverContingencies(req.body), 'Error al preparar el lote de contingencia'));

router.get('/withholding-rules', handle(() => fiscalController.listWithholdingRules(), 'Error al obtener las reglas de retención'));
router.post('/withholding-rules', handle(req => fiscalController.createWithholdingRule(req.body), 'Error al crear la regla de retención'));
router.put('/withholding-rules/:id', handle(req => fiscalController.updateWithholdingRule(req.params.id, req.body), 'Error al actualizar la regla de retención'));
router.get('/withholdings', handle(req => fiscalController.listWithholdings(req.query), 'Error al obtener los comprobantes de retención'));
router.post('/withholdings', handle(req => fiscalController.createWithholding(req.body, req.usuario.userId), 'Error al emitir el comprobante de retención'));
router.get('/withholdings/export', async (req, res) => {
  try {
    const file = await fiscalController.withholdingExport(req.query);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.send(file.content);
  } catch (error) {
    sendError(res, error, 'Error al exportar retenciones');
  }
});

router.get('/books/sales', handle(req => fiscalController.salesBook(req.query), 'Error al generar el Libro de Ventas'));
router.get('/books/purchases', handle(req => fiscalController.purchaseBook(req.query), 'Error al generar el Libro de Compras'));

module.exports = router;
