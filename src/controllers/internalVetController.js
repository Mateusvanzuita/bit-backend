// src/controllers/internalVetController.js
// Chamado só pelo CRM/admin (x-internal-api-key). NÃO é o portal do vet e nunca devolve conteúdo clínico.
const acesso = require('../services/vetAcessoService');
const asyncHandler = require('../utils/asyncHandler');
const { AppError } = require('../middlewares/errorHandler');

const { EMAIL_RE } = acesso;
const ok = (res, data, status = 200) => res.status(status).json({ status: 'success', data });
const nome = (v, rotulo) => {
  if (!v || String(v).trim().length < 2) throw new AppError(`Informe ${rotulo}.`, 400);
  return String(v).trim();
};
const email = (v) => {
  if (!v || !EMAIL_RE.test(String(v).trim())) throw new AppError('E-mail inválido.', 400);
  return String(v).trim();
};

class InternalVetController {
  metricas = asyncHandler(async (req, res) => ok(res, await acesso.metricas()));

  listar = asyncHandler(async (req, res) => ok(res, await acesso.listar(req.query)));

  criar = asyncHandler(async (req, res) => {
    const b = req.body ?? {};
    if (b.tipo && !['CLINICA', 'AUTONOMO'].includes(b.tipo)) throw new AppError('Tipo inválido.', 400);
    const dados = await acesso.criarClinica({
      nome: nome(b.nome, 'o nome da clínica ou do profissional'), tipo: b.tipo, cnpjCpf: b.cnpjCpf, telefone: b.telefone, emailContato: b.emailContato,
      cidade: b.cidade, estado: b.estado, responsavelNome: nome(b.responsavelNome, 'o nome do responsável'), responsavelEmail: email(b.responsavelEmail),
    }, b.criadoPor);
    ok(res, dados, 201);
  });

  detalhar = asyncHandler(async (req, res) => ok(res, await acesso.detalhar(req.params.id)));

  atualizar = asyncHandler(async (req, res) => ok(res, { clinica: await acesso.atualizarClinica(req.params.id, req.body ?? {}) }));

  situacao = asyncHandler(async (req, res) => {
    if (typeof req.body?.ativo !== 'boolean') throw new AppError('Informe "ativo" (true/false).', 400);
    ok(res, { clinica: await acesso.alterarSituacao(req.params.id, req.body.ativo) });
  });

  statusAcesso = asyncHandler(async (req, res) => {
    if (typeof req.body?.bloqueado !== 'boolean') throw new AppError('Informe "bloqueado" (true/false).', 400);
    ok(res, { clinica: await acesso.alterarAcesso(req.params.id, req.body.bloqueado) });
  });

  gerarConvite = asyncHandler(async (req, res) => {
    const { nome: n, email: e, criadoPor } = req.body ?? {};
    ok(res, await acesso.gerarConvite(req.params.id, { nome: nome(n, 'o nome do responsável'), email: email(e) }, criadoPor), 201);
  });

  revogarConvite = asyncHandler(async (req, res) => ok(res, await acesso.revogarConvite(req.params.id, req.params.usuarioId)));
}

module.exports = new InternalVetController();
