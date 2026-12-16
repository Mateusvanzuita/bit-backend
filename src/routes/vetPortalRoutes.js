// src/routes/vetPortalRoutes.js
// Montar em src/routes/index.js:   router.use('/vet-portal', require('./vetPortalRoutes'));
const express = require('express');
const vetCsrf = require('../middlewares/vetCsrf');
const authVet = require('../middlewares/authVet');
const { exigirAdminClinica } = authVet;
const vetUpload = require('../middlewares/vetUpload');
const { portalAuthLimiter, vetUploadLimiter, vinculoCodigoLimiter } = require('../middlewares/rateLimiter');
const { vetErrorHandler } = require('../utils/vetErrors');
const auth = require('../controllers/vetPortalAuthController');
const c = require('../controllers/vetPortalController');

const router = express.Router();

// Toda requisição do portal precisa do cabeçalho X-Requested-With (defesa extra contra CSRF).
router.use(vetCsrf);
// Dados clínicos e sessões nunca ficam em cache.
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// ── Autenticação (públicas) ─────────────────────────────────────────────────
router.get('/auth/convite/:token', portalAuthLimiter, auth.consultarConvite);
router.post('/auth/primeiro-acesso', portalAuthLimiter, auth.primeiroAcesso);
router.post('/auth/login', portalAuthLimiter, auth.login);
router.post('/auth/refresh', portalAuthLimiter, auth.refresh);
router.post('/auth/logout', auth.logout);
router.post('/auth/esqueci-senha', portalAuthLimiter, auth.esqueciSenha);
router.post('/auth/redefinir-senha', portalAuthLimiter, auth.redefinirSenha);

// ── Protegidas: clínica e usuário vêm do token ──────────────────────────────
router.use(authVet);

router.get('/me', auth.me);
router.get('/dashboard', c.dashboard);
router.get('/metricas', c.metricas);

// Notificações do portal
router.get('/notificacoes', c.listarNotificacoes);
router.get('/notificacoes/nao-lidas/count', c.contarNotificacoes);
router.patch('/notificacoes/todas-lidas', c.marcarTodasNotificacoes);
router.patch('/notificacoes/:id/lida', c.marcarNotificacaoLida);

// Pacientes (rotas estáticas antes de /:id)
router.get('/pacientes', c.listarPacientes);
router.post('/pacientes', c.criarPaciente);
router.post('/pacientes/vincular-por-codigo', vinculoCodigoLimiter, c.vincularPorCodigo);
router.get('/pacientes/:id', c.obterPaciente);
router.patch('/pacientes/:id', c.atualizarPaciente);
router.post('/pacientes/:id/vinculo/codigo', vinculoCodigoLimiter, c.gerarCodigoVinculo);
router.delete('/pacientes/:id/vinculo', c.desvincularPaciente);
router.get('/pacientes/:id/linha-do-tempo', c.linhaDoTempo);
router.get('/pacientes/:id/peso', c.seriePeso);
router.get('/pacientes/:id/vacinas', c.listarVacinasPaciente);
router.post('/pacientes/:id/resumo-ia', c.resumoIa);
router.get('/pacientes/:id/resumos', c.listarResumos);
router.patch('/resumos/:id/lido', c.marcarResumoLido);

// Agenda (estáticas antes de /:id)
router.get('/agenda', c.listarAgenda);
router.get('/agenda/horarios', c.horarios);
router.get('/agenda/pedidos', c.pedidosPendentes);
router.get('/agenda/disponibilidade', c.obterDisponibilidade);
router.put('/agenda/disponibilidade/:veterinarioId', c.definirDisponibilidade);
router.get('/agenda/bloqueios', c.listarBloqueios);
router.post('/agenda/bloqueios', c.criarBloqueio);
router.delete('/agenda/bloqueios/:id', c.removerBloqueio);
router.post('/agenda', c.criarAgendamento);
router.get('/agenda/:id', c.obterAgendamento);
router.patch('/agenda/:id', c.atualizarAgendamento);
router.post('/agenda/:id/aceitar', c.aceitarPedido);
router.post('/agenda/:id/recusar', c.recusarPedido);
router.post('/agenda/:id/propor-horario', c.proporHorario);
router.post('/agenda/:id/cancelar', c.cancelarAgendamento);
router.post('/agenda/:id/concluir', c.concluirAgendamento);
router.post('/agenda/:id/faltou', c.faltouAgendamento);
router.post('/agenda/:id/atendimento', c.iniciarAtendimento);

// Prontuário
router.get('/registros', c.listarRegistros);
router.get('/registros/reforcos', c.reforcos);
router.post('/registros', c.criarRegistro);
router.get('/registros/:id', c.obterRegistro);
router.patch('/registros/:id', c.atualizarRegistro);
router.delete('/registros/:id', c.excluirRascunho);
router.post('/registros/:id/fechar', c.fecharRegistro);
router.post('/registros/:id/adendos', c.adendarRegistro);
router.post('/registros/:id/anexos', c.adicionarAnexo);
router.delete('/registros/:id/anexos/:anexoId', c.removerAnexo);
router.post('/registros/:id/vacinas', c.adicionarVacina);
router.delete('/registros/:id/vacinas/:vacinaId', c.removerVacina);

// Documentos
router.get('/documentos', c.listarDocumentos);
router.post('/documentos', c.criarDocumento);
router.get('/documentos/:id/pdf', c.documentoPdf);

// Configurações
router.get('/clinica', c.obterClinica);
router.patch('/clinica', exigirAdminClinica, c.atualizarClinica);
router.get('/perfil', c.obterPerfil);
router.patch('/perfil', c.atualizarPerfil);
router.post('/perfil/senha', portalAuthLimiter, c.alterarSenha);

// Equipe (só administrador da clínica)
router.get('/equipe', c.listarEquipe);
router.post('/equipe/convites', exigirAdminClinica, c.convidarEquipe);
router.delete('/equipe/:id/convite', exigirAdminClinica, c.revogarConviteEquipe);
router.patch('/equipe/:id/status', exigirAdminClinica, c.statusEquipe);
router.patch('/equipe/:id/papel', exigirAdminClinica, c.papelEquipe);

router.post('/uploads/:tipo', vetUploadLimiter, vetUpload, c.upload);

router.use(vetErrorHandler);

module.exports = router;
