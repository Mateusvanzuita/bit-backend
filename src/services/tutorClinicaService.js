// src/services/tutorClinicaService.js
// Lado do TUTOR (app): achar clínicas, pedir/gerenciar consultas, vincular pets, ver histórico/vacinas/documentos e "novidades" (bolinha vermelha).
// Regra de privacidade: o tutor vê tudo do pet dele; cada clínica só vê o que ela mesma registrou.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const prisma = require('../config/database');
const { AppError } = require('../middlewares/errorHandler');
const agenda = require('./vetAgendaService');
const prontuario = require('./vetProntuarioService');
const c = require('../utils/vetCommon');

const CODIGO_VALIDADE_MS = 15 * 60 * 1000;
const erro = (m, s = 400, code) => new AppError(m, s, code);

const TITULO_ORIGEM = { CHAT: 'Conversa com o Chat Bitzy', ANALISE: 'Check-up com IA', DICA: 'Dica do Bitzy' };
const NOME_ORIGEM = { CHAT: 'uma conversa do Chat Bitzy', ANALISE: 'um check-up com IA', DICA: 'uma dica do Bitzy' };
const MAX_RESUMOS_POR_DIA = 20;

// ── util ──────────────────────────────────────────────────────────────────────
async function petDoTutor(petId, userId) {
  const pet = await prisma.pet.findFirst({ where: { id: String(petId), userId }, select: { id: true, nome: true, foto: true } });
  if (!pet) throw erro('Pet não encontrado.', 404);
  return pet;
}

