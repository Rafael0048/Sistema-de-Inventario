const { DataTypes, Op, where } = require('sequelize');
const {User} = require('./userModel.js')
const sequelize = require('../db.js');
const { paginate } = require('../utils/pagination.js');
const createError = require('http-errors');
const { toPositiveInt, toNonNegativeInt, toNonNegativeNumber, requireString, validateDate } = require('../utils/validation.js');
const { computePricing } = require('../utils/pricing.js');

const MAX_MARGIN_PERCENT = 1000;

// Campos de precio y stock mínimo editables desde la API
function pickPricingFields(data) {
  const fields = {};
  if (data.taxType !== undefined) {
    const taxType = String(data.taxType).trim().toUpperCase();
    if (!['G', 'R', 'A', 'E'].includes(taxType)) throw createError(400, 'taxType debe ser G, R, A o E');
    fields.taxType = taxType;
  }
  if (data.salePrice !== undefined) {
    // Vacío o null = sin precio manual (se usa el recomendado)
    fields.salePrice = data.salePrice === '' || data.salePrice === null
      ? null
      : toNonNegativeNumber(data.salePrice, 'Precio de venta');
  }
  if (data.marginPercent !== undefined && data.marginPercent !== '' && data.marginPercent !== null) {
    const margin = toNonNegativeNumber(data.marginPercent, 'Margen');
    if (margin > MAX_MARGIN_PERCENT) throw createError(400, `El margen no puede superar ${MAX_MARGIN_PERCENT}%`);
    fields.marginPercent = margin;
  }
  if (data.minStock !== undefined && data.minStock !== '' && data.minStock !== null) {
    fields.minStock = toNonNegativeInt(data.minStock, 'Stock mínimo');
  }
  return fields;
}
const Product = sequelize.define('Product', {
  productId: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  name: {
    type: DataTypes.STRING,
    allowNull: false
  },
  taxType: {
    type: DataTypes.STRING(2),
    allowNull: false,
    defaultValue: 'G'
  },
  width: {
    type: DataTypes.STRING,
    allowNull: false 
  },
  height: {
    type: DataTypes.STRING,
    allowNull: false 
  },
  length: {
    type: DataTypes.STRING,
    allowNull: false 
  },
  // Precio de venta manual; NULL = usar el precio recomendado
  salePrice: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true
  },
  // Margen sobre el costo base para el precio recomendado
  marginPercent: {
    type: DataTypes.DECIMAL(6, 2),
    allowNull: false,
    defaultValue: 30
  },
  // Umbral de stock bajo del producto
  minStock: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 10
  },
  deleted: {
    type : DataTypes.BOOLEAN,
    defaultValue: false,
    allowNull: false
  }
}, { timestamps: false });

const Lot = sequelize.define('Lot', {
  lotId: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  // Costo real unitario de compra (costo proveedor + gastos prorrateados por unidad)
  price: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
  // Costo base unitario cobrado por el proveedor (sin gastos varios)
  basePrice: { type: DataTypes.DECIMAL(10, 2), allowNull: true },
  // Gasto vario prorrateado por unidad asignado al lote
  expensePerUnit: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 0 },
  date: DataTypes.DATEONLY,
  actualQuantity: { type: DataTypes.INTEGER, allowNull: false },
  initialQuantity: { type: DataTypes.INTEGER, allowNull: false },
  status: { type: DataTypes.STRING },
  providerId : {
    type: DataTypes.INTEGER, allowNull: false,
  },
  deleted : {type: DataTypes.BOOLEAN, defaultValue:false,allowNull:false}
}, { timestamps: false, tableName: 'lot' });

const LotMovement = sequelize.define('LotMovement', {
  movementId: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  lotId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  movementType: {
    type: DataTypes.STRING(50),
    allowNull: false
  },
  quantity: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  motive: {
    type: DataTypes.STRING(50),
    allowNull: false
  },
  userId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  timeStamp: {
    type: DataTypes.DATEONLY,
    allowNull: false,
    defaultValue: DataTypes.NOW
  }
}, { tableName: 'lotmovements', timestamps: false });

// Relaciones


