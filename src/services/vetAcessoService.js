// src/services/vetAcessoService.js
// Gestão do ACESSO das clínicas/veterinários ao portal + monitoramento e métricas, para o admin do CRM.
// Chamado só por rotas /internal (chave servidor-a-servidor). O admin NÃO vê conteúdo clínico: só contagens.
const crypto = require('crypto');
const prisma = require('../config/database');
const env = require('../config/env');
const emailService = require('./emailService');
const { AppError } = require('../middlewares/errorHandler');

const CONVITE_VALIDADE_MS = 7 * 24 * 60 * 60 * 1000;
const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');
const novoToken = () => crypto.randomBytes(32).toString('base64url');
const emailNorm = (e) => String(e).trim().toLowerCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function statusDoAcesso(u) {
  if (u.status === 'CONVIDADO' && (!u.conviteExpiraEm || u.conviteExpiraEm < new Date())) return 'CONVITE_EXPIRADO';
  return u.status;
}
const serializarUsuario = (u) => ({
  usuarioId: u.id, nome: u.nome, email: u.email, papel: u.papel, status: statusDoAcesso(u),
  crmv: u.crmv, crmvUf: u.crmvUf, conviteEnviadoEm: u.conviteEnviadoEm,
  conviteExpiraEm: u.status === 'CONVIDADO' ? u.conviteExpiraEm : null, ultimoLoginEm: u.ultimoLoginEm,
});
const USUARIO_SELECT = { id: true, nome: true, email: true, papel: true, status: true, crmv: true, crmvUf: true, conviteEnviadoEm: true, conviteExpiraEm: true, ultimoLoginEm: true };

const BASICOS = ['nome', 'tipo', 'cnpjCpf', 'telefone', 'emailContato', 'cidade', 'estado'];

class VetAcessoService {
  async _clinica(id) {
    const c = await prisma.clinica.findUnique({ where: { id } });
    if (!c) throw new AppError('Clínica não encontrada.', 404);
    return c;
  }

  /**
   * Cria (ou reenvia) o convite de um usuário da clínica. Usado pelo admin (1º administrador)
   * e pela própria clínica (equipe). O link sai UMA vez, aqui. Falha de e-mail não derruba: o link pode ser copiado.
   */
  async emitirConvite(clinica, { nome, email, papel = 'ADMIN_CLINICA' }, criadoPor) {
    const emailFinal = emailNorm(email);
    const existente = await prisma.vetUsuario.findUnique({ where: { email: emailFinal } });
    if (existente && existente.clinicaId !== clinica.id) throw new AppError('Este e-mail já é usado em outra clínica.', 409, 'EMAIL_EM_USO');
    if (existente?.status === 'ATIVO') throw new AppError('Este e-mail já tem acesso ativo.', 409, 'ACESSO_JA_ATIVO');
    if (existente?.status === 'BLOQUEADO') throw new AppError('O acesso está bloqueado. Reative antes de enviar novo convite.', 409, 'ACESSO_BLOQUEADO');

    const token = novoToken();
    const agora = new Date();
    const dados = {
      nome: String(nome).trim(), email: emailFinal, papel, status: 'CONVIDADO',
      conviteTokenHash: sha256(token), conviteExpiraEm: new Date(agora.getTime() + CONVITE_VALIDADE_MS), conviteEnviadoEm: agora, criadoPor: criadoPor ?? null,
    };
    const usuario = existente
      ? await prisma.vetUsuario.update({ where: { id: existente.id }, data: dados, select: USUARIO_SELECT })
      : await prisma.vetUsuario.create({ data: { clinicaId: clinica.id, ...dados }, select: USUARIO_SELECT });

    const conviteUrl = `${env.vetPortalUrl}/primeiro-acesso?token=${encodeURIComponent(token)}`;
    let emailEnviado = true;
    try {
      await emailService.sendVetConvite(emailFinal, dados.nome, clinica.nome, conviteUrl);
    } catch (err) {
      emailEnviado = false;
      console.error('[VetAcesso] Falha ao enviar e-mail de convite:', err.message);
    }
    return { acesso: serializarUsuario(usuario), conviteUrl, emailEnviado };
  }

