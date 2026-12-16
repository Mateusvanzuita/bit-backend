// src/services/vetResumoService.js
// Resumos que os tutores compartilharam pelo app (chat, análise, dica). Escopo: sempre a clínica do token.
const prisma = require('../config/database');
const c = require('../utils/vetCommon');

class VetResumoService {
  async listar(clinicaId, pacienteId) {
    await c.pacienteDaClinica(clinicaId, pacienteId, { id: true });
    const itens = await prisma.resumoCompartilhado.findMany({
      where: { clinicaId, pacienteId },
      orderBy: { criadoEm: 'desc' },
      take: 100,
      select: { id: true, origem: true, titulo: true, texto: true, tutorNome: true, lidoEm: true, criadoEm: true },
    });
    return { itens, naoLidos: itens.filter((i) => !i.lidoEm).length };
  }

  async marcarLido(clinicaId, id) {
    const r = await prisma.resumoCompartilhado.updateMany({
      where: { id: String(id), clinicaId, lidoEm: null },
      data: { lidoEm: new Date() },
    });
    return { ok: true, atualizado: r.count };
  }
}

module.exports = new VetResumoService();