class productsModels {
  static async getProducts(productId, query = {}) {
    try {
      const { Provider } = sequelize.models;
      if (productId) {
        const id = toPositiveInt(productId, 'productId');
        const product = await Product.findOne({
          where: { productId: id, deleted: false },
          include: [{
            model: Lot,
            as: 'lot',
            include: [{
              model: Provider,
              as: 'provider',
              attributes: ['name']
            }],
            required: false,
            where: { deleted: false }
          }]
        });
        if (!product) throw createError(404, 'Producto no encontrado');
        await productsModels.attachPricing([product]);
        return product;
      }

      const search = query.search || '';
      const whereCondition = {}
      if(search){
                whereCondition.name = {[Op.iLike]: `%${search}%`}
            }
      whereCondition.deleted = false
        
    
      // Llega como string en la query: solo 'true' activa el filtro
      const noZeroStock = query.noZeroStock === true || query.noZeroStock === 'true'
      let whereLot = {};
      let isRequired = false;
      if(noZeroStock){
        isRequired = true;
        whereLot = { actualQuantity: { [Op.gt]: 0 } };
      }
      whereLot.deleted = false
      const result = await Product.findAndCountAll({
        distinct: true,
        where: whereCondition,
        ...paginate(query),
        include: [{
          model: Lot,
          as: 'lot',
          include: [{
            model: Provider,
            as: 'provider',
            attributes: ['name']
          }],
          required: isRequired,
          where : whereLot
        }],
        order: [['productId', 'DESC']] 
      });
      await productsModels.attachPricing(result.rows);
      return result;
    } catch (error) {
      throw error;
    }
  }

  // Lotes activos (con y sin stock) agrupados por producto, para el cálculo de precios
  static async lotsByProduct(productIds, transaction) {
    const lots = await Lot.findAll({
      where: { productId: productIds, deleted: false },
      attributes: ['lotId', 'productId', 'price', 'basePrice', 'expensePerUnit', 'actualQuantity', 'date'],
      raw: true,
      transaction
    });
    const grouped = new Map(productIds.map(id => [Number(id), []]));
    for (const lot of lots) grouped.get(Number(lot.productId))?.push(lot);
    return grouped;
  }

  // Agrega a cada producto el bloque "pricing" (costos, precio recomendado y efectivo, stock bajo)
  static async attachPricing(products, transaction) {
    if (!products.length) return products;
    const lots = await productsModels.lotsByProduct(products.map(p => p.productId), transaction);
    for (const product of products) {
      const pricing = computePricing(product, lots.get(Number(product.productId)) || []);
      if (product.dataValues) product.dataValues.pricing = pricing;
      else product.pricing = pricing;
    }
    return products;
  }

  // Precio que se cobra por defecto: el manual si existe; si no, el recomendado
  static async getEffectivePrice(productId, transaction) {
    const product = await Product.findByPk(productId, { transaction });
    if (!product) throw createError(400, `El producto ${productId} no existe`);
    const lots = await productsModels.lotsByProduct([productId], transaction);
    return computePricing(product, lots.get(Number(productId)) || []).effectivePrice ?? 0;
  }

  static async getLot(productId) {
    try {
      const { Provider } = sequelize.models;
      const whereCondition = { deleted: false }
      if (productId) whereCondition.productId = productId
      const result = await Lot.findAll({
        include: [{
            model: Provider,
            as: 'provider',
            attributes: ['name']
          }],
        where: whereCondition
      });
      return result;
    } catch (error) {
      throw error;
    }
  }

  static async assertActiveProvider(providerId, transaction) {
    const { Provider } = sequelize.models;
    const provider = await Provider.findOne({ where: { providerId, deleted: false }, transaction });
    if (!provider) throw createError(400, 'El proveedor no existe o fue eliminado');
  }

