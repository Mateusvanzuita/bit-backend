// src/services/vetPerfilService.js
// Configurações: dados da clínica (admin), perfil profissional do usuário logado e troca de senha.
const bcrypt = require('bcryptjs');
const prisma = require('../config/database');
const { VetError } = require('../utils/vetErrors');
const c = require('../utils/vetCommon');

const UF = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];
const BCRYPT_COST = 12;
const PERFIL_SELECT = { id: true, nome: true, email: true, papel: true, crmv: true, crmvUf: true, assinaturaUrl: true, fotoUrl: true, especialidades: true, bio: true };

function serializarClinica(cl) {
  return {
    id: cl.id, nome: cl.nome, tipo: cl.tipo, cnpjCpf: cl.cnpjCpf, telefone: cl.telefone, whatsapp: cl.whatsapp, emailContato: cl.emailContato,
    descricao: cl.descricao, logoUrl: cl.logoUrl, bannerUrl: cl.bannerUrl, servicos: cl.servicos,
    cep: cl.cep, logradouro: cl.logradouro, numero: cl.numero, complemento: cl.complemento, bairro: cl.bairro, cidade: cl.cidade, estado: cl.estado,
    latitude: cl.latitude, longitude: cl.longitude,
    duracaoPadraoMin: cl.duracaoPadraoMin, antecedenciaMinimaHoras: cl.antecedenciaMinimaHoras, confirmacaoAutomatica: cl.confirmacaoAutomatica,
    lembreteHorasAntes: cl.lembreteHorasAntes, fusoOffsetMin: cl.fusoOffsetMin, perfilPublico: cl.perfilPublico, aceitaSolicitacoes: cl.aceitaSolicitacoes,
    ativo: cl.ativo,
  };
}

class VetPerfilService {
  async obterClinica(clinicaId) {
    return { clinica: serializarClinica(await prisma.clinica.findUnique({ where: { id: clinicaId } })) };
  }

  async atualizarClinica(clinicaId, usuarioId, body) {
    const atual = await prisma.clinica.findUnique({ where: { id: clinicaId } });
    const d = {};
    if (c.tem(body, 'nome')) d.nome = c.texto(body.nome, { label: 'o nome', min: 2, max: 120, obrigatorio: true });
    if (c.tem(body, 'cnpjCpf')) d.cnpjCpf = c.texto(body.cnpjCpf, { label: 'O CNPJ/CPF', max: 20 });
    if (c.tem(body, 'telefone')) d.telefone = c.texto(body.telefone, { label: 'O telefone', max: 30 });
    if (c.tem(body, 'whatsapp')) d.whatsapp = c.texto(body.whatsapp, { label: 'O WhatsApp', max: 30 });
    if (c.tem(body, 'emailContato')) d.emailContato = c.email(body.emailContato, { label: 'O e-mail de contato' });
    if (c.tem(body, 'descricao')) d.descricao = c.texto(body.descricao, { label: 'A descrição', max: 1500 });
    if (c.tem(body, 'logoUrl')) d.logoUrl = c.urlCloudinary(body.logoUrl, { label: 'O logo' });
    if (c.tem(body, 'bannerUrl')) d.bannerUrl = c.urlCloudinary(body.bannerUrl, { label: 'O banner' });
    if (c.tem(body, 'servicos')) d.servicos = c.lista(body.servicos, { label: 'Os serviços', maxItens: 20, maxTam: 60 }) ?? [];
    for (const [k, rot, max] of [['cep', 'O CEP', 12], ['logradouro', 'A rua', 160], ['numero', 'O número', 20], ['complemento', 'O complemento', 80], ['bairro', 'O bairro', 80], ['cidade', 'A cidade', 80]]) {
      if (c.tem(body, k)) d[k] = c.texto(body[k], { label: rot, max });
    }
    if (c.tem(body, 'estado')) d.estado = c.opcao(body.estado ? String(body.estado).toUpperCase() : null, UF, { label: 'O estado' });
    if (c.tem(body, 'latitude')) d.latitude = c.numero(body.latitude, { label: 'A latitude', min: -90, max: 90 });
    if (c.tem(body, 'longitude')) d.longitude = c.numero(body.longitude, { label: 'A longitude', min: -180, max: 180 });
    if (c.tem(body, 'duracaoPadraoMin')) d.duracaoPadraoMin = c.inteiro(body.duracaoPadraoMin, { label: 'A duração', min: 10, max: 240, obrigatorio: true });
    if (c.tem(body, 'antecedenciaMinimaHoras')) d.antecedenciaMinimaHoras = c.inteiro(body.antecedenciaMinimaHoras, { label: 'A antecedência', min: 0, max: 168, obrigatorio: true });
    if (c.tem(body, 'confirmacaoAutomatica')) d.confirmacaoAutomatica = Boolean(body.confirmacaoAutomatica);
    if (c.tem(body, 'lembreteHorasAntes')) {
      if (!Array.isArray(body.lembreteHorasAntes) || body.lembreteHorasAntes.length > 4) throw c.falha('Lembretes inválidos.');
      d.lembreteHorasAntes = [...new Set(body.lembreteHorasAntes.map((h) => c.inteiro(h, { label: 'O lembrete', min: 1, max: 168, obrigatorio: true })))].sort((a, b) => b - a);
    }
    if (c.tem(body, 'fusoOffsetMin')) d.fusoOffsetMin = c.opcao(Number(body.fusoOffsetMin), [-120, -180, -240, -300], { label: 'O fuso horário', obrigatorio: true });
    if (c.tem(body, 'aceitaSolicitacoes')) d.aceitaSolicitacoes = Boolean(body.aceitaSolicitacoes);
    if (c.tem(body, 'perfilPublico')) d.perfilPublico = Boolean(body.perfilPublico);

    // Para aparecer na busca do app o cadastro precisa estar completo (o tutor precisa achar e chegar até a clínica).
    const final = { ...atual, ...d };
    if (final.perfilPublico && !(final.telefone && final.cidade && final.estado && final.logradouro)) {
      throw new VetError('Para aparecer na busca do app, preencha telefone, endereço, cidade e estado.', 409, 'PERFIL_INCOMPLETO');
    }
    const cl = await prisma.clinica.update({ where: { id: clinicaId }, data: d });
    await c.auditar(clinicaId, usuarioId, 'EDITAR_CLINICA', 'clinica', clinicaId);
    return { clinica: serializarClinica(cl) };
  }

