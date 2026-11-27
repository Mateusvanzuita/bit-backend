// src/services/vetAgendaService.js
// Agenda da clínica: horários livres, agendamentos criados pela clínica, resposta aos pedidos do tutor e atendimento.
// Fuso: cada clínica tem `fusoOffsetMin` (Brasil/Brasília = -180). Horários de atendimento são guardados em minutos do dia local.
const prisma = require('../config/database');
const { VetError } = require('../utils/vetErrors');
const c = require('../utils/vetCommon');

const TIPOS = ['CONSULTA', 'RETORNO', 'VACINACAO', 'EXAME', 'CIRURGIA', 'OUTRO'];
const ATIVOS = ['SOLICITADO', 'AGENDADO', 'CONFIRMADO', 'REMARCACAO_PROPOSTA']; // ocupam o horário
const FINAIS = ['CONCLUIDO', 'CANCELADO', 'FALTOU', 'RECUSADO'];
const MIN = 60 * 1000;

const TITULO_TIPO = { CONSULTA: 'Consulta', RETORNO: 'Retorno', VACINACAO: 'Vacinação', EXAME: 'Exame', CIRURGIA: 'Cirurgia', OUTRO: 'Atendimento' };

// ── Tempo ─────────────────────────────────────────────────────────────────────
/** "2026-11-20" + minutos do dia local → Date (UTC). */
function localParaDate(offsetMin, dia, minutos) {
  const [y, m, d] = dia.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, minutos) - offsetMin * MIN);
}
const diaSemanaLocal = (offsetMin, date) => new Date(date.getTime() + offsetMin * MIN).getUTCDay();
const DIA_RE = /^\d{4}-\d{2}-\d{2}$/;

