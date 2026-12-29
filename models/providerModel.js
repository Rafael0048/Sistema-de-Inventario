const sequelize  = require('../db.js');
const { paginate } = require('../utils/pagination.js');
const {DataTypes, Op} = require('sequelize');
const createError = require('http-errors');
const { requireString, toPositiveInt } = require('../utils/validation.js');
const { validateRif } = require('../utils/fiscalFormat.js');
const Provider = sequelize.define('Provider',{
    name : {
        type: DataTypes.STRING,
        allowNull: false
    },
    
    phone : {
        type : DataTypes.STRING,

    },
    providerId : {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true
    },
    direction : {
        type: DataTypes.STRING,
        allowNull: false
    },
    rif: {
        type: DataTypes.STRING(20),
        allowNull: true
    },
    deleted : {
        type : DataTypes.BOOLEAN,
        defaultValue : false,
        allowNull : false
    }

},{allowNull: false, timestamps: false});

// Solo estos campos se pueden escribir desde la API (evita tocar providerId o deleted)
const pickProviderFields = (data = {}, { partial = false } = {}) => {
    const fields = {};
    if (!partial || data.name !== undefined) fields.name = requireString(data.name, 'Nombre');
    if (!partial || data.direction !== undefined) fields.direction = requireString(data.direction, 'Dirección');
    if (data.phone !== undefined) fields.phone = data.phone === null || data.phone === '' ? null : String(data.phone).trim();
    if (data.rif !== undefined) fields.rif = data.rif ? validateRif(data.rif, 'RIF del proveedor') : null;
    return fields;
};

class providerModel{
    static async getProvider(providerId, query = {}){
        try{
            const { Purchase, ProviderPayment,PurchaseMovement } = sequelize.models;
            if (providerId) {
                const id = toPositiveInt(providerId, 'providerId');
                const provider = await Provider.findOne({
                    where: { providerId: id, deleted: false },
                    include: [{ model: Purchase, as: 'purchases' }]
                });
                if (!provider) throw createError(404, 'Proveedor no encontrado');
                return provider;
            }

            const search = query.search || '';
            const whereCondition = { deleted: false };
            if(search){
                whereCondition[Op.or] = [
                    { name: { [Op.iLike]: `%${search}%` } },
                    { rif: { [Op.iLike]: `%${search}%` } }
                ];
            }

              const result = await  Provider.findAndCountAll({
        distinct: true,
                where: whereCondition,
                ...paginate(query),
                include : [{
                    model: Purchase,
                    as: 'purchases'
                }],
                order: [['providerId', 'DESC']] 
                })
            return result
        }catch(error){
            console.log(error)
            throw error
        }
            
    }
    static async createProvider(providerData){
        try{
            const result = await Provider.create(pickProviderFields(providerData));
            return result;
        }catch(error){
            throw error;
        }
    }
        
     static async updateProvider(providerId, providerData){
        try{
            const id = toPositiveInt(providerId, 'providerId');
            const [updated] = await Provider.update(pickProviderFields(providerData, { partial: true }), {where: {providerId: id, deleted: false}});
            if (!updated) throw createError(404, 'Proveedor no encontrado');
            return [updated];
        }catch(error){
            throw error;
        }
    }
    static async deleteProvider(providerId){
        try{
            const id = toPositiveInt(providerId, 'providerId');
            const [updated] = await Provider.update({deleted:true}, {where: {providerId: id, deleted: false}});
            if (!updated) throw createError(404, 'Proveedor no encontrado');
            return [updated];
        }catch(error){
            throw error;
        }
     }
}
module.exports = {providerModel, Provider};
           