  async criarClinica({ nome, tipo = 'CLINICA', cnpjCpf, telefone, emailContato, cidade, estado, responsavelNome, responsavelEmail }, criadoPor) {
    const clinica = await prisma.clinica.create({
      data: {
        nome: String(nome).trim(), tipo, cnpjCpf: cnpjCpf?.trim() || null, telefone: telefone?.trim() || null, emailContato: emailContato?.trim() || null,
        cidade: cidade?.trim() || null, estado: estado?.trim()?.toUpperCase() || null,
        // Começa fora da busca do app até o cadastro estar completo (a própria clínica liga em Configurações).
        perfilPublico: false,
      },
    });
    try {
      const convite = await this.emitirConvite(clinica, { nome: responsavelNome, email: responsavelEmail, papel: 'ADMIN_CLINICA' }, criadoPor);
      return { clinica: await this._resumo(clinica.id), ...convite };
    } catch (e) {
      await prisma.clinica.delete({ where: { id: clinica.id } }).catch(() => {}); // não deixa clínica órfã sem acesso
      throw e;
    }
  }

  async listar({ busca, situacao, pagina = 1, porPagina = 20 } = {}) {
    const where = {};
    if (busca) where.OR = [{ nome: { contains: String(busca), mode: 'insensitive' } }, { cidade: { contains: String(busca), mode: 'insensitive' } }, { usuarios: { some: { email: { contains: String(busca).toLowerCase() } } } }];
    if (situacao === 'ativa') where.ativo = true;
    if (situacao === 'inativa') where.ativo = false;
    if (situacao === 'bloqueada') where.acessoBloqueado = true;
    const skip = (Math.max(1, Number(pagina)) - 1) * Number(porPagina);
    const [total, itens] = await Promise.all([
      prisma.clinica.count({ where }),
      prisma.clinica.findMany({
        where, orderBy: { createdAt: 'desc' }, skip, take: Number(porPagina),
        include: { usuarios: { orderBy: { createdAt: 'asc' }, take: 1, select: USUARIO_SELECT }, _count: { select: { pacientes: true, usuarios: true } } },
      }),
    ]);
    return {
      total,
      itens: itens.map((c) => ({
        id: c.id, nome: c.nome, tipo: c.tipo, cidade: c.cidade, estado: c.estado, ativo: c.ativo, acessoBloqueado: c.acessoBloqueado, createdAt: c.createdAt,
        pacientes: c._count.pacientes, usuarios: c._count.usuarios, responsavel: c.usuarios[0] ? serializarUsuario(c.usuarios[0]) : null,
      })),
    };
  }

  async _resumo(id) {
    const c = await this._clinica(id);
    return { id: c.id, nome: c.nome, tipo: c.tipo, cnpjCpf: c.cnpjCpf, telefone: c.telefone, emailContato: c.emailContato, cidade: c.cidade, estado: c.estado, ativo: c.ativo, acessoBloqueado: c.acessoBloqueado, perfilPublico: c.perfilPublico, createdAt: c.createdAt };
  }