function distanciaKm(lat1, lon1, lat2, lon2) {
  const R = 6371, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

const publica = (cl, km = null) => ({
  id: cl.id, nome: cl.nome, tipo: cl.tipo, descricao: cl.descricao, logoUrl: cl.logoUrl, bannerUrl: cl.bannerUrl, servicos: cl.servicos,
  telefone: cl.telefone, whatsapp: cl.whatsapp, cidade: cl.cidade, estado: cl.estado, bairro: cl.bairro,
  endereco: [cl.logradouro && `${cl.logradouro}${cl.numero ? ', ' + cl.numero : ''}`, cl.bairro, cl.cidade && `${cl.cidade}${cl.estado ? '/' + cl.estado : ''}`].filter(Boolean).join(' · '),
  latitude: cl.latitude, longitude: cl.longitude, aceitaSolicitacoes: cl.aceitaSolicitacoes, fusoOffsetMin: cl.fusoOffsetMin, distanciaKm: km !== null ? Math.round(km * 10) / 10 : null,
});

const VISIVEL = { ativo: true, perfilPublico: true, acessoBloqueado: false };

/**
 * Visibilidade para um tutor: clínica pública OU já vinculada (vínculo ativo) a algum pet dele.
 * Uso: { ativo: true, acessoBloqueado: false, OR: visivelPara(userId) }
 */
const visivelPara = (userId) => [
  { perfilPublico: true },
  ...(userId ? [{ pacientes: { some: { vinculos: { some: { status: 'ATIVO', pet: { userId } } } } } }] : []),
];

// Quem aparece como profissional na página da clínica: veterinários ativos (papel VETERINARIO ou com CRMV informado).
const DO_ATENDIMENTO = { status: 'ATIVO', OR: [{ papel: 'VETERINARIO' }, { crmv: { not: null } }] };
const PROFISSIONAL = { id: true, nome: true, crmv: true, crmvUf: true, fotoUrl: true, especialidades: true, bio: true };

const incluirAg = { clinica: { select: { id: true, nome: true, logoUrl: true, telefone: true, whatsapp: true, fusoOffsetMin: true } }, veterinario: { select: { nome: true } }, paciente: { select: { nome: true } }, pet: { select: { id: true, nome: true, foto: true } } };

function serializarAg(a) {
  return {
    id: a.id, tipo: a.tipo, status: a.status, origem: a.origem, inicio: a.inicio, fim: a.fim, motivo: a.motivo,
    respostaClinica: a.respostaClinica, novoInicioProposto: a.novoInicioProposto, novoFimProposto: a.novoFimProposto,
    confirmadoTutorEm: a.confirmadoTutorEm, motivoCancelamento: a.motivoCancelamento, canceladoPor: a.canceladoPor,
    clinica: a.clinica, veterinarioNome: a.veterinario?.nome ?? null, pet: a.pet ?? null,
  };
}

class TutorClinicaService {
  // ── Busca de clínicas ───────────────────────────────────────────────────────
  async buscar(query, userId) {
    // Públicas + as já vinculadas a algum pet do tutor (ele sempre acha a própria clínica).
    const where = { ativo: true, acessoBloqueado: false, AND: [{ OR: visivelPara(userId) }] };
    const busca = c.texto(query.busca, { label: 'A busca', max: 80 });
    if (busca) where.AND.push({ OR: [
      { nome: { contains: busca, mode: 'insensitive' } },
      { cidade: { contains: busca, mode: 'insensitive' } },
      { bairro: { contains: busca, mode: 'insensitive' } },
      { servicos: { has: busca } },
      { usuarios: { some: { ...DO_ATENDIMENTO, nome: { contains: busca, mode: 'insensitive' } } } },
    ] });
    if (query.tipo) where.tipo = c.opcao(String(query.tipo), ['CLINICA', 'AUTONOMO'], { label: 'O tipo' });
    if (query.cidade) where.cidade = { equals: String(query.cidade), mode: 'insensitive' };
    if (query.estado) where.estado = String(query.estado).toUpperCase();
    const lista = await prisma.clinica.findMany({
      where, take: 200, orderBy: { nome: 'asc' },
      include: { usuarios: { where: DO_ATENDIMENTO, select: { nome: true }, orderBy: { nome: 'asc' }, take: 3 } },
    });
    const lat = Number(query.lat), lng = Number(query.lng);
    const geo = Number.isFinite(lat) && Number.isFinite(lng);
    const vinculadas = userId ? await this._clinicasVinculadas(userId) : new Set();
    let itens = lista.map((cl) => ({
      ...publica(cl, geo && cl.latitude != null && cl.longitude != null ? distanciaKm(lat, lng, cl.latitude, cl.longitude) : null),
      profissionais: cl.usuarios.map((u) => u.nome),
      vinculada: vinculadas.has(cl.id),
    }));
    // Vinculadas ("favoritas") sempre primeiro; dentro de cada grupo, por distância quando há GPS.
    itens.sort((a, b) => Number(b.vinculada) - Number(a.vinculada) || (geo ? (a.distanciaKm ?? 1e9) - (b.distanciaKm ?? 1e9) : 0));
    return { itens: itens.slice(0, 50) };
  }

  async _clinicasVinculadas(userId) {
    const vs = await prisma.vinculoPaciente.findMany({ where: { status: 'ATIVO', pet: { userId } }, select: { paciente: { select: { clinicaId: true } } } });
    return new Set(vs.map((v) => v.paciente.clinicaId));
  }

  async perfil(id, userId) {
    const cl = await prisma.clinica.findFirst({ where: { id: String(id), ativo: true, acessoBloqueado: false, OR: visivelPara(userId) } });
    if (!cl) throw erro('Clínica não encontrada.', 404);
    const [equipe, vinculos] = await Promise.all([
      prisma.vetUsuario.findMany({ where: { clinicaId: cl.id, ...DO_ATENDIMENTO }, select: PROFISSIONAL, orderBy: { nome: 'asc' } }),
      userId
        ? prisma.vinculoPaciente.findMany({ where: { status: 'ATIVO', pet: { userId }, paciente: { clinicaId: cl.id } }, select: { petId: true } })
        : [],
    ]);
    return { clinica: { ...publica(cl), equipe, vinculada: vinculos.length > 0 }, petsVinculados: vinculos.map((v) => v.petId) };
  }

  async horarios(id, query, userId) {
    const cl = await prisma.clinica.findFirst({ where: { id: String(id), ativo: true, acessoBloqueado: false, OR: visivelPara(userId) } });
    if (!cl || !cl.aceitaSolicitacoes) throw erro('Esta clínica não está recebendo pedidos pelo app.', 404);
    const h = await agenda.horariosLivres(cl, query.data);
    return { horarios: h.map(({ inicio, fim }) => ({ inicio, fim })) }; // o app não precisa saber qual profissional
  }

  // ── Pedido de atendimento ───────────────────────────────────────────────────
  async solicitar(userId, clinicaId, body) {
    const cl = await prisma.clinica.findFirst({ where: { id: String(clinicaId), ativo: true, acessoBloqueado: false, aceitaSolicitacoes: true, OR: visivelPara(userId) } });
    if (!cl) throw erro('Esta clínica não está recebendo pedidos pelo app.', 404);
    const pet = await petDoTutor(body.petId, userId);
    const tipo = c.opcao(body.tipo, agenda.TIPOS, { label: 'O tipo', padrao: 'CONSULTA' });
    const inicio = c.data(body.inicio, { label: 'O horário', obrigatorio: true });
    const motivo = c.texto(body.motivo, { label: 'O motivo', max: 600 });

    // O horário precisa ser exatamente um dos livres da clínica (evita pedido fora do expediente ou em cima de outro).
    const dia = new Date(inicio.getTime() + cl.fusoOffsetMin * 60000).toISOString().slice(0, 10);
    const livre = (await agenda.horariosLivres(cl, dia)).find((h) => new Date(h.inicio).getTime() === inicio.getTime());
    if (!livre) throw erro('Esse horário não está mais disponível. Escolha outro.', 409, 'HORARIO_INDISPONIVEL');

    const repetido = await prisma.agendamentoVet.findFirst({ where: { clinicaId: cl.id, petId: pet.id, solicitanteUserId: userId, status: 'SOLICITADO' }, select: { id: true } });
    if (repetido) throw erro('Você já tem um pedido aguardando resposta desta clínica para este pet.', 409, 'PEDIDO_PENDENTE');

    const auto = cl.confirmacaoAutomatica;
    const vinculo = await prisma.vinculoPaciente.findFirst({ where: { petId: pet.id, status: 'ATIVO', paciente: { clinicaId: cl.id } }, select: { pacienteId: true } });
    const ag = await prisma.agendamentoVet.create({
      data: {
        clinicaId: cl.id, pacienteId: vinculo?.pacienteId ?? null, veterinarioId: livre.veterinarioId, solicitanteUserId: userId, petId: pet.id,
        tipo, inicio, fim: new Date(livre.fim), origem: 'TUTOR', status: auto && vinculo ? 'AGENDADO' : 'SOLICITADO', motivo,
      },
      include: incluirAg,
    });
    const quando = agenda.formatarDataHora(cl.fusoOffsetMin, inicio);
    await c.notificarClinica(cl.id, {
      titulo: auto && vinculo ? 'Nova consulta agendada pelo app' : 'Novo pedido de atendimento',
      mensagem: `${pet.nome} — ${agenda.TITULO_TIPO[tipo].toLowerCase()} em ${quando}.${motivo ? ' Motivo: ' + motivo : ''}`,
      tipo: 'SOLICITACAO', pathKey: '/agenda', veterinarioId: livre.veterinarioId,
    });
    return { agendamento: serializarAg(ag) };
  }

  // ── Vincular pet direto pela página da clínica (sem código) ─────────────────
  // O tutor escolhe o pet e confirma no app. O vínculo é imediato e a clínica é avisada; o tutor pode desvincular depois.
  async vincularPet(userId, clinicaId, body = {}) {
    const cl = await prisma.clinica.findFirst({ where: { id: String(clinicaId), ...VISIVEL }, select: { id: true, nome: true } });
    if (!cl) throw erro('Clínica não encontrada.', 404);
    const pet = await prisma.pet.findFirst({ where: { id: String(body.petId ?? ''), userId }, include: { user: { select: { nome: true, email: true } } } });
    if (!pet) throw erro('Pet não encontrado.', 404);

    // FUTURO (planos): aqui entra a checagem do limite de pets vinculados da clínica.

    // Já vinculado: resposta idempotente.
    const ativo = await prisma.vinculoPaciente.findFirst({ where: { petId: pet.id, status: 'ATIVO', paciente: { clinicaId: cl.id } }, select: { id: true } });
    if (ativo) return { ok: true, clinicaNome: cl.nome, jaVinculado: true };

    // Vínculo antigo (revogado) com esta clínica: reativa o mesmo paciente e preserva o histórico.
    const antigo = await prisma.vinculoPaciente.findFirst({ where: { petId: pet.id, paciente: { clinicaId: cl.id } }, orderBy: { vinculadoEm: 'desc' }, select: { pacienteId: true } });
    let pacienteId = antigo?.pacienteId ?? null;

    if (pacienteId) {
      const outro = await prisma.vinculoPaciente.findFirst({ where: { pacienteId, status: 'ATIVO', NOT: { petId: pet.id } }, select: { id: true } });
      if (outro) throw erro('Este paciente já está vinculado a outro pet.', 409, 'JA_VINCULADO');
    } else {
      pacienteId = (await prisma.paciente.create({
        data: {
          clinicaId: cl.id, nome: pet.nome, especie: pet.especie, raca: pet.raca, sexo: pet.sexo, dataNascimento: pet.dataNascimento,
          peso: pet.peso || null, cor: pet.cor, microchip: pet.microchip, castrado: pet.castrado, fotoUrl: pet.foto,
          alergias: pet.alergiasRestricoes ?? [], doencasCronicas: pet.doencasCronicas ?? [],
          tutorNome: pet.user.nome, tutorEmail: pet.user.email,
        },
        select: { id: true },
      })).id;
    }

    await prisma.vinculoPaciente.upsert({
      where: { pacienteId_petId: { pacienteId, petId: pet.id } },
      create: { pacienteId, petId: pet.id, origem: 'TUTOR' },
      update: { status: 'ATIVO', revogadoEm: null, revogadoPor: null, vinculadoEm: new Date(), origem: 'TUTOR' },
    });

    await c.notificarClinica(cl.id, {
      titulo: 'Novo paciente vinculado pelo app',
      mensagem: `${pet.user.nome} vinculou ${pet.nome} à clínica pelo app.`,
      tipo: 'VINCULO', pathKey: `/pacientes/${pacienteId}`, email: false,
    });
    return { ok: true, clinicaNome: cl.nome, jaVinculado: false };
  }

  async _doTutor(userId, id) {
    const a = await prisma.agendamentoVet.findFirst({ where: { id: String(id), OR: [{ solicitanteUserId: userId }, { pet: { userId } }, { paciente: { vinculos: { some: { status: 'ATIVO', pet: { userId } } } } }] }, include: incluirAg });
    if (!a) throw erro('Agendamento não encontrado.', 404);
    return a;
  }

  async listarAgendamentos(userId, query) {
    const pets = await prisma.pet.findMany({ where: { userId }, select: { id: true } });
    const petIds = pets.map((p) => p.id);
    const pacs = await prisma.vinculoPaciente.findMany({ where: { petId: { in: petIds }, status: 'ATIVO' }, select: { pacienteId: true, petId: true } });
    const where = { OR: [{ solicitanteUserId: userId }, { petId: { in: petIds } }, { pacienteId: { in: pacs.map((p) => p.pacienteId) } }] };
    if (query.proximos === 'true') where.AND = [{ fim: { gte: new Date() } }, { status: { in: ['SOLICITADO', 'AGENDADO', 'CONFIRMADO', 'REMARCACAO_PROPOSTA'] } }];
    const itens = await prisma.agendamentoVet.findMany({ where, include: incluirAg, orderBy: { inicio: query.proximos === 'true' ? 'asc' : 'desc' }, take: 100 });
    // Agendamentos criados pela clínica não têm petId: completa o pet pelo vínculo.
    const mapaPet = new Map(pacs.map((p) => [p.pacienteId, p.petId]));
    const petsInfo = new Map((await prisma.pet.findMany({ where: { id: { in: petIds } }, select: { id: true, nome: true, foto: true } })).map((p) => [p.id, p]));
    return { itens: itens.map((a) => ({ ...serializarAg(a), pet: a.pet ?? petsInfo.get(mapaPet.get(a.pacienteId)) ?? null })) };
  }

  async confirmar(userId, id) {
    const a = await this._doTutor(userId, id);
    if (a.status !== 'AGENDADO') throw erro('Este atendimento não precisa de confirmação.', 409, 'ESTADO_INVALIDO');
    const upd = await prisma.agendamentoVet.update({ where: { id: a.id }, data: { status: 'CONFIRMADO', confirmadoTutorEm: new Date() }, include: incluirAg });
    await c.notificarClinica(a.clinicaId, { titulo: 'Presença confirmada', mensagem: `O tutor confirmou o atendimento de ${a.pet?.nome ?? a.paciente?.nome ?? 'um paciente'} em ${agenda.formatarDataHora(a.clinica.fusoOffsetMin, a.inicio)}.`, tipo: 'CONFIRMACAO', pathKey: '/agenda', veterinarioId: a.veterinarioId, email: false });
    return { agendamento: serializarAg(upd) };
  }

  async cancelar(userId, id, body = {}) {
    const a = await this._doTutor(userId, id);
    if (agenda.FINAIS.includes(a.status)) throw erro('Este atendimento já foi encerrado.', 409, 'ESTADO_INVALIDO');
    const upd = await prisma.agendamentoVet.update({ where: { id: a.id }, data: { status: 'CANCELADO', canceladoPor: 'TUTOR', canceladoEm: new Date(), motivoCancelamento: c.texto(body.motivo, { label: 'O motivo', max: 500 }) }, include: incluirAg });
    await c.notificarClinica(a.clinicaId, { titulo: 'Atendimento cancelado pelo tutor', mensagem: `${a.pet?.nome ?? a.paciente?.nome ?? 'Paciente'} — ${agenda.formatarDataHora(a.clinica.fusoOffsetMin, a.inicio)}.${body.motivo ? ' Motivo: ' + body.motivo : ''}`, tipo: 'CANCELAMENTO', pathKey: '/agenda', veterinarioId: a.veterinarioId });
    return { agendamento: serializarAg(upd) };
  }

  async pedirRemarcacao(userId, id, body = {}) {
    const a = await this._doTutor(userId, id);
    if (!['AGENDADO', 'CONFIRMADO'].includes(a.status)) throw erro('Só dá para pedir remarcação de atendimentos agendados.', 409, 'ESTADO_INVALIDO');
    const motivo = c.texto(body.motivo, { label: 'O motivo', max: 500 });
    await c.notificarClinica(a.clinicaId, { titulo: 'Tutor pediu remarcação', mensagem: `${a.pet?.nome ?? a.paciente?.nome ?? 'Paciente'} — ${agenda.formatarDataHora(a.clinica.fusoOffsetMin, a.inicio)}.${motivo ? ' ' + motivo : ''} Proponha um novo horário na agenda.`, tipo: 'REMARCACAO', pathKey: '/agenda', veterinarioId: a.veterinarioId });
    return { ok: true };
  }

  async responderProposta(userId, id, aceitar) {
    const a = await this._doTutor(userId, id);
    if (a.status !== 'REMARCACAO_PROPOSTA' || !a.novoInicioProposto) throw erro('Não há proposta de novo horário.', 409, 'ESTADO_INVALIDO');
    const nome = a.pet?.nome ?? a.paciente?.nome ?? 'Paciente';
    if (!aceitar) {
      const upd = await prisma.agendamentoVet.update({ where: { id: a.id }, data: { status: 'CANCELADO', canceladoPor: 'TUTOR', canceladoEm: new Date(), motivoCancelamento: 'Tutor recusou o novo horário' }, include: incluirAg });
      await c.notificarClinica(a.clinicaId, { titulo: 'Novo horário recusado', mensagem: `${nome} — o tutor recusou o horário sugerido.`, tipo: 'CANCELAMENTO', pathKey: '/agenda', veterinarioId: a.veterinarioId });
      return { agendamento: serializarAg(upd) };
    }
    if (await agenda.conflito(a.clinicaId, a.veterinarioId, a.novoInicioProposto, a.novoFimProposto, a.id)) throw erro('Esse horário foi ocupado. Peça outro à clínica.', 409, 'CONFLITO_HORARIO');
    const upd = await prisma.agendamentoVet.update({
      where: { id: a.id }, data: { status: 'CONFIRMADO', inicio: a.novoInicioProposto, fim: a.novoFimProposto, novoInicioProposto: null, novoFimProposto: null, confirmadoTutorEm: new Date(), lembretesEnviados: [] }, include: incluirAg,
    });
    await c.notificarClinica(a.clinicaId, { titulo: 'Novo horário aceito', mensagem: `${nome} — confirmado para ${agenda.formatarDataHora(a.clinica.fusoOffsetMin, a.novoInicioProposto)}.`, tipo: 'CONFIRMACAO', pathKey: '/agenda', veterinarioId: a.veterinarioId });
    return { agendamento: serializarAg(upd) };
  }

  // ── Vínculo pet ↔ clínica ───────────────────────────────────────────────────
  /** Compatível com o app atual: o tutor digita o código gerado pela clínica. */
  async consultarCodigo(codigo) {
    const cod = await prisma.codigoVinculo.findFirst({ where: { codigo: String(codigo), origem: 'CLINICA', usadoEm: null, expiraEm: { gt: new Date() } }, include: { clinica: { select: { nome: true } }, paciente: { select: { nome: true } } } });
    if (!cod) throw erro('Código inválido ou expirado.', 404);
    return { clinicaNome: cod.clinica.nome, pacienteNome: cod.paciente?.nome ?? null, // chaves antigas mantidas para o app já publicado
      crmPetshopNome: cod.clinica.nome, crmPetNome: cod.paciente?.nome ?? null };
  }

  async confirmarCodigo(userId, codigo, petId) {
    const cod = await prisma.codigoVinculo.findFirst({ where: { codigo: String(codigo), origem: 'CLINICA', usadoEm: null, expiraEm: { gt: new Date() } }, include: { clinica: { select: { id: true, nome: true } } } });
    if (!cod || !cod.pacienteId) throw erro('Código inválido ou expirado.', 404);
    const pet = await petDoTutor(petId, userId);
    const outro = await prisma.vinculoPaciente.findFirst({ where: { pacienteId: cod.pacienteId, status: 'ATIVO', NOT: { petId: pet.id } }, select: { id: true } });
    if (outro) throw erro('Este paciente já está vinculado a outro pet.', 409, 'JA_VINCULADO');
    const [vinculo] = await prisma.$transaction([
      prisma.vinculoPaciente.upsert({
        where: { pacienteId_petId: { pacienteId: cod.pacienteId, petId: pet.id } },
        create: { pacienteId: cod.pacienteId, petId: pet.id, origem: 'CLINICA' },
        update: { status: 'ATIVO', revogadoEm: null, revogadoPor: null, vinculadoEm: new Date(), origem: 'CLINICA' },
      }),
      prisma.codigoVinculo.update({ where: { id: cod.id }, data: { usadoEm: new Date() } }),
    ]);
    await c.notificarClinica(cod.clinica.id, { titulo: 'Tutor vinculou o paciente', mensagem: `${pet.nome} agora está vinculado ao app do tutor.`, tipo: 'VINCULO', pathKey: `/pacientes/${cod.pacienteId}`, email: false });
    return { vinculo: { id: vinculo.id, clinicaNome: cod.clinica.nome } };
  }

  /** O tutor gera um código para a clínica digitar no portal. */
  async gerarCodigoDoTutor(userId, petId) {
    const pet = await petDoTutor(petId, userId);
    await prisma.codigoVinculo.deleteMany({ where: { petId: pet.id, origem: 'TUTOR', usadoEm: null } });
    let codigo;
    for (let i = 0; i < 8; i++) {
      const tentativa = String(crypto.randomInt(100000, 1000000));
      if (!(await prisma.codigoVinculo.findUnique({ where: { codigo: tentativa }, select: { id: true } }))) { codigo = tentativa; break; }
    }
    if (!codigo) throw erro('Não foi possível gerar o código agora. Tente de novo.', 503);
    const expiraEm = new Date(Date.now() + CODIGO_VALIDADE_MS);
    await prisma.codigoVinculo.create({ data: { codigo, origem: 'TUTOR', petId: pet.id, userId, expiraEm } });
    return { codigo, expiraEm };
  }

  async listarVinculos(userId, petId) {
    await petDoTutor(petId, userId);
    const vs = await prisma.vinculoPaciente.findMany({ where: { petId: String(petId), status: 'ATIVO' }, include: { paciente: { select: { clinica: { select: { id: true, nome: true, logoUrl: true } } } } }, orderBy: { vinculadoEm: 'desc' } });
    return { clinicas: vs.map((v) => ({ vinculoId: v.id, clinicaId: v.paciente.clinica.id, clinicaNome: v.paciente.clinica.nome, logoUrl: v.paciente.clinica.logoUrl, desde: v.vinculadoEm })) };
  }

  async revogarVinculo(userId, petId, vinculoId) {
    await petDoTutor(petId, userId);
    const v = await prisma.vinculoPaciente.findFirst({ where: { id: String(vinculoId), petId: String(petId), status: 'ATIVO' }, include: { paciente: { select: { clinicaId: true, nome: true } } } });
    if (!v) throw erro('Vínculo não encontrado.', 404);
    await prisma.vinculoPaciente.update({ where: { id: v.id }, data: { status: 'REVOGADO', revogadoEm: new Date(), revogadoPor: 'TUTOR' } });
    await c.notificarClinica(v.paciente.clinicaId, { titulo: 'Tutor desfez o vínculo', mensagem: `${v.paciente.nome} não está mais vinculado ao app. O histórico da clínica continua preservado.`, tipo: 'VINCULO', pathKey: `/pacientes/${v.pacienteId}`, email: false });
    return { ok: true };
  }

  // ── Histórico, vacinas e documentos do pet (o que as clínicas vinculadas registraram) ──────────
  /** Pacientes (de qualquer clínica) ligados ao pet, inclusive vínculos revogados: o tutor mantém o que já foi registrado. */
  async _pacientesDoPet(petId) {
    const vs = await prisma.vinculoPaciente.findMany({ where: { petId }, select: { pacienteId: true } });
    return vs.map((v) => v.pacienteId);
  }

  async historico(userId, petId) {
    await petDoTutor(petId, userId);
    const pacs = await this._pacientesDoPet(String(petId));
    if (!pacs.length) return { registros: [] };
    const regs = await prisma.registroClinico.findMany({
      where: { pacienteId: { in: pacs }, status: 'FECHADO', visivelTutor: true }, orderBy: { data: 'desc' },
      include: { clinica: { select: { nome: true } }, veterinario: { select: { nome: true } }, anexos: true, adendos: { orderBy: { criadoEm: 'asc' } }, documentos: { where: { visivelTutor: true }, select: { id: true, tipo: true, titulo: true, emitidoEm: true } } },
    });
    return {
      registros: regs.map((r) => ({
        id: r.id, tipo: r.tipo, data: r.data, descricao: r.descricao, diagnostico: r.diagnostico, conduta: r.conduta, queixa: r.queixa,
        peso: r.peso, retornoRecomendadoEm: r.retornoRecomendadoEm,
        vetNome: r.assinaturaNome ?? r.veterinario.nome, clinicaNome: r.clinica.nome,
        anexos: r.anexos.map((a) => ({ id: a.id, nomeArquivo: a.nomeArquivo, url: a.url, tipoArquivo: a.tipoArquivo })),
        adendos: r.adendos.map((a) => ({ id: a.id, texto: a.texto, autorNome: a.autorNome, criadoEm: a.criadoEm })),
        documentos: r.documentos,
      })),
    };
  }

  /** Vacinas do tutor + as aplicadas pelas clínicas (somente leitura, `origemClinica: true`), no formato que o app já usa. */
  async vacinasDasClinicas(petId) {
    const pacs = await this._pacientesDoPet(String(petId));
    if (!pacs.length) return [];
    const vs = await prisma.vacinaPaciente.findMany({
      where: { pacienteId: { in: pacs }, OR: [{ registroId: null }, { registro: { status: 'FECHADO', visivelTutor: true } }] },
      orderBy: { dataAplicada: 'desc' }, include: { paciente: { select: { clinica: { select: { nome: true } } } } },
    });
    const agora = Date.now();
    const status = (prox) => {
      if (!prox) return 'ok';
      const d = prox.getTime() - agora;
      return d < 0 ? 'late' : d <= 30 * 86400000 ? 'near' : 'ok';
    };
    return vs.map((v) => ({
      id: `clinica-${v.id}`, nome: v.nome, categoria: v.categoria, recorrente: Boolean(v.proximaDose), petId, origemClinica: true, clinicaNome: v.paciente.clinica.nome,
      // Campos no formato que a carteirinha do app já usa
      name: v.nome, category: v.categoria, recurring: Boolean(v.proximaDose), lastDoseDate: v.dataAplicada, nextDueDate: v.proximaDose, status: status(v.proximaDose),
      createdAt: v.criadoEm, updatedAt: v.criadoEm,
      doses: [{ id: `clinica-dose-${v.id}`, vacinaId: `clinica-${v.id}`, dataAplicada: v.dataAplicada, proximaDose: v.proximaDose, tipo: v.tipoDose, observacoes: [v.lote && `Lote ${v.lote}`, v.observacoes].filter(Boolean).join(' · ') || null }],
    }));
  }

  async listarDocumentos(userId, petId) {
    await petDoTutor(petId, userId);
    const pacs = await this._pacientesDoPet(String(petId));
    const docs = pacs.length ? await prisma.documentoClinico.findMany({ where: { pacienteId: { in: pacs }, visivelTutor: true }, orderBy: { emitidoEm: 'desc' }, select: { id: true, tipo: true, titulo: true, emitidoEm: true, assinaturaNome: true, clinica: { select: { nome: true } } } }) : [];
    return { documentos: docs.map((d) => ({ id: d.id, tipo: d.tipo, titulo: d.titulo, emitidoEm: d.emitidoEm, vetNome: d.assinaturaNome, clinicaNome: d.clinica.nome })) };
  }

  async documentoPdf(userId, petId, docId) {
    await petDoTutor(petId, userId);
    const pacs = await this._pacientesDoPet(String(petId));
    return prontuario.documentoParaPdf({ id: String(docId), pacienteId: { in: pacs }, visivelTutor: true });
  }

  /**
   * Link temporário (10 min) para abrir o PDF no navegador do celular sem enviar o token do app.
   * Assinado com o segredo do portal vet + issuer próprio: não serve como token de login de nenhum perfil.
   */
  async linkDocumento(userId, petId, docId) {
    await this.documentoPdf(userId, petId, docId); // confirma que o documento é do pet do tutor
    const token = jwt.sign({ sub: String(docId), typ: 'doc-pdf' }, env.vetPortal.jwtSecret, { algorithm: 'HS256', issuer: 'bitzy-doc', expiresIn: '10m' });
    return { token };
  }

  async documentoPorLink(token) {
    let dec;
    try { dec = jwt.verify(String(token), env.vetPortal.jwtSecret, { algorithms: ['HS256'], issuer: 'bitzy-doc' }); } catch { throw erro('Link expirado. Abra o documento de novo pelo app.', 410); }
    if (dec.typ !== 'doc-pdf') throw erro('Link inválido.', 400);
    return prontuario.documentoParaPdf({ id: String(dec.sub), visivelTutor: true });
  }

  /**
   * Pendências do tutor por pet (número vermelho em "Pets" no menu do app):
   *  - retorno recomendado (vencido há até 90 dias ou nos próximos 7) sem consulta marcada nem atendimento depois dele;
   *  - atendimento aguardando resposta do tutor: a clínica agendou e ele ainda não confirmou, ou ela propôs outro horário.
   * Novidades não vistas ficam de fora: têm a bolinha própria dentro do pet e contariam o mesmo evento duas vezes.
   */
  async pendencias(userId) {
    const pets = await prisma.pet.findMany({ where: { userId }, select: { id: true } });
    const petIds = pets.map((p) => p.id);
    if (!petIds.length) return { total: 0, porPet: {} };

    const vinculos = await prisma.vinculoPaciente.findMany({ where: { petId: { in: petIds }, status: 'ATIVO' }, select: { pacienteId: true, petId: true } });
    const petDoPaciente = new Map(vinculos.map((v) => [v.pacienteId, v.petId]));
    const pacienteIds = [...petDoPaciente.keys()];

    const porPet = {};
    const somar = (petId, tipo) => {
      if (!petId) return;
      const p = (porPet[petId] ??= { total: 0, retornos: 0, atendimentos: 0 });
      p[tipo] += 1;
      p.total += 1;
    };
    const agora = new Date();

    // 1) Atendimentos esperando resposta do tutor
    const aguardando = await prisma.agendamentoVet.findMany({
      where: {
        fim: { gte: agora },
        AND: [
          { OR: [{ status: 'REMARCACAO_PROPOSTA' }, { status: 'AGENDADO', origem: 'CLINICA' }] },
          { OR: [{ petId: { in: petIds } }, ...(pacienteIds.length ? [{ pacienteId: { in: pacienteIds } }] : [])] },
        ],
      },
      select: { petId: true, pacienteId: true },
    });
    for (const a of aguardando) somar(a.petId ?? petDoPaciente.get(a.pacienteId), 'atendimentos');

    // 2) Retornos recomendados ainda sem consulta (só o registro mais recente de cada paciente)
    if (pacienteIds.length) {
      const regs = await prisma.registroClinico.findMany({
        where: {
          pacienteId: { in: pacienteIds },
          status: 'FECHADO',
          visivelTutor: true,
          retornoRecomendadoEm: { gte: new Date(agora.getTime() - 90 * 86400000), lte: new Date(agora.getTime() + 7 * 86400000) },
        },
        orderBy: { data: 'desc' },
        select: { id: true, pacienteId: true, data: true },
      });
      const vistos = new Set();
      for (const r of regs) {
        if (vistos.has(r.pacienteId)) continue;
        vistos.add(r.pacienteId);
        const marcado = await prisma.agendamentoVet.findFirst({
          where: { pacienteId: r.pacienteId, inicio: { gte: r.data }, status: { in: ['SOLICITADO', 'AGENDADO', 'CONFIRMADO', 'REMARCACAO_PROPOSTA', 'CONCLUIDO'] } },
          select: { id: true },
        });
        const voltou = marcado ?? (await prisma.registroClinico.findFirst({ where: { pacienteId: r.pacienteId, status: 'FECHADO', data: { gt: r.data }, NOT: { id: r.id } }, select: { id: true } }));
        if (!voltou) somar(petDoPaciente.get(r.pacienteId), 'retornos');
      }
    }

    const total = Object.values(porPet).reduce((s, p) => s + p.total, 0);
    return { total, porPet };
  }



  // ── Compartilhar resumo da IA (chat, análise ou dica) com a clínica vinculada ─────────────
  async compartilharResumo(userId, petId, body = {}) {
    const pet = await petDoTutor(petId, userId);
    const origem = c.opcao(body.origem, ['CHAT', 'ANALISE', 'DICA'], { label: 'A origem', obrigatorio: true });
    const titulo = c.texto(body.titulo, { label: 'o título', max: 120 }) ?? TITULO_ORIGEM[origem];
    const texto = c.texto(body.texto, { label: 'o texto', min: 1, max: 20000, obrigatorio: true });
    const clinicaId = String(body.clinicaId ?? '');

    // Só envia para clínica com vínculo ATIVO com este pet.
    const vinculo = await prisma.vinculoPaciente.findFirst({
      where: { petId: pet.id, status: 'ATIVO', paciente: { clinicaId } },
      select: { pacienteId: true, paciente: { select: { clinica: { select: { id: true, nome: true } } } } },
    });
    if (!vinculo) throw erro('Este pet não está vinculado a essa clínica.', 403, 'SEM_VINCULO');

    // Freio simples contra abuso.
    const recentes = await prisma.resumoCompartilhado.count({ where: { userId, criadoEm: { gte: new Date(Date.now() - 24 * 3600 * 1000) } } });
    if (recentes >= MAX_RESUMOS_POR_DIA) throw erro('Você já enviou muitos resumos hoje. Tente novamente amanhã.', 429);

    const tutor = await prisma.user.findUnique({ where: { id: userId }, select: { nome: true } });
    const resumo = await prisma.resumoCompartilhado.create({
      data: { clinicaId: vinculo.paciente.clinica.id, pacienteId: vinculo.pacienteId, petId: pet.id, userId, tutorNome: tutor?.nome ?? 'Tutor', origem, titulo, texto },
      select: { id: true },
    });

    // Sino do portal + e-mail para os administradores. O e-mail não leva o conteúdo, só o aviso.
    await c.notificarClinica(clinicaId, {
      titulo: 'Tutor compartilhou um resumo',
      mensagem: `${tutor?.nome ?? 'O tutor'} compartilhou ${NOME_ORIGEM[origem]} de ${pet.nome}. Abra o paciente para ler.`,
      tipo: 'RESUMO',
      pathKey: `/pacientes/${vinculo.pacienteId}?aba=resumos`,
    });

    return { ok: true, resumoId: resumo.id, clinicaNome: vinculo.paciente.clinica.nome };
  }

  // ── Novidades (bolinha vermelha) ────────────────────────────────────────────
  async novidadesResumo(userId) {
    const grupos = await prisma.novidadePet.groupBy({ by: ['petId', 'tipo'], where: { vistaEm: null, pet: { userId } }, _count: { _all: true } });
    const porPet = {};
    let total = 0;
    for (const g of grupos) {
      const p = (porPet[g.petId] ??= { total: 0, REGISTRO: 0, VACINA: 0, AGENDAMENTO: 0, DOCUMENTO: 0, VINCULO: 0 });
      p[g.tipo] = g._count._all; p.total += g._count._all; total += g._count._all;
    }
    return { total, porPet };
  }

  async marcarNovidadesVistas(userId, petId, tipos) {
    await petDoTutor(petId, userId);
    const validos = ['REGISTRO', 'VACINA', 'AGENDAMENTO', 'DOCUMENTO', 'VINCULO'];
    const filtro = Array.isArray(tipos) && tipos.length ? tipos.filter((t) => validos.includes(t)) : validos;
    await prisma.novidadePet.updateMany({ where: { petId: String(petId), vistaEm: null, tipo: { in: filtro } }, data: { vistaEm: new Date() } });
    return { ok: true };
  }
}

module.exports = new TutorClinicaService();
