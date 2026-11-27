// src/middlewares/vetUpload.js
// Upload do portal do vet: multipart (campo `arquivo`), 8 MB. Imagens (JPG/PNG/WebP) em todos os tipos;
// o tipo `anexo` (prontuário) também aceita PDF. A pasta no Cloudinary inclui o clinicaId.
const multer = require('multer');
const { CloudinaryStorage } = require('multer-storage-cloudinary');
const cloudinary = require('../config/cloudinary');
const { TIPOS } = require('../utils/vetImagens');
const { VetError } = require('../utils/vetErrors');

const IMAGENS = ['image/jpeg', 'image/png', 'image/webp'];
const TRANSFORMACOES = {
  'clinica-logo': [{ width: 600, height: 600, crop: 'limit' }, { quality: 'auto' }, { fetch_format: 'auto' }],
  'clinica-banner': [{ width: 1600, height: 900, crop: 'limit' }, { quality: 'auto' }, { fetch_format: 'auto' }],
  'paciente-foto': [{ width: 1200, height: 1200, crop: 'limit' }, { quality: 'auto' }, { fetch_format: 'auto' }],
  assinatura: [{ width: 800, height: 300, crop: 'limit' }, { quality: 'auto' }],
  anexo: [{ width: 2400, height: 2400, crop: 'limit' }, { quality: 'auto' }],
};

function construir(tipo, clinicaId) {
  const aceitaPdf = tipo === 'anexo';
  const storage = new CloudinaryStorage({
    cloudinary,
    params: async (req, file) => {
      const pdf = file.mimetype === 'application/pdf';
      return {
        folder: `bitzy/vet/${clinicaId}/${TIPOS[tipo]}`,
        resource_type: pdf ? 'raw' : 'image',
        ...(pdf ? {} : { allowed_formats: ['jpg', 'jpeg', 'png', 'webp'], transformation: TRANSFORMACOES[tipo] }),
      };
    },
  });
  return multer({
    storage,
    limits: { fileSize: 8 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
      const ok = IMAGENS.includes(file.mimetype) || (aceitaPdf && file.mimetype === 'application/pdf');
      return ok
        ? cb(null, true)
        : cb(new VetError(aceitaPdf ? 'Formato inválido. Use JPG, PNG, WebP ou PDF.' : 'Formato inválido. Use JPG, PNG ou WebP.', 400, 'ARQUIVO_INVALIDO'));
    },
  }).single('arquivo');
}

module.exports = function vetUpload(req, res, next) {
  const tipo = req.params.tipo;
  if (!TIPOS[tipo]) return next(new VetError('Tipo de upload inválido.', 400, 'VALIDACAO'));
  construir(tipo, req.vet.clinicaId)(req, res, (err) => {
    if (!err) {
      if (!req.file?.path) return next(new VetError('Envie um arquivo.', 400, 'ARQUIVO_INVALIDO'));
      return next();
    }
    if (err instanceof multer.MulterError) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Arquivo muito grande. Máximo: 8 MB.' : 'Arquivo inválido.';
      return next(new VetError(msg, 400, 'ARQUIVO_INVALIDO'));
    }
    return next(err instanceof VetError ? err : new VetError('Não foi possível enviar o arquivo.', 400, 'ARQUIVO_INVALIDO'));
  });
};
