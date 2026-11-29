const express = require("express");
const router = express.Router();
const processosController = require("../controllers/processosController");

// A tela usa as rotas legadas de resumo/dados e a rota agregada do dashboard.
router.get("/servidores", processosController.listarServidores);
router.get("/resumo", processosController.buscarResumo);
router.get("/dados", processosController.buscarDadosProcessos);
router.get("/dashboard", processosController.obterDashboard);

module.exports = router;