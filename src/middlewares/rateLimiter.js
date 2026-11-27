// src/middlewares/rateLimiter.js
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

const msg = (minutos) => ({
  status: 'error',
  message: `Muitas requisições. Tente novamente em ${minutos} minuto${minutos > 1 ? 's' : ''}.`,
});

exports.authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: msg(15),
  standardHeaders: true,
  legacyHeaders: false,
});

exports.registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: msg(60),
  standardHeaders: true,
  legacyHeaders: false,
});

exports.aiLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: {
    status: 'error',
    message: 'Limite de consultas à IA atingido. Tente novamente em 1 hora.',
  },
  keyGenerator: (req) => {
    if (req.user?.id) return `user:${req.user.id}`;
    return ipKeyGenerator(req); // helper oficial — trata IPv6 corretamente
  },
  standardHeaders: true,
  legacyHeaders: false,
});

exports.uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  message: msg(60),
  standardHeaders: true,
  legacyHeaders: false,
});

exports.generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  message: msg(1),
  standardHeaders: true,
  legacyHeaders: false,
});

exports.portalAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: msg(15),
  keyGenerator: (req) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    return `${ipKeyGenerator(req.ip)}|${email}`;
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Upload de imagens do portal: 200/hora POR PET SHOP (o uploadLimiter atual é 30/h por IP: pouco para cadastrar ofertas).
exports.petshopUploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 200,
  message: msg(60),
  keyGenerator: (req) => (req.petshop?.petShopId ? `ps:${req.petshop.petShopId}` : ipKeyGenerator(req.ip)),
  standardHeaders: true,
  legacyHeaders: false,
});

// ── Portal do veterinário ─────────────────────────────────────────────────────
// Upload de imagens/anexos do portal: 300/hora POR CLÍNICA (prontuário tem muitos anexos).
exports.vetUploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 300,
  message: msg(60),
  keyGenerator: (req) => (req.vet?.clinicaId ? `vet:${req.vet.clinicaId}` : ipKeyGenerator(req.ip)),
  standardHeaders: true,
  legacyHeaders: false,
});

// Código de vínculo de 6 dígitos: limita tentativas para impedir força bruta (10 a cada 15 min por clínica/tutor).
exports.vinculoCodigoLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: msg(15),
  keyGenerator: (req) => {
    if (req.vet?.usuarioId) return `vet:${req.vet.usuarioId}`;
    if (req.user?.id) return `user:${req.user.id}`;
    return ipKeyGenerator(req.ip);
  },
  standardHeaders: true,
  legacyHeaders: false,
});
