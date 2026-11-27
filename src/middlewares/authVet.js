// src/middlewares/authVet.js
// Protege /vet-portal/*. Token assinado com VET_JWT_SECRET e claim type:'vet'.
// `clinicaId`, `usuarioId` e `papel` vêm SEMPRE do token validado contra o banco, nunca do corpo/URL.
const jwt = require('jsonwebtoken');
const prisma = require('../config/database');
const env = require('../config/env');
const { VetError } = require('../utils/vetErrors');

async function authVet(req, res, next) {
  try {
    const h = req.headers.authorization;
    if (!h || !h.startsWith('Bearer ')) throw new VetError('Faça login para continuar.', 401, 'NAO_AUTENTICADO');
    if (!env.vetPortal?.jwtSecret) throw new VetError('Serviço indisponível.', 503, 'CONFIG');

    let decoded;
    try {
      decoded = jwt.verify(h.slice(7), env.vetPortal.jwtSecret, { algorithms: ['HS256'], issuer: 'bitzy-vet' });
    } catch {
      throw new VetError('Sessão expirada.', 401, 'SESSAO_EXPIRADA');
    }
    if (decoded.type !== 'vet' || !decoded.sub || !decoded.clinicaId) {
      throw new VetError('Sessão inválida.', 401, 'SESSAO_EXPIRADA');
    }

    // Confere no banco a cada requisição: bloquear no admin (ou na equipe) vale na hora, não só quando o token vencer.
    const u = await prisma.vetUsuario.findUnique({
      where: { id: decoded.sub },
      select: { id: true, clinicaId: true, status: true, papel: true, nome: true, crmv: true, crmvUf: true, clinica: { select: { acessoBloqueado: true } } },
    });
    if (!u || u.clinicaId !== decoded.clinicaId) throw new VetError('Sessão expirada.', 401, 'SESSAO_EXPIRADA');
    if (u.status === 'BLOQUEADO' || u.clinica.acessoBloqueado) {
      throw new VetError('O acesso está bloqueado. Fale com a equipe Bitzy ou com o administrador da clínica.', 403, 'ACESSO_BLOQUEADO');
    }
    if (u.status !== 'ATIVO') throw new VetError('Sessão expirada.', 401, 'SESSAO_EXPIRADA');

    req.vet = { usuarioId: u.id, clinicaId: u.clinicaId, papel: u.papel, nome: u.nome, crmv: u.crmv, crmvUf: u.crmvUf };
    next();
  } catch (e) {
    next(e);
  }
}

/** Só o administrador da clínica passa (equipe, dados da clínica, configurações sensíveis). */
function exigirAdminClinica(req, res, next) {
  if (req.vet?.papel !== 'ADMIN_CLINICA') {
    return next(new VetError('Apenas o administrador da clínica pode fazer isso.', 403, 'SEM_PERMISSAO'));
  }
  next();
}

module.exports = authVet;
module.exports.exigirAdminClinica = exigirAdminClinica;
