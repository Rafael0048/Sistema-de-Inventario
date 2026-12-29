const sequelize = require('../db.js');
const { paginate } = require('../utils/pagination.js');
const {DataTypes, Op} = require('sequelize');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const createError = require('http-errors');
const { requireString, oneOf, toPositiveInt, USER_ROLES } = require('../utils/validation.js');
const User = sequelize.define('User', {
  userId: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  userName: {
    type: DataTypes.STRING,
    allowNull: false
  },

  password: {
    type: DataTypes.STRING,
    allowNull: false
  },
  name : {
    type: DataTypes.STRING,
    allowNull: false
  },
  role: {
    type : DataTypes.STRING,
    allowNull: false,

  },
  deleted : {
    type : DataTypes.BOOLEAN,
    defaultValue : false,
    allowNull: false
  }
},{allowNull: false, timestamps: false});

class userModel {
  static async countActiveUsers() {
    return User.count({ where: { deleted: false } });
  }

  static async registerUser(userData) {
    const name = requireString(userData.name, 'name');
    const userName = requireString(userData.userName, 'userName');
    const password = requireString(userData.password, 'password');
    const role = oneOf(userData.role, 'role', USER_ROLES);
    if (password.length < 6) {
      throw createError(400, 'La contraseña debe tener al menos 6 caracteres');
    }

    const existing = await User.findOne({ where: { userName, deleted: false } });
    if (existing) {
      throw createError(409, `El nombre de usuario "${userName}" ya está en uso`);
    }

    const passHash = await bcrypt.hash(password, 10);
    const result = await User.create({ name, userName, password: passHash, role });
    return { userId: result.userId, name: result.name, userName: result.userName, role: result.role };
  }
  static async loginUser(userData) {
  try {
    const { userName, password } = userData;
    if (!userName || !password) {
      throw createError(400, 'Usuario y contraseña son obligatorios');
    }
    const user = await User.findOne({ where: { userName, deleted: false } });
    // Mismo mensaje para usuario inexistente y contraseña incorrecta (evita enumerar usuarios)
    if (!user || !(await bcrypt.compare(password, user.password))) {
      throw createError(401, 'Credenciales inválidas');
    }
    const token = jwt.sign(
      { userId: user.userId, userName: user.userName, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '8h' }
    );
    return {
      user: {
        userId: user.userId,
        userName: user.userName,
        role: user.role
      },
      token,
    };
  } catch (error) {
    throw error;
  }
}
  static async getUsers(query) {
    try {
      const search = query.search || "";

      const whereCondition = {}
      if(search){
        whereCondition.name = { [Op.iLike]: `%${search}%` }
      } 
       
      whereCondition.deleted  = false
      let result = await User.findAndCountAll({
        where: whereCondition,
        ...paginate(query),
        attributes: { exclude: ["password"] },
      });
      return result;
    } catch (error) {
      throw error;
    }
  }
  static validatePassword(password, field = 'La contraseña') {
    const value = requireString(password, field);
    if (value.length < 6) throw createError(400, `${field} debe tener al menos 6 caracteres`);
    return value;
  }

  static async countActiveAdmins() {
    return User.count({ where: { role: 'Administrador', deleted: false } });
  }

  // Edición por el Administrador: nombre, usuario, rol y (opcional) restablecer contraseña
  static async updateUser(userId, data, currentUserId) {
    const targetId = toPositiveInt(userId, 'userId');
    const user = await User.findOne({ where: { userId: targetId, deleted: false } });
    if (!user) throw createError(404, 'Usuario no encontrado');

    const changes = {};
    if (data.name !== undefined) changes.name = requireString(data.name, 'name');
    if (data.userName !== undefined) {
      const userName = requireString(data.userName, 'userName');
      if (userName !== user.userName) {
        const existing = await User.findOne({ where: { userName, deleted: false } });
        if (existing) throw createError(409, `El nombre de usuario "${userName}" ya está en uso`);
      }
      changes.userName = userName;
    }
    if (data.role !== undefined) {
      const role = oneOf(data.role, 'role', USER_ROLES);
      if (user.role === 'Administrador' && role !== 'Administrador') {
        if (targetId === Number(currentUserId)) {
          throw createError(409, 'No puedes quitarte a ti mismo el rol de Administrador');
        }
        if (await userModel.countActiveAdmins() <= 1) {
          throw createError(409, 'Debe quedar al menos un Administrador');
        }
      }
      changes.role = role;
    }
    // Contraseña vacía = no cambiarla
    if (data.password) {
      changes.password = await bcrypt.hash(userModel.validatePassword(data.password), 10);
    }

    await user.update(changes);
    return { userId: user.userId, name: user.name, userName: user.userName, role: user.role };
  }

  // Cambio de la propia contraseña (cualquier rol): exige la contraseña actual
  static async changeOwnPassword(userId, { currentPassword, newPassword } = {}) {
    const user = await User.findOne({ where: { userId, deleted: false } });
    if (!user) throw createError(404, 'Usuario no encontrado');
    if (!currentPassword || !(await bcrypt.compare(currentPassword, user.password))) {
      throw createError(400, 'La contraseña actual no es correcta');
    }
    const password = userModel.validatePassword(newPassword, 'La nueva contraseña');
    await user.update({ password: await bcrypt.hash(password, 10) });
  }

  static async deleteUser(userId, currentUserId){
    const targetId = toPositiveInt(userId, 'userId');
    if (targetId === Number(currentUserId)) {
      throw createError(409, 'No puedes eliminar tu propio usuario');
    }
    const user = await User.findOne({ where: { userId: targetId, deleted: false } });
    if (!user) {
      throw createError(404, 'Usuario no encontrado');
    }
    if (user.role === 'Administrador') {
      const admins = await User.count({ where: { role: 'Administrador', deleted: false } });
      if (admins <= 1) {
        throw createError(409, 'No se puede eliminar el último administrador');
      }
    }
    return user.update({ deleted: true });
  }
}

module.exports = {userModel, User};