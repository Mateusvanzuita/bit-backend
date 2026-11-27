// src/middlewares/vetCsrf.js
// Defesa extra contra CSRF (além de SameSite=Lax + CORS com lista de origens): exige o cabeçalho customizado do portal.
const { VetError } = require('../utils/vetErrors');

const VALOR = 'bitzy-vet-portal';

module.exports = function vetCsrf(req, res, next) {
  if (req.method === 'OPTIONS') return next();
  if (req.headers['x-requested-with'] !== VALOR) {
    return next(new VetError('Requisição não autorizada.', 403, 'CSRF'));
  }
  next();
};