  static async addStock(stockData, externalTransaction) {
    const productId = toPositiveInt(stockData.productId, 'productId');
    const providerId = toPositiveInt(stockData.providerId, 'providerId');
    const quantity = toPositiveInt(stockData.initialQuantity ?? stockData.quantity, 'Cantidad');
    const price = toNonNegativeNumber(stockData.price, 'Precio');
    const basePrice = toNonNegativeNumber(stockData.basePrice, 'Costo base', { required: false }) ?? price;
    const expensePerUnit = toNonNegativeNumber(stockData.expensePerUnit, 'Gasto por unidad', { required: false }) ?? 0;
    const date = validateDate(stockData.date, 'Fecha', { required: false });
    const userId = stockData.userId;

    const transaction = externalTransaction || await sequelize.transaction();
    try {
      const product = await Product.findOne({ where: { productId, deleted: false }, transaction });
      if (!product) throw createError(400, 'El producto no existe o fue eliminado');
      await productsModels.assertActiveProvider(providerId, transaction);

      const result = await Lot.create({
        productId,
        initialQuantity: quantity,
        actualQuantity: quantity,
        price,
        basePrice,
        expensePerUnit,
        date,
        status: 'Disponible',
        providerId
      }, { transaction });

      await LotMovement.create({
        lotId: result.lotId,
        movementType: 'ENTRADA',
        quantity,
        motive: 'Ingreso de lote',
        userId,
        timeStamp: new Date()
      }, { transaction });

      if (!externalTransaction) await transaction.commit();
      return result;
    } catch (error) {
      if (!externalTransaction) await transaction.rollback();
      throw error;
    }
  }

