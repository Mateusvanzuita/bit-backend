// src/utils/vetErrors.js
// O portal do vet usa o MESMO tipo de erro dos portais da ONG e do pet shop ({ status:'fail', message, code }),
// então o front reaproveita a mesma leitura de erros.
const { OngError, ongErrorHandler } = require('./ongErrors');

module.exports = { VetError: OngError, vetErrorHandler: ongErrorHandler };
