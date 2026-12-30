const MAX_LIMIT = 50;

function getPage(query) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number.parseInt(query.limit, 10) || 20));
  return { limit, offset: (page - 1) * limit };
}

module.exports = { getPage };
