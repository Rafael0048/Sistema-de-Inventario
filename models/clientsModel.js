const sequelize  = require('../db.js');
const { paginate } = require('../utils/pagination.js');
const {DataTypes, Op} = require('sequelize');
const createError = require('http-errors');
const { requireString, toPositiveInt } = require('../utils/validation.js');
const Client = sequelize.define('Client',{
    name : {
        type: DataTypes.STRING,
        allowNull: false
    },
    lastName : {
        type : DataTypes.STRING,
        allowNull: false
    },
    phone : {
        type : DataTypes.STRING(20),

    },
    clientId : {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true
    },
    identification : {
        type: DataTypes.STRING,
        allowNull: false
    },
    deleted : {
        type : DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false
    }
},{allowNull: false, timestamps: false});

// Solo estos campos se pueden escribir desde la API (evita tocar clientId o deleted)
const pickClientFields = (data = {}, { partial = false } = {}) => {
    const fields = {};
    if (!partial || data.name !== undefined) fields.name = requireString(data.name, 'Nombre');
    if (!partial || data.lastName !== undefined) fields.lastName = requireString(data.lastName, 'Apellido');
    if (!partial || data.identification !== undefined) fields.identification = requireString(data.identification, 'Identificación');
    if (data.phone !== undefined) fields.phone = data.phone === null || data.phone === '' ? null : String(data.phone).trim();
    return fields;
};

class clientsModel{
    static async getClients(clientId, query = {}){
        try{
            if (clientId) {
                const id = toPositiveInt(clientId, 'clientId');
                const client = await Client.findOne({ where: { clientId: id, deleted: false } });
                if (!client) throw createError(404, 'Cliente no encontrado');
                return client;
            }

            const search = query.search || '';
            const whereCondition = { deleted: false };
            if(search){
                whereCondition[Op.or] = [
                    { name: { [Op.iLike]: `%${search}%` } },
                    { lastName: { [Op.iLike]: `%${search}%` } },
                    { identification: { [Op.iLike]: `%${search}%` } }
                ];
            }

              const result = await  Client.findAndCountAll({
                where: whereCondition,
                ...paginate(query),
                order: [['clientId', 'DESC']] 
                })
            return result
        }catch(error){
            throw error
        }
            
    }
    static async createClient(clientData){
        try{
            const result = await Client.create(pickClientFields(clientData));
            return result;
        }catch(error){
            
            throw error;
        }
    }
        
     static async updateClient(clientId, clientData){
        try{
            const id = toPositiveInt(clientId, 'clientId');
            const [updated] = await Client.update(pickClientFields(clientData, { partial: true }), {where: {clientId: id, deleted: false}});
            if (!updated) throw createError(404, 'Cliente no encontrado');
            return [updated];
        }catch(error){
            
            throw error;
        }
    }
    static async deleteClient(clientId){
        try{
            const id = toPositiveInt(clientId, 'clientId');
            const [updated] = await Client.update({deleted:true},{where: {clientId: id, deleted: false}});
            if (!updated) throw createError(404, 'Cliente no encontrado');
            return [updated];
        }catch(error){
            console.log(error)
            throw error;
        }
     }
}
module.exports = {clientsModel, Client};
           
