/*
 * Verifica a seleção de processo na dashboard sem dependências de navegador.
 * Execução: node tests/processosDashboardFrontend.test.js
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const processosAgregacao = require("../public/scripts/processosAgregacao");

class Elemento {
    constructor(id) {
        this.id = id;
        this.value = id === "periodo-graficos-processos" ? "10080" : "";
        this.children = [];
        this.dataset = {};
        this.style = {};
        this.hidden = id === "periodo-personalizado";
        this.listeners = {};
        this.classes = new Set();
        this.classList = {
            add: classe => this.classes.add(classe),
            remove: classe => this.classes.delete(classe),
            toggle: (classe, ativo) => {
                if (ativo) this.classes.add(classe);
                else this.classes.delete(classe);
            }
        };
        this.parentNode = {
            clientWidth: 640,
            clientHeight: 300,
            querySelector: () => null,
            appendChild() {}
        };
    }

    addEventListener(tipo, callback) {
        this.listeners[tipo] = callback;
    }

    appendChild(filho) {
        this.children.push(filho);
    }

    querySelectorAll(seletor) {
        return seletor === "tr" ? this.children : [];
    }

    set innerHTML(valor) {
        this.conteudoHtml = valor;
        this.children = [];
    }

    get innerHTML() {
        return this.conteudoHtml || "";
    }
}

function criarAmostra(nome, pid, timestamp, cpu, memoria) {
    return {
        nome,
        pid,
        usuario: "servico",
        timestamp,
        cpu,
        memoria,
        rssBytes: memoria * 1024,
        valido: true,
        memoriaValida: true
    };
}

async function executar() {
    const paginaProcessos = fs.readFileSync("public/pages/processos.html", "utf8");
    assert.doesNotMatch(
        paginaProcessos,
        /id="(?:ancora|rotulo)-variacao-(?:cpu|memoria)"/,
        "o resumo da variação não aparece na legenda dos gráficos"
    );
    assert.doesNotMatch(
        paginaProcessos,
        /ancora-limite-cpu|Início da faixa.*75%/,
        "a referência de 75% não aparece na legenda"
    );
    assert.doesNotMatch(
        paginaProcessos,
        /id="meta-(?:usuario|status)"/,
        "os chips de usuário e status não aparecem no histórico"
    );

    const elementos = new Map();
    const document = {
        getElementById(id) {
            if (!elementos.has(id)) elementos.set(id, new Elemento(id));
            return elementos.get(id);
        },
        createElement(tag) {
            return new Elemento(tag);
        }
    };
    const amostrasA = [
        criarAmostra("app-a", 10, "2026-11-27T10:00:00-03:00", 98, 30),
        criarAmostra("app-a", 10, "2026-11-27T11:00:00-03:00", 55, 25)
    ];
    const amostrasB = [
        criarAmostra("app-b", 20, "2026-11-27T10:00:00-03:00", 40, 65),
        criarAmostra("app-b", 20, "2026-11-27T10:30:00-03:00", 45, 70)
    ];
    const amostrasC = [
        criarAmostra("app-c", 30, "2026-11-27T10:00:00-03:00", 0, 18),
        criarAmostra("app-c", 30, "2026-11-27T11:00:00-03:00", 22, 19)
    ];
    const inicioHistorico = Date.parse("2026-11-26T00:00:00Z");
    const historicoA = Array.from({ length: 20 }, (_, indice) =>
        criarAmostra(
            "app-a",
            10,
            new Date(inicioHistorico + indice * 30 * 60000).toISOString(),
            25 + indice,
            5 + indice
        )
    );
    const historicoB = Array.from({ length: 20 }, (_, indice) =>
        criarAmostra(
            "app-b",
            20,
            new Date(inicioHistorico + indice * 30 * 60000).toISOString(),
            35 + indice,
            10 + indice
        )
    );
    const entradaGraficos = [];
    const requisicoesDashboard = [];
    const dadosDashboard = {
        total: 46,
        data: "2026-11-27",
        diasSemDados: 2,
        processos: [...historicoA, ...historicoB, ...amostrasA, ...amostrasB, ...amostrasC],
        top5Recursos: [
            { nome: "app-a", pid: 10, cpuMax: 98, memoriaMax: 30, ultimoPico: amostrasA[0].timestamp },
            { nome: "app-b", pid: 20, cpuMax: 45, memoriaMax: 70, ultimoPico: amostrasB[1].timestamp },
            { nome: "app-c", pid: 30, cpuMax: 22, memoriaMax: 19, ultimoPico: amostrasC[1].timestamp }
        ],
        kpis: {
            reiniciandoLoop: {
                total: 1,
                processos: [{
                    nome: "app-b",
                    pid: 20,
                    reinicios: 3,
                    metodo: "create_time",
                    ultimoReinicio: amostrasB[1].timestamp
                }]
            },
            picoMemoria: { valor: 99, nome: "global", pid: 1, timestamp: amostrasB[1].timestamp },
            picoCpu: { valor: 99, nome: "global", pid: 1, timestamp: amostrasA[0].timestamp }
        },
        comparacao: {
            momentoA: amostrasA[0].timestamp,
            momentoB: amostrasB[1].timestamp
        }
    };
    const fetch = async url => {
        const requisicao = new URL(url, "http://localhost");
        if (requisicao.pathname === "/processos/servidores") {
            return {
                ok: true,
                json: async () => ({
                    hoje: "2026-11-27",
                    servidores: [{ mac: "AA:BB", nome: "servidor" }]
                })
            };
        }
        if (requisicao.pathname === "/processos/dashboard") {
            requisicoesDashboard.push(requisicao.searchParams);
        }
        return { ok: true, json: async () => dadosDashboard };
    };
    class Chart {
        constructor(canvas, config) {
            this.canvas = canvas;
            this.config = config;
            Chart.instancias.push(this);
        }
        destroy() {}
        update() {}
    }
    Chart.instancias = [];
    const processosAgregacaoDeTeste = {
        ...processosAgregacao,
        prepararHistorico(amostras, periodo) {
            entradaGraficos.push(amostras.map(amostra => amostra.nome));
            return processosAgregacao.prepararHistorico(amostras, periodo);
        }
    };

    vm.runInNewContext(
        fs.readFileSync("public/scripts/processos.js", "utf8"),
        {
            document,
            sessionStorage: {
                getItem: chave => chave === "ID_EMPRESA" ? "1" : "2"
            },
            fetch,
            Chart,
            ProcessosAgregacao: processosAgregacaoDeTeste,
            AbortController,
            URLSearchParams,
            console,
            setTimeout,
            clearTimeout,
            Date,
            Number,
            String,
            Boolean,
            Math,
            Set,
            Map,
            Object,
            Array
        }
    );

    for (let tentativa = 0; tentativa < 50; tentativa++) {
        if (elementos.get("tbody-top5-recursos")?.children.length === 3) break;
        await new Promise(resolve => setTimeout(resolve, 5));
    }

    const tbody = elementos.get("tbody-top5-recursos");
    const primeiraLinha = tbody.children[0];
    const segundaLinha = tbody.children[1];
    assert(primeiraLinha.classes.has("linha-ativa"), "o processo inicial do gráfico fica destacado");
    assert.equal(elementos.get("kpi-pico-cpu").textContent, "98,0%");
    assert.equal(elementos.get("kpi-pico-memoria").textContent, "30,0%");
    assert.equal(elementos.get("valor-media-cpu").textContent, "38,3%");
    assert.equal(elementos.get("valor-media-memoria").textContent, "15,7%");
    assert.match(elementos.get("momento-a").textContent, /^20\/11\/2026,/,
        "o início do comparativo acompanha o limite do filtro de 7 dias");
    assert.match(elementos.get("momento-b").textContent, /^27\/11\/2026,/,
        "o fim do comparativo acompanha a última data disponível");
    assert.match(elementos.get("valor-pico-cpu").textContent, /^98,0% às/);
    assert.match(elementos.get("valor-pico-memoria").textContent, /^30,0% às/);
    assert.match(elementos.get("alerta-texto").textContent, /Variação de app-a \(PID 10\)/);
    assert.match(elementos.get("alerta-texto").textContent, /CPU: Diminuiu 43,9%/);
    assert.match(elementos.get("alerta-texto").textContent, /em 1 h/);
    assert.doesNotMatch(elementos.get("alerta-texto").textContent, /Dados parciais/);
    const obterGraficoCpu = () => [...Chart.instancias]
        .reverse()
        .find(grafico => grafico.canvas.id === "grafico-cpu-area");
    const obterGraficoMemoria = () => [...Chart.instancias]
        .reverse()
        .find(grafico => grafico.canvas.id === "grafico-memoria-area");
    const graficoCpuInicial = obterGraficoCpu();
    const graficoMemoriaInicial = obterGraficoMemoria();
    assert.equal(graficoCpuInicial.config.type, "line");
    assert.equal(graficoCpuInicial.config.data.datasets.length, 1);
    assert.equal(graficoCpuInicial.configuracaoCpu.resumo.media, 843 / 22);
    assert(graficoCpuInicial.configuracaoCpu.serie.some(ponto => ponto.y != null));
    assert.equal(elementos.get("ancora-pico-cpu").hidden, false);
    assert.equal(graficoCpuInicial.config.options.scales.y.max, 100);
    assert.equal(graficoCpuInicial.config.options.scales.y.ticks.stepSize, 25);
    assert.equal(
        graficoCpuInicial.config.options.scales.x.ticks.stepSize,
        12 * 60 * 60000,
        "poucos dias de dados no filtro semanal usam marcações regulares de 12 h"
    );
    assert.equal(graficoCpuInicial.config.options.scales.x.ticks.autoSkip, false);
    assert.equal(
        graficoMemoriaInicial.config.options.scales.x.ticks.stepSize,
        12 * 60 * 60000,
        "RAM mantém o mesmo passo regular adotado para CPU"
    );
    const eventoCpu = graficoCpuInicial.configuracaoCpu.eventos
        .find(evento => evento.tipo === "pico");
    assert(eventoCpu, "o pico de CPU fica associado ao horário original da captura");
    assert.equal(eventoCpu.valor, 98);
    assert(graficoCpuInicial.configuracaoCpu.eventos
        .some(evento => evento.tipo === "variacao"));
    const indiceEventoCpu = graficoCpuInicial.configuracaoCpu.serie.findIndex(ponto =>
        eventoCpu.tempo >= ponto.inicio &&
        (eventoCpu.tempo < ponto.fim ||
            ponto.inicio === ponto.fim && eventoCpu.tempo === ponto.inicio)
    );
    assert(indiceEventoCpu >= 0);
    const notificacaoCpu = graficoCpuInicial.config.options.plugins.tooltip.callbacks.afterBody([
        { dataIndex: indiceEventoCpu }
    ]);
    assert(notificacaoCpu.some(linha => /Pico de CPU: 98,0% às/.test(linha)));
    const marcadoresCpu = { linhas: [], inicioLinha: null, pontos: [] };
    graficoCpuInicial.config.plugins[0].afterDatasetsDraw({
        chartArea: { left: 0, right: 100, top: 0, bottom: 100 },
        ctx: {
            save() {},
            restore() {},
            beginPath() {},
            rect() {},
            clip() {},
            setLineDash() {},
            moveTo(x, y) { marcadoresCpu.inicioLinha = { x, y }; },
            lineTo(x, y) {
                marcadoresCpu.linhas.push([marcadoresCpu.inicioLinha, { x, y }]);
            },
            stroke() {},
            arc(x, y, raio) { marcadoresCpu.pontos.push({ x, y, raio }); },
            fill() {}
        },
        scales: {
            x: { getPixelForValue: () => 50 },
            y: { getPixelForValue: valor => 100 - valor }
        }
    });
    assert.equal(marcadoresCpu.linhas.length, 1, "o pico recebe uma linha vertical");
    assert.deepEqual(
        marcadoresCpu.linhas[0],
        [{ x: 50, y: 100 }, { x: 50, y: 7 }],
        "a linha parte da base e termina na bolinha do pico"
    );
    assert.equal(marcadoresCpu.pontos.length, 1, "somente o pico recebe marcador");
    assert(marcadoresCpu.pontos.some(ponto =>
        ponto.x === 50 && ponto.y === 2 && ponto.raio === 5
    ), "o pico mantém a posição correta e recebe um marcador maior");

    tbody.listeners.click({ target: { closest: () => segundaLinha } });

    assert(segundaLinha.classes.has("linha-ativa"), "o processo clicado fica destacado");
    assert(!primeiraLinha.classes.has("linha-ativa"), "o destaque anterior é removido");
    assert.equal(elementos.get("kpi-loop").textContent, "3");
    assert.equal(elementos.get("kpi-pico-cpu").textContent, "45,0%");
    assert.equal(elementos.get("kpi-pico-memoria").textContent, "70,0%");
    assert.match(elementos.get("alerta-texto").textContent, /CPU: Aumentou 12,5%/);
    assert.match(elementos.get("alerta-texto").textContent, /em 30 min/);
    assert.match(elementos.get("alerta-texto").textContent, /\+5,0 p\.p\./);
    assert.equal(elementos.get("kpi-loop-rotulo").textContent, "Reinícios em loop");
    assert.equal(elementos.get("valor-media-cpu").textContent, "44,3%");
    assert.equal(elementos.get("valor-media-memoria").textContent, "23,9%");
    assert.match(elementos.get("grafico-memoria-valor").textContent, /^Média: \d+,\d+%$/);
    assert.match(elementos.get("valor-pico-cpu").textContent, /^54,0% às/);
    assert.match(elementos.get("valor-pico-memoria").textContent, /^70,0% às/);
    assert(entradaGraficos[entradaGraficos.length - 1].every(nome => nome === "app-b"),
        "os gráficos recebem somente as amostras do processo selecionado");
    const graficoCpuSelecionado = obterGraficoCpu();
    const pluginReferenciasCpu = graficoCpuSelecionado.config.plugins[0];
    const linhasCpu = { total: 0 };
    const contextoCpu = {
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        clip() {},
        setLineDash() {},
        fillRect() {},
        moveTo() {},
        lineTo() { linhasCpu.total++; },
        stroke() {}
    };
    pluginReferenciasCpu.beforeDatasetsDraw({
        chartArea: { left: 0, right: 100 },
        ctx: contextoCpu,
        scales: { y: { getPixelForValue: valor => 100 - valor } }
    });
    assert.equal(linhasCpu.total, 1, "somente a média do intervalo é desenhada");

    const graficoMemoriaSelecionado = Chart.instancias[Chart.instancias.length - 1];
    const eventoMemoria = graficoMemoriaSelecionado.configuracaoMemoria.eventos
        .find(evento => evento.tipo === "pico");
    assert(eventoMemoria, "o pico de RAM fica associado ao horário original da captura");
    const indiceEventoMemoria = graficoMemoriaSelecionado.configuracaoMemoria.serie.findIndex(ponto =>
        eventoMemoria.tempo >= ponto.inicio &&
        (eventoMemoria.tempo < ponto.fim ||
            ponto.inicio === ponto.fim && eventoMemoria.tempo === ponto.inicio)
    );
    const notificacaoMemoria =
        graficoMemoriaSelecionado.config.options.plugins.tooltip.callbacks.afterBody([
            { dataIndex: indiceEventoMemoria }
        ]);
    assert(notificacaoMemoria.some(linha => /Pico de RAM: 70,0% às/.test(linha)));
    const pluginAncoras = graficoMemoriaSelecionado.config.plugins[0];
    const desenhos = { linhas: 0, marcadores: 0 };
    const contextoGrafico = {
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        clip() {},
        setLineDash() {},
        moveTo() {},
        lineTo() { desenhos.linhas++; },
        stroke() {},
        arc() { desenhos.marcadores++; },
        fill() {}
    };
    const grafico = {
        chartArea: { left: 0, right: 100, top: 0, bottom: 100 },
        ctx: contextoGrafico,
        scales: {
            x: { getPixelForValue: () => 50 },
            y: { getPixelForValue: valor => 100 - valor }
        }
    };
    pluginAncoras.beforeDatasetsDraw(grafico);
    pluginAncoras.afterDatasetsDraw(grafico);
    assert.equal(desenhos.linhas, 3, "média, pico e reinício recebem linhas");
    assert.equal(desenhos.marcadores, 2, "pico e reinício recebem marcadores");

    const filtroPeriodo = elementos.get("periodo-graficos-processos");
    filtroPeriodo.value = "360";
    filtroPeriodo.listeners.change.call(filtroPeriodo);
    const graficoCpuSeisHoras = obterGraficoCpu();
    assert.equal(
        graficoCpuSeisHoras.config.options.scales.x.ticks.stepSize,
        60 * 60000,
        "o filtro de 6 h usa marcações de 1 h quando os dados cobrem quase todo o período"
    );

    filtroPeriodo.value = "60";
    filtroPeriodo.listeners.change.call(filtroPeriodo);
    const graficoCpuUmaHora = obterGraficoCpu();
    assert.equal(
        graficoCpuUmaHora.config.options.scales.x.ticks.stepSize,
        10 * 60000,
        "o filtro de 1 h reduz o passo para dados que cobrem apenas 31 minutos"
    );
    assert.equal(
        obterGraficoMemoria().config.options.scales.x.ticks.stepSize,
        10 * 60000
    );
    assert.equal(elementos.get("momento-a").textContent, "27/11/2026, 10:00",
        "o comparativo do filtro de 1 h mostra o início da janela selecionada");
    assert.equal(elementos.get("momento-b").textContent, "27/11/2026, 11:00",
        "o comparativo do filtro de 1 h mostra o fim da janela selecionada");

    const terceiraLinha = tbody.children[2];
    tbody.listeners.click({ target: { closest: () => terceiraLinha } });
    assert.equal(elementos.get("valor-media-cpu").textContent, "11,0%");
    assert.match(elementos.get("valor-pico-cpu").textContent, /^22,0% às/);
    assert.equal(elementos.get("valor-media-memoria").textContent, "18,5%");

    filtroPeriodo.value = "personalizado";
    await filtroPeriodo.listeners.change.call(filtroPeriodo);
    assert.equal(elementos.get("periodo-personalizado").hidden, false);
    const requisicoesAntesDoIntervaloInvalido = requisicoesDashboard.length;
    elementos.get("data-inicio-personalizado").value = "2026-10-27";
    elementos.get("hora-inicio-personalizado").value = "00:00";
    elementos.get("data-fim-personalizado").value = "2026-11-27";
    elementos.get("hora-fim-personalizado").value = "23:59";
    await elementos.get("aplicar-periodo-personalizado").listeners.click();
    assert.match(
        elementos.get("periodo-personalizado-erro").textContent,
        /no máximo 31 dias/
    );
    assert.equal(requisicoesDashboard.length, requisicoesAntesDoIntervaloInvalido,
        "intervalos maiores que 31 dias não disparam a consulta");

    elementos.get("data-inicio-personalizado").value = "2026-11-26";
    elementos.get("hora-inicio-personalizado").value = "10:30";
    elementos.get("data-fim-personalizado").value = "2026-11-27";
    elementos.get("hora-fim-personalizado").value = "10:30";
    await elementos.get("aplicar-periodo-personalizado").listeners.click();

    const requisicaoPersonalizada = requisicoesDashboard[requisicoesDashboard.length - 1];
    assert.equal(requisicaoPersonalizada.get("data"), "2026-11-27");
    assert.equal(requisicaoPersonalizada.get("dias"), "2");
    assert.equal(requisicaoPersonalizada.get("inicio"), "2026-11-26T13:30:00.000Z");
    assert.equal(requisicaoPersonalizada.get("fim"), "2026-11-27T13:30:59.999Z");
    assert.equal(elementos.get("momento-a").textContent, "26/11/2026, 10:30",
        "o início do comparativo segue a data e horário personalizados");
    assert.equal(elementos.get("momento-b").textContent, "27/11/2026, 10:30",
        "o fim do comparativo segue a data e horário personalizados");
    assert.equal(elementos.get("periodo-personalizado").hidden, true);
}

executar()
    .then(() => console.log("processosDashboardFrontend: seleção sincroniza KPIs e gráficos."))
    .catch(erro => {
        console.error(erro);
        process.exitCode = 1;
    });
