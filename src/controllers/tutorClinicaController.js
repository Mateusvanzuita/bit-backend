// src/controllers/tutorClinicaController.js
// Rotas do APP (tutor autenticado): clínicas, pedidos de atendimento, vínculo, histórico e novidades.
const asyncHandler = require('../utils/asyncHandler');
const svc = require('../services/tutorClinicaService');
const { gerarPdfDocumento } = require('../utils/vetPdf');

const ok = (res, data, status = 200) => res.status(status).json({ status: 'success', data });
const h = (fn, status = 200) => asyncHandler(async (req, res) => ok(res, await fn(req), status));
const uid = (req) => req.user.id;

module.exports = {
  buscarClinicas: h((req) => svc.buscar(req.query, uid(req))),
  perfilClinica: h((req) => svc.perfil(req.params.id, uid(req))),
  horariosClinica: h((req) => svc.horarios(req.params.id, req.query, uid(req))),
  solicitar: h((req) => svc.solicitar(uid(req), req.params.id, req.body ?? {}), 201),
  vincularClinica: h((req) => svc.vincularPet(uid(req), req.params.id, req.body ?? {}), 201),

  listarAgendamentos: h((req) => svc.listarAgendamentos(uid(req), req.query)),
  confirmar: h((req) => svc.confirmar(uid(req), req.params.id)),
  cancelar: h((req) => svc.cancelar(uid(req), req.params.id, req.body ?? {})),
  remarcar: h((req) => svc.pedirRemarcacao(uid(req), req.params.id, req.body ?? {})),
  aceitarProposta: h((req) => svc.responderProposta(uid(req), req.params.id, true)),
  recusarProposta: h((req) => svc.responderProposta(uid(req), req.params.id, false)),

  // Vínculo (URLs antigas mantidas: o app já publicado continua funcionando)
  consultarCodigo: h((req) => svc.consultarCodigo(req.params.codigo)),
  confirmarCodigo: h((req) => svc.confirmarCodigo(uid(req), req.params.codigo, req.body?.petId)),
  gerarCodigo: h((req) => svc.gerarCodigoDoTutor(uid(req), req.body?.petId), 201),
  listarVinculos: h((req) => svc.listarVinculos(uid(req), req.params.id)),
  revogarVinculo: h((req) => svc.revogarVinculo(uid(req), req.params.id, req.params.vinculoId)),

  historico: h((req) => svc.historico(uid(req), req.params.id)),
  listarDocumentos: h((req) => svc.listarDocumentos(uid(req), req.params.id)),
  documentoPdf: asyncHandler(async (req, res) => {
    const dados = await svc.documentoPdf(uid(req), req.params.id, req.params.docId);
    const pdf = await gerarPdfDocumento(dados);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${dados.doc.numero}.pdf"`, 'Cache-Control': 'private, no-store' }).send(pdf);
  }),
  // Devolve a URL temporária do PDF (o app abre com Linking.openURL, sem cabeçalho de autenticação).
  linkDocumento: asyncHandler(async (req, res) => {
    const { token } = await svc.linkDocumento(uid(req), req.params.id, req.params.docId);
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol).split(',')[0];
    const base = `${proto}://${req.get('host')}${req.baseUrl.replace(/\/pets$/, '')}`;
    ok(res, { url: `${base}/documentos-clinica/${token}` });
  }),
  documentoPublico: asyncHandler(async (req, res) => {
    const dados = await svc.documentoPorLink(req.params.token);
    const pdf = await gerarPdfDocumento(dados);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${dados.doc.numero}.pdf"`, 'Cache-Control': 'private, no-store' }).send(pdf);
  }),
  compartilharResumo: h((req) => svc.compartilharResumo(uid(req), req.params.id, req.body ?? {}), 201),
  novidadesResumo: h((req) => svc.novidadesResumo(uid(req))),
  pendencias: h((req) => svc.pendencias(uid(req))),
  novidadesVistas: h((req) => svc.marcarNovidadesVistas(uid(req), req.params.id, req.body?.tipos)),
};
