// src/utils/vetCommon.js
// Helpers compartilhados pelos serviços do portal do veterinário: validação, paginação, notificações e auditoria.
const prisma = require('../config/database');
const env = require('../config/env');
const emailService = require('../services/emailService');
const notificationService = require('../services/notificationService');
const { VetError } = require('./vetErrors');

// ── Validação (mensagens em português simples, código VALIDACAO) ─────────────
const falha = (msg) => new VetError(msg, 400, 'VALIDACAO');

function texto(v, { label, min = 0, max = 500, obrigatorio = false } = {}) {
  if (v === undefined || v === null || String(v).trim() === '') {
    if (obrigatorio) throw falha(`Informe ${label}.`);
    return null;
  }
  const t = String(v).trim();
  if (t.length < min) throw falha(`${label}: mínimo de ${min} caracteres.`);
  if (t.length > max) throw falha(`${label}: máximo de ${max} caracteres.`);
  return t;
}

function inteiro(v, { label, min = -Infinity, max = Infinity, obrigatorio = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (obrigatorio) throw falha(`Informe ${label}.`);
    return null;
  }
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw falha(`${label} inválido.`);
  return n;
}

function numero(v, { label, min = -Infinity, max = Infinity, obrigatorio = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (obrigatorio) throw falha(`Informe ${label}.`);
    return null;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw falha(`${label} inválido.`);
  return n;
}

function data(v, { label, obrigatorio = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (obrigatorio) throw falha(`Informe ${label}.`);
    return null;
  }
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw falha(`${label} inválida.`);
  return d;
}

function opcao(v, validos, { label, obrigatorio = false, padrao } = {}) {
  if (v === undefined || v === null || v === '') {
    if (padrao !== undefined) return padrao;
    if (obrigatorio) throw falha(`Informe ${label}.`);
    return null;
  }
  if (!validos.includes(v)) throw falha(`${label} inválido.`);
  return v;
}

function lista(v, { label, maxItens = 30, maxTam = 80 } = {}) {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) throw falha(`${label} inválido.`);
  const itens = v.map((x) => String(x).trim()).filter(Boolean);
  if (itens.length > maxItens || itens.some((x) => x.length > maxTam)) throw falha(`${label} inválido.`);
  return itens;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function email(v, { label = 'o e-mail', obrigatorio = false } = {}) {
  const t = texto(v, { label, max: 160, obrigatorio });
  if (t === null) return null;
  if (!EMAIL_RE.test(t)) throw falha('E-mail inválido.');
  return t.toLowerCase();
}

// Só aceita URL https do Cloudinary (impede apontar anexo/logo para qualquer endereço).
function urlCloudinary(v, { label = 'o arquivo', obrigatorio = false } = {}) {
  const t = texto(v, { label, max: 600, obrigatorio });
  if (t === null) return null;
  let u;
  try { u = new URL(t); } catch { throw falha(`${label} inválido.`); }
  if (u.protocol !== 'https:' || u.hostname !== 'res.cloudinary.com') throw falha(`${label} inválido.`);
  return t;
}

// Corpo do PATCH: só mantém as chaves recebidas (undefined = não mexe).
const tem = (body, k) => Object.prototype.hasOwnProperty.call(body ?? {}, k);

// ── Paginação ────────────────────────────────────────────────────────────────
function paginacao(query, { padrao = 20, max = 100 } = {}) {
  const pagina = Math.max(1, parseInt(query.pagina, 10) || 1);
  const porPagina = Math.min(max, Math.max(1, parseInt(query.porPagina, 10) || padrao));
  return { pagina, porPagina, skip: (pagina - 1) * porPagina, take: porPagina };
}

// ── Acesso por clínica (multi-tenant): toda busca de dado clínico passa por aqui ─
async function pacienteDaClinica(clinicaId, id, select) {
  const p = await prisma.paciente.findFirst({ where: { id: String(id), clinicaId }, ...(select ? { select } : {}) });
  if (!p) throw new VetError('Paciente não encontrado.', 404, 'NAO_ENCONTRADO');
  return p;
}

const pathHome = (p = '') => `${env.vetPortalUrl}${p}`;

// ── Auditoria (best effort: nunca quebra o fluxo) ─────────────────────────────
async function auditar(clinicaId, usuarioId, acao, recurso, recursoId = null) {
  try {
    await prisma.auditoriaVet.create({ data: { clinicaId, usuarioId, acao, recurso, recursoId } });
  } catch (e) {
    console.error('[Auditoria vet]', e.message);
  }
}

// ── Notificar a clínica: sino do portal + e-mail para o administrador e o veterinário envolvido ─
async function notificarClinica(clinicaId, { titulo, mensagem, tipo, pathKey = null, veterinarioId = null, email: enviarEmail = true }) {
  try {
    await prisma.notificacaoVet.create({ data: { clinicaId, titulo, mensagem, tipo, pathKey } });
    if (!enviarEmail) return;
    const destinos = await prisma.vetUsuario.findMany({
      where: {
        clinicaId,
        status: 'ATIVO',
        OR: [{ papel: 'ADMIN_CLINICA' }, ...(veterinarioId ? [{ id: veterinarioId }] : [])],
      },
      select: { email: true, nome: true },
    });
    const link = pathHome(pathKey || '/notificacoes');
    for (const d of destinos) {
      emailService.sendVetAviso(d.email, d.nome, titulo, mensagem, link).catch((e) => console.error('[Aviso vet] e-mail:', e.message));
    }
  } catch (e) {
    console.error('[Notificar clínica]', e.message);
  }
}

// ── Notificar tutores dos pets vinculados a um paciente (sino + push do app) ─────────────
async function petsAtivosDoPaciente(pacienteId) {
  const vs = await prisma.vinculoPaciente.findMany({
    where: { pacienteId, status: 'ATIVO' },
    select: { petId: true, pet: { select: { id: true, nome: true, userId: true } } },
  });
  return vs.map((v) => v.pet);
}

// "Bolinha vermelha" no pet + notificação no app. tipo: REGISTRO | VACINA | AGENDAMENTO | DOCUMENTO | VINCULO
async function avisarTutor(pacienteId, { tipoNovidade, refId = null, clinicaNome, titulo, mensagem, pathKey, tipoNotificacao = 'SAUDE', semNovidade = false }) {
  try {
    const pets = await petsAtivosDoPaciente(pacienteId);
    for (const pet of pets) {
      if (!semNovidade) {
        await prisma.novidadePet.create({ data: { petId: pet.id, tipo: tipoNovidade, refId, clinicaNome, titulo } });
      }
      await notificationService.notificar(pet.userId, {
        titulo,
        mensagem: mensagem.replace('{pet}', pet.nome),
        tipo: tipoNotificacao,
        pathKey: (pathKey || '/pets/{id}/historico').replace('{id}', pet.id),
        categoria: 'PET',
      });
    }
  } catch (e) {
    console.error('[Avisar tutor]', e.message);
  }
}

const ok = (res, dados, status = 200) => res.status(status).json({ status: 'success', data: dados });

module.exports = {
  falha, texto, inteiro, numero, data, opcao, lista, email, urlCloudinary, tem,
  paginacao, pacienteDaClinica, pathHome, auditar, notificarClinica, petsAtivosDoPaciente, avisarTutor, ok,
};
