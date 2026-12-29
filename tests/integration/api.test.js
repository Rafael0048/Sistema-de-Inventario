// Tests de integración: levantan la API real contra una base de datos de PRUEBA
// (<BASE_DB>_test), que se crea al empezar y se elimina al terminar.
// Nunca tocan la base de datos de trabajo.
//
// Uso: npm run test:integration   (requiere PostgreSQL con permisos para crear bases)
require('dotenv').config({ quiet: true });

const dbUrl = process.env.DATABASE_URL || '';
let BASE_DB = process.env.Db_NAME;
if (!BASE_DB && dbUrl) {
  BASE_DB = new URL(dbUrl).pathname.replace(/^\//, '');
}
if (!BASE_DB) throw new Error('Falta Db_NAME o DATABASE_URL en .env');
const TEST_DB = `${BASE_DB}_test`;
if (!/^[A-Za-z0-9_]+$/.test(TEST_DB)) {
  throw new Error(`Nombre de base de datos de prueba inválido: ${TEST_DB}`);
}

// debe fijarse antes de cargar db.js
process.env.Db_NAME = TEST_DB;
if (dbUrl) {
  const testUrl = new URL(dbUrl);
  testUrl.pathname = `/${TEST_DB}`;
  process.env.DATABASE_URL = testUrl.toString();
}

const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');

function createAdminClient() {
  if (dbUrl) {
    const adminUrl = new URL(dbUrl);
    adminUrl.pathname = '/postgres';
    const isLocal = /localhost|127\.0\.0\.1/.test(dbUrl);
    const useSsl = process.env.DB_SSL === 'true'
      || (process.env.DB_SSL !== 'false' && !isLocal && !/sslmode=disable/i.test(dbUrl));
    return new Client({
      connectionString: adminUrl.toString(),
      ...(useSsl ? { ssl: { require: true, rejectUnauthorized: false } } : {}),
    });
  }
  return new Client({
    host: process.env.Db_HOST || 'localhost',
    port: Number(process.env.Db_PORT || 5432),
    user: process.env.Db_USER,
    password: process.env.Db_PASSWORD,
    database: 'postgres',
    ...(process.env.DB_SSL === 'true' ? { ssl: { require: true, rejectUnauthorized: false } } : {}),
  });
}

let server;
let baseUrl;
let sequelize;
const tokens = {};

async function api(method, path, { token, body } = {}) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await response.json(); } catch { /* sin cuerpo JSON */ }
  return { status: response.status, data };
}
const admin = (method, path, body) => api(method, path, { token: tokens.admin, body });
const seller = (method, path, body) => api(method, path, { token: tokens.seller, body });

const today = '2026-11-22';
const pay = (dolarValue, status = 'Confirmado') => ({ method: 'Efectivo', status, dolarValue, bsValue: dolarValue * 36.5, date: today });

async function productStock(productId) {
  const { data } = await admin('GET', '/productos?itemsPerPage=-1');
  return data.rows.find(row => row.productId === productId).pricing;
}
async function lotsOf(productId) {
  return (await admin('GET', `/productos/stock/${productId}`)).data;
}

