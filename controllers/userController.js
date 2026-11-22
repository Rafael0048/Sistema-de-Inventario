const {userModel} = require('../models/userModel');
class userController{
    static async countActiveUsers(){
        return userModel.countActiveUsers();
    }
    static async registerUser(userData){
        return userModel.registerUser(userData);
    }
    static async loginUser(userData){
        return userModel.loginUser(userData);
    }
    static async getUsers(query){
        return userModel.getUsers(query);
    }
    static async updateUser(userId, data, currentUserId){
        return userModel.updateUser(userId, data, currentUserId);
    }
    static async changeOwnPassword(userId, data){
        return userModel.changeOwnPassword(userId, data);
    }
    static async deleteUser(userId, currentUserId){
        return userModel.deleteUser(userId, currentUserId);
    }
 }
module.exports = userController;
