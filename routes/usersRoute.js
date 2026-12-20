let express = require('express');
let router = express.Router();
const userController = require('../controllers/userController.js');
const verificationToken = require('./verificationToken.js');
const { onlyAdmin, ROLES } = require('./requireRole.js');
const { sendError } = require('../utils/httpResponses.js');

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 15;
const loginAttempts = new Map();

function loginRateLimiter(req, res, next) {
    if (process.env.NODE_ENV === 'test') return next();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const recent = (loginAttempts.get(ip) || []).filter(ts => now - ts < LOGIN_WINDOW_MS);
    if (recent.length >= LOGIN_MAX_ATTEMPTS) {
        return res.status(429).send({ message: 'Demasiados intentos de inicio de sesión. Intente más tarde.' });
    }
    recent.push(now);
    loginAttempts.set(ip, recent);
    next();
}

// Si no hay ningún usuario activo se permite crear el primero (siempre como Administrador).
// En cualquier otro caso, registrar usuarios requiere sesión de Administrador.
async function allowFirstUserOrAdmin(req, res, next) {
    try {
        const activeUsers = await userController.countActiveUsers();
        if (activeUsers === 0) {
            req.body.role = ROLES.ADMIN;
            return next();
        }
        return verificationToken(req, res, () => onlyAdmin(req, res, next));
    } catch (error) {
        sendError(res, error, 'Error al registrar usuario');
    }
}

router.post('/register', allowFirstUserOrAdmin, async function(req, res) {
    try{
        const user = await userController.registerUser(req.body);
        res.send({message: 'Usuario registrado correctamente', user});
    } catch (error) {
        sendError(res, error, 'Error al registrar usuario');
    }
})
router.post('/login', loginRateLimiter, async function(req, res) {
    try{
        const result = await userController.loginUser(req.body);
        res.send({message: 'Usuario logueado correctamente', user: result.user, token: result.token, });
    } catch (error) {
        sendError(res, error, 'Error al iniciar sesión');
    }
})

// Cualquier usuario con sesión puede cambiar su propia contraseña
router.put('/me/password', verificationToken, async function(req, res){
    try{
        await userController.changeOwnPassword(req.usuario.userId, req.body);
        res.send({message: 'Contraseña actualizada correctamente'});
    } catch (error) {
        sendError(res, error, 'Error al cambiar la contraseña');
    }
})

router.use(verificationToken, onlyAdmin)

router.get('/', async function(req, res){
    try{
        let result = await userController.getUsers(req.query)
        res.send(result)
    }
    catch(error){
        sendError(res, error, 'Error al obtener usuarios');
    }
})
router.put('/:userId', async function(req, res){
    try{
        const user = await userController.updateUser(req.params.userId, req.body, req.usuario.userId);
        res.send({message: 'Usuario actualizado correctamente', user});
    } catch (error) {
        sendError(res, error, 'Error al actualizar el usuario');
    }
});
router.delete('/:userId', async function(req, res){
    try{
        await userController.deleteUser(req.params.userId, req.usuario.userId);
        res.send({message: 'Usuario eliminado correctamente'});
    } catch (error) {
        sendError(res, error, 'Error eliminando el Usuario');
    }
});
module.exports = router;