test.before(async () => {
  const client = createAdminClient();
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS "${TEST_DB}"`);
  await client.query(`CREATE DATABASE "${TEST_DB}"`);
  await client.end();

  const app = require('../../app.js'); // carga modelos y asociaciones
  sequelize = require('../../db.js');
  await sequelize.sync({ force: true });

  await new Promise(resolve => { server = app.listen(0, resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise(resolve => server?.close(resolve));
  await sequelize?.close();
  // Seguridad: solo se elimina una base cuyo nombre termina en _test
  if (TEST_DB.endsWith('_test')) {
    const client = createAdminClient();
    await client.connect();
    await client.query(`DROP DATABASE IF EXISTS "${TEST_DB}"`);
    await client.end();
  }
});

// Los subtests comparten estado (IDs creados) y se ejecutan en orden.
test('flujo completo de inventario', async (t) => {
  const ids = {};

  await t.test('usuarios: el primer registro crea un Administrador; luego hace falta sesión', async () => {
    let res = await api('POST', '/usuarios/register', { body: { name: 'Admin', userName: 'admin', password: 'secreto1', role: 'Vendedor' } });
    assert.equal(res.status, 200);
    assert.equal(res.data.user.role, 'Administrador', 'el primer usuario siempre es Administrador');

    res = await api('POST', '/usuarios/register', { body: { name: 'X', userName: 'x', password: 'secreto1', role: 'Administrador' } });
    assert.equal(res.status, 401);

    tokens.admin = (await api('POST', '/usuarios/login', { body: { userName: 'admin', password: 'secreto1' } })).data.token;
    res = await admin('POST', '/usuarios/register', { name: 'Vendedor', userName: 'vende', password: 'secreto2', role: 'Vendedor' });
    assert.equal(res.status, 200);
    ids.sellerId = res.data.user.userId;
    tokens.seller = (await api('POST', '/usuarios/login', { body: { userName: 'vende', password: 'secreto2' } })).data.token;

    res = await admin('POST', '/usuarios/register', { name: 'Otro', userName: 'vende', password: 'secreto3', role: 'Vendedor' });
    assert.equal(res.status, 409, 'nombre de usuario duplicado');
  });

  await t.test('permisos: el Vendedor no accede a compras, gastos, caja, reportes ni usuarios', async () => {
    for (const path of ['/compras', '/gastos', '/caja/activa', '/reportes/inventario', '/reportes/compras-gastos', '/reportes/gastos-operativos', '/usuarios', '/ventas']) {
      assert.equal((await seller('GET', path)).status, 403, path);
    }
    assert.equal((await seller('GET', '/productos')).status, 200);
  });

  await t.test('catálogo: proveedor, cliente (teléfono con 0 inicial) y productos', async () => {
    let res = await admin('POST', '/proveedores', { name: 'Proveedor A', direction: 'Caracas', phone: '02125551234' });
    ids.providerId = res.data.providerId;
    res = await seller('POST', '/clientes', { name: 'Ana', lastName: 'Pérez', identification: 'V-1', phone: '04141234567' });
    ids.clientId = res.data.clientId;
    const clients = (await seller('GET', '/clientes')).data.rows;
    assert.equal(clients.find(c => c.clientId === ids.clientId).phone, '04141234567');

    res = await admin('POST', '/productos', { name: 'Bloque', width: '1', height: '1', length: '1', marginPercent: 50, minStock: 5 });
    assert.equal(res.status, 200);
    res = await admin('POST', '/productos', { name: 'Teja', width: '1', height: '1', length: '1' });
    const products = (await admin('GET', '/productos?itemsPerPage=-1')).data.rows;
    ids.bloque = products.find(p => p.name === 'Bloque').productId;
    ids.teja = products.find(p => p.name === 'Teja').productId;
    assert.equal(products.find(p => p.name === 'Teja').marginPercent, 30, 'margen por defecto');
  });

  await t.test('compra: crea lotes, guarda costos con decimales y queda Parcial con pago incompleto', async () => {
    const res = await admin('POST', '/compras', {
      providerId: ids.providerId, date: today, totalPurchase: 1, // el total del cliente se ignora
      ...pay(40),
      items: [{ productId: ids.bloque, quantity: 10, price: 10 }, { productId: ids.teja, quantity: 4, price: 5.55 }],
    });
    assert.equal(res.status, 200);
    ids.purchaseId = res.data.purchaseId;
    assert.equal(Number(res.data.totalPurchase), 122.2, 'total calculado en el servidor');

    const purchase = (await admin('GET', '/compras')).data.rows.find(p => p.purchaseId === ids.purchaseId);
    assert.equal(purchase.status, 'Parcial');
    assert.equal(purchase.payments[0].exchangeRate, 36.5, 'tasa deducida de Bs ÷ USD');
    assert.equal((await lotsOf(ids.teja))[0].price, 5.55, 'el costo no se redondea');
  });

  await t.test('precio recomendado = costo base × (1 + margen)', async () => {
    const pricing = await productStock(ids.bloque);
    assert.equal(pricing.stock, 10);
    assert.equal(pricing.baseCost, 10);
    assert.equal(pricing.recommendedPrice, 15);
    assert.equal(pricing.effectivePrice, 15);
  });

  await t.test('venta del Vendedor: el servidor aplica el precio del producto aunque envíe otro', async () => {
    const res = await seller('POST', '/ventas', {
      clientId: ids.clientId, date: today, ...pay(45),
      items: [{ productId: ids.bloque, quantity: 3, price: 1 }],
    });
    assert.equal(res.status, 200);
    ids.saleId = res.data.saleId;
    assert.equal(Number(res.data.totalSale), 45);
    assert.equal(res.data.status, 'Pagado');
    assert.equal((await productStock(ids.bloque)).stock, 7);
  });

  await t.test('stock insuficiente: 409 y no se registra nada', async () => {
    const salesBefore = (await admin('GET', '/ventas')).data.count;
    const res = await admin('POST', '/ventas', {
      clientId: ids.clientId, date: today, ...pay(1000),
      items: [{ productId: ids.bloque, quantity: 2, price: 15 }, { productId: ids.teja, quantity: 99, price: 10 }],
    });
    assert.equal(res.status, 409);
    assert.match(res.data.message, /Stock insuficiente/);
    assert.equal((await admin('GET', '/ventas')).data.count, salesBefore, 'la transacción se revirtió');
    assert.equal((await productStock(ids.bloque)).stock, 7, 'el primer producto tampoco se descontó');
  });

  await t.test('editar venta: ajusta stock y recalcula el estado con los pagos confirmados', async () => {
    let res = await admin('PUT', `/ventas/${ids.saleId}`, {
      clientId: ids.clientId, date: today, status: 'Pagado', // el estado enviado se ignora
      items: [{ productId: ids.bloque, quantity: 5, price: 15 }],
    });
    assert.equal(res.status, 200);
    assert.equal(Number(res.data.totalSale), 75);
    assert.equal(res.data.status, 'Pendiente', '45 pagados de 75');
    assert.equal((await productStock(ids.bloque)).stock, 5);

    res = await admin('POST', '/ventas/payment', { saleId: ids.saleId, ...pay(30) });
    assert.equal(res.status, 200);
    const sale = (await admin('GET', '/ventas')).data.rows.find(s => s.saleId === ids.saleId);
    assert.equal(sale.status, 'Pagado');
  });

  await t.test('recibo: productos agrupados, total, pagado y pendiente', async () => {
    const { status, data } = await seller('GET', `/ventas/${ids.saleId}/recibo`);
    assert.equal(status, 200);
    assert.deepEqual(data.items.map(i => [i.name, i.quantity, i.unitPrice]), [['Bloque', 5, 15]]);
    assert.equal(data.total, 75);
    assert.equal(data.paid, 75);
    assert.equal(data.pending, 0);
  });

  await t.test('deshacer venta: devuelve stock, anula pagos y no se puede repetir (ni en paralelo)', async () => {
    const [first, second] = await Promise.all([
      admin('POST', `/ventas/undo/${ids.saleId}`),
      admin('POST', `/ventas/undo/${ids.saleId}`),
    ]);
    assert.deepEqual([first.status, second.status].sort(), [200, 409], 'solo una de las dos anulaciones procede');
    assert.equal((await productStock(ids.bloque)).stock, 10, 'el stock vuelve una sola vez');

    const annulled = (await admin('GET', '/ventas?annulled=true')).data.rows.find(s => s.saleId === ids.saleId);
    assert.equal(annulled.status, 'Anulada');
    assert.ok(annulled.payments.every(p => p.status === 'Anulado'));

    assert.equal((await admin('PUT', `/ventas/${ids.saleId}`, { date: today })).status, 409, 'no se edita una venta anulada');
    assert.equal((await admin('POST', '/ventas/payment', { saleId: ids.saleId, ...pay(1) })).status, 409);
  });

  await t.test('venta a crédito: sin pago registrado y con saldo en cuentas por cobrar', async () => {
    const res = await admin('POST', '/ventas', {
      clientId: ids.clientId, date: today, dolarValue: 0,
      items: [{ productId: ids.bloque, quantity: 2, price: 20 }],
    });
    assert.equal(res.status, 200);
    ids.creditSaleId = res.data.saleId;
    assert.equal(res.data.status, 'Pendiente');

    const receivables = (await admin('GET', '/reportes/cuentas-por-cobrar')).data;
    assert.equal(receivables.totals.pending, 40);
    assert.equal(receivables.rows[0].clientId, ids.clientId);
  });

  await t.test('dashboard: ganancia = ingresos − costo de lo vendido (sin ventas anuladas)', async () => {
    const { kpis } = (await admin('GET', '/dashboard')).data;
    assert.equal(kpis.totalSalesAmount, 40, 'la venta anulada no cuenta');
    assert.equal(kpis.costOfGoodsSold, 20, '2 unidades × $10');
    assert.equal(kpis.totalProfit, 20);
    assert.equal(kpis.totalDebt, 82.2, 'compra de 122.20 con 40 pagados');

    const sellerView = (await seller('GET', '/dashboard')).data;
    assert.equal(sellerView.scope, 'seller');
    assert.equal(sellerView.kpis.totalProfit, undefined, 'el Vendedor no recibe datos financieros');
  });

  await t.test('lote eliminado: su stock no se puede vender', async () => {
    const [tejaLot] = await lotsOf(ids.teja);
    assert.equal((await admin('DELETE', `/productos/stock/${tejaLot.lotId}`)).status, 200);
    assert.equal((await admin('DELETE', `/productos/stock/${tejaLot.lotId}`)).status, 409, 'no se elimina dos veces');
    const res = await admin('POST', '/ventas', {
      clientId: ids.clientId, date: today, dolarValue: 0, items: [{ productId: ids.teja, quantity: 1, price: 10 }],
    });
    assert.equal(res.status, 409);
  });

  await t.test('deshacer compra con unidades ya vendidas: reversión parcial y una sola vez', async () => {
    const res = await admin('POST', `/compras/undo/${ids.purchaseId}`);
    assert.equal(res.status, 200);
    assert.equal(res.data.partial, true, '2 unidades del bloque ya se vendieron a crédito');
    assert.equal((await productStock(ids.bloque)).stock, 0);
    assert.equal((await admin('POST', `/compras/undo/${ids.purchaseId}`)).status, 409);
  });

  await t.test('grupos de gastos varios: CRUD y aplicación al costo real de compra', async () => {
    // Crear grupo "Grupo gastos Valencia"
    let res = await admin('POST', '/gastos', {
      name: 'Grupo gastos Valencia',
      description: 'Traslado desde Valencia',
      items: [
        { description: 'Peaje San Antonio', amount: 100 },
        { description: 'Descarga del camión', amount: 60 },
      ],
    });
    assert.equal(res.status, 200);
    ids.expenseGroupId = res.data.expenseGroupId;
    assert.equal(res.data.totalAmount, 160);
    assert.equal(res.data.items.length, 2);

    // Crear producto limpio para verificar precio real
    res = await admin('POST', '/productos', { name: 'Cemento', width: '1', height: '1', length: '1', marginPercent: 30 });
    assert.equal(res.status, 200);
    const products = (await admin('GET', '/productos?itemsPerPage=-1')).data.rows;
    ids.cemento = products.find(p => p.name === 'Cemento').productId;

    // Compra con grupo aplicado a Cemento (100 uds a $10) y excluido de Teja (10 uds a $5)
    // Total gastos $160 / 100 uds = $1.60/ud -> Cemento real = $11.60, Teja real = $5.00
    res = await admin('POST', '/compras', {
      providerId: ids.providerId,
      date: today,
      dolarValue: 0,
      expenseGroupId: ids.expenseGroupId,
      items: [
        { productId: ids.cemento, quantity: 100, price: 10, applyExpenses: true },
        { productId: ids.teja, quantity: 10, price: 5, applyExpenses: false },
      ],
    });
    assert.equal(res.status, 200);
    ids.expensePurchaseId = res.data.purchaseId;
    assert.equal(Number(res.data.totalPurchase), 1050, 'deuda al proveedor solo por mercancía');
    assert.equal(Number(res.data.expensesTotal), 160);
    assert.equal(Number(res.data.totalRealCost), 1210);
    assert.equal(res.data.expenseGroupName, 'Grupo gastos Valencia');
    assert.equal(res.data.expenses.length, 2);

    const [cementoLot] = await lotsOf(ids.cemento);
    assert.equal(Number(cementoLot.basePrice), 10);
    assert.equal(Number(cementoLot.expensePerUnit), 1.6);
    assert.equal(Number(cementoLot.price), 11.6, 'el lote guarda el precio real de compra');

    const cementoPricing = await productStock(ids.cemento);
    assert.equal(cementoPricing.lastBaseCost, 10);
    assert.equal(cementoPricing.baseCost, 11.6);
    assert.equal(cementoPricing.recommendedPrice, 15.08, '11.60 × 1.30 = 15.08');

    // Editar compra cambiando gastos a $200 sobre las mismas 100 unidades -> $2.00/ud -> $12.00 real
    res = await admin('PUT', `/compras/${ids.expensePurchaseId}`, {
      expenses: [{ description: 'Flete ajustado', amount: 200 }],
      expenseGroupId: null,
      expenseGroupName: 'Flete directo',
    });
    assert.equal(res.status, 200);
    assert.equal(Number(res.data.expensesTotal), 200);
    const [updatedCementoLot] = await lotsOf(ids.cemento);
    assert.equal(Number(updatedCementoLot.price), 12);
    assert.equal(Number(updatedCementoLot.expensePerUnit), 2);
    assert.equal((await productStock(ids.cemento)).recommendedPrice, 15.6);

    // Dashboard: diferencia entre compras directas ($1050) y gastos totales ($1250 = $1050 + $200)
    const dash = (await admin('GET', '/dashboard')).data;
    assert.equal(dash.kpis.totalPurchasesAmount, 1050);
    assert.equal(dash.kpis.totalPurchaseExpenses, 200);
    assert.equal(dash.kpis.totalRealPurchasesAmount, 1250);
    assert.ok(dash.kpis.realPurchasesData.length > 0);

    // Eliminar grupo de gastos no afecta compras ya registradas
    assert.equal((await admin('DELETE', `/gastos/${ids.expenseGroupId}`)).status, 200);
    assert.equal((await admin('GET', `/gastos/${ids.expenseGroupId}`)).status, 404);
  });

  await t.test('caja, gastos operativos y reportes mejorados', async () => {
    // Abrir caja con $100 y Bs. 1000
    let res = await admin('POST', '/caja/abrir', { openingUsd: 100, openingVes: 1000, notes: 'Turno prueba' });
    assert.equal(res.status, 200);
    ids.cashSessionId = res.data.session.sessionId;

    // No se puede abrir una segunda caja mientras hay una abierta
    assert.equal((await admin('POST', '/caja/abrir', { openingUsd: 50 })).status, 409);

    // Registrar gasto operativo de $20
    res = await admin('POST', '/caja/gastos-operativos', {
      category: 'Servicios',
      description: 'Electricidad local',
      method: 'Efectivo USD',
      dolarValue: 20,
      bsValue: 730,
      date: today,
    });
    assert.equal(res.status, 200);
    ids.operatingExpenseId = res.data.expenseId;
    assert.equal(res.data.sessionId, ids.cashSessionId);

    // Registrar retiro manual de $10
    res = await admin('POST', '/caja/movimientos', {
      type: 'RETIRO',
      method: 'Efectivo USD',
      dolarValue: 10,
      motive: 'Compra de papelería',
    });
    assert.equal(res.status, 200);

    // Verificar reportes nuevos y pagos con gastos
    const compGastos = (await admin('GET', '/reportes/compras-gastos')).data;
    assert.equal(compGastos.totals.directTotal, 1050);
    assert.equal(compGastos.totals.expensesTotal, 200);
    assert.equal(compGastos.totals.realTotal, 1250);

    const gastosOp = (await admin('GET', '/reportes/gastos-operativos?category=Servicios')).data;
    assert.equal(gastosOp.totals.dolarValue, 20);
    assert.equal(gastosOp.rows[0].description, 'Electricidad local');

    const pagosGastos = (await admin('GET', '/reportes/pagos?type=gastos')).data;
    assert.equal(pagosGastos.totals.operatingExpenses, 20);
    assert.equal(pagosGastos.rows[0].type, 'Gasto operativo');

    // Dashboard incluye gastos operativos y ganancia neta
    const dash = (await admin('GET', '/dashboard')).data;
    assert.equal(dash.kpis.totalOperatingExpenses, 20);
    assert.equal(dash.kpis.netProfit, dash.kpis.totalProfit - 20);

    // Cerrar caja y verificar diferencia
    const active = (await admin('GET', '/caja/activa')).data;
    const closeRes = await admin('POST', `/caja/${ids.cashSessionId}/cerrar`, {
      countedUsd: active.summary.expectedUsd - 5,
      countedVes: active.summary.expectedVes,
    });
    assert.equal(closeRes.status, 200);
    assert.equal(closeRes.data.session.status, 'Cerrada');
    assert.equal(Number(closeRes.data.session.differenceUsd), -5);
  });

  await t.test('usuarios: editar, cambiar contraseña y bloquear al eliminado', async () => {
    let res = await admin('PUT', '/usuarios/1', { role: 'Vendedor' });
    assert.equal(res.status, 409, 'el admin no puede quitarse su rol');

    res = await seller('PUT', '/usuarios/me/password', { currentPassword: 'secreto2', newPassword: 'nueva123' });
    assert.equal(res.status, 200);
    assert.equal((await api('POST', '/usuarios/login', { body: { userName: 'vende', password: 'secreto2' } })).status, 400);
    assert.equal((await api('POST', '/usuarios/login', { body: { userName: 'vende', password: 'nueva123' } })).status, 200);

    assert.equal((await admin('DELETE', `/usuarios/${ids.sellerId}`)).status, 200);
    assert.equal((await seller('GET', '/productos')).status, 401, 'el token de un usuario eliminado deja de servir');
    assert.equal((await api('POST', '/usuarios/login', { body: { userName: 'vende', password: 'nueva123' } })).status, 400);
  });
});
