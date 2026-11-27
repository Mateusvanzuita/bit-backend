// src/utils/vetPdf.js
// PDF de receita/atestado/declaração (assinatura simples: nome, CRMV e imagem da assinatura, se houver).
const PDFDocument = require('pdfkit');

const NOMES = { RECEITA: 'RECEITUÁRIO', ATESTADO: 'ATESTADO', DECLARACAO: 'DECLARAÇÃO' };

async function baixarImagem(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.hostname !== 'res.cloudinary.com') return null; // só imagens do nosso Cloudinary
    const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    return Buffer.from(await r.arrayBuffer());
  } catch {
    return null;
  }
}

const fmtData = (d, off = -180) => {
  const l = new Date(new Date(d).getTime() + off * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(l.getUTCDate())}/${p(l.getUTCMonth() + 1)}/${l.getUTCFullYear()}`;
};

/** Devolve um Buffer com o PDF. */
async function gerarPdfDocumento({ doc, clinica, paciente, assinaturaUrl }) {
  const assinaturaImg = assinaturaUrl ? await baixarImagem(assinaturaUrl) : null;
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: 'A4', margins: { top: 56, bottom: 56, left: 56, right: 56 }, info: { Title: doc.titulo, Author: clinica.nome } });
    const parts = [];
    pdf.on('data', (b) => parts.push(b));
    pdf.on('end', () => resolve(Buffer.concat(parts)));
    pdf.on('error', reject);

    const azul = '#191970';
    pdf.fillColor(azul).font('Helvetica-Bold').fontSize(16).text(clinica.nome, { align: 'left' });
    const linhaEnd = [clinica.logradouro && `${clinica.logradouro}${clinica.numero ? ', ' + clinica.numero : ''}`, clinica.bairro, clinica.cidade && `${clinica.cidade}${clinica.estado ? '/' + clinica.estado : ''}`].filter(Boolean).join(' · ');
    pdf.font('Helvetica').fontSize(9).fillColor('#6B7280');
    if (linhaEnd) pdf.text(linhaEnd);
    const contato = [clinica.telefone, clinica.emailContato].filter(Boolean).join(' · ');
    if (contato) pdf.text(contato);
    pdf.moveDown(0.5).strokeColor('#E5E7EB').lineWidth(1).moveTo(56, pdf.y).lineTo(539, pdf.y).stroke().moveDown(1);

    pdf.fillColor('#111827').font('Helvetica-Bold').fontSize(14).text(NOMES[doc.tipo] ?? doc.titulo.toUpperCase(), { align: 'center' });
    if (doc.titulo && doc.titulo.toUpperCase() !== NOMES[doc.tipo]) pdf.font('Helvetica').fontSize(11).fillColor('#374151').text(doc.titulo, { align: 'center' });
    pdf.moveDown(1);

    pdf.font('Helvetica-Bold').fontSize(10).fillColor('#111827').text('Paciente: ', { continued: true }).font('Helvetica').text(`${paciente.nome} (${paciente.especie === 'GATO' ? 'gato' : 'cão'}${paciente.raca ? ', ' + paciente.raca : ''})`);
    pdf.font('Helvetica-Bold').text('Tutor: ', { continued: true }).font('Helvetica').text(paciente.tutorNome);
    pdf.moveDown(1);

    if (doc.corpo) pdf.font('Helvetica').fontSize(11).fillColor('#111827').text(doc.corpo, { align: 'justify', lineGap: 3 });
    if (Array.isArray(doc.itens) && doc.itens.length) {
      pdf.moveDown(0.5);
      doc.itens.forEach((it, i) => {
        pdf.font('Helvetica-Bold').fontSize(11).fillColor('#111827').text(`${i + 1}. ${it.medicamento}`);
        pdf.font('Helvetica').fontSize(10.5).fillColor('#374151').text(`${it.posologia}${it.duracao ? ' — ' + it.duracao : ''}`, { indent: 14 });
        pdf.moveDown(0.5);
      });
    }

    pdf.moveDown(2);
    if (pdf.y > 650) pdf.addPage();
    const y0 = pdf.y;
    if (assinaturaImg) {
      try { pdf.image(assinaturaImg, 56 + 130, y0, { fit: [220, 70], align: 'center' }); } catch { /* imagem inválida: segue sem */ }
    }
    pdf.y = y0 + 76;
    pdf.strokeColor('#9CA3AF').moveTo(196, pdf.y).lineTo(416, pdf.y).stroke();
    pdf.moveDown(0.3).font('Helvetica-Bold').fontSize(10).fillColor('#111827').text(doc.assinaturaNome, 56, pdf.y, { align: 'center', width: 483 });
    pdf.font('Helvetica').fontSize(9.5).fillColor('#6B7280').text(doc.assinaturaCrmv, { align: 'center', width: 483 });
    pdf.text(`${clinica.cidade ? clinica.cidade + ', ' : ''}${fmtData(doc.emitidoEm, clinica.fusoOffsetMin)}`, { align: 'center', width: 483 });

    pdf.fontSize(8).fillColor('#9CA3AF').text(`Documento emitido pelo Bitzy · Código ${doc.numero}`, 56, 780, { align: 'center', width: 483 });
    pdf.end();
  });
}

module.exports = { gerarPdfDocumento };
