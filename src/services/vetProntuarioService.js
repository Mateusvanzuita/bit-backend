// src/services/vetProntuarioService.js
// Prontuário: registros clínicos (rascunho → fechado e assinado), adendos, anexos, vacinas aplicadas e documentos (receita/atestado).
// Registro fechado NÃO é editado: correções entram como adendo (histórico preservado).
const crypto = require('crypto');
const prisma = require('../config/database');
const { VetError } = require('../utils/vetErrors');
const c = require('../utils/vetCommon');

const TIPOS_REGISTRO = ['CONSULTA', 'RETORNO', 'VACINACAO', 'VERMIFUGACAO', 'PROCEDIMENTO', 'CIRURGIA', 'EXAME', 'OBSERVACAO'];
const TIPOS_DOC = ['RECEITA', 'ATESTADO', 'DECLARACAO'];
const TITULO_REGISTRO = { CONSULTA: 'Consulta', RETORNO: 'Retorno', VACINACAO: 'Vacinação', VERMIFUGACAO: 'Vermifugação', PROCEDIMENTO: 'Procedimento', CIRURGIA: 'Cirurgia', EXAME: 'Exame', OBSERVACAO: 'Observação' };

const incluirDetalhe = {
  paciente: { select: { id: true, nome: true, especie: true, tutorNome: true } },
  veterinario: { select: { id: true, nome: true, crmv: true, crmvUf: true } },
  anexos: { orderBy: { criadoEm: 'asc' } },
  adendos: { orderBy: { criadoEm: 'asc' } },
  vacinas: { orderBy: { criadoEm: 'asc' } },
  documentos: { select: { id: true, tipo: true, titulo: true, numero: true, emitidoEm: true }, orderBy: { emitidoEm: 'desc' } },
};

const assinaturaTexto = (u) => (u.crmv && u.crmvUf ? `CRMV-${u.crmvUf} ${u.crmv}` : null);

function serializar(r) {
  return {
    id: r.id, tipo: r.tipo, data: r.data, status: r.status, queixa: r.queixa, descricao: r.descricao, diagnostico: r.diagnostico, conduta: r.conduta,
    peso: r.peso, temperatura: r.temperatura, retornoRecomendadoEm: r.retornoRecomendadoEm, visivelTutor: r.visivelTutor,
    fechadoEm: r.fechadoEm, assinaturaNome: r.assinaturaNome, assinaturaCrmv: r.assinaturaCrmv, agendamentoId: r.agendamentoId,
    paciente: r.paciente, veterinario: r.veterinario, anexos: r.anexos, adendos: r.adendos, vacinas: r.vacinas, documentos: r.documentos,
  };
}

async function buscar(clinicaId, id) {
  const r = await prisma.registroClinico.findFirst({ where: { id: String(id), clinicaId }, include: incluirDetalhe });
  if (!r) throw new VetError('Registro não encontrado.', 404, 'NAO_ENCONTRADO');
  return r;
}

function exigirRascunho(r) {
  if (r.status !== 'RASCUNHO') throw new VetError('Este registro já foi fechado. Use um adendo para complementar.', 409, 'REGISTRO_FECHADO');
}
function exigirAutorOuAdmin(r, usuario) {
  if (r.veterinarioId !== usuario.usuarioId && usuario.papel !== 'ADMIN_CLINICA') {
    throw new VetError('Só quem abriu o registro (ou o administrador) pode alterá-lo.', 403, 'SEM_PERMISSAO');
  }
}

