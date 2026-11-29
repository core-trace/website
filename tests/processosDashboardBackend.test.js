/*
 * Testes do dashboard de processos: consultas predefinidas e personalizadas.
 * Execução: node tests/processosDashboardBackend.test.js
 */
const assert = require("node:assert/strict");
const Module = require("node:module");

const chamadas = {
    listar: [],
    lotes: [],
    resumo: [],
    servidores: [],
    sinaisListar: [],
    sinaisLote: [],
    sinaisResumo: []
};
const avisos = [];
let falharListagem = false;
let listagensAtivas = 0;
let maxListagensAtivas = 0;
let lotesAtivos = 0;
let maxLotesAtivos = 0;
const warnOriginal = console.warn;
console.warn = mensagem => avisos.push(String(mensagem));

function stubModulo(caminho, exports) {
    const resolvido = require.resolve(caminho);
    const modulo = new Module(resolvido);
    modulo.filename = resolvido;
    modulo.loaded = true;
    modulo.exports = exports;
    require.cache[resolvido] = modulo;
}

function amostra(tempo, pid, cpu, nome = "app") {
    return {
        timestamp: tempo,
        pid,
        nome,
        cpu: { uso: { valor: cpu, status: "ok" } },
        memoria: { uso_percentual: { valor: 40 + cpu / 10, status: "ok" } }
    };
}

stubModulo("../src/models/processosModel", {
    normalizarMac: mac => String(mac || "").trim().toUpperCase(),
    listarLotesDoDia: async (mac, data, sinal) => {
        chamadas.sinaisListar.push(sinal);
        listagensAtivas++;
        maxListagensAtivas = Math.max(maxListagensAtivas, listagensAtivas);
        await new Promise(resolve => setTimeout(resolve, 0));
        listagensAtivas--;
        chamadas.listar.push({ mac, data });
        if (mac === "ERRO_LISTAGEM" && falharListagem) throw new Error("S3 indisponível");
        // Cenário separado para medir o limite de concorrência dos lotes.
        if (mac === "CONCORRENTE") {
            return Array.from({ length: 30 }, (_, indice) =>
                `client/lotes/maquina=${mac}/data=${data}/lote=${indice}/capturas.json`
            );
        }
        // Dia sem captura: o dashboard deve continuar com os demais.
        if (data === "2026-11-24") return [];
        return [`client/lotes/maquina=${mac}/data=${data}/capturas.json`];
    },
    buscarConteudoLote: async (chave, sinal) => {
        chamadas.lotes.push(chave);
        chamadas.sinaisLote.push(sinal);
        lotesAtivos++;
        maxLotesAtivos = Math.max(maxLotesAtivos, lotesAtivos);
        await new Promise(resolve => setTimeout(resolve, 0));
        lotesAtivos--;
        const data = chave.match(/data=(\d{4}-\d{2}-\d{2})/)[1];
        // Lote abortado por timeout: vira dado parcial, não erro silencioso.
        if (data === "2026-11-22") throw new Error("aborted");
        return {
            processos: [
                amostra(`${data}T10:00:00Z`, 10, 20),
                amostra(`${data}T11:00:00Z`, 10, 30),
                ...(data === "2026-11-27" || data === "2026-11-23"
                    ? []
                    : [amostra(`${data}T09:30:00Z`, 99, 5, "historico")])
            ]
        };
    },
    buscarResumoDiario: async (mac, data, sinal) => {
        chamadas.sinaisResumo.push(sinal);
        chamadas.resumo.push({ mac, data });
        return {
            kpis_processos: {
                pico_cpu: {
                    destaque: {
                        pico_cpu_percent: 88,
                        pid: 10,
                        nome: "app",
                        instante_pico: `${data}T11:00:00Z`
                    }
                },
                pico_memoria: {
                    destaque: {
                        pico_memoria_percent: 43,
                        pid: 10,
                        nome: "app",
                        instante_pico: `${data}T11:00:00Z`
                    }
                }
            }
        };
    }
});

stubModulo("../src/models/servidorModel", {
    listarServidoresPorEmpresa: async () => {
        chamadas.servidores.push(true);
        return [{ endereco_mac: "AA:BB", nome: "srv", componentes: [] }];
    }
});

stubModulo("../src/services/resumoGoldService", {
    dataDeHojeSaoPaulo: () => "2026-11-27"
});

const service = require("../src/services/processosService");
const controller = require("../src/controllers/processosController");

function filtros(data, dias) {
    return { mac: "aa:bb", data, dias, idEmpresa: 1, idUsuario: 1 };
}

