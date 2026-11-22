const sequelize  = require('../db.js');
const { paginate } = require('../utils/pagination.js');
const {DataTypes, Op} = require('sequelize');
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
const pickClientFields = ({ name, lastName, phone, identification }) => ({ name, lastName, phone, identification });

class clientsModel{
    static async getClients(clientId, query){
        try{

            const search = query.search || '';
            const whereCondition = {}
            if(search){
                whereCondition.name = {[Op.like]: `%${search}%`}
            }
        
            whereCondition.deleted = 0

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
                        const result = await Client.update(pickClientFields(clientData), {where: {clientId, deleted: 0}});
            return result;
        }catch(error){
            
            throw error;
        }
    }
    static async deleteClient(clientId){
        try{
            const result = await Client.update({deleted:1},{where: {clientId}});
            return result;
        }catch(error){
            console.log(error)
            throw error;
        }
     }
}
module.exports = {clientsModel, Client};
           
