// src/services/vetAuthService.js
// Autenticação do portal do veterinário/clínica: convite, primeiro acesso, login, refresh (rotativo), logout, recuperação de senha.
// Mesmo desenho dos portais da ONG e do pet shop, com tabelas e segredo próprios. Vários usuários por clínica.
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const prisma = require('../config/database');
const env = require('../config/env');
const emailService = require('./emailService');
const { VetError } = require('../utils/vetErrors');

const RESET_VALIDADE_MS = 60 * 60 * 1000; // 1 hora
const GRACE_REFRESH_MS = 10 * 1000;        // duas abas renovando juntas não derrubam a sessão
const BCRYPT_COST = 12;
// Hash fictício: gasta o mesmo tempo quando o e-mail não existe (evita descobrir e-mails pelo tempo de resposta).
const HASH_FALSO = '$2a$12$C6UzMDM.H6dfI/f/IKcEeO5b1Z5kq1p2kZ6rjkYQmQZs4xWmJ5J9u';

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');
const novoToken = () => crypto.randomBytes(32).toString('base64url');
const normEmail = (e) => String(e || '').trim().toLowerCase();
const TOKEN_FORMATO = /^[A-Za-z0-9_-]{20,100}$/;

const MSG_CREDENCIAIS = 'E-mail ou senha incorretos.';
const MSG_LINK = 'Este link é inválido ou já foi usado.';

function validarSenha(senha) {
  if (typeof senha !== 'string' || senha.length < 8) {
    throw new VetError('A senha precisa ter pelo menos 8 caracteres.', 400, 'SENHA_FRACA');
  }
  if (senha.length > 72) throw new VetError('A senha pode ter no máximo 72 caracteres.', 400, 'SENHA_FRACA');
  if (!/[A-Za-z]/.test(senha) || !/\d/.test(senha)) {
    throw new VetError('Use letras e números na senha.', 400, 'SENHA_FRACA');
  }
}

function assinarAcesso(usuario) {
  if (!env.vetPortal?.jwtSecret) throw new VetError('Serviço indisponível.', 503, 'CONFIG');
  return jwt.sign({ type: 'vet', clinicaId: usuario.clinicaId }, env.vetPortal.jwtSecret, {
    subject: usuario.id,
    expiresIn: env.vetPortal.accessTtl,
    issuer: 'bitzy-vet',
    algorithm: 'HS256',
  });
}

const incluirClinica = {
  clinica: { select: { id: true, nome: true, tipo: true, logoUrl: true, ativo: true, acessoBloqueado: true } },
};

const serializarClinica = (c) => ({ id: c.id, nome: c.nome, tipo: c.tipo, logoUrl: c.logoUrl, ativo: c.ativo });

const serializarSessao = (u) => ({
  usuario: { id: u.id, nome: u.nome, email: u.email, papel: u.papel, crmv: u.crmv, crmvUf: u.crmvUf, assinaturaUrl: u.assinaturaUrl },
  clinica: serializarClinica(u.clinica),
});

// O bloqueio é do ACESSO (feito pelo admin ou pelo administrador da clínica). Clínica fora da busca do app (ativo=false) ainda entra no portal.
const bloqueado = (u) => u.status === 'BLOQUEADO' || Boolean(u.clinica?.acessoBloqueado);
const erroBloqueio = () =>
  new VetError('O acesso está bloqueado. Fale com a equipe Bitzy ou com o administrador da clínica.', 403, 'ACESSO_BLOQUEADO');

async function emitirRefresh(usuarioId, familiaId = crypto.randomUUID()) {
  const raw = novoToken();
  const dias = env.vetPortal?.refreshTtlDias ?? 30;
  await prisma.vetRefreshToken.create({
    data: { usuarioId, familiaId, tokenHash: sha256(raw), expiraEm: new Date(Date.now() + dias * 86400000) },
  });
  return raw;
}

class VetAuthService {
  // ── Convite ───────────────────────────────────────────────────────────────
  async _conviteValido(token) {
    if (!TOKEN_FORMATO.test(String(token || ''))) throw new VetError(MSG_LINK, 404, 'CONVITE_INVALIDO');
    const u = await prisma.vetUsuario.findUnique({
      where: { conviteTokenHash: sha256(token) },
      include: incluirClinica,
    });
    if (!u || u.status !== 'CONVIDADO') throw new VetError(MSG_LINK, 404, 'CONVITE_INVALIDO');
    if (!u.conviteExpiraEm || u.conviteExpiraEm < new Date()) {
      throw new VetError('Este convite expirou. Peça um novo à equipe Bitzy.', 410, 'CONVITE_EXPIRADO');
    }
    return u;
  }

  async consultarConvite(token) {
    const u = await this._conviteValido(token);
    return { email: u.email, nome: u.nome, clinicaNome: u.clinica.nome };
  }

  async primeiroAcesso(token, senha) {
    validarSenha(senha);
    const u = await this._conviteValido(token);
    const senhaHash = await bcrypt.hash(senha, BCRYPT_COST);
    // Atômico: se dois cliques/abas usarem o mesmo link, só um passa.
    const r = await prisma.vetUsuario.updateMany({
      where: { id: u.id, status: 'CONVIDADO', conviteTokenHash: sha256(token), conviteExpiraEm: { gt: new Date() } },
      data: { senhaHash, status: 'ATIVO', conviteTokenHash: null, conviteExpiraEm: null },
    });
    if (r.count === 0) throw new VetError(MSG_LINK, 404, 'CONVITE_INVALIDO');
    return { email: u.email };
  }

