// src/services/vetEquipeService.js
// Equipe da clínica (só ADMIN_CLINICA): convidar, bloquear, trocar papel. Reusa o convite do admin.
const prisma = require('../config/database');
const { VetError } = require('../utils/vetErrors');
const c = require('../utils/vetCommon');
const acesso = require('./vetAcessoService');

const SELECT = { id: true, nome: true, email: true, papel: true, status: true, crmv: true, crmvUf: true, conviteEnviadoEm: true, conviteExpiraEm: true, ultimoLoginEm: true };

async function adminsAtivos(clinicaId, exceto = null) {
  return prisma.vetUsuario.count({ where: { clinicaId, papel: 'ADMIN_CLINICA', status: 'ATIVO', ...(exceto ? { id: { not: exceto } } : {}) } });
}

class VetEquipeService {
  async listar(clinicaId) {
    const us = await prisma.vetUsuario.findMany({ where: { clinicaId }, orderBy: { createdAt: 'asc' }, select: SELECT });
    return { itens: us.map(acesso.serializarUsuario) };
  }

  async convidar(clinicaId, usuario, body) {
    const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId } });
    const nome = c.texto(body.nome, { label: 'o nome', min: 2, max: 120, obrigatorio: true });
    const email = c.email(body.email, { obrigatorio: true });
    const papel = c.opcao(body.papel, ['ADMIN_CLINICA', 'VETERINARIO'], { label: 'O papel', padrao: 'VETERINARIO' });
    if ((await prisma.vetUsuario.count({ where: { clinicaId } })) >= 50) throw c.falha('Limite de 50 pessoas na equipe.');
    try {
      const r = await acesso.emitirConvite(clinica, { nome, email, papel }, usuario.usuarioId);
      await c.auditar(clinicaId, usuario.usuarioId, 'CONVIDAR', 'equipe', r.acesso.usuarioId);
      return r;
    } catch (e) {
      if (e.statusCode) throw new VetError(e.message, e.statusCode, e.code || 'ERRO'); // erros do serviço de acesso viram erro do portal
      throw e;
    }
  }

  async revogarConvite(clinicaId, usuario, id) {
    const u = await prisma.vetUsuario.findFirst({ where: { id: String(id), clinicaId } });
    if (!u) throw new VetError('Convite não encontrado.', 404, 'NAO_ENCONTRADO');
    if (u.status !== 'CONVIDADO') throw new VetError('Só dá para revogar convites ainda não usados.', 409, 'ESTADO_INVALIDO');
    await prisma.vetUsuario.delete({ where: { id: u.id } });
    return { ok: true };
  }

  async alterarStatus(clinicaId, usuario, id, bloqueado) {
    const u = await prisma.vetUsuario.findFirst({ where: { id: String(id), clinicaId } });
    if (!u) throw new VetError('Pessoa não encontrada.', 404, 'NAO_ENCONTRADO');
    if (u.id === usuario.usuarioId) throw new VetError('Você não pode bloquear o próprio acesso.', 409, 'ESTADO_INVALIDO');
    if (bloqueado) {
      if (u.papel === 'ADMIN_CLINICA' && u.status === 'ATIVO' && (await adminsAtivos(clinicaId, u.id)) === 0) {
        throw new VetError('A clínica precisa de pelo menos um administrador ativo.', 409, 'ESTADO_INVALIDO');
      }
      await prisma.$transaction([
        prisma.vetUsuario.update({ where: { id: u.id }, data: { status: 'BLOQUEADO', conviteTokenHash: null, conviteExpiraEm: null } }),
        prisma.vetRefreshToken.updateMany({ where: { usuarioId: u.id, revogadoEm: null }, data: { revogadoEm: new Date() } }),
      ]);
    } else {
      if (u.status !== 'BLOQUEADO') throw new VetError('Este acesso não está bloqueado.', 409, 'ESTADO_INVALIDO');
      await prisma.vetUsuario.update({ where: { id: u.id }, data: { status: u.senhaHash ? 'ATIVO' : 'CONVIDADO' } });
    }
    await c.auditar(clinicaId, usuario.usuarioId, bloqueado ? 'BLOQUEAR' : 'DESBLOQUEAR', 'equipe', u.id);
    return this.listar(clinicaId);
  }

  async alterarPapel(clinicaId, usuario, id, papel) {
    const novo = c.opcao(papel, ['ADMIN_CLINICA', 'VETERINARIO'], { label: 'O papel', obrigatorio: true });
    const u = await prisma.vetUsuario.findFirst({ where: { id: String(id), clinicaId } });
    if (!u) throw new VetError('Pessoa não encontrada.', 404, 'NAO_ENCONTRADO');
    if (u.papel === 'ADMIN_CLINICA' && novo !== 'ADMIN_CLINICA' && u.status === 'ATIVO' && (await adminsAtivos(clinicaId, u.id)) === 0) {
      throw new VetError('A clínica precisa de pelo menos um administrador ativo.', 409, 'ESTADO_INVALIDO');
    }
    await prisma.vetUsuario.update({ where: { id: u.id }, data: { papel: novo } });
    await c.auditar(clinicaId, usuario.usuarioId, 'ALTERAR_PAPEL', 'equipe', u.id);
    return this.listar(clinicaId);
  }
}

module.exports = new VetEquipeService();