  async obterPerfil(usuarioId) {
    const u = await prisma.vetUsuario.findUnique({ where: { id: usuarioId }, select: PERFIL_SELECT });
    return { usuario: u };
  }

  async atualizarPerfil(usuarioId, body) {
    const d = {};
    if (c.tem(body, 'nome')) d.nome = c.texto(body.nome, { label: 'o nome', min: 2, max: 120, obrigatorio: true });
    if (c.tem(body, 'crmv')) {
      d.crmv = c.texto(body.crmv, { label: 'O CRMV', max: 20 });
      if (d.crmv && !/^[0-9A-Za-z.-]{1,20}$/.test(d.crmv)) throw c.falha('CRMV inválido.');
    }
    if (c.tem(body, 'crmvUf')) d.crmvUf = c.opcao(body.crmvUf ? String(body.crmvUf).toUpperCase() : null, UF, { label: 'A UF do CRMV' });
    if (c.tem(body, 'assinaturaUrl')) d.assinaturaUrl = c.urlCloudinary(body.assinaturaUrl, { label: 'A assinatura' });    if (c.tem(body, 'assinaturaUrl')) d.assinaturaUrl = c.urlCloudinary(body.assinaturaUrl, { label: 'A assinatura' });
    if (c.tem(body, 'fotoUrl')) d.fotoUrl = c.urlCloudinary(body.fotoUrl, { label: 'A foto' });
    if (c.tem(body, 'especialidades')) d.especialidades = c.lista(body.especialidades, { label: 'As especialidades', maxItens: 8, maxTam: 60 }) ?? [];
    if (c.tem(body, 'bio')) d.bio = c.texto(body.bio, { label: 'A apresentação', max: 600 });    const u = await prisma.vetUsuario.update({ where: { id: usuarioId }, data: d, select: PERFIL_SELECT });
    return { usuario: u };
  }

  async alterarSenha(usuarioId, { senhaAtual, novaSenha }) {
    const u = await prisma.vetUsuario.findUnique({ where: { id: usuarioId } });
    if (!u?.senhaHash || !(await bcrypt.compare(String(senhaAtual || ''), u.senhaHash))) throw new VetError('A senha atual está incorreta.', 400, 'SENHA_ATUAL_INCORRETA');
    if (typeof novaSenha !== 'string' || novaSenha.length < 8 || novaSenha.length > 72 || !/[A-Za-z]/.test(novaSenha) || !/\d/.test(novaSenha)) {
      throw new VetError('Use de 8 a 72 caracteres, com letras e números.', 400, 'SENHA_FRACA');
    }
    const senhaHash = await bcrypt.hash(novaSenha, BCRYPT_COST);
    await prisma.$transaction([
      prisma.vetUsuario.update({ where: { id: usuarioId }, data: { senhaHash } }),
      prisma.vetRefreshToken.updateMany({ where: { usuarioId, revogadoEm: null }, data: { revogadoEm: new Date() } }),
    ]);
    return { ok: true };
  }
}

module.exports = new VetPerfilService();
module.exports.serializarClinica = serializarClinica;
