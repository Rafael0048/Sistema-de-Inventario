const DEFAULT_ITEMS_PER_PAGE = 10;
const MAX_ITEMS_PER_PAGE = 500;

// Convierte page/itemsPerPage de la query en { limit, offset } para Sequelize.
// itemsPerPage = -1 (opción "Todos" de Vuetify) devuelve todos los registros.
function paginate(query = {}) {
  const itemsPerPage = parseInt(query.itemsPerPage);
  if (itemsPerPage === -1) return {};

  const limit = itemsPerPage > 0 ? Math.min(itemsPerPage, MAX_ITEMS_PER_PAGE) : DEFAULT_ITEMS_PER_PAGE;
  const page = Math.max(parseInt(query.page) || 1, 1);
  return { limit, offset: (page - 1) * limit };
}

module.exports = { paginate };
