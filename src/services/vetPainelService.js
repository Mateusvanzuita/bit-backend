// src/services/vetPainelService.js
// Dashboard e métricas da própria clínica + caixa de notificações do portal.
const prisma = require('../config/database');
const { VetError } = require('../utils/vetErrors');
const c = require('../utils/vetCommon');
const agenda = require('./vetAgendaService');
const prontuario = require('./vetProntuarioService');

const MIN = 60000;

function inicioDoDiaLocal(clinica, quando = new Date()) {
  const l = new Date(quando.getTime() + clinica.fusoOffsetMin * MIN);
  const dia = `${l.getUTCFullYear()}-${String(l.getUTCMonth() + 1).padStart(2, '0')}-${String(l.getUTCDate()).padStart(2, '0')}`;
  return { dia, inicio: agenda.localParaDate(clinica.fusoOffsetMin, dia, 0), fim: agenda.localParaDate(clinica.fusoOffsetMin, dia, 1440) };
}

const proximoInclude = { paciente: { select: { id: true, nome: true, tutorNome: true, fotoUrl: true } }, veterinario: { select: { id: true, nome: true } }, pet: { select: { id: true, nome: true, foto: true, user: { select: { nome: true } } } } };

class VetPainelService {
  async dashboard(clinicaId, usuario) {
    const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId } });
    const hoje = inicioDoDiaLocal(clinica);
    const mesInicio = new Date(Date.now() - 30 * 86400000);
    const [agendaHoje, pendentes, pacientes, registrosMes, rascunhos, proximos, pedidos, reforcos, disp, comCrmv, qtdPacientes, qtdRegistros] = await Promise.all([
      prisma.agendamentoVet.count({ where: { clinicaId, inicio: { gte: hoje.inicio, lt: hoje.fim }, status: { in: ['AGENDADO', 'CONFIRMADO', 'CONCLUIDO'] } } }),
      prisma.agendamentoVet.count({ where: { clinicaId, status: 'SOLICITADO' } }),
      prisma.paciente.count({ where: { clinicaId, ativo: true } }),
      prisma.registroClinico.count({ where: { clinicaId, status: 'FECHADO', fechadoEm: { gte: mesInicio } } }),
      prisma.registroClinico.count({ where: { clinicaId, status: 'RASCUNHO', veterinarioId: usuario.usuarioId } }),
      prisma.agendamentoVet.findMany({ where: { clinicaId, status: { in: ['AGENDADO', 'CONFIRMADO'] }, fim: { gte: new Date() } }, orderBy: { inicio: 'asc' }, take: 6, include: proximoInclude }),
      prisma.agendamentoVet.findMany({ where: { clinicaId, status: 'SOLICITADO' }, orderBy: { criadoEm: 'asc' }, take: 5, include: proximoInclude }),
      prontuario.reforcosProximos(clinicaId, 30, 6),
      prisma.disponibilidadeVet.count({ where: { clinicaId } }),
      prisma.vetUsuario.count({ where: { clinicaId, status: 'ATIVO', crmv: { not: null } } }),
      prisma.paciente.count({ where: { clinicaId } }),
      prisma.registroClinico.count({ where: { clinicaId } }),
    ]);
    const lista = (a) => ({ id: a.id, tipo: a.tipo, status: a.status, inicio: a.inicio, fim: a.fim, paciente: a.paciente, veterinario: a.veterinario, petApp: !a.paciente && a.pet ? { nome: a.pet.nome, foto: a.pet.foto, tutorNome: a.pet.user?.nome ?? null } : null });
    return {
      resumo: { agendaHoje, pedidosPendentes: pendentes, pacientesAtivos: pacientes, registrosUltimos30Dias: registrosMes, rascunhosAbertos: rascunhos },
      proximos: proximos.map(lista), pedidos: pedidos.map(lista), reforcos,
      checklist: [
        { chave: 'crmv', titulo: 'Informar CRMV e UF', descricao: 'Necessário para assinar registros e receitas.', feito: comCrmv > 0, rota: '/configuracoes' },
        { chave: 'perfil', titulo: 'Completar endereço e contato', descricao: 'Para os tutores encontrarem a clínica no app.', feito: Boolean(clinica.logradouro && clinica.cidade && clinica.telefone), rota: '/configuracoes' },
        { chave: 'agenda', titulo: 'Definir horários de atendimento', descricao: 'Libera pedidos de consulta pelo app.', feito: disp > 0, rota: '/agenda' },
        { chave: 'publico', titulo: 'Aparecer na busca do app', feito: clinica.perfilPublico, rota: '/configuracoes' },
        { chave: 'paciente', titulo: 'Cadastrar o primeiro paciente', feito: qtdPacientes > 0, rota: '/pacientes' },
        { chave: 'registro', titulo: 'Fazer o primeiro registro no prontuário', feito: qtdRegistros > 0, rota: '/prontuarios' },
      ],
    };
  }

  async metricas(clinicaId, query) {
    const dias = Math.min(180, Math.max(7, parseInt(query.dias, 10) || 30));
    const de = new Date(Date.now() - dias * 86400000);
    const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId } });
    const [registros, agendamentos, novosPacientes, noApp, tutorPedidos, vacinasAplicadas] = await Promise.all([
      prisma.registroClinico.findMany({ where: { clinicaId, status: 'FECHADO', fechadoEm: { gte: de } }, select: { fechadoEm: true, tipo: true } }),
      prisma.agendamentoVet.groupBy({ by: ['status'], where: { clinicaId, criadoEm: { gte: de } }, _count: { _all: true } }),
      prisma.paciente.count({ where: { clinicaId, createdAt: { gte: de } } }),
      prisma.vinculoPaciente.count({ where: { status: 'ATIVO', paciente: { clinicaId } } }),
      prisma.agendamentoVet.count({ where: { clinicaId, origem: 'TUTOR', criadoEm: { gte: de } } }),
      prisma.vacinaPaciente.count({ where: { clinicaId, criadoEm: { gte: de } } }),
    ]);
    const porDia = {};
    for (let i = dias - 1; i >= 0; i--) { const d = new Date(Date.now() - i * 86400000 + clinica.fusoOffsetMin * MIN); porDia[d.toISOString().slice(0, 10)] = 0; }
    const porTipo = {};
    for (const r of registros) {
      const k = new Date(r.fechadoEm.getTime() + clinica.fusoOffsetMin * MIN).toISOString().slice(0, 10);
      if (k in porDia) porDia[k]++;
      porTipo[r.tipo] = (porTipo[r.tipo] ?? 0) + 1;
    }
    return {
      dias, totalAtendimentos: registros.length, novosPacientes, pacientesNoApp: noApp, pedidosDoApp: tutorPedidos, vacinasAplicadas,
      atendimentosPorDia: Object.entries(porDia).map(([dia, total]) => ({ dia, total })),
      atendimentosPorTipo: Object.entries(porTipo).map(([tipo, total]) => ({ tipo, total })).sort((a, b) => b.total - a.total),
      agendamentosPorStatus: agendamentos.map((a) => ({ status: a.status, total: a._count._all })),
    };
  }

  // ── Notificações do portal (caixa compartilhada pela clínica) ────────────────
  async listarNotificacoes(clinicaId, query) {
    const { skip, take, pagina, porPagina } = c.paginacao(query, { padrao: 30 });
    const where = { clinicaId, ...(query.naoLidas === 'true' ? { lida: false } : {}) };
    const [total, itens, naoLidas] = await Promise.all([
      prisma.notificacaoVet.count({ where }),
      prisma.notificacaoVet.findMany({ where, orderBy: { criadaEm: 'desc' }, skip, take }),
      prisma.notificacaoVet.count({ where: { clinicaId, lida: false } }),
    ]);
    return { itens, total, naoLidas, pagina, porPagina };
  }

  async contarNaoLidas(clinicaId) {
    return { naoLidas: await prisma.notificacaoVet.count({ where: { clinicaId, lida: false } }) };
  }

  async marcarLida(clinicaId, id) {
    const r = await prisma.notificacaoVet.updateMany({ where: { id: String(id), clinicaId }, data: { lida: true, lidaEm: new Date() } });
    if (!r.count) throw new VetError('Notificação não encontrada.', 404, 'NAO_ENCONTRADO');
    return { ok: true };
  }

  async marcarTodasLidas(clinicaId) {
    await prisma.notificacaoVet.updateMany({ where: { clinicaId, lida: false }, data: { lida: true, lidaEm: new Date() } });
    return { ok: true };
  }
}

module.exports = new VetPainelService();
