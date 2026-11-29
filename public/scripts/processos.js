(() => {
    // ------------------------------------------------------------------
    // Elementos do DOM
    // ------------------------------------------------------------------
    const filtroServidor = document.getElementById("filtro-servidor");
    const filtroPeriodo = document.getElementById("periodo-graficos-processos");
    const tbodyTop5Recursos = document.getElementById("tbody-top5-recursos");

    // KPIs
    const kpiLoop = document.getElementById("kpi-loop");
    const kpiLoopSub = document.getElementById("kpi-loop-sub");
    const kpiMemoria = document.getElementById("kpi-pico-memoria");
    const kpiMemoriaSub = document.getElementById("kpi-pico-memoria-sub");
    const kpiCpu = document.getElementById("kpi-pico-cpu");
    const kpiCpuSub = document.getElementById("kpi-pico-cpu-sub");

    const cardsKpi = {
        loop: document.getElementById("kpi-card-loop"),
        memoria: document.getElementById("kpi-card-pico-memoria"),
        cpu: document.getElementById("kpi-card-pico-cpu")
    };

    // Meta chips do histórico
    const metaProcesso = document.getElementById("meta-processo");
    const metaUsuario = document.getElementById("meta-usuario");
    const metaStatus = document.getElementById("meta-status");

    // Banner de alerta
    const alertaBanner = document.getElementById("alerta-banner");
    const alertaTexto = document.getElementById("alerta-texto");

    // Valores dos gráficos
    const cpuValor = document.getElementById("grafico-cpu-valor");
    const cpuCaption = document.getElementById("grafico-cpu-caption");
    const memoriaValor = document.getElementById("grafico-memoria-valor");
    const memoriaCaption = document.getElementById("grafico-memoria-caption");

    // Comparativo de momentos
    const momentoA = document.getElementById("momento-a");
    const momentoB = document.getElementById("momento-b");

    // A API não usa sessão por cookie: identidade vem do sessionStorage.
    const idEmpresa = sessionStorage.getItem("ID_EMPRESA");
    const idUsuario = sessionStorage.getItem("ID_USUARIO");

    // ------------------------------------------------------------------
    // Estado
    // ------------------------------------------------------------------
    let graficoCpu = null;
    let graficoMemoria = null;
    let processosDoDia = [];
    let kpisDoDia = null;
    let servidorSelecionado = "";
    let dataSelecionada = "";
    // TEMPORÁRIO: force uma data específica para validar com AWS.
    // Comente esta linha para voltar ao comportamento padrão (dia atual).
    let momentoASelecionado = null;
    let momentoBSelecionado = null;
    // Em minutos. null = sem recorte (todos os pontos disponíveis).
    let periodoAtual = 43200;
    let processoEmFoco = null;

    // O período inteiro é buscado em uma única chamada ao backend.
    const DIAS_HISTORICO = 7;
    const TEMPO_LIMITE_DASHBOARD_MS = 120000;
    let controleCarregamentoDashboard = null;
    let geracaoCarregamento = 0;

    // A granularidade vem do módulo de agregação; aqui fica só o rótulo.
    function rotuloDoPasso(minutos) {
        const numero = Number(minutos);
        if (!Number.isFinite(numero) || numero <= 0) return "--";
        if (numero % 60 === 0) return `${numero / 60} h`;
        return `${numero} min`;
    }

    // ------------------------------------------------------------------
    // Utilitários
    // ------------------------------------------------------------------
    function formatoBrasileiro(dataIso) {
        if (!dataIso) return "--";
        try {
            const d = new Date(dataIso);
            return d.toLocaleString("pt-BR", {
                day: "2-digit",
                month: "2-digit",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit"
            });
        } catch (e) {
            return dataIso;
        }
    }
    function mesmoDiaSaoPaulo(instanteA, instanteB) {
        const opcoes = {
            timeZone: "America/Sao_Paulo",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        };
        return new Date(instanteA).toLocaleDateString("en-CA", opcoes) ===
            new Date(instanteB).toLocaleDateString("en-CA", opcoes);
    }

    let dataHojeDoServidor = null;

    function dataHojeSaoPaulo() {
        return dataHojeDoServidor || new Date().toLocaleDateString("en-CA", {
            timeZone: "America/Sao_Paulo"
        });
    }

    /**
     * Recorte dos gráficos: últimos N minutos a partir da última captura do dia.
     * Null significa dia inteiro. Os KPIs e a tabela não usam este limite.
     */
    function limiteDoPeriodo() {
        if (periodoAtual == null) return null;
        const instantes = processosDoDia
            .map(p => Date.parse(p.timestamp))
            .filter(Number.isFinite);
        if (instantes.length === 0) return null;
        return Math.max(...instantes) - periodoAtual * 60000;
    }

    function urlComAcesso(caminho, filtros = {}) {
        const params = new URLSearchParams();
        if (idEmpresa) {
            params.set("empresa", idEmpresa);
            params.set("idEmpresa", idEmpresa);
        }
        if (idUsuario) {
            params.set("usuario", idUsuario);
            params.set("idUsuario", idUsuario);
        }
        for (const [chave, valor] of Object.entries(filtros)) {
            params.set(chave, valor);
        }
        return `${caminho}?${params.toString()}`;
    }

    function extrairValorLeitura(leitura) {
        if (leitura == null) return null;
        if (typeof leitura === "number") return leitura;
        if (typeof leitura === "object" && leitura.valor !== undefined) return leitura.valor;
        return null;
    }

    function formatarPercentual(valor) {
        const numero = Number(valor);
        if (!Number.isFinite(numero)) return "--";
        return `${numero.toFixed(1).replace(".", ",")}%`;
    }

    function formatarBytes(valor) {
        const numero = Number(valor);
        if (!Number.isFinite(numero) || numero <= 0) return null;
        const gib = numero / (1024 ** 3);
        if (gib >= 1) return `${gib.toFixed(1).replace(".", ",")} GiB`;
        return `${Math.round(numero / (1024 ** 2))} MiB`;
    }

    function identidadeProcesso(item) {
        if (!item || !item.nome) return "processo não identificado";
        return `${item.nome} (PID ${item.pid != null ? item.pid : "--"})`;
    }

    // O pico da Gold é do dia inteiro; só faz sentido marcá-lo se for o processo aberto.
    function picoDoProcesso(pico, nomeProcesso, pid) {
        if (!pico || pico.pid == null) return null;
        if (String(pico.pid) !== String(pid)) return null;
        if (pico.nome && pico.nome !== nomeProcesso) return null;
        return pico;
    }

    function definirTexto(elemento, texto) {
        if (elemento) elemento.textContent = texto;
    }

    // Os rótulos são cortados com elipse no CSS; o título guarda o texto completo.
    function definirSubtitulo(elemento, texto) {
        definirTexto(elemento, texto);
        if (elemento) elemento.title = texto;
    }

    function definirEstadoCard(card, estado) {
        if (!card) return;
        card.classList.remove(
            "kpi-card--carregando",
            "kpi-card--sem-dado",
            "kpi-card--erro"
        );
        if (estado) card.classList.add(`kpi-card--${estado}`);
    }

    function definirEstadoKpis(estado) {
        Object.values(cardsKpi).forEach(card => definirEstadoCard(card, estado));
    }

    function marcarErroKpis() {
        definirEstadoKpis("erro");
        definirSubtitulo(kpiLoopSub, "erro ao carregar capturas");
        definirSubtitulo(kpiMemoriaSub, "erro ao carregar capturas");
        definirSubtitulo(kpiCpuSub, "erro ao carregar capturas");
        definirTexto(kpiLoop, "--");
        definirTexto(kpiMemoria, "--");
        definirTexto(kpiCpu, "--");
    }

    function mostrarErro(mensagem) {
        alertaTexto.textContent = mensagem;
        alertaBanner.hidden = false;
    }

    function esconderErro() {
        alertaBanner.hidden = true;
    }

    function limparTabela() {
        tbodyTop5Recursos.innerHTML = "";
    }

    function limparGraficos() {
        processoEmFoco = null;
        definirTexto(cpuValor, "--");
        definirTexto(cpuCaption, "--");
        definirTexto(memoriaValor, "--");
        definirTexto(memoriaCaption, "--");
        atualizarGrafico("grafico-cpu-area", [], "CPU", COR_GRAFICO.cpu);
        atualizarGrafico("grafico-memoria-area", [], "RAM", COR_GRAFICO.memoria);
    }

    // ------------------------------------------------------------------
    // Gráficos Chart.js (mesmo padrão de detalheServidor.js, com dados reais)
    // ------------------------------------------------------------------
    const FONTE_GRAFICO = { family: "Poppins", size: 12 };
    const COR_TEXTO_GRAFICO = "#4b4350";
    const COR_GRAFICO = { cpu: "#cc0301", memoria: "#477da7" };

    function numeroGrafico(valor) {
        return Number(valor).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
    }

    function horarioGrafico(instante) {
        return new Date(instante).toLocaleTimeString("pt-BR", {
            timeZone: "America/Sao_Paulo",
            hour: "2-digit",
            minute: "2-digit"
        });
    }

    function dataHoraGrafico(instante) {
        return new Date(instante).toLocaleString("pt-BR", {
            timeZone: "America/Sao_Paulo",
            day: "2-digit",
            month: "2-digit",
            hour: "2-digit",
            minute: "2-digit"
        });
    }

    function pontosDoGrafico(pontos) {
        return pontos
            .map(p => ({ x: Date.parse(p.t), y: Number(p.v) }))
            .filter(p => Number.isFinite(p.x) && Number.isFinite(p.y))
            .sort((a, b) => a.x - b.x);
    }

    function configuracaoComum(serie, limiares = {}) {
        const instantes = serie.map(p => p.x);
        const inicio = instantes[0];
        const fim = instantes[instantes.length - 1];
        // Eixo linear precisa de limites distintos; uma leitura única ganha 30 s para cada lado.
        const mesmoInstante = inicio != null && inicio === fim;
        const maisDeUmDia = inicio != null && (fim - inicio) >= 86400000;

        const pluginLimites = {
            id: "limitesGrafico",
            afterDraw: grafico => {
                const ctx = grafico.ctx;
                const yAxe = grafico.scales.y;
                const xAxe = grafico.scales.x;
                if (!yAxe || !xAxe) return;

                ctx.save();
                ctx.font = "600 11px Poppins, sans-serif";
                ctx.textBaseline = "middle";
                ctx.textAlign = "left";

                const desenharLinhaLabel = (valor, texto, cor) => {
                    if (valor == null) return;
                    const yPixel = yAxe.getPixelForValue(valor);
                    const xPixel = xAxe.getPixelForValue(xAxe.min) + 6;
                    if (yPixel == null || xPixel == null) return;

                    // Fundo branco para legibilidade
                    const medida = ctx.measureText(texto);
                    ctx.fillStyle = "#ffffff";
                    ctx.fillRect(xPixel - 3, yPixel - 8, medida.width + 6, 16);

                    // Texto
                    ctx.fillStyle = cor;
                    ctx.fillText(texto, xPixel, yPixel);
                    ctx.restore();
                };

                if (limiares.critico != null) {
                    ctx.save();
                    desenharLinhaLabel(limiares.critico, "Uso Severo (Critico)", "#cc0301");
                    ctx.restore();
                }
                if (limiares.atencao != null) {
                    ctx.save();
                    desenharLinhaLabel(limiares.atencao, "Uso medio-alto (Atencao)", "#e8a100");
                    ctx.restore();
                }

                ctx.restore();
            }
        };

        return {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            locale: "pt-BR",
            interaction: { mode: "index", intersect: false },
            plugins: {
                legend: { display: false },
                tooltip: {
                    titleFont: { size: 13, family: "Poppins" },
                    bodyFont: { size: 13, family: "Poppins" },
                    padding: 10,
                    callbacks: {
                        title: itens => dataHoraGrafico(itens[0].parsed.x),
                        label: contexto => `${contexto.dataset.label}: ${numeroGrafico(contexto.parsed.y)}%`
                    }
                },
                ...(limiares && (limiares.atencao != null || limiares.critico != null)
                    ? { limitesGrafico: pluginLimites }
                    : {})
            },
            scales: {
                x: {
                    type: "linear",
                    ...(inicio != null
                        ? { min: mesmoInstante ? inicio - 30000 : inicio, max: mesmoInstante ? fim + 30000 : fim }
                        : {}),
                    grid: { display: false },
                    border: { display: false },
                    ticks: {
                        maxTicksLimit: 4,
                        maxRotation: 0,
                        callback: valor => maisDeUmDia ? dataHoraGrafico(valor) : horarioGrafico(valor),
                        color: COR_TEXTO_GRAFICO,
                        font: FONTE_GRAFICO
                    }
                },
                y: {
                    min: 0,
                    // CPU de processo pode ultrapassar 100% em servidor multinúcleo.
                    suggestedMax: 100,
                    border: { display: false },
                    grid: { color: "#d6dbe3" },
                    ticks: {
                        maxTicksLimit: 4,
                        callback: valor => `${numeroGrafico(valor)}%`,
                        color: COR_TEXTO_GRAFICO,
                        font: FONTE_GRAFICO
                    }
                }
            }
        };
    }
    function destruirGraficos() {
        for (const grafico of [graficoCpu, graficoMemoria]) {
            if (grafico) grafico.destroy();
        }
        graficoCpu = null;
        graficoMemoria = null;
    }

    /**
     * Barras empilhadas da distribuição temporal de CPU. Cada segmento é a
     * proporção do tempo observado em uma faixa; os dados vêm da Etapa 2.
     */
    function atualizarGraficoCpu(distribuicao, rotulo, fator = 1) {
        if (typeof Chart === "undefined") return;

        const canvas = document.getElementById("grafico-cpu-area");
        if (!canvas) return;

        if (graficoCpu) {
            graficoCpu.destroy();
            graficoCpu = null;
        }

        const buckets = Array.isArray(distribuicao) ? distribuicao : [];
        const labels = buckets.map(bucket => bucket.inicio);
        const inicioGrafico = buckets.length > 0 ? buckets[0].inicio : null;
        const fimGrafico = buckets.length > 0 ? buckets[buckets.length - 1].fim : null;
        const maisDeUmDia = inicioGrafico != null && fimGrafico != null &&
            (fimGrafico - inicioGrafico) >= 86400000;
        const ordemFaixas = ProcessosAgregacao.FAIXAS_CPU;

        const datasets = ordemFaixas.map(chave => ({
            label: FAIXAS_CPU_VISUAL[chave].rotulo,
            faixa: chave,
            data: buckets.map(bucket => bucket.proporcoes
                ? Number(bucket.proporcoes[chave] || 0) * 100
                : null),
            backgroundColor: FAIXAS_CPU_VISUAL[chave].cor,
            borderColor: "#ffffff",
            borderWidth: 1,
            borderSkipped: false,
            barPercentage: 1,
            categoryPercentage: 0.95
        }));

        graficoCpu = new Chart(canvas, {
            type: "bar",
            data: { labels, datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                locale: "pt-BR",
                interaction: { mode: "index", intersect: false },
                plugins: {
                    legend: {
                        display: true,
                        position: "top",
                        align: "start",
                        labels: {
                            usePointStyle: true,
                            pointStyle: "rect",
                            boxWidth: 10,
                            boxHeight: 10,
                            padding: 12,
                            color: COR_TEXTO_GRAFICO,
                            font: FONTE_GRAFICO
                        }
                    },
                    tooltip: {
                        titleFont: { size: 13, family: "Poppins" },
                        bodyFont: { size: 12, family: "Poppins" },
                        padding: 10,
                        filter: item => item.parsed && item.parsed.y > 0,
                        callbacks: {
                            title: itens => {
                                if (!itens || itens.length === 0) return "";
                                const bucket = buckets[itens[0].dataIndex];
                                if (!bucket) return "";
                                const inicio = formatoBrasileiro(new Date(bucket.inicio).toISOString());
                                const fim = maisDeUmDia || !mesmoDiaSaoPaulo(bucket.inicio, bucket.fim)
                                    ? formatoBrasileiro(new Date(bucket.fim).toISOString())
                                    : horarioGrafico(bucket.fim);
                                return `${inicio} – ${fim}`;
                            },
                            label: contexto => {
                                const bucket = buckets[contexto.dataIndex];
                                if (!bucket || !bucket.proporcoes) return "Sem dados no intervalo";

                                const faixa = contexto.dataset.faixa;
                                return [
                                    `Faixa: ${FAIXAS_CPU_VISUAL[faixa].rotulo}`,
                                    `Proporção: ${formatarPercentual(bucket.proporcoes[faixa] * 100)} do tempo observado`,
                                    `Tempo na faixa: ${formatarDuracao(bucket.temposMs[faixa])}`,
                                    `Total observado: ${formatarDuracao(bucket.observadoMs)}`
                                ];
                            }
                        }
                    }
                },
                scales: {
                    x: {
                        stacked: true,
                        grid: { display: false },
                        border: { display: false },
                        ticks: {
                            maxTicksLimit: 6,
                            maxRotation: 0,
                            autoSkip: true,
                            callback: function (valor) {
                                const bruto = typeof this.getLabelForValue === "function"
                                    ? this.getLabelForValue(valor)
                                    : valor;
                                const instante = Number(bruto);
                                if (!Number.isFinite(instante)) return "";
                                return maisDeUmDia
                                    ? dataHoraGrafico(instante)
                                    : horarioGrafico(instante);
                            },
                            color: COR_TEXTO_GRAFICO,
                            font: FONTE_GRAFICO
                        }
                    },
                    y: {
                        stacked: true,
                        min: 0,
                        max: 100,
                        border: { display: false },
                        grid: { color: "#d6dbe3" },
                        ticks: {
                            stepSize: 25,
                            callback: valor => `${numeroGrafico(valor)}%`,
                            color: COR_TEXTO_GRAFICO,
                            font: FONTE_GRAFICO
                        }
                    }
                }
            }
        });

        // Referência da distribuição exibida, útil para inspeção e testes.
        graficoCpu.configuracaoDistribuicao = { distribuicao, rotulo, fator };
        return graficoCpu;
    }

    /**
     * Área de evolução da RAM. Pontos sem leitura entram como null para quebrar
     * a linha: ausência de dado nunca é desenhada como consumo zero.
     */
    function atualizarGraficoMemoria(pontos, eventos, rotulo, passoMinutos, fator = 1) {
        if (typeof Chart === "undefined") return;

        const canvas = document.getElementById(id);
        if (!canvas) return;

        if (id === "grafico-cpu-area" && graficoCpu) {
            graficoCpu.destroy();
            graficoCpu = null;
        } else if (id === "grafico-memoria-area" && graficoMemoria) {
            graficoMemoria.destroy();
            graficoMemoria = null;
        }

        const serie = (Array.isArray(pontos) ? pontos : [])
            .map(ponto => {
                // Intervalo sem leitura não tem `t`: usa o início para manter a
                // posição temporal e desenhar a lacuna como ponto null.
                let instante = typeof ponto.t === "number" ? ponto.t : Date.parse(ponto.t);
                if (!Number.isFinite(instante) && ponto.inicio != null) {
                    instante = typeof ponto.inicio === "number"
                        ? ponto.inicio
                        : Date.parse(ponto.inicio);
                }
                const valor = ponto.v == null || !Number.isFinite(Number(ponto.v))
                    ? null
                    : Number(ponto.v);
                const rss = ponto.rssBytes == null || !Number.isFinite(Number(ponto.rssBytes))
                    ? null
                    : Number(ponto.rssBytes);
                return {
                    x: instante,
                    y: valor,
                    t: ponto.t,
                    rssBytes: rss,
                    // Limites do bloco exibido, usados para casar eventos.
                    inicio: ponto.inicio,
                    fim: ponto.fim
                };
            })
            .filter(ponto => Number.isFinite(ponto.x))
            .sort((a, b) => a.x - b.x);

        const eventosValidos = (Array.isArray(eventos) ? eventos : [])
            .map(evento => ({
                tempo: typeof evento.tempo === "number" ? evento.tempo : Date.parse(evento.tempo),
                rotulo: evento.rotulo
            }))
            .filter(evento => Number.isFinite(evento.tempo) && evento.rotulo)
            .sort((a, b) => a.tempo - b.tempo);

        const pontosComDado = serie.filter(ponto => ponto.y != null);
        // Em blocos agrupados, o eixo cobre o bloco inteiro; sem agrupamento,
        // mantém os instantes das leituras como antes.
        const inicio = fator > 1 && pontosComDado.length > 0
            ? Math.min(...pontosComDado.map(ponto => ponto.inicio != null ? ponto.inicio : ponto.x))
            : (pontosComDado.length > 0 ? pontosComDado[0].x : null);
        const fim = fator > 1 && pontosComDado.length > 0
            ? Math.max(...pontosComDado.map(ponto => ponto.fim != null ? ponto.fim : ponto.x))
            : (pontosComDado.length > 0 ? pontosComDado[pontosComDado.length - 1].x : null);
        const mesmoInstante = inicio != null && inicio === fim;
        const maisDeUmDia = inicio != null && fim != null && (fim - inicio) >= 86400000;
        const margemEixo = 1800000;

        // Área sombreada acima do crítico: preenche entre o valor e o crítico apenas quando acima.
        if (critico != null) {
            const pontosSombra = serie.map(p => ({
                x: p.x,
                y: p.y > critico ? p.y : critico
            }));
            datasets.push({
                label: "Área acima do crítico",
                data: pontosSombra,
                borderColor: "transparent",
                backgroundColor: "rgba(204, 3, 1, 0.08)",
                borderWidth: 0,
                pointRadius: 0,
                fill: "-1",
                tension: 0,
                spanGaps: false,
                order: 0
            });
        }

        // Linha horizontal do crítico
        if (critico != null) {
            datasets.push({
                label: "Uso Severo (Critico)",
                data: [{ x: primeiroX, y: critico }, { x: ultimoX, y: critico }],
                borderColor: "#cc0301",
                backgroundColor: "#cc0301",
                borderWidth: 2,
                borderDash: [6, 4],
                pointRadius: 0,
                pointHoverRadius: 0,
                fill: false,
                tension: 0,
                spanGaps: true,
                order: 1
            });
        }

        // Linha horizontal de atenção
        if (atencao != null) {
            datasets.push({
                label: "Uso medio-alto (Atencao)",
                data: [{ x: primeiroX, y: atencao }, { x: ultimoX, y: atencao }],
                borderColor: "#a96808",
                backgroundColor: "#a96808",
                borderWidth: 2,
                borderDash: [6, 4],
                pointRadius: 0,
                pointHoverRadius: 0,
                fill: false,
                tension: 0,
                spanGaps: true,
                order: 2
            });
        }

        // Série principal do processo
        datasets.push({
            label: rotuloY,
            data: serie,
            borderColor: cor,
            backgroundColor: cor,
            borderWidth: 3,
            pointRadius: 0,
            pointHoverRadius: 4,
            tension: 0,
            spanGaps: false,
            order: 3
        });

        // Ponto destacado da Gold: só entra se o instante existir na série aberta.
        const instantePico = pico ? Date.parse(pico.timestamp) : NaN;
        const valorPico = pico ? Number(pico.valor) : NaN;
        if (Number.isFinite(instantePico) && Number.isFinite(valorPico) &&
            serie.some(p => p.x === instantePico)) {
            datasets.push({
                label: `Pico ${rotuloY} · ${identidadeProcesso(pico)}`,
                data: [{ x: instantePico, y: valorPico }],
                borderColor: cor,
                backgroundColor: cor,
                pointRadius: 6,
                pointHoverRadius: 7,
                pointBorderColor: "#ffffff",
                pointBorderWidth: 2,
                showLine: false,
                order: -1
            });
        }

        const grafico = new Chart(canvas, {
            type: "line",
            data: { datasets: [dataset] },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                locale: "pt-BR",
                interaction: { mode: "index", intersect: false },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        titleFont: { size: 13, family: "Poppins" },
                        bodyFont: { size: 12, family: "Poppins" },
                        padding: 10,
                        filter: item => item.parsed && item.parsed.y != null,
                        callbacks: {
                            title: itens => {
                                if (!itens || itens.length === 0) return "";
                                const ponto = serie[itens[0].dataIndex];
                                return ponto && ponto.t ? formatoBrasileiro(ponto.t) : "";
                            },
                            label: contexto => {
                                const ponto = serie[contexto.dataIndex];
                                if (!ponto || ponto.y == null) return [];
                                const linhas = [`Utilização: ${formatarPercentual(ponto.y)}`];
                                if (ponto.rssBytes != null) {
                                    linhas.push(`Memória utilizada: ${formatarBytes(ponto.rssBytes)}`);
                                }
                                return linhas;
                            },
                            afterBody: itens => {
                                if (!itens || itens.length === 0 || eventosValidos.length === 0) return [];
                                const instante = Number(itens[0].parsed.x);
                                const ponto = serie[itens[0].dataIndex];
                                const tolerancia = Math.max(1, Number(passoMinutos) || 1) * 60000;
                                const evento = eventosValidos.find(item => {
                                    if (ponto && ponto.inicio != null && ponto.fim != null) {
                                        return item.tempo >= ponto.inicio && item.tempo < ponto.fim;
                                    }
                                    return Math.abs(item.tempo - instante) <= tolerancia;
                                });
                                return evento ? ["", `Evento: ${evento.rotulo}`] : [];
                            }
                        }
                    }
                },
                scales: {
                    x: {
                        type: "linear",
                        ...(inicio != null
                            ? {
                                min: mesmoInstante ? inicio - margemEixo : inicio,
                                max: mesmoInstante ? fim + margemEixo : fim
                            }
                            : {}),
                        grid: { display: false },
                        border: { display: false },
                        ticks: {
                            maxTicksLimit: 6,
                            maxRotation: 0,
                            callback: valor => maisDeUmDia ? dataHoraGrafico(valor) : horarioGrafico(valor),
                            color: COR_TEXTO_GRAFICO,
                            font: FONTE_GRAFICO
                        }
                    },
                    y: {
                        min: 0,
                        suggestedMax: 100,
                        border: { display: false },
                        grid: { color: "#d6dbe3" },
                        ticks: {
                            maxTicksLimit: 5,
                            callback: valor => `${numeroGrafico(valor)}%`,
                            color: COR_TEXTO_GRAFICO,
                            font: FONTE_GRAFICO
                        }
                    }
                }
            },
            plugins: [pluginMarcadores]
        };

        graficoMemoria = new Chart(canvas, configuracao);
        // Série e eventos usados pelos callbacks, disponíveis para inspeção.
        graficoMemoria.configuracaoMemoria = { serie, eventos: eventosValidos, rotulo, passoMinutos, fator };
        return graficoMemoria;
    }

    function inicializarGraficos() {
        if (typeof Chart === "undefined") {
            mostrarErro("Não foi possível carregar os gráficos. Recarregue a página.");
            return;
        }
        destruirGraficos();
        atualizarGrafico("grafico-cpu-area", [], "CPU", COR_GRAFICO.cpu);
        atualizarGrafico("grafico-memoria-area", [], "RAM", COR_GRAFICO.memoria);
    }

    // ------------------------------------------------------------------
    // KPIs (calculados no service, a partir das capturas reais)
    // ------------------------------------------------------------------
    function renderizarKpis(kpis, semCapturas) {
        if (!kpis) {
            definirEstadoKpis("sem-dado");
            definirTexto(kpiLoop, "--");
            definirTexto(kpiMemoria, "--");
            definirTexto(kpiCpu, "--");
            definirSubtitulo(kpiLoopSub, "sem capturas no período");
            definirSubtitulo(kpiMemoriaSub, "sem capturas no período");
            definirSubtitulo(kpiCpuSub, "sem capturas no período");
            return;
        }

        const reiniciando = kpis.reiniciandoLoop || { total: 0, processos: [] };
        const primeiroLoop = Array.isArray(reiniciando.processos) && reiniciando.processos.length > 0
            ? reiniciando.processos[0]
            : null;

        definirTexto(kpiLoop, String(reiniciando.total != null ? reiniciando.total : 0));
        definirSubtitulo(kpiLoopSub, primeiroLoop
            ? `${identidadeProcesso(primeiroLoop)} · ${primeiroLoop.reinicios} reinícios`
            : "nenhum reinício recorrente no período");
        definirEstadoCard(cardsKpi.loop, semCapturas ? "sem-dado" : null);

        const picoMemoria = kpis.picoMemoria;
        definirTexto(kpiMemoria, picoMemoria ? formatarPercentual(picoMemoria.valor) : "--");
        const detalheMemoria = picoMemoria
            ? `${identidadeProcesso(picoMemoria)} · ${formatoBrasileiro(picoMemoria.timestamp)}`
            : "sem leitura válida de memória";
        definirSubtitulo(kpiMemoriaSub,
            picoMemoria && picoMemoria.rssBytes != null
                ? `${detalheMemoria} · ${formatarBytes(picoMemoria.rssBytes)}`
                : detalheMemoria);
        definirEstadoCard(cardsKpi.memoria, !picoMemoria || semCapturas ? "sem-dado" : null);

        const picoCpu = kpis.picoCpu;
        definirTexto(kpiCpu, picoCpu ? formatarPercentual(picoCpu.valor) : "--");
        definirSubtitulo(kpiCpuSub, picoCpu
            ? `${identidadeProcesso(picoCpu)} · ${formatoBrasileiro(picoCpu.timestamp)}`
            : "sem leitura válida de CPU");
        definirEstadoCard(cardsKpi.cpu, !picoCpu || semCapturas ? "sem-dado" : null);
    }

    // ------------------------------------------------------------------
    // Recorrência (linhas do service)
    // ------------------------------------------------------------------
    function novaCelula(texto) {
        const td = document.createElement("td");
        td.textContent = texto != null ? texto : "--";
        return td;
    }

    function renderizarTabelaTop5Recursos(lista) {
        limparTabela();

        if (!lista || lista.length === 0) {
            const tr = document.createElement("tr");
            const td = novaCelula("Nenhum processo encontrado.");
            td.colSpan = 4;
            td.style.textAlign = "center";
            tr.appendChild(td);
            tbodyTop5Recursos.appendChild(tr);
            return;
        }

        for (const item of lista) {
            const tr = document.createElement("tr");
            tr.appendChild(novaCelula(`${item.nome || "desconhecido"} (PID ${item.pid != null ? item.pid : "--"})`));
            tr.appendChild(novaCelula(item.cpuMax != null ? item.cpuMax.toFixed(1) : "--"));
            tr.appendChild(novaCelula(item.memoriaMax != null ? item.memoriaMax.toFixed(1) : "--"));
            tr.appendChild(novaCelula(formatoBrasileiro(item.ultimoPico)));
            tbodyTop5Recursos.appendChild(tr);
        }
    }

    // ------------------------------------------------------------------
    // Renderização principal
    // ------------------------------------------------------------------
    function renderizar(dados) {
        esconderErro();

        processosDoDia = Array.isArray(dados.processos) ? dados.processos : [];
        const kpis = dados.kpis;
        kpisDoDia = kpis || null;
        if (dados.limiares && kpisDoDia) kpisDoDia.limiares = dados.limiares;
        renderizarKpis(kpis, processosDoDia.length === 0);

        const top5Recursos = Array.isArray(dados.top5Recursos)
            ? [...dados.top5Recursos]
            : [];
        renderizarTabelaTop5Recursos(top5Recursos);

        // Plota automaticamente o processo com maior CPU máxima.
        if (top5Recursos.length > 0) {
            carregarHistoricoProcesso(top5Recursos[0].nome, top5Recursos[0].pid);
        } else {
            limparGraficos();
        }

        // Meta chips do histórico usam o mesmo pico de memória do KPI.
        const picoMemoria = kpis && kpis.picoMemoria;
        definirTexto(metaProcesso, picoMemoria ? identidadeProcesso(picoMemoria) : "--");
        definirTexto(metaUsuario, picoMemoria && picoMemoria.usuario ? picoMemoria.usuario : "--");
        definirTexto(metaStatus, picoMemoria
            ? (picoMemoria.valor >= 90 ? "crítico" : "estável")
            : "--");

        // Comparativo de momentos: usa o cálculo do service, com fallback local.
        const comparacao = dados.comparacao;
        if (comparacao && comparacao.momentoA && comparacao.momentoB) {
            momentoASelecionado = comparacao.momentoA;
            momentoBSelecionado = comparacao.momentoB;
        } else {
            const temposUnicos = [...new Set(processosDoDia.map(p => p.timestamp))].sort();
            momentoASelecionado = temposUnicos.length >= 2 ? temposUnicos[temposUnicos.length - 2] : null;
            momentoBSelecionado = temposUnicos.length >= 2 ? temposUnicos[temposUnicos.length - 1] : null;
        }
        definirTexto(momentoA, momentoASelecionado ? formatoBrasileiro(momentoASelecionado) : "--");
        definirTexto(momentoB, momentoBSelecionado ? formatoBrasileiro(momentoBSelecionado) : "--");
    }

    // ------------------------------------------------------------------
    // Carregamento de dados
    // ------------------------------------------------------------------
    async function carregarServidores() {
        if (!idEmpresa || !idUsuario) {
            marcarErroKpis();
            mostrarErro("Sessão inválida. Faça login novamente para ver os dados.");
            return;
        }

        try {
            const resposta = await fetch(urlComAcesso("/processos/servidores"));
            if (!resposta.ok) throw new Error("Falha ao listar servidores");

            const dados = await resposta.json();
            if (dados.hoje) dataHojeDoServidor = dados.hoje;
            const servidores = Array.isArray(dados.servidores) ? dados.servidores : [];

            filtroServidor.innerHTML = '<option value="" selected disabled hidden>--</option>';

            for (const servidor of servidores) {
                const mac = typeof servidor === "string" ? servidor : servidor.mac;
                if (!mac) continue;

                const option = document.createElement("option");
                option.value = mac;
                option.textContent = typeof servidor === "string" ? mac : (servidor.nome || mac);
                filtroServidor.appendChild(option);
            }

            if (servidores.length > 0) {
                filtroServidor.value = typeof servidores[0] === "string"
                    ? servidores[0]
                    : servidores[0].mac;
                servidorSelecionado = filtroServidor.value;
                dataSelecionada = dataHojeSaoPaulo();
                await carregarDados();
            } else {
                renderizar({ processos: [], top5Recursos: [], kpis: null, comparacao: null });
            }
        } catch (erro) {
            console.error(erro);
            marcarErroKpis();
            mostrarErro("Não foi possível carregar a lista de servidores.");
        }
    }

    /**
     * Uma única requisição para o período inteiro. O backend monta as datas e
     * devolve as amostras já reunidas, com KPIs do dia mais recente com dados.
     */
    async function buscarDashboardDoPeriodo(sinal) {
        const opcoes = sinal ? { signal: sinal } : undefined;
        const resposta = await fetch(urlComAcesso("/processos/dashboard", {
            mac: servidorSelecionado,
            data: dataSelecionada,
            dias: DIAS_HISTORICO
        }), opcoes);

        if (!resposta.ok) {
            const corpo = await resposta.json().catch(() => ({}));
            throw new Error(corpo.erro || `Falha ao consultar capturas (${resposta.status}).`);
        }

        return resposta.json();
    }

    async function carregarDados() {
        if (!servidorSelecionado || !dataSelecionada) return;

        // Troca de servidor: cancela a consulta anterior para que uma resposta
        // atrasada não sobrescreva a seleção atual.
        const geracao = ++geracaoCarregamento;
        if (controleCarregamentoDashboard) controleCarregamentoDashboard.abort();
        const controle = new AbortController();
        controleCarregamentoDashboard = controle;
        let tempoEsgotado = false;
        const timer = setTimeout(() => {
            tempoEsgotado = true;
            controle.abort();
        }, TEMPO_LIMITE_DASHBOARD_MS);

        definirEstadoKpis("carregando");
        try {
            const dados = await buscarDashboardDoPeriodo(controle.signal);
            if (geracao !== geracaoCarregamento) return;

            if (!dados || Number(dados.total || 0) === 0) {
                renderizar({ processos: [], top5Recursos: [], kpis: null, comparacao: null });
                if (dados && dados.consultaInterrompida) {
                    mostrarErro(
                        "Tempo limite ao carregar os dados de processos. Tente novamente."
                    );
                } else {
                    const dias = dados && Number(dados.dias) > 0 ? Number(dados.dias) : DIAS_HISTORICO;
                    mostrarErro(
                        `Nenhuma captura encontrada para este servidor nos últimos ${dias} dias.`
                    );
                }
                return;
            }

            renderizar(dados);

            // O service sinaliza leitura parcial em vez de descartar o problema
            // no console: o usuário precisa saber que faltou lote/dia.
            const consultaInterrompida = Boolean(dados.consultaInterrompida);
            const lotesComErro = Number(dados.lotesComErro || 0);
            const diasSemDados = Number(dados.diasSemDados || 0);
            if (consultaInterrompida || lotesComErro > 0 || diasSemDados > 0) {
                const avisos = [];
                if (consultaInterrompida) {
                    avisos.push("consulta interrompida pelo tempo limite");
                }
                if (lotesComErro > 0) {
                    avisos.push(`${lotesComErro} lote(s) não puderam ser lidos`);
                }
                if (diasSemDados > 0) {
                    avisos.push(`${diasSemDados} dia(s) sem captura`);
                }
                mostrarErro(`Dados parciais: ${avisos.join(" · ")}.`);
            }
        } catch (erro) {
            if (geracao !== geracaoCarregamento) return;
            const abortado = tempoEsgotado || (erro && erro.name === "AbortError");
            console.error(erro);
            marcarErroKpis();
            renderizarTabelaTop5Recursos([]);
            limparGraficos();
            mostrarErro(abortado
                ? "Tempo limite ao carregar os dados de processos. Tente novamente."
                : `Não foi possível carregar os dados de processos. ${erro.message || ""}`.trim());
        } finally {
            clearTimeout(timer);
            if (controleCarregamentoDashboard === controle) {
                controleCarregamentoDashboard = null;
            }
        }
    }

    function carregarHistoricoProcesso(nomeProcesso, pid) {
        const filtrados = processosDoDia.filter(
            p => (p.nome || "") === nomeProcesso && String(p.pid) === String(pid)
        );

        if (filtrados.length === 0) {
            limparGraficos();
            return;
        }

        processoEmFoco = { nome: nomeProcesso, pid, createTime };
        const chaveSelecionada = chaveProcesso(processoEmFoco);
        tbodyTop5Recursos.querySelectorAll("tr").forEach(linha => {
            linha.classList.toggle("linha-ativa", linha.dataset.chave === chaveSelecionada);
        });

        // Indicadores do mesmo processo das séries: usuario e pico de memoria
        // das proprias amostras, nao do pico global do KPI.
        const usuario = filtrados
            .map(p => p.usuario)
            .find(u => u != null && String(u).trim() !== "") || "--";
        const picoMemoria = filtrados.reduce((maior, p) => {
            if (p.memoriaValida === false || p.memoria == null) return maior;
            return maior == null || p.memoria > maior ? p.memoria : maior;
        }, null);
        definirTexto(metaProcesso, identidadeProcesso({ nome: nomeProcesso, pid }));
        definirTexto(metaUsuario, usuario);
        definirTexto(metaStatus, picoMemoria != null && picoMemoria >= 90 ? "crítico" : "estável");

        // Uma única passagem prepara a distribuição de CPU e a série de RAM.
        const historico = ProcessosAgregacao.prepararHistorico(filtrados, periodoAtual);

        // Agrega antes de recortar para não perder o intervalo de referência.
        const limite = limiteDoPeriodo();

        const distribuicaoCpu = (historico.cpu.distribuicao || []).filter(
            bucket => limite == null || bucket.inicio >= limite
        );
        const pontosMemoria = (historico.memoria.pontos || []).filter(
            ponto => limite == null || (ponto.inicio != null && ponto.inicio >= limite)
        );

        // Reduz a densidade visual sem alterar a janela, a unidade ou os valores.
        const visual = ProcessosAgregacao.agruparParaExibicao(
            distribuicaoCpu, pontosMemoria, historico.passoMinutos
        );
        const rotulo = rotuloDoPasso(visual.passoMinutos);
        const agrupado = visual.fator > 1;
        const bucketsComDados = visual.distribuicao.filter(bucket => bucket.observadoMs > 0);
        const tempoObservado = bucketsComDados.reduce((soma, bucket) => soma + bucket.observadoMs, 0);
        const tempoElevado = bucketsComDados.reduce(
            (soma, bucket) => soma + Number(bucket.temposMs.acima75 || 0), 0
        );
        const ultimaMemoria = [...visual.pontos].reverse().find(ponto => ponto.v != null);

        // Eventos reais do serviço: reinícios detectados para o processo em foco.
        const processosEmLoop =
            (kpisDoDia && kpisDoDia.reiniciandoLoop && kpisDoDia.reiniciandoLoop.processos) || [];
        const eventosMemoria = processosEmLoop
            .filter(evento =>
                (evento.nome || "") === nomeProcesso && String(evento.pid) === String(pid))
            .map(evento => ({
                // O serviço devolve ISO; aceitar número mantém compatibilidade
                // com chamadas internas que já passam epoch.
                tempo: typeof evento.ultimoReinicio === "number"
                    ? evento.ultimoReinicio
                    : Date.parse(evento.ultimoReinicio),
                rotulo: evento.metodo === "create_time"
                    ? "Reinício do processo (CREATE_TIME)"
                    : "Reinício do processo (troca de PID)"
            }))
            .filter(evento =>
                Number.isFinite(evento.tempo) &&
                (limite == null || evento.tempo >= limite));

        definirTexto(cpuValor, bucketsComDados.length
            ? `Tempo observado: ${formatarDuracao(tempoObservado)}`
            : "sem dados no período");
        definirTexto(cpuCaption, bucketsComDados.length
            ? `Intervalos de ${rotulo} · ${bucketsComDados.length} com dados${agrupado ? " · agrupado para leitura" : ""}`
            : "--");
        definirTexto(cpuTempoElevado, bucketsComDados.length
            ? `Acima de 75%: ${formatarDuracao(tempoElevado)}`
            : "--");

        definirTexto(memoriaValor, ultimaMemoria ? formatarPercentual(ultimaMemoria.v) : "--");
        definirTexto(memoriaCaption, ultimaMemoria
            ? `Última leitura (${agrupado ? `bloco de ${rotulo}` : rotulo}): ${formatoBrasileiro(ultimaMemoria.t)}`
            : "sem dados no período");

        atualizarGraficoCpu(visual.distribuicao, rotulo, visual.fator);
        atualizarGraficoMemoria(
            visual.pontos, eventosMemoria, rotulo, visual.passoMinutos, visual.fator
        );
    }

    // ------------------------------------------------------------------
    // Eventos
    // ------------------------------------------------------------------
    filtroServidor.addEventListener("change", async function () {
        servidorSelecionado = this.value;
        if (!servidorSelecionado) return;
        dataSelecionada = dataHojeSaoPaulo();
        await carregarDados();
    });

    filtroPeriodo.addEventListener("change", function () {
        periodoAtual = Number(this.value);
        if (!processoEmFoco) {
            limparGraficos();
            return;
        }
        carregarHistoricoProcesso(processoEmFoco.nome, processoEmFoco.pid);
    });

    tbodyTop5Recursos.addEventListener("click", function (evento) {
        const linha = evento.target.closest("tr");
        if (!linha) return;

        const celulaNome = linha.querySelector("td");
        if (!celulaNome) return;

        const textoNome = celulaNome.textContent.trim();
        const pidMatch = textoNome.match(/PID\s+(\S+)/);
        const nomeProcesso = textoNome.replace(/\s*\(PID.*/, "").trim();
        const pid = pidMatch ? pidMatch[1] : null;

        if (pid) {
            carregarHistoricoProcesso(nomeProcesso, pid);
        }
    });

    // ------------------------------------------------------------------
    // Inicialização
    // ------------------------------------------------------------------
    inicializarGraficos();
    carregarServidores();
})();