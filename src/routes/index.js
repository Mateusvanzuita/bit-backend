const express = require('express');
const authRoutes = require('./authRoutes');
const petRoutes = require('./petRoutes');
const dashboardRoutes = require('./dashboardRoutes');
const dicaRoutes = require('./dicaRoutes');
const analiseRoutes = require('./analiseRoutes');
const termosRoutes = require('./termosRoutes')
const salvoRoutes = require('./salvoRoutes')
const sosRoutes = require('./sosRoutes');
const clubRoutes = require('./clubRoutes');
const notificationRoutes = require('./notificationRoutes');
const adminRoutes = require('./adminRoutes');
const internalRoutes = require('./internalRoutes');
const tutorClinicaRoutes = require('./tutorClinicaRoutes');
const adocaoRoutes = require('./adocaoRoutes');
const ongPortalRoutes = require('./ongPortalRoutes');
const novidadeRoutes = require('./novidadeRoutes');
const novidadeInternalRoutes = require('./novidadeInternalRoutes');
const avaliacaoAppRoutes = require('./avaliacaoAppRoutes');
const versaoAppRoutes = require('./versaoAppRoutes');
const petshopPortalRoutes = require('./petshopPortalRoutes');
const vetPortalRoutes = require('./vetPortalRoutes');


const router = express.Router();

// Health check
router.get('/health', (req, res) => {
  res.status(200).json({
    status: 'success',
    message: 'API is running',
    timestamp: new Date().toISOString(),
  });
});

// API routes
router.use('/auth', authRoutes);
router.use('/pets', petRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/dicas', dicaRoutes);
router.use('/analises', analiseRoutes);
router.use('/termos', termosRoutes);
router.use('/salvos', salvoRoutes);
router.use('/sos', sosRoutes);
router.use('/club', clubRoutes);
router.use('/notificacoes', notificationRoutes);
router.use('/admin', adminRoutes);
router.use('/internal', internalRoutes);
router.use('/vinculo-clinica', tutorClinicaRoutes.vinculo);
router.use('/clinicas', tutorClinicaRoutes.clinicas);
router.use('/agendamentos-clinica', tutorClinicaRoutes.agendamentos);
router.use('/documentos-clinica', tutorClinicaRoutes.documentos);
router.use('/adocao', adocaoRoutes);
router.use('/ong-portal', ongPortalRoutes);
router.use('/novidades', novidadeRoutes);
router.use('/novidades', novidadeInternalRoutes);
router.use('/avaliacoes-app', avaliacaoAppRoutes);
router.use('/app', versaoAppRoutes);
router.use('/petshop-portal', petshopPortalRoutes);
router.use('/vet-portal', vetPortalRoutes);

module.exports = router;