function camposRegistro(body, { parcial = false } = {}) {
  const q = (k) => !parcial || c.tem(body, k);
  const d = {};
  if (q('tipo')) d.tipo = c.opcao(body.tipo, TIPOS_REGISTRO, { label: 'O tipo', obrigatorio: true });
  if (q('data')) d.data = c.data(body.data, { label: 'A data', obrigatorio: true });
  if (q('queixa')) d.queixa = c.texto(body.queixa, { label: 'A queixa', max: 3000 });
  if (q('descricao')) d.descricao = c.texto(body.descricao, { label: 'A descrição', max: 10000 }) ?? '';
  if (q('diagnostico')) d.diagnostico = c.texto(body.diagnostico, { label: 'O diagnóstico', max: 3000 });
  if (q('conduta')) d.conduta = c.texto(body.conduta, { label: 'A conduta', max: 5000 });
  if (q('peso')) d.peso = c.numero(body.peso, { label: 'O peso', min: 0.01, max: 500 });
  if (q('temperatura')) d.temperatura = c.numero(body.temperatura, { label: 'A temperatura', min: 30, max: 45 });
  if (q('retornoRecomendadoEm')) d.retornoRecomendadoEm = c.data(body.retornoRecomendadoEm, { label: 'A data de retorno' });
  if (q('visivelTutor')) d.visivelTutor = body.visivelTutor === undefined ? true : Boolean(body.visivelTutor);
  return d;
}

class VetProntuarioService {
  async listar(clinicaId, query) {
    const { skip, take, pagina, porPagina } = c.paginacao(query);
    const where = { clinicaId };
    if (query.pacienteId) where.pacienteId = String(query.pacienteId);
    if (query.status) where.status = c.opcao(query.status, ['RASCUNHO', 'FECHADO'], { label: 'O status' });
    if (query.tipo) where.tipo = c.opcao(query.tipo, TIPOS_REGISTRO, { label: 'O tipo' });
    if (query.veterinarioId) where.veterinarioId = String(query.veterinarioId);
    const busca = c.texto(query.busca, { label: 'A busca', max: 80 });
    if (busca) where.paciente = { OR: [{ nome: { contains: busca, mode: 'insensitive' } }, { tutorNome: { contains: busca, mode: 'insensitive' } }] };
    const [total, itens] = await Promise.all([
      prisma.registroClinico.count({ where }),
      prisma.registroClinico.findMany({
        where, orderBy: { data: 'desc' }, skip, take,
        select: { id: true, tipo: true, data: true, status: true, queixa: true, descricao: true, diagnostico: true, peso: true, paciente: { select: { id: true, nome: true, tutorNome: true, fotoUrl: true } }, veterinario: { select: { id: true, nome: true } } },
      }),
    ]);
    return { itens, total, pagina, porPagina };
  }

  async criar(clinicaId, usuario, body) {
    await c.pacienteDaClinica(clinicaId, body.pacienteId, { id: true });
    const dados = camposRegistro({ data: new Date().toISOString(), ...body });
    const r = await prisma.registroClinico.create({ data: { ...dados, clinicaId, pacienteId: String(body.pacienteId), veterinarioId: usuario.usuarioId, status: 'RASCUNHO' }, include: incluirDetalhe });
    await c.auditar(clinicaId, usuario.usuarioId, 'ABRIR_REGISTRO', 'registro', r.id);
    return { registro: serializar(r) };
  }

  async obter(clinicaId, usuario, id) {
    const r = await buscar(clinicaId, id);
    await c.auditar(clinicaId, usuario.usuarioId, 'LER_REGISTRO', 'registro', id);
    return { registro: serializar(r) };
  }

  async atualizar(clinicaId, usuario, id, body) {
    const r = await buscar(clinicaId, id);
    exigirRascunho(r); exigirAutorOuAdmin(r, usuario);
    const dados = camposRegistro(body, { parcial: true });
    const upd = await prisma.registroClinico.update({ where: { id }, data: dados, include: incluirDetalhe });
    return { registro: serializar(upd) };
  }

  async excluirRascunho(clinicaId, usuario, id) {
    const r = await buscar(clinicaId, id);
    exigirRascunho(r); exigirAutorOuAdmin(r, usuario);
    await prisma.registroClinico.delete({ where: { id } });
    await c.auditar(clinicaId, usuario.usuarioId, 'EXCLUIR_RASCUNHO', 'registro', id);
    return { ok: true };
  }