(async () => {
    assert.deepEqual(
        service.datasDoPeriodo("2026-11-27", 7),
        [
            "2026-11-27", "2026-11-26", "2026-11-25", "2026-11-24",
            "2026-11-23", "2026-11-22", "2026-11-21"
        ],
        "período vai do dia consultado para trás"
    );
    assert.throws(() => service.datasDoPeriodo("27/11/2026", 7), /Data inválida/);
    assert.throws(() => service.normalizarDias(32), /1 a 31/);

    const dashboard = await service.obterDashboard(filtros("2026-11-27", 7));

    assert.equal(chamadas.listar.length, 7, "uma listagem por dia, feita no backend");
    assert.equal(maxListagensAtivas, 7,
        "os 7 dias são processados em paralelo, não sequencialmente");
    assert.equal(chamadas.lotes.length, 6, "dia sem captura não gera leitura de lote");
    assert.equal(dashboard.dias, 7);
    assert.equal(dashboard.dataConsulta, "2026-11-27");
    assert.equal(dashboard.periodo.fim, "2026-11-27");
    assert.equal(dashboard.periodo.inicio, "2026-11-21");
    assert.equal(dashboard.diasComDados, 5);
    assert.equal(dashboard.diasSemDados, 2, "dia vazio e dia com lote abortado são contados");
    assert.equal(dashboard.lotesComErro, 1, "lote abortado é informado na resposta");
    assert(avisos.some(aviso => aviso.includes("2026-11-22")),
        "o lote abortado continua sendo registrado no console");
    assert.equal(dashboard.total, 13, "total conta todas as amostras carregadas");
    assert.equal(dashboard.processos.length, 10);
    assert(dashboard.processos.every(processo => processo.nome === "app"),
        "a resposta inclui apenas históricos dos processos exibidos no Top 5");
    assert.equal(dashboard.data, "2026-11-27", "KPIs ficam no dia de referência");
    assert.equal(chamadas.resumo.at(-1).data, "2026-11-27");
    assert.equal(dashboard.kpis.picoCpu.valor, 88, "pico da Gold é preservado");
    assert.equal(dashboard.top5Recursos.length, 1, "Top 5 usa só o dia de referência");
    assert.equal(dashboard.comparacao.momentoA, "2026-11-27T10:00:00Z");
    assert.equal(dashboard.consultaInterrompida, false,
        "consulta concluída não é marcada como interrompida");
    assert(chamadas.sinaisListar.every(sinal => sinal instanceof AbortSignal),
        "listagem recebe o sinal de prazo total");
    assert(chamadas.sinaisLote.every(sinal => sinal instanceof AbortSignal),
        "leitura de lote recebe o sinal de prazo total");
    assert(chamadas.sinaisResumo.every(sinal => sinal instanceof AbortSignal),
        "resumo Gold recebe o sinal de prazo total");

    const resumosAntesDoPersonalizado = chamadas.resumo.length;
    const dashboardPersonalizado = await service.obterDashboard({
        ...filtros("2026-11-27", 2),
        inicio: "2026-11-26T10:30:00.000Z",
        fim: "2026-11-27T10:30:00.000Z"
    });
    assert.equal(dashboardPersonalizado.total, 2,
        "o intervalo personalizado inclui apenas capturas entre início e fim");
    assert.equal(dashboardPersonalizado.kpis.picoCpu.valor, 30,
        "o KPI de CPU consolida o pico do intervalo completo");
    assert.equal(dashboardPersonalizado.kpis.picoMemoria.valor, 43,
        "o KPI de memória consolida o pico do intervalo completo");
    assert.equal(dashboardPersonalizado.top5Recursos.length, 1);
    assert.equal(dashboardPersonalizado.top5Recursos[0].nome, "app");
    assert.equal(dashboardPersonalizado.top5Recursos[0].cpuMax, 30,
        "o ranking consolida máximos de todos os dias selecionados");
    assert.equal(dashboardPersonalizado.processos.length, 2,
        "os gráficos recebem somente capturas dentro do intervalo selecionado");
    assert.equal(dashboardPersonalizado.data, "2026-11-27");
    assert.equal(chamadas.resumo.length, resumosAntesDoPersonalizado,
        "o intervalo personalizado calcula KPIs pelas capturas, sem usar um resumo diário");

    const chamadasAntesProgressivo = chamadas.listar.filter(
        chamada => chamada.mac === "PROGRESSIVO"
    ).length;
    await service.carregarAmostrasPeriodo("PROGRESSIVO", ["2026-11-27"]);
    assert.equal(
        chamadas.listar.filter(chamada => chamada.mac === "PROGRESSIVO").length -
            chamadasAntesProgressivo,
        1,
        "a primeira etapa da carga progressiva consulta apenas o dia recente"
    );
    await service.carregarAmostrasPeriodo(
        "PROGRESSIVO", service.datasDoPeriodo("2026-11-27", 7)
    );
    assert.equal(
        chamadas.listar.filter(chamada => chamada.mac === "PROGRESSIVO").length -
            chamadasAntesProgressivo,
        7,
        "a etapa completa reaproveita o dia recente e consulta só os seis restantes"
    );

    // Muitos lotes no mesmo dia: a leitura precisa respeitar o limite global.
    maxLotesAtivos = 0;
    const concorrente = await service.carregarAmostrasPeriodo(
        "CONCORRENTE", ["2026-11-27"]
    );
    assert.equal(concorrente.amostras.length, 60,
        "30 lotes com duas amostras cada");
    assert(maxLotesAtivos >= 2 && maxLotesAtivos <= 12,
        "lotes são lidos com concorrência limitada");

    const controleInterrompido = new AbortController();
    controleInterrompido.abort();
    const interrompido = await service.carregarAmostrasPeriodo(
        "INTERROMPIDO", ["2026-11-27"], controleInterrompido.signal
    );
    assert.equal(interrompido.consultaInterrompida, true,
        "prazo esgotado marca a resposta como interrompida");

    const semDia = await service.obterDashboard(filtros("2026-11-24", 3));
    assert.equal(semDia.data, "2026-11-23", "dia sem captura usa o mais recente com dados");
    assert.equal(semDia.total, 2, "o lote abortado de 22 não entra no fallback");
    assert.equal(semDia.processos.length, 2,
        "o histórico do gráfico só inclui processos do Top 5 do dia de referência");
    assert.equal(chamadas.resumo.at(-1).data, "2026-11-23");

    falharListagem = true;
    const erroListagem = await service.carregarAmostrasPeriodo(
        "ERRO_LISTAGEM", ["2026-11-27"]
    );
    assert.equal(erroListagem.diasComErro, 1,
        "falhas ao listar no S3 são diferenciadas de dias sem captura");
    assert.equal(erroListagem.diasSemDados, 0,
        "falhas de listagem não são classificadas como ausência de dados");
    assert.equal(erroListagem.amostras.length, 0);
    falharListagem = false;
    const novaTentativa = await service.carregarAmostrasPeriodo(
        "ERRO_LISTAGEM", ["2026-11-27"]
    );
    assert.equal(novaTentativa.amostras.length, 2,
        "resposta parcial com falha S3 não fica em cache");

    const umDia = await service.carregarAmostras("aa:bb", "2026-11-27");
    assert.equal(umDia.length, 2, "rota /dados continua funcionando com um dia");

    let status = 200;
    let corpo = null;
    const res = {
        status(codigo) { status = codigo; return this; },
        json(dados) { corpo = dados; return this; }
    };
    await controller.obterDashboard({
        query: { mac: "AA:BB", data: "2026-11-27", dias: "7", empresa: "1", usuario: "1" }
    }, res);
    assert.equal(status, 200);
    assert.equal(corpo.total, 13, "total representa todas as amostras do período");
    assert.equal(corpo.processos.length, 10,
        "a rota devolve os históricos necessários aos gráficos do Top 5");
    assert.equal(corpo.dias, 7);
    assert.equal(corpo.lotesComErro, 1);

    await controller.obterDashboard({
        query: {
            mac: "AA:BB",
            data: "2026-11-27",
            dias: "2",
            inicio: "2026-11-26T10:30:00.000Z",
            fim: "2026-11-27T10:30:00.000Z",
            empresa: "1",
            usuario: "1"
        }
    }, res);
    assert.equal(status, 200);
    assert.equal(corpo.total, 2, "a rota encaminha o intervalo personalizado ao service");
    assert.equal(corpo.kpis.picoCpu.valor, 30);

    await controller.obterDashboard({
        query: {
            mac: "AA:BB",
            data: "2026-11-27",
            dias: "2",
            inicio: "2026-11-26T10:30:00.000Z",
            empresa: "1",
            usuario: "1"
        }
    }, res);
    assert.equal(status, 400, "início sem fim é rejeitado");

    await controller.obterDashboard({
        query: { mac: "AA:BB", data: "2026-11-27", dias: "1", empresa: "1", usuario: "1" }
    }, res);
    assert.equal(corpo.total, 2, "cache distingue períodos diferentes");

    const obterOriginal = service.obterDashboard;
    service.obterDashboard = async () => {
        const erro = new Error("aborted");
        erro.name = "TimeoutError";
        throw erro;
    };
    const errorOriginal = console.error;
    console.error = () => {};
    await controller.obterDashboard({
        query: { mac: "AA:BB", data: "2026-11-20", dias: "1", empresa: "1", usuario: "1" }
    }, res);
    console.error = errorOriginal;
    service.obterDashboard = obterOriginal;
    assert.equal(status, 504, "timeout do service vira 504");
    assert(corpo.erro.includes("Tempo limite"), "a mensagem de timeout é objetiva");

    console.warn = warnOriginal;
    console.log("processosDashboardBackend: todos os testes passaram.");
})().catch(erro => {
    console.error(erro);
    process.exitCode = 1;
});
