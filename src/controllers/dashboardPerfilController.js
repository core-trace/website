const dashboardPerfilModel = require("../models/dashboardPerfilModel");
const servidorModel = require("../models/servidorModel");
const dashboardPerfilService = require("../services/dashboardPerfilService");

// Depois de 2 minutos os dados ainda são devolvidos, mas uma atualização é disparada em segundo plano.
const CACHE_FRESCO_MS = 2 * 60 * 1000;
// Depois de 5 minutos os dados são velhos demais para mostrar.
const CACHE_MAXIMO_MS = 5 * 60 * 1000;
// Quanto uma requisição espera pela primeira leitura antes de pedir para a tela tentar de novo.
const ESPERA_MAXIMA_MS = 8000;
const LIMITE_CHAVES = 200;

// chave "empresa:usuario" -> { quando, dados }
const cacheDashboardPerfil = new Map();
// chave "empresa:usuario" -> Promise da leitura em andamento (uma só por chave, por mais requisições que cheguem)
const leiturasEmAndamento = new Map();

function guardarNoCache(chave, dados) {
    cacheDashboardPerfil.delete(chave);
    if (cacheDashboardPerfil.size >= LIMITE_CHAVES) {
        cacheDashboardPerfil.delete(cacheDashboardPerfil.keys().next().value);
    }
    cacheDashboardPerfil.set(chave, { quando: Date.now(), dados });
}

// Lê banco + S3 uma única vez por chave. Requisições simultâneas reaproveitam a mesma Promise.
function atualizarDashboard(empresa, usuario, chave) {
    const emAndamento = leiturasEmAndamento.get(chave);
    if (emAndamento) return emAndamento;

    const leitura = (async () => {
        const cadastros = await dashboardPerfilModel.buscarDados(empresa, usuario);
        const servidores = await servidorModel.listarServidoresPorEmpresa(empresa, usuario);
        const dados = await dashboardPerfilService.montarDashboard(cadastros.perfis, servidores, true);
        guardarNoCache(chave, dados);
        return dados;
    })().finally(() => leiturasEmAndamento.delete(chave));

    // Evita "unhandled rejection" quando ninguém está esperando (atualização em segundo plano).
    leitura.catch(erro => console.error("Atualização da DashboardPerfil:", erro.message));
    leiturasEmAndamento.set(chave, leitura);
    return leitura;
}

function esperar(promessa, ms) {
    let timer;
    const limite = new Promise(resolve => { timer = setTimeout(() => resolve(null), ms); });
    return Promise.race([promessa, limite]).finally(() => clearTimeout(timer));
}

async function obterDashboard(req, res) {
    const empresa = Number(req.query.empresa);
    const usuario = Number(req.query.usuario);
    if (typeof req.query.empresa !== "string" || typeof req.query.usuario !== "string" ||
        !Number.isSafeInteger(empresa) || empresa <= 0 || !Number.isSafeInteger(usuario) || usuario <= 0) {
        return res.status(400).json({ mensagem: "Informe empresa e usuário válidos." });
    }
    res.set("Cache-Control", "no-store");

    try {
        // Primeira etapa da tela: só o banco, sem S3.
        if (req.query.cadastros === "1") {
            const cadastros = await dashboardPerfilModel.buscarDados(empresa, usuario);
            return res.json(await dashboardPerfilService.montarDashboard(cadastros.perfis, [], false));
        }

        const chave = `${empresa}:${usuario}`;
        const emCache = cacheDashboardPerfil.get(chave);
        const idade = emCache ? Date.now() - emCache.quando : Infinity;

        // Tem dado utilizável: responde na hora e, se estiver passando de 2 min, atualiza em segundo plano.
        if (idade < CACHE_MAXIMO_MS) {
            if (idade >= CACHE_FRESCO_MS) atualizarDashboard(empresa, usuario, chave);
            return res.json(emCache.dados);
        }

        // Ainda não tem dado: espera um pouco pela leitura (compartilhada entre todas as requisições).
        const dados = await esperar(atualizarDashboard(empresa, usuario, chave), ESPERA_MAXIMA_MS);
        if (dados) return res.json(dados);

        // O S3 ainda não respondeu: libera a requisição e a tela tenta de novo depois.
        res.set("Retry-After", "3");
        return res.status(202).json({ processando: true, mensagem: "Os dados ainda estão sendo processados." });
    } catch (erro) {
        console.error("Erro na DashboardPerfil:", erro.message);
        return res.status(500).json({ mensagem: "Não foi possível carregar os dados da dashboard." });
    }
}

module.exports = { obterDashboard };
