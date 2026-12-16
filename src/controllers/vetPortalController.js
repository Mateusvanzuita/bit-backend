// src/controllers/vetPortalController.js
// Handlers do portal do vet. Toda a regra mora nos serviços; aqui só liga a requisição ao serviço.
// clinicaId / usuarioId vêm SEMPRE de req.vet (token validado), nunca do corpo ou da URL.
const asyncHandler = require('../utils/asyncHandler');
const { ok } = require('../utils/vetCommon');
const { VetError } = require('../utils/vetErrors');
const paciente = require('../services/vetPacienteService');
const agenda = require('../services/vetAgendaService');
const prontuario = require('../services/vetProntuarioService');
const painel = require('../services/vetPainelService');
const perfil = require('../services/vetPerfilService');
const resumos = require('../services/vetResumoService');
const equipe = require('../services/vetEquipeService');
const { gerarPdfDocumento } = require('../utils/vetPdf');

// h(fn, status): fn(req) devolve o objeto de dados.
const h = (fn, status = 200) => asyncHandler(async (req, res) => ok(res, await fn(req), status));
const cl = (req) => req.vet.clinicaId;
const us = (req) => req.vet.usuarioId;

module.exports = {
  // Painel
  dashboard: h((req) => painel.dashboard(cl(req), req.vet)),
  metricas: h((req) => painel.metricas(cl(req), req.query)),
  listarNotificacoes: h((req) => painel.listarNotificacoes(cl(req), req.query)),
  contarNotificacoes: h((req) => painel.contarNaoLidas(cl(req))),
  marcarNotificacaoLida: h((req) => painel.marcarLida(cl(req), req.params.id)),
  marcarTodasNotificacoes: h((req) => painel.marcarTodasLidas(cl(req))),

  // Pacientes
  listarPacientes: h((req) => paciente.listar(cl(req), req.query)),
  criarPaciente: h((req) => paciente.criar(cl(req), us(req), req.body ?? {}), 201),
  obterPaciente: h((req) => paciente.obter(cl(req), req.params.id)),
  atualizarPaciente: h((req) => paciente.atualizar(cl(req), us(req), req.params.id, req.body ?? {})),
  gerarCodigoVinculo: h((req) => paciente.gerarCodigo(cl(req), us(req), req.params.id), 201),
  vincularPorCodigo: h((req) => paciente.vincularPorCodigoDoTutor(cl(req), us(req), req.body ?? {})),
  desvincularPaciente: h((req) => paciente.desvincular(cl(req), us(req), req.params.id)),
  linhaDoTempo: h((req) => paciente.linhaDoTempo(cl(req), req.params.id)),
  seriePeso: h((req) => paciente.seriePeso(cl(req), req.params.id)),
  resumoIa: h((req) => paciente.resumoIa(cl(req), us(req), req.params.id)),
  listarVacinasPaciente: h((req) => prontuario.listarVacinas(cl(req), req.params.id)),
  listarResumos: h((req) => resumos.listar(cl(req), req.params.id)),
  marcarResumoLido: h((req) => resumos.marcarLido(cl(req), req.params.id)),

  // Agenda
  horarios: h((req) => agenda.horarios(cl(req), req.query)),
  listarAgenda: h((req) => agenda.listar(cl(req), req.query)),
  pedidosPendentes: h((req) => agenda.pendentes(cl(req))),
  obterAgendamento: h((req) => agenda.obter(cl(req), req.params.id)),
  criarAgendamento: h((req) => agenda.criar(cl(req), us(req), req.body ?? {}), 201),
  atualizarAgendamento: h((req) => agenda.atualizar(cl(req), us(req), req.params.id, req.body ?? {})),
  aceitarPedido: h((req) => agenda.aceitar(cl(req), us(req), req.params.id, req.body ?? {})),
  recusarPedido: h((req) => agenda.recusar(cl(req), us(req), req.params.id, req.body ?? {})),
  proporHorario: h((req) => agenda.propor(cl(req), us(req), req.params.id, req.body ?? {})),
  cancelarAgendamento: h((req) => agenda.cancelar(cl(req), us(req), req.params.id, req.body ?? {})),
  concluirAgendamento: h((req) => agenda.marcar(cl(req), us(req), req.params.id, 'CONCLUIDO')),
  faltouAgendamento: h((req) => agenda.marcar(cl(req), us(req), req.params.id, 'FALTOU')),
  iniciarAtendimento: h((req) => agenda.iniciarAtendimento(cl(req), us(req), req.params.id), 201),
  obterDisponibilidade: h((req) => agenda.obterDisponibilidade(cl(req))),
  definirDisponibilidade: h((req) => agenda.definirDisponibilidade(cl(req), req.vet, req.params.veterinarioId, req.body ?? {})),
  listarBloqueios: h((req) => agenda.listarBloqueios(cl(req))),
  criarBloqueio: h((req) => agenda.criarBloqueio(cl(req), req.vet, req.body ?? {}), 201),
  removerBloqueio: h((req) => agenda.removerBloqueio(cl(req), req.vet, req.params.id)),

  // Prontuário
  listarRegistros: h((req) => prontuario.listar(cl(req), req.query)),
  criarRegistro: h((req) => prontuario.criar(cl(req), req.vet, req.body ?? {}), 201),
  obterRegistro: h((req) => prontuario.obter(cl(req), req.vet, req.params.id)),
  atualizarRegistro: h((req) => prontuario.atualizar(cl(req), req.vet, req.params.id, req.body ?? {})),
  excluirRascunho: h((req) => prontuario.excluirRascunho(cl(req), req.vet, req.params.id)),
  fecharRegistro: h((req) => prontuario.fechar(cl(req), req.vet, req.params.id)),
  adendarRegistro: h((req) => prontuario.adendar(cl(req), req.vet, req.params.id, req.body ?? {}), 201),
  adicionarAnexo: h((req) => prontuario.adicionarAnexo(cl(req), req.vet, req.params.id, req.body ?? {}), 201),
  removerAnexo: h((req) => prontuario.removerAnexo(cl(req), req.vet, req.params.id, req.params.anexoId)),
  adicionarVacina: h((req) => prontuario.adicionarVacina(cl(req), req.vet, req.params.id, req.body ?? {}), 201),
  removerVacina: h((req) => prontuario.removerVacina(cl(req), req.vet, req.params.id, req.params.vacinaId)),
  reforcos: h((req) => prontuario.reforcosProximos(cl(req), 60, 50).then((itens) => ({ itens }))),

  // Documentos
  listarDocumentos: h((req) => prontuario.listarDocumentos(cl(req), req.query)),
  criarDocumento: h((req) => prontuario.criarDocumento(cl(req), req.vet, req.body ?? {}), 201),
  documentoPdf: asyncHandler(async (req, res) => {
    const dados = await prontuario.documentoParaPdf({ id: String(req.params.id), clinicaId: cl(req) });
    const pdf = await gerarPdfDocumento(dados);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${dados.doc.numero}.pdf"`, 'Cache-Control': 'no-store' }).send(pdf);
  }),

  // Configurações
  obterClinica: h((req) => perfil.obterClinica(cl(req))),
  atualizarClinica: h((req) => perfil.atualizarClinica(cl(req), us(req), req.body ?? {})),
  obterPerfil: h((req) => perfil.obterPerfil(us(req))),
  atualizarPerfil: h((req) => perfil.atualizarPerfil(us(req), req.body ?? {})),
  alterarSenha: h((req) => perfil.alterarSenha(us(req), req.body ?? {})),

  // Equipe (somente ADMIN_CLINICA — garantido na rota)
  listarEquipe: h((req) => equipe.listar(cl(req))),
  convidarEquipe: h((req) => equipe.convidar(cl(req), req.vet, req.body ?? {}), 201),
  revogarConviteEquipe: h((req) => equipe.revogarConvite(cl(req), req.vet, req.params.id)),
  statusEquipe: h((req) => {
    if (typeof req.body?.bloqueado !== 'boolean') throw new VetError('Informe "bloqueado" (true/false).', 400, 'VALIDACAO');
    return equipe.alterarStatus(cl(req), req.vet, req.params.id, req.body.bloqueado);
  }),
  papelEquipe: h((req) => equipe.alterarPapel(cl(req), req.vet, req.params.id, req.body?.papel)),

  // Upload (o arquivo já foi para o Cloudinary no middleware; devolve só a URL)
  upload: asyncHandler(async (req, res) => {
    ok(res, { url: req.file.path, nomeArquivo: req.file.originalname, tipoArquivo: req.file.mimetype }, 201);
  }),
};
