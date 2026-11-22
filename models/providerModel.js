const sequelize  = require('../db.js');
const { paginate } = require('../utils/pagination.js');
const {DataTypes, Op} = require('sequelize');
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
    deleted : {
        type : DataTypes.BOOLEAN,
        defaultValue : 0,
        allowNull : false
    }

},{allowNull: false, timestamps: false});

// Solo estos campos se pueden escribir desde la API (evita tocar providerId o deleted)
const pickProviderFields = ({ name, phone, direction }) => ({ name, phone, direction });

class providerModel{
    static async getProvider(providerId, query){
        try{
            const { Purchase, ProviderPayment,PurchaseMovement } = sequelize.models;
            const search = query.search || '';

            const whereCondition = {}
            if(search){

                whereCondition.name =  { [Op.like]: `%${search}%` } 
            }
            whereCondition.deleted = 0
      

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
            const result = await Provider.update(pickProviderFields(providerData), {where: {providerId, deleted: 0}});
            return result;
        }catch(error){
            throw error;
        }
    }
    static async deleteProvider(providerId){
        try{
            const result = await Provider.update({deleted:1}, {where: {providerId}});
            return result;
        }catch(error){
            throw error;
        }
     }
}
module.exports = {providerModel, Provider};
           
