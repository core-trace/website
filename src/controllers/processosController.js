const processosService = require("../services/processosService");
const servidorModel = require("../models/servidorModel");
const processosModel = require("../models/processosModel");
const resumoGoldService = require("../services/resumoGoldService");

// Cacheia a resposta completa por servidor/data/período para evitar
// repetir a leitura dos lotes Gold ao abrir ou alternar a tela.
const CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutos
const cacheDashboardPorChave = new Map();

/** Lista os servidores autorizados e informa ao navegador a data do fuso de São Paulo. */
async function listarServidores(req, res) {
    try {
        const idEmpresa = Number(req.query.empresa);
        const idUsuario = Number(req.query.usuario);

        if (!Number.isSafeInteger(idEmpresa) || idEmpresa <= 0
            || !Number.isSafeInteger(idUsuario) || idUsuario <= 0) {
            return res.status(400).json({ erro: "Informe empresa e usuário válidos." });
        }

        const servidores = await servidorModel.listarServidoresPorEmpresa(idEmpresa, idUsuario);

        return res.json({
            // O servidor é a fonte da data porque pode usar uma data de demonstração,
            // diferente do relógio local do navegador.
            hoje: resumoGoldService.dataDeHojeSaoPaulo(),
            servidores: servidores.map(s => ({
                mac: s.endereco_mac,
                nome: s.nome || s.endereco_mac,
                componentes: s.componentes || []
            }))
        });
    } catch (erro) {
        console.error("Erro ao listar servidores:", erro);
        return res.status(500).json({ erro: "Não foi possível listar servidores." });
    }
}

/**
 * Confirma que a empresa/usuário informados possuem o servidor solicitado.
 * A comparação do MAC ignora espaços e diferenças entre maiúsculas/minúsculas.
 */
async function validarAcessoAoServidor(mac, idEmpresa, idUsuario) {
    if (!Number.isSafeInteger(idEmpresa) || idEmpresa <= 0
        || !Number.isSafeInteger(idUsuario) || idUsuario <= 0) {
        return false;
    }
    const servidores = await servidorModel.listarServidoresPorEmpresa(idEmpresa, idUsuario);
    return servidores.some(s => String(s.endereco_mac || "").trim().toUpperCase()
        === String(mac || "").trim().toUpperCase());
}

/** Valida acesso e devolve o resumo Gold de um dia específico. */
async function buscarResumo(req, res) {
    try {
        const { mac, data } = req.query;
        const idEmpresa = Number(req.query.empresa);
        const idUsuario = Number(req.query.usuario);

        if (!mac || !data) {
            return res.status(400).json({ erro: "Parâmetros 'mac' e 'data' são obrigatórios." });
        }

        const temAcesso = await validarAcessoAoServidor(mac, idEmpresa, idUsuario);
        if (!temAcesso) {
            return res.status(403).json({ erro: "Usuário não tem acesso a este servidor." });
        }

        const resumo = await processosModel.buscarResumoDiario(mac, data);
        return res.json(resumo);
    } catch (erro) {
        console.error("Erro ao buscar resumo diário:", erro);
        return res.status(500).json({ erro: "Não foi possível buscar o resumo diário." });
    }
}

/** Mantém a resposta diária usada pelos consumidores da rota legada /dados. */
async function buscarDadosProcessos(req, res) {
    try {
        const { mac, data } = req.query;
        const idEmpresa = Number(req.query.empresa);
        const idUsuario = Number(req.query.usuario);

        if (!mac || !data) {
            return res.status(400).json({ erro: "Parâmetros 'mac' e 'data' são obrigatórios." });
        }

        const temAcesso = await validarAcessoAoServidor(mac, idEmpresa, idUsuario);
        if (!temAcesso) {
            return res.status(403).json({ erro: "Usuário não tem acesso a este servidor." });
        }

        const amostras = await processosService.carregarAmostras(mac, data);
        return res.json({
            mac,
            data,
            processos: amostras,
            total: amostras.length
        });
    } catch (erro) {
        console.error("Erro ao buscar dados de processos:", erro);
        return res.status(500).json({ erro: "Não foi possível buscar os dados de processos." });
    }
}

