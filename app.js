var createError = require('http-errors');
var express = require('express');
var path = require('path');
var cookieParser = require('cookie-parser');
var logger = require('morgan');
const cors = require('cors');
require('./models/associations.js');

var productsRouter = require('./routes/productsRoute');
var usersRouter = require('./routes/usersRoute');
let clientsRouter = require('./routes/clientsRoute');
let salesRouter = require('./routes/salesRoute')
let providerRouter = require('./routes/providerRoute')
let purchaseRouter = require('./routes/purchaseRoute')
let dashboardRouter = require('./routes/dashboardRoute')
let reportsRouter = require('./routes/reportsRoute')
let fiscalRouter = require('./routes/fiscalRoute')
let expenseGroupRouter = require('./routes/expenseGroupRoute')
let cashRouter = require('./routes/cashRoute')
const authRoute = require('./routes/verificationToken')
var app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-XSS-Protection', '0');
  next();
});

// view engine setup


app.use(logger('dev'));
const defaultJson = express.json();
app.use((req, res, next) => {
  if (req.method === 'POST' && /^\/fiscal\/documents\/\d+\/artifacts\/?$/.test(req.path)) {
    return next();
  }
  return defaultJson(req, res, next);
});
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));
// Orígenes permitidos: CORS_ORIGINS (separados por coma). Por defecto, el servidor de Vite.
// La app de Electron empaquetada se carga desde file:// y envía "Origin: null";
// se acepta salvo que CORS_ALLOW_FILE_ORIGIN=false. La API se protege con el token
// Bearer (no con cookies), así que CORS no es su barrera de seguridad.
const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:4000')
  .split(',').map(origin => origin.trim()).filter(Boolean);
const allowFileOrigin = process.env.CORS_ALLOW_FILE_ORIGIN !== 'false';
app.use(cors({
  origin(origin, callback) {
    if (!origin) return callback(null, true); // herramientas sin navegador (curl, Postman)
    if (allowedOrigins.includes(origin)) return callback(null, true);
    if (allowFileOrigin && (origin === 'null' || origin.startsWith('file://'))) return callback(null, true);
    return callback(null, false);
  }
}));
app.use('/usuarios', usersRouter);
app.use(authRoute)
app.use('/productos', productsRouter);
app.use('/clientes', clientsRouter);
app.use('/compras', purchaseRouter);
app.use('/gastos', expenseGroupRouter);
app.use('/caja', cashRouter);
app.use('/ventas',salesRouter)
app.use('/proveedores', providerRouter)
app.use('/dashboard', dashboardRouter)
app.use('/reportes', reportsRouter)
app.use('/fiscal', fiscalRouter)
// catch 404 and forward to error handler
app.use(function(req, res, next) {
  next(createError(404));
});

// error handler
app.use(function(err, req, res, next) {
  // set locals, only providing error in development
  res.locals.message = err.message;
  res.locals.error = req.app.get('env') === 'development' ? err : {};

  // render the error page
  res.status(err.status || 500);
  res.send(err.message);
});

module.exports = app;
