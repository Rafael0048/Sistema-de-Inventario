// Respuesta de error uniforme: { message, error }.
// Los errores 4xx muestran su mensaje al usuario; los 5xx muestran el mensaje genérico.
function sendError(res, error, fallbackMessage) {
  const status = error.status || error.statusCode || 500;
  if (status >= 500) console.error(error);
  res.status(status).send({
    message: status < 500 ? error.message : fallbackMessage,
    error: error.message
  });
}

// Antepone contexto al mensaje sin perder el código HTTP del error original.
function withContext(prefix, error) {
  error.message = `${prefix}: ${error.message}`;
  return error;
}

module.exports = { sendError, withContext };
