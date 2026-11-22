const ROLES = {
  ADMIN: 'Administrador',
  SELLER: 'Vendedor'
};

// Debe usarse después de verificationToken, que rellena req.usuario.
const requireRole = (...allowedRoles) => (req, res, next) => {
  if (!req.usuario) {
    return res.status(401).json({ message: 'No autenticado.' });
  }
  if (!allowedRoles.includes(req.usuario.role)) {
    return res.status(403).json({ message: 'No tienes permisos para realizar esta acción.' });
  }
  next();
};

module.exports = {
  ROLES,
  requireRole,
  onlyAdmin: requireRole(ROLES.ADMIN),
  anyRole: requireRole(ROLES.ADMIN, ROLES.SELLER)
};