  async fechar(clinicaId, usuario, id) {
    const r = await buscar(clinicaId, id);
    exigirRascunho(r); exigirAutorOuAdmin(r, usuario);
    if (!r.descricao || r.descricao.trim().length < 3) throw c.falha('Escreva a descrição do atendimento antes de fechar.');
    const autor = await prisma.vetUsuario.findUnique({ where: { id: r.veterinarioId }, select: { nome: true, crmv: true, crmvUf: true } });
    const ass = assinaturaTexto(autor);
    if (!ass) throw new VetError('Informe o CRMV e a UF do veterinário em Configurações para assinar o registro.', 409, 'CRMV_OBRIGATORIO');
    const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId }, select: { nome: true } });

    const upd = await prisma.$transaction(async (tx) => {
      const f = await tx.registroClinico.update({ where: { id }, data: { status: 'FECHADO', fechadoEm: new Date(), assinaturaNome: autor.nome, assinaturaCrmv: ass }, include: incluirDetalhe });
      if (r.peso) await tx.paciente.update({ where: { id: r.pacienteId }, data: { peso: r.peso } });
      return f;
    });
    // Peso novo também vai para o pet do tutor (ele acompanha o peso no app).
    if (r.peso) {
      const vs = await c.petsAtivosDoPaciente(r.pacienteId);
      if (vs.length) await prisma.pet.updateMany({ where: { id: { in: vs.map((p) => p.id) } }, data: { peso: r.peso } });
    }
    await c.auditar(clinicaId, usuario.usuarioId, 'FECHAR_REGISTRO', 'registro', id);

    if (r.visivelTutor) {
      await c.avisarTutor(r.pacienteId, {
        tipoNovidade: 'REGISTRO', refId: id, clinicaNome: clinica.nome, titulo: `Novo registro: ${TITULO_REGISTRO[r.tipo]}`,
        mensagem: `${clinica.nome} registrou ${TITULO_REGISTRO[r.tipo].toLowerCase()} de {pet}. Veja no histórico.`, pathKey: '/pets/{id}/historico',
      });
      for (const v of r.vacinas) {
        await c.avisarTutor(r.pacienteId, {
          tipoNovidade: 'VACINA', refId: v.id, clinicaNome: clinica.nome, titulo: `${v.categoria === 'dewormer' ? 'Vermífugo' : 'Vacina'}: ${v.nome}`,
          mensagem: `${clinica.nome} registrou ${v.nome} de {pet}${v.proximaDose ? ' e agendou o próximo reforço' : ''}.`, pathKey: '/pets/{id}/vaccines', tipoNotificacao: 'SAUDE',
        });
      }
    }
    return { registro: serializar(upd) };
  }

  async adendar(clinicaId, usuario, id, body) {
    const r = await buscar(clinicaId, id);
    if (r.status !== 'FECHADO') throw new VetError('Adendos só em registros fechados.', 409, 'ESTADO_INVALIDO');
    const texto = c.texto(body.texto, { label: 'o adendo', min: 3, max: 5000, obrigatorio: true });
    const autor = await prisma.vetUsuario.findUnique({ where: { id: usuario.usuarioId }, select: { nome: true } });
    await prisma.adendoRegistro.create({ data: { registroId: id, autorId: usuario.usuarioId, autorNome: autor.nome, texto } });
    await c.auditar(clinicaId, usuario.usuarioId, 'ADENDO', 'registro', id);
    return { registro: serializar(await buscar(clinicaId, id)) };
  }

  // ── Anexos (arquivo já enviado em /uploads/anexo) ───────────────────────────
  async adicionarAnexo(clinicaId, usuario, id, body) {
    const r = await buscar(clinicaId, id);
    exigirRascunho(r); exigirAutorOuAdmin(r, usuario);
    if (r.anexos.length >= 20) throw c.falha('Máximo de 20 anexos por registro.');
    await prisma.anexoRegistro.create({
      data: { registroId: id, url: c.urlCloudinary(body.url, { label: 'O arquivo', obrigatorio: true }), nomeArquivo: c.texto(body.nomeArquivo, { label: 'o nome do arquivo', max: 160, obrigatorio: true }), tipoArquivo: c.texto(body.tipoArquivo, { label: 'O tipo do arquivo', max: 60, obrigatorio: true }) },
    });
    return { registro: serializar(await buscar(clinicaId, id)) };
  }

  async removerAnexo(clinicaId, usuario, id, anexoId) {
    const r = await buscar(clinicaId, id);
    exigirRascunho(r); exigirAutorOuAdmin(r, usuario);
    const del = await prisma.anexoRegistro.deleteMany({ where: { id: String(anexoId), registroId: id } });
    if (!del.count) throw new VetError('Anexo não encontrado.', 404, 'NAO_ENCONTRADO');
    return { registro: serializar(await buscar(clinicaId, id)) };
  }

  // ── Vacinas / vermífugos aplicados ──────────────────────────────────────────
  async adicionarVacina(clinicaId, usuario, id, body) {
    const r = await buscar(clinicaId, id);
    exigirRascunho(r); exigirAutorOuAdmin(r, usuario);
    const dataAplicada = c.data(body.dataAplicada, { label: 'A data de aplicação', obrigatorio: true });
    const proximaDose = c.data(body.proximaDose, { label: 'A próxima dose' });
    if (proximaDose && proximaDose <= dataAplicada) throw c.falha('A próxima dose precisa ser depois da aplicação.');
    await prisma.vacinaPaciente.create({
      data: {
        clinicaId, pacienteId: r.pacienteId, registroId: id, veterinarioId: usuario.usuarioId,
        nome: c.texto(body.nome, { label: 'o nome da vacina', max: 120, obrigatorio: true }),
        categoria: c.opcao(body.categoria, ['vaccine', 'dewormer'], { label: 'A categoria', padrao: 'vaccine' }),
        tipoDose: c.texto(body.tipoDose, { label: 'A dose', max: 60 }) ?? 'Dose registrada pela clínica',
        lote: c.texto(body.lote, { label: 'O lote', max: 60 }), fabricante: c.texto(body.fabricante, { label: 'O fabricante', max: 80 }),
        dataAplicada, proximaDose, observacoes: c.texto(body.observacoes, { label: 'As observações', max: 1000 }),
      },
    });
    return { registro: serializar(await buscar(clinicaId, id)) };
  }

  async removerVacina(clinicaId, usuario, id, vacinaId) {
    const r = await buscar(clinicaId, id);
    exigirRascunho(r); exigirAutorOuAdmin(r, usuario);
    const del = await prisma.vacinaPaciente.deleteMany({ where: { id: String(vacinaId), registroId: id } });
    if (!del.count) throw new VetError('Vacina não encontrada.', 404, 'NAO_ENCONTRADO');
    return { registro: serializar(await buscar(clinicaId, id)) };
  }

  async listarVacinas(clinicaId, pacienteId) {
    await c.pacienteDaClinica(clinicaId, pacienteId, { id: true });
    return { itens: await prisma.vacinaPaciente.findMany({ where: { pacienteId: String(pacienteId) }, orderBy: { dataAplicada: 'desc' } }) };
  }

  /** Vacinas com reforço vencendo (dashboard). */
  async reforcosProximos(clinicaId, dias = 30, take = 8) {
    const ate = new Date(Date.now() + dias * 86400000);
    return prisma.vacinaPaciente.findMany({
      where: { clinicaId, proximaDose: { gte: new Date(Date.now() - 7 * 86400000), lte: ate }, paciente: { ativo: true } },
      orderBy: { proximaDose: 'asc' }, take, select: { id: true, nome: true, proximaDose: true, paciente: { select: { id: true, nome: true, tutorNome: true, tutorTelefone: true } } },
    });
  }

  // ── Documentos (receita, atestado, declaração) ──────────────────────────────
  async criarDocumento(clinicaId, usuario, body) {
    await c.pacienteDaClinica(clinicaId, body.pacienteId, { id: true });
    const autor = await prisma.vetUsuario.findUnique({ where: { id: usuario.usuarioId }, select: { nome: true, crmv: true, crmvUf: true, assinaturaUrl: true } });
    const ass = assinaturaTexto(autor);
    if (!ass) throw new VetError('Informe o CRMV e a UF em Configurações para emitir documentos.', 409, 'CRMV_OBRIGATORIO');

    const tipo = c.opcao(body.tipo, TIPOS_DOC, { label: 'O tipo', obrigatorio: true });
    let itens = null;
    if (tipo === 'RECEITA') {
      if (!Array.isArray(body.itens) || body.itens.length < 1 || body.itens.length > 30) throw c.falha('Adicione de 1 a 30 medicamentos à receita.');
      itens = body.itens.map((i) => ({
        medicamento: c.texto(i.medicamento, { label: 'o medicamento', max: 160, obrigatorio: true }),
        posologia: c.texto(i.posologia, { label: 'A posologia', max: 400, obrigatorio: true }),
        duracao: c.texto(i.duracao, { label: 'A duração', max: 120 }),
      }));
    }
    let registroId = null;
    if (body.registroId) {
      const reg = await prisma.registroClinico.findFirst({ where: { id: String(body.registroId), clinicaId, pacienteId: String(body.pacienteId) }, select: { id: true } });
      if (!reg) throw c.falha('Registro inválido para este paciente.');
      registroId = reg.id;
    }
    const numero = `VET-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    const doc = await prisma.documentoClinico.create({
      data: {
        clinicaId, pacienteId: String(body.pacienteId), registroId, veterinarioId: usuario.usuarioId, tipo,
        titulo: c.texto(body.titulo, { label: 'o título', max: 160 }) ?? { RECEITA: 'Receituário', ATESTADO: 'Atestado', DECLARACAO: 'Declaração' }[tipo],
        corpo: c.texto(body.corpo, { label: 'O texto', max: 6000, obrigatorio: tipo !== 'RECEITA' }) ?? '',
        itens, numero, visivelTutor: body.visivelTutor === undefined ? true : Boolean(body.visivelTutor),
        assinaturaNome: autor.nome, assinaturaCrmv: ass,
      },
    });
    await c.auditar(clinicaId, usuario.usuarioId, 'EMITIR_DOCUMENTO', 'documento', doc.id);
    if (doc.visivelTutor) {
      const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId }, select: { nome: true } });
      await c.avisarTutor(doc.pacienteId, {
        tipoNovidade: 'DOCUMENTO', refId: doc.id, clinicaNome: clinica.nome, titulo: `${doc.titulo} disponível`,
        mensagem: `${clinica.nome} emitiu ${doc.titulo.toLowerCase()} de {pet}. Baixe no histórico.`, pathKey: '/pets/{id}/historico',
      });
    }
    return { documento: doc };
  }

  async listarDocumentos(clinicaId, query) {
    const { skip, take, pagina, porPagina } = c.paginacao(query);
    const where = { clinicaId };
    if (query.pacienteId) where.pacienteId = String(query.pacienteId);
    if (query.tipo) where.tipo = c.opcao(query.tipo, TIPOS_DOC, { label: 'O tipo' });
    const [total, itens] = await Promise.all([
      prisma.documentoClinico.count({ where }),
      prisma.documentoClinico.findMany({ where, orderBy: { emitidoEm: 'desc' }, skip, take, select: { id: true, tipo: true, titulo: true, numero: true, emitidoEm: true, assinaturaNome: true, paciente: { select: { id: true, nome: true } } } }),
    ]);
    return { itens, total, pagina, porPagina };
  }

  /** Documento + dados para o PDF (usado pelo portal e pelo app do tutor). */
  async documentoParaPdf(where) {
    const doc = await prisma.documentoClinico.findFirst({
      where, include: { clinica: true, paciente: true },
    });
    if (!doc) throw new VetError('Documento não encontrado.', 404, 'NAO_ENCONTRADO');
    const autor = await prisma.vetUsuario.findUnique({ where: { id: doc.veterinarioId }, select: { assinaturaUrl: true } });
    return { doc, clinica: doc.clinica, paciente: doc.paciente, assinaturaUrl: autor?.assinaturaUrl ?? null };
  }
}

module.exports = new VetProntuarioService();
module.exports.TITULO_REGISTRO = TITULO_REGISTRO;