/**
 * Entrega a resposta pronta para a dashboard. A checagem de acesso ocorre
 * antes do cache, e respostas parciais não são cacheadas.
 */
async function obterDashboard(req, res) {
    try {
        const { mac, data } = req.query;
        const idEmpresa = Number(req.query.idEmpresa || req.query.empresa);
        const idUsuario = Number(req.query.idUsuario || req.query.usuario);

        if (!mac || !data) {
            return res.status(400).json({ erro: "Parâmetros 'mac' e 'data' são obrigatórios." });
        }

        const dias = Number(req.query.dias || 7);
        if (!Number.isSafeInteger(dias) || dias < 1 || dias > 31) {
            return res.status(400).json({ erro: "Parâmetro 'dias' deve estar entre 1 e 31." });
        }

        const inicio = req.query.inicio;
        const fim = req.query.fim;
        const temInicio = inicio !== undefined && inicio !== "";
        const temFim = fim !== undefined && fim !== "";
        if (temInicio !== temFim) {
            return res.status(400).json({
                erro: "Informe início e fim do intervalo personalizado."
            });
        }
        if (temInicio) {
            const formatoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
            const inicioMs = typeof inicio === "string" && formatoTimestamp.test(inicio)
                ? Date.parse(inicio)
                : NaN;
            const fimMs = typeof fim === "string" && formatoTimestamp.test(fim)
                ? Date.parse(fim)
                : NaN;
            if (!Number.isFinite(inicioMs) || !Number.isFinite(fimMs) ||
                inicioMs > fimMs || fimMs - inicioMs > 31 * 24 * 60 * 60 * 1000) {
                return res.status(400).json({
                    erro: "Informe um intervalo de datas e horários válido, de até 31 dias."
                });
            }
        }

        const temAcesso = await validarAcessoAoServidor(mac, idEmpresa, idUsuario);
        if (!temAcesso) {
            return res.status(403).json({ erro: "Usuário não tem acesso a este servidor." });
        }

        const macNormalizado = String(mac).trim().toUpperCase();
        const chaveCache = `${macNormalizado}|${data}|${dias}|${temInicio ? `${inicio}|${fim}` : ""}`;
        const emCache = cacheDashboardPorChave.get(chaveCache);
        if (emCache && Date.now() - emCache.quando < CACHE_TTL_MS) {
            return res.json(emCache.dashboard);
        }

        const filtros = { mac, data, dias };
        if (temInicio) {
            filtros.inicio = inicio;
            filtros.fim = fim;
        }
        if (idEmpresa) filtros.idEmpresa = Number(idEmpresa);
        if (idUsuario) filtros.idUsuario = Number(idUsuario);

        const dashboard = await processosService.obterDashboard(filtros);
        // Não guarda resposta interrompida ou com falhas: a próxima chamada tenta de novo.
        if (!dashboard.consultaInterrompida &&
            dashboard.diasComErro === 0 &&
            dashboard.lotesComErro === 0) {
            cacheDashboardPorChave.set(chaveCache, { quando: Date.now(), dashboard });
        }
        return res.json(dashboard);
    } catch (erro) {
        console.error("Erro ao obter dashboard de processos:", erro.message);
        const timeout = erro.name === "TimeoutError" || /abort|timeout|tempo limite/i.test(erro.message || "");
        if (timeout) {
            return res.status(504).json({
                erro: "Tempo limite ao consultar os dados de processos."
            });
        }
        return res.status(500).json({ erro: "Não foi possível carregar o dashboard de processos." });
    }
}

module.exports = {
    listarServidores,
    buscarResumo,
    buscarDadosProcessos,
    obterDashboard
};