  async detalhar(id) {
    const c = await this._clinica(id);
    const [usuarios, pacientes, noApp, registros30, agend30, pendentes, ultReg, ultAg, disp, primeiroReg] = await Promise.all([
      prisma.vetUsuario.findMany({ where: { clinicaId: id }, orderBy: { createdAt: 'asc' }, select: USUARIO_SELECT }),
      prisma.paciente.count({ where: { clinicaId: id } }),
      prisma.vinculoPaciente.count({ where: { status: 'ATIVO', paciente: { clinicaId: id } } }),
      prisma.registroClinico.count({ where: { clinicaId: id, status: 'FECHADO', fechadoEm: { gte: new Date(Date.now() - 30 * 86400000) } } }),
      prisma.agendamentoVet.count({ where: { clinicaId: id, criadoEm: { gte: new Date(Date.now() - 30 * 86400000) } } }),
      prisma.agendamentoVet.count({ where: { clinicaId: id, status: 'SOLICITADO' } }),
      prisma.registroClinico.aggregate({ where: { clinicaId: id }, _max: { atualizadoEm: true } }),
      prisma.agendamentoVet.aggregate({ where: { clinicaId: id }, _max: { atualizadoEm: true } }),
      prisma.disponibilidadeVet.count({ where: { clinicaId: id } }),
      prisma.registroClinico.count({ where: { clinicaId: id } }),
    ]);
    const ultimoLogin = usuarios.map((u) => u.ultimoLoginEm).filter(Boolean);
    const datas = [ultReg._max.atualizadoEm, ultAg._max.atualizadoEm, ...ultimoLogin].filter(Boolean);
    const ativos = usuarios.filter((u) => u.status === 'ATIVO');
    return {
      clinica: await this._resumo(id),
      usuarios: usuarios.map(serializarUsuario),
      atividade: { pacientes, pacientesNoApp: noApp, registrosUltimos30Dias: registros30, agendamentosUltimos30Dias: agend30, pedidosPendentes: pendentes, ultimaAtividadeEm: datas.length ? new Date(Math.max(...datas.map((d) => d.getTime()))) : null },
      checklist: [
        { chave: 'acesso', titulo: 'Acesso ativado', feito: ativos.length > 0 },
        { chave: 'perfil', titulo: 'Endereço e contato preenchidos', feito: Boolean(c.logradouro && c.cidade && c.telefone) },
        { chave: 'crmv', titulo: 'CRMV informado', feito: ativos.some((u) => u.crmv) },
        { chave: 'agenda', titulo: 'Horários de atendimento definidos', feito: disp > 0 },
        { chave: 'publico', titulo: 'Visível na busca do app', feito: c.perfilPublico && c.ativo },
        { chave: 'paciente', titulo: 'Primeiro paciente cadastrado', feito: pacientes > 0 },
        { chave: 'registro', titulo: 'Primeiro registro no prontuário', feito: primeiroReg > 0 },
      ],
    };
  }

  async atualizarClinica(id, body) {
    await this._clinica(id);
    const dados = {};
    for (const k of BASICOS) if (Object.prototype.hasOwnProperty.call(body, k)) dados[k] = typeof body[k] === 'string' ? body[k].trim() || null : body[k];
    if (dados.nome === null) throw new AppError('Informe o nome.', 400);
    if (dados.tipo && !['CLINICA', 'AUTONOMO'].includes(dados.tipo)) throw new AppError('Tipo inválido.', 400);
    if (dados.estado) dados.estado = String(dados.estado).toUpperCase();
    await prisma.clinica.update({ where: { id }, data: dados });
    return this._resumo(id);
  }

  async alterarSituacao(id, ativo) {
    await this._clinica(id);
    await prisma.clinica.update({ where: { id }, data: { ativo } });
    return this._resumo(id);
  }

  async alterarAcesso(id, bloqueado) {
    await this._clinica(id);
    if (bloqueado) {
      const usuarios = await prisma.vetUsuario.findMany({ where: { clinicaId: id }, select: { id: true } });
      await prisma.$transaction([
        prisma.clinica.update({ where: { id }, data: { acessoBloqueado: true } }),
        prisma.vetRefreshToken.updateMany({ where: { usuarioId: { in: usuarios.map((u) => u.id) }, revogadoEm: null }, data: { revogadoEm: new Date() } }),
      ]);
    } else {
      await prisma.clinica.update({ where: { id }, data: { acessoBloqueado: false } });
    }
    return this._resumo(id);
  }

  /** Convite do 1º administrador (ou reenvio). A equipe depois é convidada pela própria clínica. */
  async gerarConvite(id, { nome, email }, criadoPor) {
    const clinica = await this._clinica(id);
    return this.emitirConvite(clinica, { nome, email, papel: 'ADMIN_CLINICA' }, criadoPor);
  }