  static async addProduct(productData) {
    const name = requireString(productData.name, 'Nombre');
    const { width, height, length, price, date, quantity, userId, providerId } = productData;
    const transaction = await sequelize.transaction();
    try {
      const result = await Product.create({ name, width, height, length, ...pickPricingFields(productData) }, { transaction });

      // Lote inicial opcional: requiere cantidad, precio y proveedor
      if (quantity) {
        await productsModels.addStock({
          productId: result.productId,
          initialQuantity: quantity,
          price,
          date,
          providerId,
          userId
        }, transaction);
      }
      await transaction.commit();
      return result;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async modifyProduct(productId, productData) {
    const { name, width, height, length } = productData;
    const changes = { width, height, length, ...pickPricingFields(productData) };
    if (name !== undefined) changes.name = requireString(name, 'Nombre');
    const [updated] = await Product.update(changes, { where: { productId, deleted: false } });
    if (!updated) throw createError(404, 'Producto no encontrado');
    return updated;
  }

  static async deleteProduct(productId) {
    const [updated] = await Product.update({ deleted: true }, { where: { productId, deleted: false } });
    if (!updated) throw createError(404, 'Producto no encontrado');
    return updated;
  }

  static async modifyStock(lotId, stockData) {
    const quantity = toNonNegativeInt(stockData.quantity, 'Cantidad');
    const price = toNonNegativeNumber(stockData.price, 'Precio', { required: false });
    const date = validateDate(stockData.date, 'Fecha', { required: false });
    const providerId = stockData.providerId !== undefined && stockData.providerId !== null
      ? toPositiveInt(stockData.providerId, 'providerId')
      : undefined;
    const userId = stockData.userId;

    const transaction = await sequelize.transaction();
    try {
      const lot = await Lot.findOne({ where: { lotId, deleted: false }, transaction, lock: transaction.LOCK.UPDATE });
      if (!lot) throw createError(404, 'Lote no encontrado');
      if (providerId !== undefined && providerId !== lot.providerId) {
        await productsModels.assertActiveProvider(providerId, transaction);
      }

      // La diferencia se calcula con el valor real de la BD, no con el que envía el cliente
      const registerQuantity = quantity - Number(lot.actualQuantity);
      await lot.update({
        actualQuantity: quantity,
        price: price ?? lot.price,
        date: date ?? lot.date,
        providerId: providerId ?? lot.providerId,
        status: quantity >= 1 ? 'Disponible' : 'Vendido'
      }, { transaction });

      if (registerQuantity !== 0) {
        await LotMovement.create({
          lotId: lot.lotId,
          movementType: registerQuantity > 0 ? 'AJUSTE POSITIVO' : 'AJUSTE NEGATIVO',
          quantity: registerQuantity,
          motive: 'Ajuste del lote',
          userId,
          timeStamp: new Date()
        }, { transaction });
      }

      await transaction.commit();
      return lot;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  static async deleteStock(lotId, userId) {
    const transaction = await sequelize.transaction();
    try {
      const lot = await Lot.findByPk(lotId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!lot) throw createError(404, 'Lote no encontrado');
      if (lot.deleted) throw createError(409, `El lote #${lotId} ya fue eliminado`);

      await lot.update({ deleted: true }, { transaction });
      if (Number(lot.actualQuantity) !== 0) {
        await LotMovement.create({
          lotId: lot.lotId,
          movementType: 'AJUSTE NEGATIVO',
          quantity: -Number(lot.actualQuantity),
          motive: 'Eliminación del lote',
          userId,
          timeStamp: new Date()
        }, { transaction });
      }
      await transaction.commit();
      return lot;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }


  static async getMovementsByLot(query) {
  try {
  console.log(query);
  const search = query.search || '';
  const movementType = query.movementType || '';
  const product = query.product || '';
  const user = query.userName || ''
  const whereCondition = {};

  if (search) {
    whereCondition.motive = { [Op.iLike]: `%${search}%` };
  }

  if (movementType) {
    whereCondition.movementType = movementType;
  }

  

  const productWhere = product ? { name: { [Op.iLike]: `%${product}%` },deleted:false } : undefined;
  const userWhere = user ? {userName : { [Op.iLike]: `%${user}%`}}: undefined

  const includeConfig = [
    {
      model: User,
      as: 'user',
      attributes: ["userName"],
      where: userWhere,
      required: !!user

    },
    {
      model: Lot,
      as: 'lot',
      attributes: ["lotId"],
      required: !!product, 
      include: [{
        model: Product,
        as: 'product',
        attributes: ["name"],
        where: productWhere,
        required: !!product
      }]
    }
  ];

  const result = await LotMovement.findAndCountAll({
    where: whereCondition,
    ...paginate(query),
    distinct: true,
    include: includeConfig,
    order: [['movementId', 'DESC']]
  });

  const totalsInclude = [
    {
      model: User,
      as: 'user',
      attributes: [],
      where: userWhere,
      required: !!user
    },
    {
      model: Lot,
      as: 'lot',
      attributes: [],
      required: !!product,
      include: [{
        model: Product,
        as: 'product',
        attributes: [],
        where: productWhere,
        required: !!product
      }]
    }
  ];

  const totals = await LotMovement.findAll({
    where: whereCondition,
    include: totalsInclude,
    attributes: [
      'movementType',
      [sequelize.fn('SUM', sequelize.col('LotMovement.quantity')), 'totalQuantity']
    ],
    group: [sequelize.col('LotMovement.movementType')],
    raw: true
  });

  const metrics = { totalEntradas: 0, totalVentas: 0, totalAjustesNegativos: 0,totalAjustesPositivos: 0 };

 totals.forEach(item => {
  const type = item.movementType;
  const rawSum = Number(item.totalQuantity) || 0; 
  const sum = Math.abs(rawSum);                   

  if (type === 'ENTRADA') {
    metrics.totalEntradas += sum;
  } else if (type === 'VENTA') {
    metrics.totalVentas += sum;
  } else if (type === 'AJUSTE POSITIVO') {
      metrics.totalAjustesPositivos += sum;
    } else if (type === 'AJUSTE NEGATIVO') {
      metrics.totalAjustesNegativos += sum;
    }
  } )

  return {
    rows: result.rows,
    count: result.count,
    metrics
  };
} catch (error) {
  throw error;
}
 }

  static async adjustStock(lotId, adjustData) {
    const newQuantity = toNonNegativeInt(adjustData.newQuantity, 'newQuantity');
    const motive = typeof adjustData.motive === 'string' && adjustData.motive.trim()
      ? adjustData.motive.trim().slice(0, 50)
      : 'Ajuste de inventario';
    const userId = adjustData.userId;

    const transaction = await sequelize.transaction();
    try {
      const lot = await Lot.findOne({ where: { lotId, deleted: false }, transaction, lock: transaction.LOCK.UPDATE });
      if (!lot) throw createError(404, 'Lote no encontrado');

      const diferencia = newQuantity - Number(lot.actualQuantity);
      await lot.update({
        actualQuantity: newQuantity,
        status: newQuantity === 0 ? 'Vendido' : 'Disponible'
      }, { transaction });

      // Se usan los mismos tipos que cuentan las métricas de movimientos
      if (diferencia !== 0) {
        await LotMovement.create({
          lotId: lot.lotId,
          movementType: diferencia < 0 ? 'AJUSTE NEGATIVO' : 'AJUSTE POSITIVO',
          quantity: diferencia,
          motive,
          userId,
          timeStamp: new Date()
        }, { transaction });
      }

      await transaction.commit();
      return { success: true, newQuantity };
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }
}

module.exports = { productsModels, Product, Lot, LotMovement };