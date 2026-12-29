const jwt = require('jsonwebtoken');
const { User } = require('../models/userModel.js');

// Verifica el JWT y que el usuario siga activo. El rol se toma de la BD,
// así un usuario eliminado o con rol cambiado pierde el acceso de inmediato.
const verificationToken = async (req, res, next) => {
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

  if (!token || token === 'null' || token === 'undefined') {
    return res.status(401).json({ message: 'Acceso denegado. Token no provisto.' });
  }

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    return res.status(401).json({ message: 'Token inválido o expirado.' });
  }

  try {
    const user = await User.findOne({
      where: { userId: payload.userId, deleted: false },
      attributes: ['userId', 'userName', 'role']
    });
    if (!user) {
      return res.status(401).json({ message: 'El usuario no existe o fue desactivado.' });
    }
    req.usuario = { userId: user.userId, userName: user.userName, role: user.role };
    next();
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: 'Error verificando la sesión.' });
  }
};

module.exports = verificationToken;
