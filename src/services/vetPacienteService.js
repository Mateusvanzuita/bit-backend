// src/services/vetPacienteService.js
// Pacientes da clínica (com ou sem app), vínculo com o pet do tutor, linha do tempo, peso e resumo por IA.
const crypto = require('crypto');
const prisma = require('../config/database');
const { VetError } = require('../utils/vetErrors');
const c = require('../utils/vetCommon');
const { gerarResumoClinico } = require('./vetAiService');

const CODIGO_VALIDADE_MS = 15 * 60 * 1000;

// Opções vindas dos enums do Prisma (fonte única: nunca divergem do app).
const { Especie, SexoPet } = require('@prisma/client');
const especiesValidas = () => Object.values(Especie);
const sexosValidos = () => Object.values(SexoPet);

const SELECT_LISTA = {
  id: true, nome: true, especie: true, raca: true, sexo: true, fotoUrl: true, tutorNome: true, tutorTelefone: true, ativo: true, dataNascimento: true, peso: true,
  vinculos: { where: { status: 'ATIVO' }, select: { id: true, vinculadoEm: true } },
};

function serializarLista(p, ultimo) {
  return {
    id: p.id, nome: p.nome, especie: p.especie, raca: p.raca, sexo: p.sexo, fotoUrl: p.fotoUrl, tutorNome: p.tutorNome, tutorTelefone: p.tutorTelefone,
    ativo: p.ativo, dataNascimento: p.dataNascimento, peso: p.peso, noApp: p.vinculos.length > 0, ultimoAtendimentoEm: ultimo ?? null,
  };
}

async function dadosDoPaciente(clinicaId, body, { parcial = false } = {}) {
  const [esp, sex] = [especiesValidas(), sexosValidos()];
  const d = {};
  const quando = (k) => !parcial || c.tem(body, k);
  if (quando('nome')) d.nome = c.texto(body.nome, { label: 'o nome do paciente', min: 1, max: 80, obrigatorio: true });
  if (quando('especie')) d.especie = c.opcao(body.especie, esp, { label: 'A espécie', obrigatorio: true });
  if (quando('raca')) d.raca = c.texto(body.raca, { label: 'A raça', max: 80 });
  if (quando('sexo')) d.sexo = c.opcao(body.sexo, sex, { label: 'O sexo' });
  if (quando('dataNascimento')) d.dataNascimento = c.data(body.dataNascimento, { label: 'A data de nascimento' });
  if (quando('peso')) d.peso = c.numero(body.peso, { label: 'O peso', min: 0.01, max: 500 });
  if (quando('cor')) d.cor = c.texto(body.cor, { label: 'A cor', max: 60 });
  if (quando('microchip')) d.microchip = c.texto(body.microchip, { label: 'O microchip', max: 40 });
  if (quando('castrado')) d.castrado = Boolean(body.castrado);
  if (c.tem(body, 'alergias')) d.alergias = c.lista(body.alergias, { label: 'As alergias' });
  if (c.tem(body, 'doencasCronicas')) d.doencasCronicas = c.lista(body.doencasCronicas, { label: 'As doenças crônicas' });
  if (quando('observacoes')) d.observacoes = c.texto(body.observacoes, { label: 'As observações', max: 2000 });
  if (quando('fotoUrl')) d.fotoUrl = c.urlCloudinary(body.fotoUrl, { label: 'A foto' });
  if (quando('tutorNome')) d.tutorNome = c.texto(body.tutorNome, { label: 'o nome do tutor', min: 2, max: 120, obrigatorio: true });
  if (quando('tutorTelefone')) d.tutorTelefone = c.texto(body.tutorTelefone, { label: 'O telefone', max: 30 });
  if (quando('tutorEmail')) d.tutorEmail = c.email(body.tutorEmail, { label: 'O e-mail do tutor' });
  return d;
}

async function codigoUnico() {
  for (let i = 0; i < 8; i++) {
    const codigo = String(crypto.randomInt(100000, 1000000));
    const ex = await prisma.codigoVinculo.findUnique({ where: { codigo }, select: { id: true } });
    if (!ex) return codigo;
  }
  throw new VetError('Não foi possível gerar o código agora. Tente de novo.', 503, 'INDISPONIVEL');
}

