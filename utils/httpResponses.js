// Respuesta de error uniforme: { message, error }.
// Los errores 4xx muestran su mensaje al usuario; los 5xx muestran el mensaje genérico.
function sendError(res, error, fallbackMessage) {
  const status = error?.status || error?.statusCode || 500;
  if (status >= 500) console.error(error);
  const message = (status < 500 && error?.message) ? String(error.message) : (fallbackMessage || 'Error del servidor');
  res.status(status).send({
    message,
    error: message
  });
}

// Antepone contexto al mensaje sin perder el código HTTP del error original.
function withContext(prefix, error) {
  const err = error instanceof Error ? error : new Error(error ? String(error) : '');
  err.message = err.message ? `${prefix}: ${err.message}` : prefix;
  return err;
}

module.exports = { sendError, withContext };