  async revogarConvite(id, usuarioId) {
    const u = await prisma.vetUsuario.findFirst({ where: { id: usuarioId, clinicaId: id } });
    if (!u) throw new AppError('Convite não encontrado.', 404);
    if (u.status !== 'CONVIDADO') throw new AppError('Só dá para revogar um convite ainda não usado. Para acesso ativo, use "Bloquear".', 409);
    await prisma.vetUsuario.delete({ where: { id: u.id } });
    return { ok: true };
  }

  // ── Métricas gerais (admin) ───────────────────────────────────────────────────
  async metricas() {
    const h30 = new Date(Date.now() - 30 * 86400000);
    const h12m = new Date(); h12m.setMonth(h12m.getMonth() - 11); h12m.setDate(1); h12m.setHours(0, 0, 0, 0);
    const [total, ativas, bloqueadas, convitesPendentes, usuariosAtivos, pacientes, noApp, registros30, agend30, pendentes, clinicas12m, ativasRecentes] = await Promise.all([
      prisma.clinica.count(),
      prisma.clinica.count({ where: { ativo: true, acessoBloqueado: false } }),
      prisma.clinica.count({ where: { acessoBloqueado: true } }),
      prisma.vetUsuario.count({ where: { status: 'CONVIDADO', conviteExpiraEm: { gt: new Date() } } }),
      prisma.vetUsuario.count({ where: { status: 'ATIVO' } }),
      prisma.paciente.count(),
      prisma.vinculoPaciente.count({ where: { status: 'ATIVO' } }),
      prisma.registroClinico.count({ where: { status: 'FECHADO', fechadoEm: { gte: h30 } } }),
      prisma.agendamentoVet.count({ where: { criadoEm: { gte: h30 } } }),
      prisma.agendamentoVet.count({ where: { status: 'SOLICITADO' } }),
      prisma.clinica.findMany({ where: { createdAt: { gte: h12m } }, select: { createdAt: true } }),
      prisma.registroClinico.groupBy({ by: ['clinicaId'], where: { criadoEm: { gte: h30 } }, _count: { _all: true }, orderBy: { _count: { clinicaId: 'desc' } }, take: 5 }),
    ]);
    const meses = {};
    for (let i = 0; i < 12; i++) { const d = new Date(h12m); d.setMonth(h12m.getMonth() + i); meses[`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`] = 0; }
    for (const c of clinicas12m) { const k = `${c.createdAt.getFullYear()}-${String(c.createdAt.getMonth() + 1).padStart(2, '0')}`; if (k in meses) meses[k]++; }
    const nomes = ativasRecentes.length ? await prisma.clinica.findMany({ where: { id: { in: ativasRecentes.map((a) => a.clinicaId) } }, select: { id: true, nome: true } }) : [];
    const sem30 = await prisma.clinica.count({ where: { ativo: true, createdAt: { lt: h30 }, registros: { none: { criadoEm: { gte: h30 } } }, agendamentos: { none: { criadoEm: { gte: h30 } } } } });
    return {
      totalClinicas: total, clinicasAtivas: ativas, clinicasBloqueadas: bloqueadas, convitesPendentes, usuariosAtivos,
      totalPacientes: pacientes, pacientesNoApp: noApp, registrosUltimos30Dias: registros30, agendamentosUltimos30Dias: agend30, pedidosPendentes: pendentes,
      clinicasSemAtividade30Dias: sem30,
      crescimentoMensal: Object.entries(meses).map(([mes, novas]) => ({ mes, novas })),
      maisAtivas: ativasRecentes.map((a) => ({ clinicaId: a.clinicaId, nome: nomes.find((n) => n.id === a.clinicaId)?.nome ?? '—', registros: a._count._all })),
    };
  }
}

module.exports = new VetAcessoService();
module.exports.serializarUsuario = serializarUsuario;
module.exports.EMAIL_RE = EMAIL_RE;