class VetPacienteService {
  async listar(clinicaId, query) {
    const { skip, take, pagina, porPagina } = c.paginacao(query);
    const where = { clinicaId, ativo: query.arquivados === 'true' ? false : true };
    const busca = c.texto(query.busca, { label: 'A busca', max: 80 });
    if (busca) where.OR = [{ nome: { contains: busca, mode: 'insensitive' } }, { tutorNome: { contains: busca, mode: 'insensitive' } }, { microchip: { contains: busca, mode: 'insensitive' } }];
    if (query.noApp === 'true') where.vinculos = { some: { status: 'ATIVO' } };
    const [total, itens] = await Promise.all([
      prisma.paciente.count({ where }),
      prisma.paciente.findMany({ where, select: SELECT_LISTA, orderBy: { nome: 'asc' }, skip, take }),
    ]);
    const ultimos = itens.length
      ? await prisma.registroClinico.groupBy({ by: ['pacienteId'], where: { pacienteId: { in: itens.map((i) => i.id) }, status: 'FECHADO' }, _max: { data: true } })
      : [];
    const mapa = new Map(ultimos.map((u) => [u.pacienteId, u._max.data]));
    return { itens: itens.map((p) => serializarLista(p, mapa.get(p.id))), total, pagina, porPagina };
  }

  async criar(clinicaId, usuarioId, body) {
    const dados = await dadosDoPaciente(clinicaId, body);
    const p = await prisma.paciente.create({ data: { ...dados, clinicaId, alergias: dados.alergias ?? [], doencasCronicas: dados.doencasCronicas ?? [] } });
    await c.auditar(clinicaId, usuarioId, 'CRIAR', 'paciente', p.id);
    return { paciente: await this._detalhe(clinicaId, p.id) };
  }

  async _detalhe(clinicaId, id) {
    const p = await c.pacienteDaClinica(clinicaId, id);
    const [vinculo, proximasVacinas, ultimo, contagens, pet] = await Promise.all([
      prisma.vinculoPaciente.findFirst({ where: { pacienteId: id, status: 'ATIVO' }, select: { id: true, petId: true, vinculadoEm: true, origem: true } }),
      prisma.vacinaPaciente.findMany({ where: { pacienteId: id, proximaDose: { not: null } }, orderBy: { proximaDose: 'asc' }, take: 5, select: { id: true, nome: true, proximaDose: true } }),
      prisma.registroClinico.findFirst({ where: { pacienteId: id, status: 'FECHADO' }, orderBy: { data: 'desc' }, select: { id: true, tipo: true, data: true } }),
      prisma.registroClinico.count({ where: { pacienteId: id } }),
      null,
    ]);
    const petApp = vinculo
      ? await prisma.pet.findUnique({ where: { id: vinculo.petId }, select: { id: true, nome: true, foto: true, peso: true, alergiasRestricoes: true, doencasCronicas: true, user: { select: { nome: true } } } })
      : null;
    return {
      ...p,
      vinculo: vinculo ? { id: vinculo.id, vinculadoEm: vinculo.vinculadoEm, origem: vinculo.origem, tutorApp: petApp?.user?.nome ?? null, petApp: petApp ? { nome: petApp.nome, foto: petApp.foto } : null } : null,
      proximasVacinas, ultimoAtendimento: ultimo, totalRegistros: contagens,
    };
  }

  async obter(clinicaId, id) { return { paciente: await this._detalhe(clinicaId, id) }; }

  async atualizar(clinicaId, usuarioId, id, body) {
    await c.pacienteDaClinica(clinicaId, id, { id: true });
    const dados = await dadosDoPaciente(clinicaId, body, { parcial: true });
    if (c.tem(body, 'ativo')) dados.ativo = Boolean(body.ativo);
    await prisma.paciente.update({ where: { id }, data: dados });
    await c.auditar(clinicaId, usuarioId, 'EDITAR', 'paciente', id);
    return { paciente: await this._detalhe(clinicaId, id) };
  }

