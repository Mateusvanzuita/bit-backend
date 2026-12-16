// src/routes/petRoutes.js
const express = require('express');
const petController = require('../controllers/petController');
const authMiddleware = require('../middlewares/auth');
const uploadController = require('../controllers/uploadPetController');
const tutorClinica = require('../controllers/tutorClinicaController');
const { uploadPetPhoto } = require('../middlewares/upload');

const router = express.Router();

router.use(authMiddleware);

router.post('/', petController.create);
router.get('/', petController.listAll);

// --- NOVIDADES DA CLÍNICA ("bolinha vermelha"): estática, ANTES de /:id ---
router.get('/novidades/resumo', tutorClinica.novidadesResumo);
router.get('/pendencias', tutorClinica.pendencias);

// --- ROTAS ESTÁTICAS DE VACINAS E DOSES (devem vir ANTES de /:id) ---
router.delete('/vaccines/:vaccineId/doses/:doseId', petController.deleteDose);
router.delete('/vaccines/:id', petController.deleteVaccine);
router.post('/vaccines/:id/doses', petController.addDose);
// ---------------------------------------------------------------------

router.post('/:id/foto', uploadPetPhoto, uploadController.uploadPetPhoto);
router.get('/:id/vaccines', petController.getVaccines);
router.post('/:id/vaccines', petController.addVaccine);
router.get('/:id/registros-clinicos', petController.getRegistrosClinicos);
// Clínicas vinculadas (portal do vet), documentos e novidades do pet
router.get('/:id/vinculos-clinica', tutorClinica.listarVinculos);
router.delete('/:id/vinculos-clinica/:vinculoId', tutorClinica.revogarVinculo);
router.get('/:id/documentos', tutorClinica.listarDocumentos);
router.get('/:id/documentos/:docId/pdf', tutorClinica.documentoPdf);
router.get('/:id/documentos/:docId/link', tutorClinica.linkDocumento);
router.post('/:id/novidades/vistas', tutorClinica.novidadesVistas);
router.post('/:id/compartilhar-resumo', tutorClinica.compartilharResumo);
// Compatibilidade com o app já publicado (1 clínica por pet): GET devolve a vinculação mais recente, DELETE revoga.
router.get('/:id/vinculo-clinica', petController.getVinculoClinica);
router.delete('/:id/vinculo-clinica', petController.desvincularClinica);

// --- ROTAS GENÉRICAS DE PET (devem vir POR ÚLTIMO) ---
router.get('/:id', petController.show);
router.patch('/:id', petController.update);
router.delete('/:id', petController.delete);

module.exports = router;