  // ── Login / sessão ────────────────────────────────────────────────────────
  async login(email, senha) {
    const u = await prisma.vetUsuario.findUnique({ where: { email: normEmail(email) }, include: incluirClinica });
    const ok = await bcrypt.compare(String(senha || ''), u?.senhaHash || HASH_FALSO);
    if (!u || !u.senhaHash || !ok) throw new VetError(MSG_CREDENCIAIS, 401, 'CREDENCIAIS_INVALIDAS');
    // Só depois de acertar a senha dizemos que está bloqueado (não revela e-mails).
    if (bloqueado(u)) throw erroBloqueio();

    await prisma.vetUsuario.update({ where: { id: u.id }, data: { ultimoLoginEm: new Date() } });
    const refreshToken = await emitirRefresh(u.id);
    return { accessToken: assinarAcesso(u), refreshToken, ...serializarSessao(u) };
  }

  async refresh(rawToken) {
    const nao = () => new VetError('Sessão expirada.', 401, 'SESSAO_EXPIRADA');
    if (!rawToken || !TOKEN_FORMATO.test(rawToken)) throw nao();

    const t = await prisma.vetRefreshToken.findUnique({
      where: { tokenHash: sha256(rawToken) },
      include: { usuario: { include: incluirClinica } },
    });
    if (!t || t.revogadoEm || t.expiraEm < new Date()) throw nao();

    if (t.usadoEm) {
      // Token já trocado. Logo depois: provável corrida entre abas (só recusa). Muito depois: reuso suspeito → derruba a sessão.
      if (Date.now() - t.usadoEm.getTime() > GRACE_REFRESH_MS) await this._revogarFamilia(t.familiaId);
      throw nao();
    }
    if (bloqueado(t.usuario) || t.usuario.status !== 'ATIVO') {
      await this._revogarFamilia(t.familiaId);
      throw erroBloqueio();
    }

    // Rotação atômica: só uma requisição consegue "gastar" este token.
    const r = await prisma.vetRefreshToken.updateMany({
      where: { id: t.id, usadoEm: null, revogadoEm: null },
      data: { usadoEm: new Date() },
    });
    if (r.count === 0) throw nao();

    const refreshToken = await emitirRefresh(t.usuarioId, t.familiaId);
    return { accessToken: assinarAcesso(t.usuario), refreshToken };
  }

  async _revogarFamilia(familiaId) {
    await prisma.vetRefreshToken.updateMany({ where: { familiaId, revogadoEm: null }, data: { revogadoEm: new Date() } });
  }

  async logout(rawToken) {
    if (!rawToken || !TOKEN_FORMATO.test(rawToken)) return;
    const t = await prisma.vetRefreshToken.findUnique({ where: { tokenHash: sha256(rawToken) } });
    if (t) await this._revogarFamilia(t.familiaId);
  }

  async me(usuarioId) {
    const u = await prisma.vetUsuario.findUnique({ where: { id: usuarioId }, include: incluirClinica });
    if (!u) throw new VetError('Sessão expirada.', 401, 'SESSAO_EXPIRADA');
    if (bloqueado(u)) throw erroBloqueio();
    return serializarSessao(u);
  }

  // ── Recuperação de senha ──────────────────────────────────────────────────
  // Resposta SEMPRE igual (existindo ou não o e-mail), para não revelar quem tem acesso.
  async esqueciSenha(email) {
    const u = await prisma.vetUsuario.findUnique({ where: { email: normEmail(email) } });
    if (!u || u.status !== 'ATIVO') return;

    const raw = novoToken();
    await prisma.$transaction([
      prisma.vetResetToken.deleteMany({ where: { usuarioId: u.id, usadoEm: null } }),
      prisma.vetResetToken.create({
        data: { usuarioId: u.id, tokenHash: sha256(raw), expiraEm: new Date(Date.now() + RESET_VALIDADE_MS) },
      }),
    ]);
    const link = `${env.vetPortalUrl}/redefinir-senha?token=${raw}`;
    try {
      await emailService.sendVetResetSenha(u.email, u.nome, link);
    } catch (e) {
      console.error('Falha ao enviar e-mail de redefinição (vet):', e.message);
    }
  }

  async redefinirSenha(token, senha) {
    validarSenha(senha);
    const invalido = () => new VetError('Este link é inválido ou expirou. Peça um novo.', 410, 'RESET_INVALIDO');
    if (!TOKEN_FORMATO.test(String(token || ''))) throw invalido();

    const t = await prisma.vetResetToken.findUnique({
      where: { tokenHash: sha256(token) },
      include: { usuario: true },
    });
    if (!t || t.usadoEm || t.expiraEm < new Date() || t.usuario.status !== 'ATIVO') throw invalido();

    const senhaHash = await bcrypt.hash(senha, BCRYPT_COST);
    const r = await prisma.vetResetToken.updateMany({
      where: { id: t.id, usadoEm: null, expiraEm: { gt: new Date() } },
      data: { usadoEm: new Date() },
    });
    if (r.count === 0) throw invalido();

    await prisma.$transaction([
      prisma.vetUsuario.update({ where: { id: t.usuarioId }, data: { senhaHash } }),
      // Trocou a senha: todas as sessões abertas caem.
      prisma.vetRefreshToken.updateMany({ where: { usuarioId: t.usuarioId, revogadoEm: null }, data: { revogadoEm: new Date() } }),
    ]);
  }
}

module.exports = new VetAuthService();
module.exports.sha256 = sha256;
module.exports.HASH_FALSO = HASH_FALSO;