function formatarDataHora(offsetMin, date) {
  const l = new Date(date.getTime() + offsetMin * MIN);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(l.getUTCDate())}/${p(l.getUTCMonth() + 1)} às ${p(l.getUTCHours())}:${p(l.getUTCMinutes())}`;
}

const sobrepoe = (aIni, aFim, bIni, bFim) => aIni < bFim && aFim > bIni;

// ── Horários livres ───────────────────────────────────────────────────────────
/**
 * Slots livres de um dia. Sem veterinarioId: união de todos os profissionais ativos (um slot por horário, com o 1º livre).
 * `ignorarAgendamentoId` permite reaproveitar o próprio horário ao editar/aceitar.
 */
async function horariosLivres(clinica, dia, { veterinarioId = null, duracaoMin = null, ignorarAgendamentoId = null } = {}) {
  if (!DIA_RE.test(String(dia))) throw c.falha('Data inválida. Use AAAA-MM-DD.');
  const off = clinica.fusoOffsetMin;
  const duracao = duracaoMin || clinica.duracaoPadraoMin;
  const inicioDia = localParaDate(off, dia, 0);
  const fimDia = localParaDate(off, dia, 24 * 60);
  const dow = diaSemanaLocal(off, inicioDia);

  const disps = await prisma.disponibilidadeVet.findMany({
    where: { clinicaId: clinica.id, diaSemana: dow, ...(veterinarioId ? { veterinarioId } : {}), veterinario: { status: 'ATIVO' } },
    orderBy: { inicioMin: 'asc' },
  });
  if (!disps.length) return [];

  const [ocupados, bloqueios] = await Promise.all([
    prisma.agendamentoVet.findMany({
      where: { clinicaId: clinica.id, status: { in: ATIVOS }, inicio: { lt: fimDia }, fim: { gt: inicioDia }, ...(ignorarAgendamentoId ? { id: { not: ignorarAgendamentoId } } : {}) },
      select: { veterinarioId: true, inicio: true, fim: true },
    }),
    prisma.bloqueioAgenda.findMany({ where: { clinicaId: clinica.id, inicio: { lt: fimDia }, fim: { gt: inicioDia } } }),
  ]);

  const minimo = new Date(Date.now() + clinica.antecedenciaMinimaHoras * 60 * MIN);
  const porInicio = new Map();
  for (const d of disps) {
    for (let t = d.inicioMin; t + duracao <= d.fimMin; t += duracao) {
      const ini = localParaDate(off, dia, t);
      const fim = new Date(ini.getTime() + duracao * MIN);
      if (ini < minimo) continue;
      const bloqueado = bloqueios.some((b) => (!b.veterinarioId || b.veterinarioId === d.veterinarioId) && sobrepoe(ini, fim, b.inicio, b.fim));
      if (bloqueado) continue;
      const ocupado = ocupados.some((o) => o.veterinarioId === d.veterinarioId && sobrepoe(ini, fim, o.inicio, o.fim));
      if (ocupado) continue;
      const k = ini.getTime();
      if (!porInicio.has(k)) porInicio.set(k, { inicio: ini.toISOString(), fim: fim.toISOString(), veterinarioId: d.veterinarioId });
    }
  }
  return [...porInicio.values()].sort((a, b) => a.inicio.localeCompare(b.inicio));
}

async function conflito(clinicaId, veterinarioId, inicio, fim, ignorarId = null) {
  if (!veterinarioId) return null;
  return prisma.agendamentoVet.findFirst({
    where: { clinicaId, veterinarioId, status: { in: ATIVOS }, inicio: { lt: fim }, fim: { gt: inicio }, ...(ignorarId ? { id: { not: ignorarId } } : {}) },
    select: { id: true, inicio: true },
  });
}

async function profissionalDaClinica(clinicaId, id) {
  if (!id) return null;
  const u = await prisma.vetUsuario.findFirst({ where: { id: String(id), clinicaId, status: 'ATIVO' }, select: { id: true, nome: true } });
  if (!u) throw c.falha('Profissional inválido.');
  return u;
}

const incluir = {
  paciente: { select: { id: true, nome: true, especie: true, fotoUrl: true, tutorNome: true, tutorTelefone: true } },
  veterinario: { select: { id: true, nome: true } },
  pet: { select: { id: true, nome: true, foto: true, user: { select: { nome: true } } } },
  registro: { select: { id: true, status: true } },
};

function serializar(a) {
  return {
    id: a.id, tipo: a.tipo, status: a.status, origem: a.origem,
    inicio: a.inicio, fim: a.fim, motivo: a.motivo, observacoes: a.observacoes,
    respostaClinica: a.respostaClinica, novoInicioProposto: a.novoInicioProposto, novoFimProposto: a.novoFimProposto,
    confirmadoTutorEm: a.confirmadoTutorEm, canceladoPor: a.canceladoPor, motivoCancelamento: a.motivoCancelamento,
    paciente: a.paciente ?? null,
    // Pedido do app antes de virar paciente: mostra o pet e o tutor do app.
    petApp: !a.paciente && a.pet ? { id: a.pet.id, nome: a.pet.nome, foto: a.pet.foto, tutorNome: a.pet.user?.nome ?? null } : null,
    veterinario: a.veterinario ?? null,
    registroId: a.registro?.id ?? null,
    registroStatus: a.registro?.status ?? null,
  };
}

async function buscar(clinicaId, id) {
  const a = await prisma.agendamentoVet.findFirst({ where: { id: String(id), clinicaId }, include: incluir });
  if (!a) throw new VetError('Agendamento não encontrado.', 404, 'NAO_ENCONTRADO');
  return a;
}

class VetAgendaService {
  horariosLivres(clinica, dia, opts) { return horariosLivres(clinica, dia, opts); }

  async horarios(clinicaId, query) {
    const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId } });
    const veterinarioId = query.veterinarioId ? String(query.veterinarioId) : null;
    return { horarios: await horariosLivres(clinica, query.data, { veterinarioId }) };
  }

  async listar(clinicaId, query) {
    const de = c.data(query.de, { label: 'A data inicial' }) ?? new Date(Date.now() - 7 * 86400000);
    const ate = c.data(query.ate, { label: 'A data final' }) ?? new Date(Date.now() + 31 * 86400000);
    if (ate.getTime() - de.getTime() > 93 * 86400000) throw c.falha('Escolha um período de até 3 meses.');
    const where = { clinicaId, inicio: { gte: de, lt: ate } };
    if (query.veterinarioId) where.veterinarioId = String(query.veterinarioId);
    if (query.status) where.status = String(query.status);
    const itens = await prisma.agendamentoVet.findMany({ where, include: incluir, orderBy: { inicio: 'asc' }, take: 500 });
    return { itens: itens.map(serializar) };
  }

  async obter(clinicaId, id) {
    return { agendamento: serializar(await buscar(clinicaId, id)) };
  }

  /** Pedidos do app ainda sem resposta (inclui os que não têm data futura ainda vencida). */
  async pendentes(clinicaId) {
    const itens = await prisma.agendamentoVet.findMany({
      where: { clinicaId, status: 'SOLICITADO' }, include: incluir, orderBy: { criadoEm: 'asc' }, take: 100,
    });
    return { itens: itens.map(serializar) };
  }

  async criar(clinicaId, usuarioId, body) {
    const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId } });
    const paciente = await c.pacienteDaClinica(clinicaId, body.pacienteId, { id: true, nome: true });
    const tipo = c.opcao(body.tipo, TIPOS, { label: 'O tipo', padrao: 'CONSULTA' });
    const inicio = c.data(body.inicio, { label: 'O horário', obrigatorio: true });
    const fim = c.data(body.fim, { label: 'O horário final' }) ?? new Date(inicio.getTime() + clinica.duracaoPadraoMin * MIN);
    if (fim <= inicio) throw c.falha('O horário final precisa ser depois do inicial.');
    const vetId = (await profissionalDaClinica(clinicaId, body.veterinarioId ?? usuarioId))?.id ?? null;

    if (body.forcar !== true) {
      const cf = await conflito(clinicaId, vetId, inicio, fim);
      if (cf) throw new VetError('Este profissional já tem um atendimento nesse horário.', 409, 'CONFLITO_HORARIO');
    }

    const a = await prisma.agendamentoVet.create({
      data: {
        clinicaId, pacienteId: paciente.id, veterinarioId: vetId, tipo, inicio, fim, status: 'AGENDADO', origem: 'CLINICA',
        observacoes: c.texto(body.observacoes, { label: 'As observações', max: 1000 }),
      },
      include: incluir,
    });
    await c.auditar(clinicaId, usuarioId, 'AGENDAR', 'agendamento', a.id);
    await c.avisarTutor(paciente.id, {
      tipoNovidade: 'AGENDAMENTO', refId: a.id, clinicaNome: clinica.nome,
      titulo: `${TITULO_TIPO[tipo]} agendada`,
      mensagem: `${clinica.nome} agendou ${TITULO_TIPO[tipo].toLowerCase()} de {pet} para ${formatarDataHora(clinica.fusoOffsetMin, inicio)}.`,
      pathKey: '/agendamentos', tipoNotificacao: 'LEMBRETE',
    });
    return { agendamento: serializar(a) };
  }

  async atualizar(clinicaId, usuarioId, id, body) {
    const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId } });
    const atual = await buscar(clinicaId, id);
    if (FINAIS.includes(atual.status)) throw new VetError('Este agendamento já foi encerrado.', 409, 'ESTADO_INVALIDO');
    const data = {};
    if (c.tem(body, 'tipo')) data.tipo = c.opcao(body.tipo, TIPOS, { label: 'O tipo', obrigatorio: true });
    if (c.tem(body, 'observacoes')) data.observacoes = c.texto(body.observacoes, { label: 'As observações', max: 1000 });
    if (c.tem(body, 'veterinarioId')) data.veterinarioId = (await profissionalDaClinica(clinicaId, body.veterinarioId))?.id ?? null;
    let remarcou = false;
    if (c.tem(body, 'inicio')) {
      const inicio = c.data(body.inicio, { label: 'O horário', obrigatorio: true });
      const fim = c.data(body.fim, { label: 'O horário final' }) ?? new Date(inicio.getTime() + (atual.fim - atual.inicio));
      if (fim <= inicio) throw c.falha('O horário final precisa ser depois do inicial.');
      data.inicio = inicio; data.fim = fim;
      remarcou = inicio.getTime() !== atual.inicio.getTime();
      if (remarcou) { data.status = 'AGENDADO'; data.confirmadoTutorEm = null; data.lembretesEnviados = []; }
    }
    const vetFinal = data.veterinarioId !== undefined ? data.veterinarioId : atual.veterinarioId;
    if (data.inicio && body.forcar !== true && (await conflito(clinicaId, vetFinal, data.inicio, data.fim, id))) {
      throw new VetError('Este profissional já tem um atendimento nesse horário.', 409, 'CONFLITO_HORARIO');
    }
    const a = await prisma.agendamentoVet.update({ where: { id }, data, include: incluir });
    if (remarcou && a.pacienteId) {
      await c.avisarTutor(a.pacienteId, {
        tipoNovidade: 'AGENDAMENTO', refId: a.id, clinicaNome: clinica.nome, titulo: 'Horário alterado',
        mensagem: `${clinica.nome} alterou o horário do atendimento de {pet} para ${formatarDataHora(clinica.fusoOffsetMin, a.inicio)}.`,
        pathKey: '/agendamentos', tipoNotificacao: 'LEMBRETE',
      });
    }
    return { agendamento: serializar(a) };
  }

  /** Garante o Paciente (e o vínculo) de um pedido vindo do app: o tutor consentiu ao solicitar. */
  async _garantirPaciente(clinicaId, ag) {
    if (ag.pacienteId) return ag.pacienteId;
    if (!ag.petId) throw new VetError('Este pedido não tem pet.', 409, 'ESTADO_INVALIDO');
    const existente = await prisma.vinculoPaciente.findFirst({ where: { petId: ag.petId, status: 'ATIVO', paciente: { clinicaId } }, select: { pacienteId: true } });
    if (existente) return existente.pacienteId;
    const pet = await prisma.pet.findUnique({ where: { id: ag.petId }, include: { user: { select: { nome: true, email: true } } } });
    if (!pet) throw new VetError('O pet deste pedido não existe mais.', 409, 'ESTADO_INVALIDO');
    const paciente = await prisma.paciente.create({
      data: {
        clinicaId, nome: pet.nome, especie: pet.especie, raca: pet.raca, sexo: pet.sexo, dataNascimento: pet.dataNascimento,
        peso: pet.peso || null, cor: pet.cor, microchip: pet.microchip, castrado: pet.castrado, fotoUrl: pet.foto,
        alergias: pet.alergiasRestricoes ?? [], doencasCronicas: pet.doencasCronicas ?? [],
        tutorNome: pet.user.nome, tutorEmail: pet.user.email,
        vinculos: { create: { petId: pet.id, origem: 'TUTOR' } },
      },
    });
    return paciente.id;
  }

  async aceitar(clinicaId, usuarioId, id, body = {}) {
    const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId } });
    const a = await buscar(clinicaId, id);
    if (a.status !== 'SOLICITADO') throw new VetError('Este pedido já foi respondido.', 409, 'ESTADO_INVALIDO');
    const vetId = (await profissionalDaClinica(clinicaId, body.veterinarioId ?? a.veterinarioId ?? usuarioId))?.id ?? null;
    if (body.forcar !== true && (await conflito(clinicaId, vetId, a.inicio, a.fim, id))) {
      throw new VetError('Este profissional já tem um atendimento nesse horário.', 409, 'CONFLITO_HORARIO');
    }
    const pacienteId = await this._garantirPaciente(clinicaId, a);
    const upd = await prisma.agendamentoVet.update({
      where: { id }, data: { status: 'AGENDADO', veterinarioId: vetId, pacienteId, respostaClinica: c.texto(body.resposta, { label: 'A resposta', max: 500 }) }, include: incluir,
    });
    await c.auditar(clinicaId, usuarioId, 'ACEITAR_PEDIDO', 'agendamento', id);
    await c.avisarTutor(pacienteId, {
      tipoNovidade: 'AGENDAMENTO', refId: id, clinicaNome: clinica.nome, titulo: 'Pedido aceito',
      mensagem: `${clinica.nome} aceitou o pedido para {pet}: ${formatarDataHora(clinica.fusoOffsetMin, a.inicio)}.`,
      pathKey: '/agendamentos', tipoNotificacao: 'LEMBRETE',
    });
    return { agendamento: serializar(upd) };
  }

  async recusar(clinicaId, usuarioId, id, body = {}) {
    const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId } });
    const a = await buscar(clinicaId, id);
    if (a.status !== 'SOLICITADO') throw new VetError('Este pedido já foi respondido.', 409, 'ESTADO_INVALIDO');
    const upd = await prisma.agendamentoVet.update({
      where: { id }, data: { status: 'RECUSADO', respostaClinica: c.texto(body.resposta, { label: 'A resposta', max: 500 }) }, include: incluir,
    });
    await c.auditar(clinicaId, usuarioId, 'RECUSAR_PEDIDO', 'agendamento', id);
    await this._avisarTutorDoPedido(a, clinica, { titulo: 'Pedido não atendido', mensagem: `${clinica.nome} não pôde atender o pedido para {pet}. Escolha outro horário.` });
    return { agendamento: serializar(upd) };
  }

  async propor(clinicaId, usuarioId, id, body) {
    const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId } });
    const a = await buscar(clinicaId, id);
    if (!['SOLICITADO', 'AGENDADO', 'CONFIRMADO'].includes(a.status)) throw new VetError('Não dá para propor outro horário agora.', 409, 'ESTADO_INVALIDO');
    const inicio = c.data(body.inicio, { label: 'O novo horário', obrigatorio: true });
    if (inicio < new Date()) throw c.falha('Escolha um horário no futuro.');
    const fim = new Date(inicio.getTime() + (a.fim - a.inicio));
    const upd = await prisma.agendamentoVet.update({
      where: { id }, data: { status: 'REMARCACAO_PROPOSTA', novoInicioProposto: inicio, novoFimProposto: fim, respostaClinica: c.texto(body.resposta, { label: 'A mensagem', max: 500 }) }, include: incluir,
    });
    await c.auditar(clinicaId, usuarioId, 'PROPOR_HORARIO', 'agendamento', id);
    await this._avisarTutorDoPedido(a, clinica, {
      titulo: 'Novo horário sugerido',
      mensagem: `${clinica.nome} sugere ${formatarDataHora(clinica.fusoOffsetMin, inicio)} para {pet}. Abra o app para aceitar ou recusar.`,
    });
    return { agendamento: serializar(upd) };
  }

  async cancelar(clinicaId, usuarioId, id, body = {}) {
    const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId } });
    const a = await buscar(clinicaId, id);
    if (FINAIS.includes(a.status)) throw new VetError('Este agendamento já foi encerrado.', 409, 'ESTADO_INVALIDO');
    const upd = await prisma.agendamentoVet.update({
      where: { id }, data: { status: 'CANCELADO', canceladoPor: 'CLINICA', canceladoEm: new Date(), motivoCancelamento: c.texto(body.motivo, { label: 'O motivo', max: 500 }) }, include: incluir,
    });
    await c.auditar(clinicaId, usuarioId, 'CANCELAR', 'agendamento', id);
    await this._avisarTutorDoPedido(a, clinica, { titulo: 'Atendimento cancelado', mensagem: `${clinica.nome} cancelou o atendimento de {pet} em ${formatarDataHora(clinica.fusoOffsetMin, a.inicio)}.` });
    return { agendamento: serializar(upd) };
  }

  async marcar(clinicaId, usuarioId, id, status) {
    const a = await buscar(clinicaId, id);
    if (!['AGENDADO', 'CONFIRMADO'].includes(a.status)) throw new VetError('Só dá para encerrar atendimentos agendados.', 409, 'ESTADO_INVALIDO');
    const upd = await prisma.agendamentoVet.update({ where: { id }, data: { status }, include: incluir });
    await c.auditar(clinicaId, usuarioId, status === 'CONCLUIDO' ? 'CONCLUIR' : 'FALTOU', 'agendamento', id);
    return { agendamento: serializar(upd) };
  }

  /** Abre (ou retoma) o registro clínico do atendimento. */
  async iniciarAtendimento(clinicaId, usuarioId, id) {
    const a = await buscar(clinicaId, id);
    if (!a.pacienteId) throw new VetError('Aceite o pedido antes de iniciar o atendimento.', 409, 'ESTADO_INVALIDO');
    if (!['AGENDADO', 'CONFIRMADO', 'CONCLUIDO'].includes(a.status)) throw new VetError('Este agendamento não pode ser atendido.', 409, 'ESTADO_INVALIDO');
    if (a.registro) return { registroId: a.registro.id };
    const tipoReg = { CONSULTA: 'CONSULTA', RETORNO: 'RETORNO', VACINACAO: 'VACINACAO', EXAME: 'EXAME', CIRURGIA: 'CIRURGIA', OUTRO: 'OBSERVACAO' }[a.tipo];
    const r = await prisma.registroClinico.create({
      data: {
        clinicaId, pacienteId: a.pacienteId, veterinarioId: usuarioId, tipo: tipoReg, data: new Date(), status: 'RASCUNHO',
        descricao: '', queixa: a.motivo ?? null, agendamentoId: a.id,
      },
    });
    if (['AGENDADO', 'CONFIRMADO'].includes(a.status)) await prisma.agendamentoVet.update({ where: { id }, data: { status: 'CONCLUIDO' } });
    return { registroId: r.id };
  }

  async _avisarTutorDoPedido(a, clinica, { titulo, mensagem }) {
    if (a.pacienteId) {
      return c.avisarTutor(a.pacienteId, { tipoNovidade: 'AGENDAMENTO', refId: a.id, clinicaNome: clinica.nome, titulo, mensagem, pathKey: '/agendamentos', tipoNotificacao: 'LEMBRETE' });
    }
    // Pedido do app ainda sem paciente: avisa direto o tutor que pediu.
    if (a.solicitanteUserId && a.petId) {
      const notificationService = require('./notificationService');
      return notificationService.notificar(a.solicitanteUserId, { titulo, mensagem: mensagem.replace('{pet}', a.pet?.nome ?? 'seu pet'), tipo: 'LEMBRETE', pathKey: '/agendamentos', categoria: 'PET' });
    }
  }

  // ── Disponibilidade e bloqueios ─────────────────────────────────────────────
  async obterDisponibilidade(clinicaId) {
    const itens = await prisma.disponibilidadeVet.findMany({ where: { clinicaId }, orderBy: [{ veterinarioId: 'asc' }, { diaSemana: 'asc' }, { inicioMin: 'asc' }] });
    return { itens: itens.map((d) => ({ id: d.id, veterinarioId: d.veterinarioId, diaSemana: d.diaSemana, inicioMin: d.inicioMin, fimMin: d.fimMin })) };
  }

  /** Substitui a semana inteira de um profissional. Admin edita qualquer um; veterinário edita só a própria. */
  async definirDisponibilidade(clinicaId, usuario, veterinarioId, body) {
    if (usuario.papel !== 'ADMIN_CLINICA' && usuario.usuarioId !== veterinarioId) throw new VetError('Você só pode editar a sua própria agenda.', 403, 'SEM_PERMISSAO');
    await profissionalDaClinica(clinicaId, veterinarioId);
    if (!Array.isArray(body.faixas) || body.faixas.length > 40) throw c.falha('Horários inválidos.');
    const faixas = body.faixas.map((f) => {
      const diaSemana = c.inteiro(f.diaSemana, { label: 'O dia da semana', min: 0, max: 6, obrigatorio: true });
      const inicioMin = c.inteiro(f.inicioMin, { label: 'O início', min: 0, max: 1439, obrigatorio: true });
      const fimMin = c.inteiro(f.fimMin, { label: 'O fim', min: 1, max: 1440, obrigatorio: true });
      if (fimMin <= inicioMin) throw c.falha('O fim precisa ser depois do início.');
      return { clinicaId, veterinarioId, diaSemana, inicioMin, fimMin };
    });
    // Sem faixas sobrepostas no mesmo dia.
    for (let d = 0; d <= 6; d++) {
      const dia = faixas.filter((f) => f.diaSemana === d).sort((x, y) => x.inicioMin - y.inicioMin);
      for (let i = 1; i < dia.length; i++) if (dia[i].inicioMin < dia[i - 1].fimMin) throw c.falha('Há horários sobrepostos no mesmo dia.');
    }
    await prisma.$transaction([
      prisma.disponibilidadeVet.deleteMany({ where: { clinicaId, veterinarioId } }),
      prisma.disponibilidadeVet.createMany({ data: faixas }),
    ]);
    return this.obterDisponibilidade(clinicaId);
  }

  async listarBloqueios(clinicaId) {
    const itens = await prisma.bloqueioAgenda.findMany({ where: { clinicaId, fim: { gte: new Date() } }, orderBy: { inicio: 'asc' }, take: 200 });
    return { itens };
  }

  async criarBloqueio(clinicaId, usuario, body) {
    const inicio = c.data(body.inicio, { label: 'O início', obrigatorio: true });
    const fim = c.data(body.fim, { label: 'O fim', obrigatorio: true });
    if (fim <= inicio) throw c.falha('O fim precisa ser depois do início.');
    let veterinarioId = body.veterinarioId ? String(body.veterinarioId) : null;
    if (usuario.papel !== 'ADMIN_CLINICA') veterinarioId = usuario.usuarioId; // veterinário só bloqueia a própria agenda
    if (veterinarioId) await profissionalDaClinica(clinicaId, veterinarioId);
    const b = await prisma.bloqueioAgenda.create({ data: { clinicaId, veterinarioId, inicio, fim, motivo: c.texto(body.motivo, { label: 'O motivo', max: 200 }) } });
    return { bloqueio: b };
  }

  async removerBloqueio(clinicaId, usuario, id) {
    const b = await prisma.bloqueioAgenda.findFirst({ where: { id: String(id), clinicaId } });
    if (!b) throw new VetError('Bloqueio não encontrado.', 404, 'NAO_ENCONTRADO');
    if (usuario.papel !== 'ADMIN_CLINICA' && b.veterinarioId !== usuario.usuarioId) throw new VetError('Você só pode remover bloqueios da sua agenda.', 403, 'SEM_PERMISSAO');
    await prisma.bloqueioAgenda.delete({ where: { id } });
    return { ok: true };
  }
}

module.exports = new VetAgendaService();
module.exports.horariosLivres = horariosLivres;
module.exports.conflito = conflito;
module.exports.formatarDataHora = formatarDataHora;
module.exports.localParaDate = localParaDate;
module.exports.TITULO_TIPO = TITULO_TIPO;
module.exports.TIPOS = TIPOS;
module.exports.ATIVOS = ATIVOS;
module.exports.FINAIS = FINAIS;
