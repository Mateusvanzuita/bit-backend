// src/jobs/vetLembretesJob.js
// Roda a cada 15 min (agendado no server.js).
//  1. Lembrete de atendimento ao tutor, nos horários configurados pela clínica (padrão: 24h e 2h antes).
//  2. Lembrete de reforço de vacina/vermífugo 7 dias antes da próxima dose.
//  3. Limpeza de códigos de vínculo vencidos.
const prisma = require('../config/database');
const notificationService = require('../services/notificationService');
const agenda = require('../services/vetAgendaService');
const c = require('../utils/vetCommon');

const H = 3600000;

async function lembretesDeAtendimento() {
  const agora = new Date();
  const itens = await prisma.agendamentoVet.findMany({
    where: { status: { in: ['AGENDADO', 'CONFIRMADO'] }, inicio: { gt: agora, lte: new Date(agora.getTime() + 8 * 24 * H) } },
    include: { clinica: { select: { nome: true, lembreteHorasAntes: true, fusoOffsetMin: true } }, pet: { select: { id: true, nome: true, userId: true } } },
    take: 1000,
  });
  for (const a of itens) {
    try {
      const vencidos = (a.clinica.lembreteHorasAntes ?? []).filter((h) => !a.lembretesEnviados.includes(h) && agora.getTime() >= a.inicio.getTime() - h * H);
      if (!vencidos.length) continue;
      // Marca ANTES de enviar: em caso de falha não repete a cada 15 min (prefere perder um lembrete a spammar).
      await prisma.agendamentoVet.update({ where: { id: a.id }, data: { lembretesEnviados: [...a.lembretesEnviados, ...vencidos] } });
      const horas = Math.max(1, Math.round((a.inicio.getTime() - agora.getTime()) / H));
      const quando = agenda.formatarDataHora(a.clinica.fusoOffsetMin, a.inicio);
      const titulo = horas <= 3 ? 'Atendimento daqui a pouco' : 'Lembrete de atendimento';
      if (a.pacienteId) {
        await c.avisarTutor(a.pacienteId, {
          semNovidade: true, tipoNovidade: 'AGENDAMENTO', clinicaNome: a.clinica.nome, titulo,
          mensagem: `{pet} tem ${agenda.TITULO_TIPO[a.tipo].toLowerCase()} em ${a.clinica.nome}: ${quando}.`, pathKey: '/agendamentos', tipoNotificacao: 'LEMBRETE',
        });
      } else if (a.pet) {
        await notificationService.notificar(a.pet.userId, { titulo, mensagem: `${a.pet.nome} tem atendimento em ${a.clinica.nome}: ${quando}.`, tipo: 'LEMBRETE', pathKey: '/agendamentos', categoria: 'PET' });
      }
    } catch (e) {
      console.error('[VetLembretes] atendimento', a.id, e.message);
    }
  }
}

async function lembretesDeVacina() {
  const agora = new Date();
  const itens = await prisma.vacinaPaciente.findMany({
    where: { lembreteEnviadoEm: null, proximaDose: { gt: agora, lte: new Date(agora.getTime() + 7 * 24 * H) } },
    include: { paciente: { select: { id: true, clinica: { select: { nome: true } } } } },
    take: 500,
  });
  for (const v of itens) {
    try {
      await prisma.vacinaPaciente.update({ where: { id: v.id }, data: { lembreteEnviadoEm: new Date() } });
      await c.avisarTutor(v.paciente.id, {
        semNovidade: true, tipoNovidade: 'VACINA', clinicaNome: v.paciente.clinica.nome,
        titulo: `Reforço de ${v.categoria === 'dewormer' ? 'vermífugo' : 'vacina'} chegando`,
        mensagem: `{pet} precisa de ${v.nome} em ${v.proximaDose.toLocaleDateString('pt-BR')}. Agende com ${v.paciente.clinica.nome}.`, pathKey: '/pets/{id}/vaccines', tipoNotificacao: 'SAUDE',
      });
    } catch (e) {
      console.error('[VetLembretes] vacina', v.id, e.message);
    }
  }
}

const vetLembretesJob = async () => {
  try {
    await lembretesDeAtendimento();
    await lembretesDeVacina();
    await prisma.codigoVinculo.deleteMany({ where: { expiraEm: { lt: new Date(Date.now() - 24 * H) } } });
  } catch (e) {
    console.error('❌ [VetLembretesJob] Erro geral:', e.message);
  }
};

module.exports = vetLembretesJob;