  // ── Vínculo com o app ───────────────────────────────────────────────────────
  /** A clínica gera um código; o tutor digita no app e escolhe o pet. */
  async gerarCodigo(clinicaId, usuarioId, pacienteId) {
    await c.pacienteDaClinica(clinicaId, pacienteId, { id: true });
    const ativo = await prisma.vinculoPaciente.findFirst({ where: { pacienteId, status: 'ATIVO' }, select: { id: true } });
    if (ativo) throw new VetError('Este paciente já está vinculado a um tutor no app.', 409, 'JA_VINCULADO');
    await prisma.codigoVinculo.deleteMany({ where: { pacienteId, origem: 'CLINICA', usadoEm: null } });
    const codigo = await codigoUnico();
    const expiraEm = new Date(Date.now() + CODIGO_VALIDADE_MS);
    await prisma.codigoVinculo.create({ data: { codigo, origem: 'CLINICA', clinicaId, pacienteId, expiraEm } });
    await c.auditar(clinicaId, usuarioId, 'GERAR_CODIGO_VINCULO', 'paciente', pacienteId);
    return { codigo, expiraEm };
  }

  /** O tutor gerou um código no app; a clínica digita aqui (e escolhe um paciente existente ou cria um novo a partir do pet). */
  async vincularPorCodigoDoTutor(clinicaId, usuarioId, body) {
    const codigo = String(body.codigo ?? '').replace(/\D/g, '');
    if (codigo.length !== 6) throw c.falha('O código tem 6 números.');
    const cod = await prisma.codigoVinculo.findFirst({ where: { codigo, origem: 'TUTOR', usadoEm: null, expiraEm: { gt: new Date() } }, include: { pet: { include: { user: { select: { id: true, nome: true, email: true } } } } } });
    if (!cod || !cod.pet) throw new VetError('Código inválido ou expirado.', 404, 'CODIGO_INVALIDO');
    const pet = cod.pet;
    const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId }, select: { nome: true } });

    let pacienteId = body.pacienteId ? String(body.pacienteId) : null;
    if (pacienteId) {
      await c.pacienteDaClinica(clinicaId, pacienteId, { id: true });
      const outro = await prisma.vinculoPaciente.findFirst({ where: { pacienteId, status: 'ATIVO', NOT: { petId: pet.id } }, select: { id: true } });
      if (outro) throw new VetError('Este paciente já está vinculado a outro pet do app.', 409, 'JA_VINCULADO');
    } else {
      const jaTem = await prisma.vinculoPaciente.findFirst({ where: { petId: pet.id, status: 'ATIVO', paciente: { clinicaId } }, select: { pacienteId: true } });
      pacienteId = jaTem?.pacienteId ?? (await prisma.paciente.create({
        data: {
          clinicaId, nome: pet.nome, especie: pet.especie, raca: pet.raca, sexo: pet.sexo, dataNascimento: pet.dataNascimento, peso: pet.peso || null,
          cor: pet.cor, microchip: pet.microchip, castrado: pet.castrado, fotoUrl: pet.foto, alergias: pet.alergiasRestricoes ?? [], doencasCronicas: pet.doencasCronicas ?? [],
          tutorNome: pet.user.nome, tutorEmail: pet.user.email,
        },
      })).id;
    }

    await prisma.$transaction([
      prisma.vinculoPaciente.upsert({
        where: { pacienteId_petId: { pacienteId, petId: pet.id } },
        create: { pacienteId, petId: pet.id, origem: 'TUTOR' },
        update: { status: 'ATIVO', revogadoEm: null, revogadoPor: null, vinculadoEm: new Date(), origem: 'TUTOR' },
      }),
      prisma.codigoVinculo.update({ where: { id: cod.id }, data: { usadoEm: new Date() } }),
    ]);
    await c.auditar(clinicaId, usuarioId, 'VINCULAR_APP', 'paciente', pacienteId);
    await c.avisarTutor(pacienteId, {
      tipoNovidade: 'VINCULO', clinicaNome: clinica.nome, titulo: 'Clínica vinculada',
      mensagem: `${clinica.nome} agora acompanha {pet} pelo Bitzy.`, pathKey: '/pets/{id}/historico',
    });
    return { paciente: await this._detalhe(clinicaId, pacienteId) };
  }

  async desvincular(clinicaId, usuarioId, pacienteId) {
    await c.pacienteDaClinica(clinicaId, pacienteId, { id: true });
    const v = await prisma.vinculoPaciente.findFirst({ where: { pacienteId, status: 'ATIVO' } });
    if (!v) throw new VetError('Este paciente não está vinculado ao app.', 404, 'NAO_ENCONTRADO');
    await prisma.vinculoPaciente.update({ where: { id: v.id }, data: { status: 'REVOGADO', revogadoEm: new Date(), revogadoPor: 'CLINICA' } });
    await c.auditar(clinicaId, usuarioId, 'DESVINCULAR_APP', 'paciente', pacienteId);
    return { ok: true };
  }

  // ── Histórico ────────────────────────────────────────────────────────────────
  async linhaDoTempo(clinicaId, id) {
    await c.pacienteDaClinica(clinicaId, id, { id: true });
    const [registros, vacinas, documentos] = await Promise.all([
      prisma.registroClinico.findMany({ where: { pacienteId: id }, orderBy: { data: 'desc' }, take: 200, select: { id: true, tipo: true, data: true, status: true, queixa: true, descricao: true, diagnostico: true, peso: true, veterinario: { select: { nome: true } } } }),
      prisma.vacinaPaciente.findMany({ where: { pacienteId: id }, orderBy: { dataAplicada: 'desc' }, take: 200 }),
      prisma.documentoClinico.findMany({ where: { pacienteId: id }, orderBy: { emitidoEm: 'desc' }, take: 100, select: { id: true, tipo: true, titulo: true, numero: true, emitidoEm: true } }),
    ]);
    return { registros: registros.map((r) => ({ ...r, veterinarioNome: r.veterinario.nome, veterinario: undefined })), vacinas, documentos };
  }

  async seriePeso(clinicaId, id) {
    const p = await c.pacienteDaClinica(clinicaId, id, { id: true });
    const regs = await prisma.registroClinico.findMany({ where: { pacienteId: p.id, status: 'FECHADO', peso: { not: null } }, orderBy: { data: 'asc' }, select: { data: true, peso: true } });
    return { pontos: regs.map((r) => ({ data: r.data, peso: r.peso })) };
  }

  async resumoIa(clinicaId, usuarioId, id) {
    const p = await c.pacienteDaClinica(clinicaId, id);
    const [registros, vacinas] = await Promise.all([
      prisma.registroClinico.findMany({ where: { pacienteId: id, status: 'FECHADO' }, orderBy: { data: 'desc' }, take: 20 }),
      prisma.vacinaPaciente.findMany({ where: { pacienteId: id }, orderBy: { dataAplicada: 'desc' }, take: 30 }),
    ]);
    if (!registros.length && !vacinas.length) return { resumo: 'Este paciente ainda não tem histórico clínico registrado no sistema.' };
    const dia = (d) => d.toISOString().slice(0, 10);
    const linhasRegistros = registros.map((r) => `- [${r.tipo}] ${dia(r.data)}: ${r.descricao}${r.diagnostico ? ` | diagnóstico registrado: ${r.diagnostico}` : ''}${r.peso ? ` (peso: ${r.peso}kg)` : ''}${r.retornoRecomendadoEm ? ` — retorno recomendado em ${dia(r.retornoRecomendadoEm)}` : ''}`).join('\n');
    const linhasVacinas = vacinas.map((v) => `- ${v.categoria === 'dewormer' ? 'Vermífugo' : 'Vacina'} ${v.nome} aplicada em ${dia(v.dataAplicada)}${v.proximaDose ? `, próxima dose em ${dia(v.proximaDose)}` : ''}`).join('\n');
    const prompt = `PACIENTE: ${p.nome} (${p.especie}, raça ${p.raca ?? 'não informada'}, peso cadastrado: ${p.peso ?? 'não informado'}kg)\n\nHISTÓRICO CLÍNICO (mais recente primeiro):\n${linhasRegistros || 'Nenhum registro clínico ainda.'}\n\nVACINAS:\n${linhasVacinas || 'Nenhuma vacina registrada.'}\n\nResuma este histórico para o veterinário antes do atendimento de hoje.`;
    await c.auditar(clinicaId, usuarioId, 'RESUMO_IA', 'paciente', id);
    return { resumo: await gerarResumoClinico(prompt) };
  }
}

module.exports = new VetPacienteService();
