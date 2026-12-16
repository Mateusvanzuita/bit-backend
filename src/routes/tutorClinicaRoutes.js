// src/routes/tutorClinicaRoutes.js
// Montar em src/routes/index.js:
//   router.use('/clinicas', tutorClinicaRoutes.clinicas);
//   router.use('/agendamentos-clinica', tutorClinicaRoutes.agendamentos);
//   router.use('/vinculo-clinica', tutorClinicaRoutes.vinculo);   // substitui vinculoClinicaRoutes
//   router.use('/documentos-clinica', tutorClinicaRoutes.documentos);
const express = require('express');
const authMiddleware = require('../middlewares/auth');
const { vinculoCodigoLimiter } = require('../middlewares/rateLimiter');
const c = require('../controllers/tutorClinicaController');

// ── Buscar clínicas e pedir atendimento ─────────────────────────────────────
const clinicas = express.Router();
clinicas.use(authMiddleware);
clinicas.get('/', c.buscarClinicas);
clinicas.get('/:id', c.perfilClinica);
clinicas.get('/:id/horarios', c.horariosClinica);
clinicas.post('/:id/solicitacoes', c.solicitar);
clinicas.post('/:id/vinculo', vinculoCodigoLimiter, c.vincularClinica);

// ── Atendimentos do tutor ───────────────────────────────────────────────────
const agendamentos = express.Router();
agendamentos.use(authMiddleware);
agendamentos.get('/', c.listarAgendamentos);
agendamentos.post('/:id/confirmar', c.confirmar);
agendamentos.post('/:id/cancelar', c.cancelar);
agendamentos.post('/:id/remarcar', c.remarcar);
agendamentos.post('/:id/aceitar-proposta', c.aceitarProposta);
agendamentos.post('/:id/recusar-proposta', c.recusarProposta);

// ── Vínculo pet ↔ clínica ───────────────────────────────────────────────────
// Mesmas URLs de antes (GET /:codigo, POST /:codigo/confirmar) + gerar código do tutor.
const vinculo = express.Router();
vinculo.use(authMiddleware);
vinculo.post('/gerar', vinculoCodigoLimiter, c.gerarCodigo);
vinculo.get('/:codigo', vinculoCodigoLimiter, c.consultarCodigo);
vinculo.post('/:codigo/confirmar', vinculoCodigoLimiter, c.confirmarCodigo);

// ── Abrir PDF por link temporário (sem autenticação: o próprio token assinado é a prova) ──
const documentos = express.Router();
documentos.get('/:token', vinculoCodigoLimiter, c.documentoPublico);

module.exports = { clinicas, agendamentos, vinculo, documentos };
