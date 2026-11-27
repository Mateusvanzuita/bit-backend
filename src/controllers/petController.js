// src/controllers/petController.js
const petService = require('../services/petService');
const tutorClinicaService = require('../services/tutorClinicaService');
const asyncHandler = require('../utils/asyncHandler');

class PetController {
  create = asyncHandler(async (req, res) => {
    const pet = await petService.createPet(req.user.id, req.body);
    res.status(201).json({ status: 'success', data: { pet } });
  });

  listAll = asyncHandler(async (req, res) => {
    const pets = await petService.getAllPets(req.user.id);
    res.status(200).json({ status: 'success', data: { pets } });
  });

  show = asyncHandler(async (req, res) => {
    const pet = await petService.getPetById(req.params.id, req.user.id);
    res.status(200).json({ status: 'success', data: { pet } });
  });

  update = asyncHandler(async (req, res) => {
    const pet = await petService.updatePet(req.params.id, req.user.id, req.body);
    res.status(200).json({ status: 'success', data: { pet } });
  });

  delete = asyncHandler(async (req, res) => {
    await petService.deletePet(req.params.id, req.user.id);
    res.status(204).json({ status: 'success', data: null });
  });

  getVaccines = asyncHandler(async (req, res) => {
      const vaccines = await petService.getPetVaccines(req.params.id, req.user.id);
      res.status(200).json({ status: 'success', data: { vaccines } });
    });

  // ADICIONE ESTE:
  addVaccine = asyncHandler(async (req, res) => {
    const vaccine = await petService.addVaccine(req.params.id, req.user.id, req.body);
    res.status(201).json({ status: 'success', data: { vaccine } });
  });

  // ADICIONE ESTE:
  addDose = asyncHandler(async (req, res) => {
    // req.params.id aqui é o ID da vacina
    const dose = await petService.addDose(req.params.id, req.user.id, req.body);
    res.status(201).json({ status: 'success', data: { dose } });
  });

  // ── DELETE VACINA COMPLETA (+ todas as doses em cascata)
  deleteVaccine = asyncHandler(async (req, res) => {
    await petService.deleteVaccine(req.params.id, req.user.id);
    res.status(204).send();
  });

  // ── DELETE DOSE ESPECÍFICA
  deleteDose = asyncHandler(async (req, res) => {
    await petService.deleteDose(req.params.vaccineId, req.params.doseId, req.user.id);
    res.status(204).send();
  });

  getRegistrosClinicos = asyncHandler(async (req, res) => {
    const registros = await petService.getRegistrosClinicos(req.params.id, req.user.id);
    res.status(200).json({ status: 'success', data: { registros } });
  });

  // Compat. com o app publicado: { clinicaNome } da clínica vinculada mais recente (ou null).
  getVinculoClinica = asyncHandler(async (req, res) => {
    const { clinicas } = await tutorClinicaService.listarVinculos(req.user.id, req.params.id);
    res.status(200).json({ status: 'success', data: clinicas[0] ? { clinicaNome: clinicas[0].clinicaNome } : null });
  });

  desvincularClinica = asyncHandler(async (req, res) => {
    const { clinicas } = await tutorClinicaService.listarVinculos(req.user.id, req.params.id);
    if (!clinicas[0]) return res.status(404).json({ status: 'fail', message: 'Este pet não tem vínculo ativo.' });
    await tutorClinicaService.revogarVinculo(req.user.id, req.params.id, clinicas[0].vinculoId);
    res.status(204).send();
  });
}

module.exports = new PetController();
