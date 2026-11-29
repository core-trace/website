(() => {
    // ------------------------------------------------------------------
    // Elementos do DOM
    // ------------------------------------------------------------------
    const filtroServidor = document.getElementById("filtro-servidor");
    const filtroPeriodo = document.getElementById("periodo-graficos-processos");
    const painelPeriodoPersonalizado = document.getElementById("periodo-personalizado");
    const dataInicioPersonalizado = document.getElementById("data-inicio-personalizado");
    const horaInicioPersonalizado = document.getElementById("hora-inicio-personalizado");
    const dataFimPersonalizado = document.getElementById("data-fim-personalizado");
    const horaFimPersonalizado = document.getElementById("hora-fim-personalizado");
    const erroPeriodoPersonalizado = document.getElementById("periodo-personalizado-erro");
    const aplicarPeriodoPersonalizado = document.getElementById("aplicar-periodo-personalizado");
    const cancelarPeriodoPersonalizado = document.getElementById("cancelar-periodo-personalizado");
    const tbodyTop5Recursos = document.getElementById("tbody-top5-recursos");

    // KPIs
    const kpiLoop = document.getElementById("kpi-loop");
    const kpiLoopSub = document.getElementById("kpi-loop-sub");
    const kpiLoopRotulo = document.getElementById("kpi-loop-rotulo");
    const kpiMemoria = document.getElementById("kpi-pico-memoria");
    const kpiMemoriaSub = document.getElementById("kpi-pico-memoria-sub");
    const kpiMemoriaRotulo = document.getElementById("kpi-pico-memoria-rotulo");
    const kpiCpu = document.getElementById("kpi-pico-cpu");
    const kpiCpuSub = document.getElementById("kpi-pico-cpu-sub");
    const kpiCpuRotulo = document.getElementById("kpi-pico-cpu-rotulo");

    const cardsKpi = {
        loop: document.getElementById("kpi-card-loop"),
        memoria: document.getElementById("kpi-card-pico-memoria"),
        cpu: document.getElementById("kpi-card-pico-cpu")
    };

    // Identificação do processo exibido no histórico
    const metaProcesso = document.getElementById("meta-processo");

    // Banner de alerta
    const alertaBanner = document.getElementById("alerta-banner");
    const alertaTexto = document.getElementById("alerta-texto");

    // Valores dos gráficos
    const cpuValor = document.getElementById("grafico-cpu-valor");
    const cpuCaption = document.getElementById("grafico-cpu-caption");
    const referenciasCpu = document.getElementById("grafico-cpu-referencias");
    const ancoraSerieCpu = document.getElementById("ancora-serie-cpu");
    const ancoraMediaCpu = document.getElementById("ancora-media-cpu");
    const valorMediaCpu = document.getElementById("valor-media-cpu");
    const ancoraPicoCpu = document.getElementById("ancora-pico-cpu");
    const valorPicoCpu = document.getElementById("valor-pico-cpu");
    const memoriaValor = document.getElementById("grafico-memoria-valor");
    const memoriaCaption = document.getElementById("grafico-memoria-caption");
    const referenciasMemoria = document.getElementById("grafico-memoria-referencias");
    const ancoraSerieMemoria = document.getElementById("ancora-serie-memoria");
    const ancoraMediaMemoria = document.getElementById("ancora-media-memoria");
    const valorMediaMemoria = document.getElementById("valor-media-memoria");
    const ancoraPicoMemoria = document.getElementById("ancora-pico-memoria");
    const valorPicoMemoria = document.getElementById("valor-pico-memoria");
    const ancoraReinicioMemoria = document.getElementById("ancora-reinicio-memoria");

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
    let dataReferenciaDashboard = "";
    let servidorSelecionado = "";
    let dataSelecionada = "";
    let intervaloPersonalizado = null;
    let periodoAnteriorPersonalizado = Number(filtroPeriodo.value);
    // TEMPORÁRIO: force uma data específica para validar com AWS.
    // Comente esta linha para voltar ao comportamento padrão (dia atual).
    // O período inicial acompanha a opção selecionada no HTML.
    let periodoAtual = Number(filtroPeriodo.value);
    let processoEmFoco = null;
    let variacaoNoBannerAtiva = false;
    let variacoesDoProcessoAtual = { cpu: null, memoria: null };
    let chaveProcessoDasVariacoes = null;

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

    function formatoDataHoraDoFiltro(instante) {
        if (!Number.isFinite(instante)) return "--";
        return new Intl.DateTimeFormat("pt-BR", {
            timeZone: "America/Sao_Paulo",
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit"
        }).format(new Date(instante));
    }

    function renderizarComparativoPeriodo(inicio, fim) {
        definirTexto(momentoA, formatoDataHoraDoFiltro(inicio));
        definirTexto(momentoB, formatoDataHoraDoFiltro(fim));
    }
    function mesmoDiaSaoPaulo(instanteA, instanteB) {
        return dataSaoPaulo(instanteA) === dataSaoPaulo(instanteB);
    }

    function dataSaoPaulo(instante) {
        return new Date(instante).toLocaleDateString("en-CA", {
            timeZone: "America/Sao_Paulo",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        });
    }

    let dataHojeDoServidor = null;

    function dataHojeSaoPaulo() {
        return dataHojeDoServidor || new Date().toLocaleDateString("en-CA", {
            timeZone: "America/Sao_Paulo"
        });
    }

    function adicionarDiasNaData(data, quantidade) {
        const instante = new Date(`${data}T12:00:00Z`);
        instante.setUTCDate(instante.getUTCDate() + quantidade);
        return instante.toISOString().slice(0, 10);
    }

    function diaEmMilissegundos(data) {
        const partes = String(data || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!partes) return NaN;
        const instante = Date.UTC(
            Number(partes[1]),
            Number(partes[2]) - 1,
            Number(partes[3])
        );
        return new Date(instante).toISOString().slice(0, 10) === data
            ? instante
            : NaN;
    }

    // Converte a hora escolhida no calendário de São Paulo em um instante UTC.
    function instanteSaoPaulo(data, hora) {
        const diaMs = diaEmMilissegundos(data);
        const partesHora = String(hora || "").match(/^(\d{2}):(\d{2})$/);
        if (!Number.isFinite(diaMs) || !partesHora) return NaN;

        const paredeComoUtc = diaMs +
            Number(partesHora[1]) * 60 * 60000 +
            Number(partesHora[2]) * 60000;
        let instante = paredeComoUtc;
        const formato = new Intl.DateTimeFormat("en-US", {
            timeZone: "America/Sao_Paulo",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23"
        });

        for (let tentativa = 0; tentativa < 2; tentativa++) {
            const valores = {};
            formato.formatToParts(new Date(instante)).forEach(parte => {
                if (parte.type !== "literal") valores[parte.type] = Number(parte.value);
            });
            const representadoComoUtc = Date.UTC(
                valores.year,
                valores.month - 1,
                valores.day,
                valores.hour,
                valores.minute,
                valores.second
            );
            instante = paredeComoUtc - (representadoComoUtc - instante);
        }

        const verificado = {};
        formato.formatToParts(new Date(instante)).forEach(parte => {
            if (parte.type !== "literal") verificado[parte.type] = parte.value;
        });
        const horaVerificada = `${verificado.hour}:${verificado.minute}`;
        const dataVerificada = `${verificado.year}-${verificado.month}-${verificado.day}`;
        return horaVerificada === hora && dataVerificada === data
            ? instante
            : NaN;
    }

    function definirErroPeriodoPersonalizado(mensagem) {
        erroPeriodoPersonalizado.textContent = mensagem;
        erroPeriodoPersonalizado.hidden = !mensagem;
    }

    function abrirPainelPeriodoPersonalizado() {
        definirErroPeriodoPersonalizado("");
        if (intervaloPersonalizado) {
            dataInicioPersonalizado.value = intervaloPersonalizado.dataInicio;
            horaInicioPersonalizado.value = intervaloPersonalizado.horaInicio;
            dataFimPersonalizado.value = intervaloPersonalizado.dataFim;
            horaFimPersonalizado.value = intervaloPersonalizado.horaFim;
        } else {
            const dataFim = dataHojeSaoPaulo();
            dataInicioPersonalizado.value = adicionarDiasNaData(dataFim, -6);
            horaInicioPersonalizado.value = "00:00";
            dataFimPersonalizado.value = dataFim;
            horaFimPersonalizado.value = "23:59";
        }
        painelPeriodoPersonalizado.hidden = false;
    }

    /**
     * Recorta gráficos predefinidos a partir da última captura.
     * No período personalizado, a API já entrega as capturas dentro dos limites.
     */
    function limiteDoPeriodo() {
        if (intervaloPersonalizado) return null;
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

    function formatarDuracao(milissegundos) {
        const duracao = Number(milissegundos);
        if (!Number.isFinite(duracao) || duracao < 0) return "--";

        let segundos = Math.floor(duracao / 1000);
        const dias = Math.floor(segundos / 86400);
        segundos %= 86400;
        const horas = Math.floor(segundos / 3600);
        segundos %= 3600;
        const minutos = Math.floor(segundos / 60);
        segundos %= 60;

        const partes = [];
        if (dias > 0) partes.push(`${dias} d`);
        if (horas > 0) partes.push(`${horas} h`);
        if (minutos > 0) partes.push(`${minutos} min`);
        if (segundos > 0 || partes.length === 0) partes.push(`${segundos} s`);
        return partes.join(" ");
    }

    function identidadeProcesso(item) {
        if (!item || !item.nome) return "processo não identificado";
        return `${item.nome} (PID ${item.pid || "--"})`;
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
        alertaBanner.classList.remove("alerta-banner--carregando");
        alertaTexto.textContent = mensagem;
        alertaBanner.hidden = false;
    }

    function atualizarBannerVariacao() {
        if (!variacaoNoBannerAtiva) return;

        const chaveSelecionada = processoEmFoco ? chaveProcesso(processoEmFoco) : null;
        if (!chaveSelecionada || chaveSelecionada !== chaveProcessoDasVariacoes) {
            if (alertaTexto.textContent.startsWith("Variação de ")) esconderErro();
            return;
        }

        const variacoes = [
            `CPU: ${formatarRotuloVariacao(variacoesDoProcessoAtual.cpu, true)}`,
            `RAM: ${formatarRotuloVariacao(variacoesDoProcessoAtual.memoria, true)}`
        ];

        const processo = processoEmFoco ? `${identidadeProcesso(processoEmFoco)} — ` : "";
        mostrarErro(`Variação de ${processo}${variacoes.join("         ·         ")}.`);
    }

    function mostrarStatusHistorico(mensagem) {
        alertaBanner.classList.add("alerta-banner--carregando");
        alertaTexto.textContent = mensagem;
        alertaBanner.hidden = false;
    }

    function esconderErro() {
        alertaBanner.hidden = true;
        alertaBanner.classList.remove("alerta-banner--carregando");
    }

    function limparTabela() {
        tbodyTop5Recursos.innerHTML = "";
    }

    function limparGraficos() {
        processoEmFoco = null;
        variacoesDoProcessoAtual = { cpu: null, memoria: null };
        chaveProcessoDasVariacoes = null;
        limparReferenciasCpu();
        limparReferenciasMemoria();
        atualizarBannerVariacao();
        definirTexto(cpuValor, "--");
        definirTexto(cpuCaption, "--");
        definirTexto(memoriaValor, "--");
        definirTexto(memoriaCaption, "--");
        renderizarComparativoPeriodo(NaN, NaN);
        atualizarGraficoCpu([], "CPU", 1);
        atualizarGraficoMemoria([], [], "RAM", 1);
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

    const PASSO_EIXO_POR_PERIODO = {
        60: 15,
        360: 60,
        1440: 240,
        10080: 1440
    };
    const PASSOS_EIXO_DISPONIVEIS = [
        1, 2, 5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720,
        1440, 2880, 4320, 7200, 10080
    ];

    // Mantém rótulos em intervalos regulares e adapta o passo se houver pouca captura.
    function passoEixoX(inicio, fim, passoMinutosBase) {
        if (!Number.isFinite(inicio) || !Number.isFinite(fim)) return null;

        const duracaoMinutos = Math.max(0, (fim - inicio) / 60000);
        const periodo = Number(periodoAtual);
        const passoDoFiltro = PASSO_EIXO_POR_PERIODO[periodo];
        const periodoQuaseCompleto = periodo > 0 &&
            duracaoMinutos >= periodo * 0.75;

        if (periodoQuaseCompleto && passoDoFiltro) return passoDoFiltro * 60000;

        const alvoMinutos = duracaoMinutos > 0
            ? duracaoMinutos / 5
            : Math.max(1, Number(passoMinutosBase) || 1);
        const passoMinutos = PASSOS_EIXO_DISPONIVEIS.find(
            passo => passo >= alvoMinutos
        ) || PASSOS_EIXO_DISPONIVEIS[PASSOS_EIXO_DISPONIVEIS.length - 1];
        return passoMinutos * 60000;
    }

    function atualizarTooltipGrafico({ chart, tooltip }) {
        const container = chart.canvas.parentNode;
        let elemento = container.querySelector(".processos-tooltip-grafico");
        if (!elemento) {
            elemento = document.createElement("div");
            elemento.className = "processos-tooltip-grafico";
            container.appendChild(elemento);
        }

        if (!tooltip || tooltip.opacity === 0) {
            elemento.style.opacity = "0";
            elemento.style.visibility = "hidden";
            return;
        }

        elemento.replaceChildren();
        if (tooltip.title && tooltip.title.length > 0) {
            const titulo = document.createElement("div");
            titulo.className = "processos-tooltip-grafico__titulo";
            titulo.textContent = tooltip.title.join("\n");
            elemento.appendChild(titulo);
        }

        const corpo = document.createElement("div");
        corpo.className = "processos-tooltip-grafico__corpo";
        (tooltip.body || []).forEach((item, indice) => {
            const linha = document.createElement("div");
            linha.className = "processos-tooltip-grafico__item";

            const cor = tooltip.labelColors && tooltip.labelColors[indice];
            if (cor) {
                const marcador = document.createElement("span");
                marcador.className = "processos-tooltip-grafico__marcador";
                const corFundo = Array.isArray(cor.backgroundColor)
                    ? cor.backgroundColor[0]
                    : cor.backgroundColor;
                marcador.style.backgroundColor = corFundo || "transparent";
                linha.appendChild(marcador);
            }

            const texto = document.createElement("div");
            texto.className = "processos-tooltip-grafico__texto";
            for (const conteudo of [
                ...(item.before || []),
                ...(item.lines || []),
                ...(item.after || [])
            ]) {
                const paragrafo = document.createElement("div");
                paragrafo.textContent = conteudo;
                texto.appendChild(paragrafo);
            }
            linha.appendChild(texto);
            corpo.appendChild(linha);
        });
        elemento.appendChild(corpo);

        const margem = 12;
        const larguraMaxima = Math.max(0, container.clientWidth - elemento.offsetWidth);
        let esquerda = tooltip.caretX + margem;
        if (esquerda > larguraMaxima) esquerda = tooltip.caretX - elemento.offsetWidth - margem;
        elemento.style.left = `${Math.max(0, Math.min(esquerda, larguraMaxima))}px`;

        const alturaMaxima = Math.max(0, container.clientHeight - elemento.offsetHeight);
        let topo = tooltip.caretY + margem;
        if (topo > alturaMaxima) topo = tooltip.caretY - elemento.offsetHeight - margem;
        elemento.style.top = `${Math.max(0, Math.min(topo, alturaMaxima))}px`;
        elemento.style.opacity = "1";
        elemento.style.visibility = "visible";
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
     * As linhas horizontais resumem o histórico; os marcadores verticais mantêm
     * o horário real de picos e reinícios. O tooltip associa eventos ao bucket.
     */
    function desenharMarcadoresEventos(grafico, eventos) {
        const { chartArea, ctx, scales } = grafico;
        if (!chartArea || !ctx || !scales.x) return;

        ctx.save();
        ctx.beginPath();
        ctx.rect(
            chartArea.left,
            chartArea.top,
            chartArea.right - chartArea.left,
            chartArea.bottom - chartArea.top
        );
        ctx.clip();
        for (const evento of eventos) {
            if (evento.tipo === "variacao") continue;

            const x = scales.x.getPixelForValue(evento.tempo);
            if (!Number.isFinite(x) || x < chartArea.left || x > chartArea.right) continue;

            const cor = evento.origem === "cpu"
                ? COR_GRAFICO.cpu
                : evento.origem === "memoria"
                    ? COR_GRAFICO.memoria
                    : "#59636e";
            if (evento.tipo === "pico" && scales.y && Number.isFinite(evento.valor)) {
                const y = scales.y.getPixelForValue(evento.valor);
                if (!Number.isFinite(y) || y < chartArea.top || y > chartArea.bottom) continue;
                const raioMarcador = 5;
                ctx.setLineDash([]);
                ctx.strokeStyle = cor;
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.moveTo(x, chartArea.bottom);
                ctx.lineTo(x, Math.min(chartArea.bottom, y + raioMarcador));
                ctx.stroke();
                ctx.fillStyle = cor;
                ctx.beginPath();
                // O marcador fica recortado à área do gráfico, mesmo próximo aos limites.
                ctx.arc(x, y, raioMarcador, 0, Math.PI * 2);
                ctx.fill();
                continue;
            }

            ctx.beginPath();
            ctx.setLineDash(
                evento.tipo === "pico" ? [] :
                    evento.tipo === "reinicio" ? [3, 4] : [5, 3]
            );
            ctx.strokeStyle = cor;
            ctx.lineWidth = 1.5;
            ctx.moveTo(x, chartArea.top);
            ctx.lineTo(x, chartArea.bottom);
            ctx.stroke();

            ctx.setLineDash([]);
            ctx.fillStyle = cor;
            ctx.beginPath();
            ctx.arc(x, chartArea.top + 4, 3.5, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();
    }

    // Padroniza a data, o recurso e o tipo para que gráficos e tooltips usem o mesmo formato.
    function normalizarEventosGrafico(eventos) {
        return (Array.isArray(eventos) ? eventos : [])
            .map(evento => ({
                tempo: typeof evento.tempo === "number" ? evento.tempo : Date.parse(evento.tempo),
                rotulo: evento.rotulo,
                origem: evento.origem || "reinicio",
                tipo: evento.tipo || "reinicio",
                valor: evento.valor == null ? null : Number(evento.valor)
            }))
            .filter(evento => Number.isFinite(evento.tempo) && evento.rotulo)
            .sort((a, b) => a.tempo - b.tempo);
    }

    // Como cada ponto representa um intervalo, associa o evento ao bucket que contém seu horário.
    // Para uma série de um único instante, não há intervalo; nesse caso compara o horário exato.
    function notificacoesNoIntervalo(eventos, ponto) {
        if (!ponto) return [];
        const inicio = ponto.inicio != null ? ponto.inicio : ponto.x;
        const fim = ponto.fim != null ? ponto.fim : ponto.x;
        return eventos
            .filter(evento =>
                evento.tempo >= inicio &&
                (evento.tempo < fim || (inicio === fim && evento.tempo === inicio))
            )
            .map(evento => `Evento: ${evento.rotulo}`);
    }

    /**
     * Plota a série de CPU, sua média no período e eventos com horário real.
     * Eventos permanecem em timestamps brutos para não perder precisão na agregação.
     */
    function atualizarGraficoCpu(
        pontos, rotulo, passoMinutos, resumo = null, eventos = []
    ) {
        if (typeof Chart === "undefined") return;

        const canvas = document.getElementById("grafico-cpu-area");
        if (!canvas) return;

        if (graficoCpu) {
            graficoCpu.destroy();
            graficoCpu = null;
        }

        // Chart.js recebe pontos numéricos; os limites originais do bucket ficam no ponto
        // para formatar o tooltip e localizar eventos dentro do intervalo correto.
        const serie = (Array.isArray(pontos) ? pontos : [])
            .map(ponto => {
                const x = typeof ponto.t === "number" ? ponto.t : Date.parse(ponto.t);
                const y = ponto.v == null || !Number.isFinite(Number(ponto.v))
                    ? null
                    : Number(ponto.v);
                return {
                    x,
                    y,
                    t: ponto.t,
                    quantidade: Number(ponto.quantidade) || 0,
                    inicio: ponto.inicio,
                    fim: ponto.fim
                };
            })
            .filter(ponto => Number.isFinite(ponto.x))
            .sort((a, b) => a.x - b.x);
        const eventosValidos = normalizarEventosGrafico(eventos);
        const inicio = serie.length > 0
            ? Math.min(...serie.map(ponto => ponto.inicio != null ? ponto.inicio : ponto.x))
            : null;
        const fim = serie.length > 0
            ? Math.max(...serie.map(ponto => ponto.fim != null ? ponto.fim : ponto.x))
            : null;
        const mesmoInstante = inicio != null && inicio === fim;
        const maisDeUmDia = inicio != null && fim != null && (fim - inicio) >= 86400000;
        const margemEixo = Math.max(30000, (Number(passoMinutos) || 1) * 30000);
        const passoTicksX = passoEixoX(inicio, fim, passoMinutos);
        const possuiLeituras = serie.some(ponto => ponto.y != null);
        const mediaIntervalo = possuiLeituras && resumo && Number.isFinite(resumo.media)
            ? resumo.media
            : null;
        const maiorValor = Math.max(
            ...serie.map(ponto => ponto.y == null ? 0 : ponto.y),
            mediaIntervalo == null ? 0 : mediaIntervalo,
            resumo && resumo.pico && Number.isFinite(resumo.pico.valor)
                ? resumo.pico.valor
                : 0
        );
        const maximoY = Math.max(100, Math.ceil(maiorValor / 25) * 25);
        const pluginReferenciasCpu = {
            id: "processosCpuReferencias",
            beforeDatasetsDraw(chart) {
                if (!possuiLeituras) return;
                const { chartArea, ctx, scales } = chart;
                if (!chartArea || !ctx || !scales.y) return;

                const referenciasDesenho = [
                    ...(mediaIntervalo == null ? [] : [[mediaIntervalo, "#59636e", [6, 4]]])
                ];
                ctx.save();
                for (const [valor, cor, tracejado] of referenciasDesenho) {
                    const y = scales.y.getPixelForValue(valor);
                    ctx.beginPath();
                    ctx.setLineDash(tracejado);
                    ctx.strokeStyle = cor;
                    ctx.lineWidth = 1.5;
                    ctx.moveTo(chartArea.left, y);
                    ctx.lineTo(chartArea.right, y);
                    ctx.stroke();
                }
                ctx.restore();
            },
            afterDatasetsDraw(chart) {
                desenharMarcadoresEventos(chart, eventosValidos);
            }
        };

        graficoCpu = new Chart(canvas, {
            type: "line",
            data: {
                datasets: [{
                    label: "Uso médio de CPU",
                    data: serie,
                    borderColor: COR_GRAFICO.cpu,
                    backgroundColor: COR_GRAFICO.cpu,
                    borderWidth: 2.5,
                    pointRadius: 0,
                    pointHoverRadius: 4,
                    tension: 0,
                    spanGaps: false
                }]
            },
            plugins: [pluginReferenciasCpu],
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                locale: "pt-BR",
                interaction: { mode: "nearest", intersect: false, axis: "x" },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        enabled: false,
                        external: atualizarTooltipGrafico,
                        titleFont: { size: 13, family: "Poppins" },
                        bodyFont: { size: 12, family: "Poppins" },
                        padding: 10,
                        filter: item => item.parsed && item.parsed.y != null,
                        callbacks: {
                            title: itens => {
                                if (!itens || itens.length === 0) return "";
                                const ponto = serie[itens[0].dataIndex];
                                if (!ponto) return "";
                                const inicioPonto = ponto.inicio != null ? ponto.inicio : ponto.x;
                                const fimPonto = ponto.fim != null ? ponto.fim : ponto.x;
                                const inicioTexto = maisDeUmDia
                                    ? formatoBrasileiro(new Date(inicioPonto).toISOString())
                                    : horarioGrafico(inicioPonto);
                                const fimTexto = maisDeUmDia
                                    ? formatoBrasileiro(new Date(fimPonto).toISOString())
                                    : horarioGrafico(fimPonto);
                                return `${inicioTexto} – ${fimTexto}`;
                            },
                            label: contexto => {
                                const ponto = serie[contexto.dataIndex];
                                if (!ponto || ponto.y == null) return "Sem leitura válida no intervalo";
                                return [
                                    `CPU média: ${formatarPercentual(ponto.y)}`,
                                    `${ponto.quantidade} leituras válidas no intervalo`
                                ];
                            },
                            afterBody: itens => {
                                if (!itens || itens.length === 0) return [];
                                const ponto = serie[itens[0].dataIndex];
                                return notificacoesNoIntervalo(eventosValidos, ponto);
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
                            maxRotation: 0,
                            ...(passoTicksX == null
                                ? { maxTicksLimit: 6, autoSkip: true }
                                : {
                                    stepSize: passoTicksX,
                                    includeBounds: false,
                                    autoSkip: false
                                }),
                            callback: function (valor) {
                                const instante = Number(valor);
                                return maisDeUmDia
                                    ? dataHoraGrafico(instante)
                                    : horarioGrafico(instante);
                            },
                            color: COR_TEXTO_GRAFICO,
                            font: FONTE_GRAFICO
                        }
                    },
                    y: {
                        min: 0,
                        max: maximoY,
                        border: { display: false },
                        grid: { color: "#d6dbe3" },
                        ticks: {
                            stepSize: 25,
                            maxTicksLimit: Math.floor(maximoY / 25) + 1,
                            callback: valor => `${numeroGrafico(valor)}%`,
                            color: COR_TEXTO_GRAFICO,
                            font: FONTE_GRAFICO
                        }
                    }
                }
            }
        });

        graficoCpu.configuracaoCpu = {
            serie,
            rotulo,
            passoMinutos,
            resumo,
            eventos: eventosValidos
        };
        return graficoCpu;
    }

    /**
     * Plota a evolução da RAM, preservando lacunas e marcando picos e reinícios.
     */
    function atualizarGraficoMemoria(
        pontos, eventos, rotulo, passoMinutos, fator = 1, resumo = null
    ) {
        if (typeof Chart === "undefined") return;

        const canvas = document.getElementById("grafico-memoria-area");
        if (!canvas) return;

        if (graficoMemoria) {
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

        const eventosValidos = normalizarEventosGrafico(eventos);
        const mediaIntervalo = resumo && Number.isFinite(resumo.media)
            ? resumo.media
            : null;
        const pluginAncorasMemoria = {
            id: "processosMemoriaAncoras",
            beforeDatasetsDraw(chart) {
                if (mediaIntervalo == null) return;
                const { chartArea, ctx, scales } = chart;
                if (!chartArea || !ctx || !scales.x || !scales.y) return;

                ctx.save();
                const y = scales.y.getPixelForValue(mediaIntervalo);
                ctx.beginPath();
                ctx.setLineDash([6, 4]);
                ctx.strokeStyle = "#59636e";
                ctx.lineWidth = 1.5;
                ctx.moveTo(chartArea.left, y);
                ctx.lineTo(chartArea.right, y);
                ctx.stroke();
                ctx.restore();
            },
            afterDatasetsDraw(chart) {
                desenharMarcadoresEventos(chart, eventosValidos);
            }
        };

        // Em blocos agrupados, o eixo cobre o bloco inteiro; sem agrupamento,
        // usa os timestamps das leituras.
        const inicio = serie.length > 0
            ? Math.min(...serie.map(ponto => ponto.inicio != null ? ponto.inicio : ponto.x))
            : null;
        const fim = serie.length > 0
            ? Math.max(...serie.map(ponto => ponto.fim != null ? ponto.fim : ponto.x))
            : null;
        const mesmoInstante = inicio != null && inicio === fim;
        const maisDeUmDia = inicio != null && fim != null && (fim - inicio) >= 86400000;
        const margemEixo = 1800000;
        const passoTicksX = passoEixoX(inicio, fim, passoMinutos);

        const dataset = {
            label: rotulo,
            data: serie,
            borderColor: COR_GRAFICO.memoria,
            backgroundColor: COR_GRAFICO.memoria,
            borderWidth: 3,
            pointRadius: 0,
            pointHoverRadius: 4,
            tension: 0,
            spanGaps: false
        };

        graficoMemoria = new Chart(canvas, {
            type: "line",
            data: { datasets: [dataset] },
            plugins: [pluginAncorasMemoria],
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                locale: "pt-BR",
                interaction: { mode: "index", intersect: false },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        enabled: false,
                        external: atualizarTooltipGrafico,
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
                                const ponto = serie[itens[0].dataIndex];
                                return notificacoesNoIntervalo(eventosValidos, ponto);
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
                            maxRotation: 0,
                            ...(passoTicksX == null
                                ? { maxTicksLimit: 6, autoSkip: true }
                                : {
                                    stepSize: passoTicksX,
                                    includeBounds: false,
                                    autoSkip: false
                                }),
                            callback: valor => maisDeUmDia ? dataHoraGrafico(valor) : horarioGrafico(valor),
                            color: COR_TEXTO_GRAFICO,
                            font: FONTE_GRAFICO
                        }
                    },
                    y: {
                        min: 0,
                        max: 100,
                        border: { display: false },
                        grid: { color: "#d6dbe3" },
                        ticks: {
                            stepSize: 25,
                            maxTicksLimit: 5,
                            callback: valor => `${numeroGrafico(valor)}%`,
                            color: COR_TEXTO_GRAFICO,
                            font: FONTE_GRAFICO
                        }
                    }
                }
            }
        });

        graficoMemoria.configuracaoMemoria = {
            serie,
            eventos: eventosValidos,
            resumo,
            rotulo,
            passoMinutos,
            fator
        };
        return graficoMemoria;
    }

    function inicializarGraficos() {
        if (typeof Chart === "undefined") {
            mostrarErro("Não foi possível carregar os gráficos. Recarregue a página.");
            return;
        }
        destruirGraficos();
        atualizarGraficoCpu([], "CPU", 1);
        atualizarGraficoMemoria([], [], "RAM", 1);
    }

    // ------------------------------------------------------------------
    // KPIs (calculados no service, a partir das capturas reais)
    // ------------------------------------------------------------------
    function obterPicoDoProcesso(amostras, metrica, campoValido, comRss = false) {
        let pico = null;
        for (const amostra of amostras) {
            const valor = Number(amostra[metrica]);
            if (amostra[campoValido] === false ||
                amostra[metrica] == null ||
                !Number.isFinite(valor) ||
                (pico && valor < pico.valor)) {
                continue;
            }

            pico = {
                valor,
                unidade: "%",
                nome: amostra.nome || "desconhecido",
                pid: amostra.pid || "--",
                usuario: amostra.usuario || null,
                timestamp: amostra.timestamp
            };
            if (comRss && amostra.rssBytes != null) pico.rssBytes = amostra.rssBytes;
        }
        return pico;
    }

    function renderizarKpis(kpis, semCapturas, processoSelecionado = null) {
        definirTexto(kpiLoopRotulo, processoSelecionado
            ? "Reinícios em loop"
            : "Processos reiniciando em loop");
        definirTexto(kpiMemoriaRotulo, processoSelecionado
            ? "Pico de memória do processo"
            : "Pico de memória");
        definirTexto(kpiCpuRotulo, processoSelecionado
            ? "Pico de CPU do processo"
            : "Pico de CPU");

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

    // Resume as capturas válidas do intervalo e compara as duas últimas disponíveis.
    function calcularResumoIntervalo(amostras, metrica, campoValido, limite, origem) {
        const leituras = (Array.isArray(amostras) ? amostras : [])
            .filter(amostra =>
                amostra &&
                amostra[metrica] != null &&
                amostra[campoValido] !== false
            )
            .map(amostra => ({
                tempo: Date.parse(amostra.timestamp),
                valor: Number(amostra[metrica])
            }))
            .filter(leitura =>
                Number.isFinite(leitura.tempo) &&
                (limite == null || leitura.tempo >= limite) &&
                Number.isFinite(leitura.valor)
            )
            .sort((a, b) => a.tempo - b.tempo);

        if (leituras.length === 0) {
            return { media: null, pico: null, variacao: null, eventos: [] };
        }

        const soma = leituras.reduce((total, leitura) => total + leitura.valor, 0);
        const pico = leituras.reduce(
            (maior, leitura) => leitura.valor > maior.valor ? leitura : maior
        );
        const anterior = leituras.length > 1 ? leituras[leituras.length - 2] : null;
        const atual = leituras[leituras.length - 1];
        const variacao = anterior ? {
            anterior: anterior.valor,
            atual: atual.valor,
            tempoAnterior: anterior.tempo,
            tempo: atual.tempo
        } : null;
        const nomeMetrica = origem === "cpu" ? "CPU" : "RAM";
        const formatarTempo = periodoAtual >= 1440 ? dataHoraGrafico : horarioGrafico;
        const eventos = [{
            tempo: pico.tempo,
            valor: pico.valor,
            origem,
            tipo: "pico",
            rotulo: `Pico de ${nomeMetrica}: ${formatarPercentual(pico.valor)} às ${formatarTempo(pico.tempo)}`
        }];

        if (variacao) {
            eventos.push({
                tempo: variacao.tempo,
                origem,
                tipo: "variacao",
                rotulo: `${nomeMetrica} ${formatarRotuloVariacao(variacao)}`
            });
        }

        return {
            media: soma / leituras.length,
            pico,
            variacao,
            eventos
        };
    }

    function formatarDuracaoCapturas(tempoInicial, tempoFinal) {
        const duracaoMs = Math.max(0, tempoFinal - tempoInicial);
        const totalMinutos = Math.round(duracaoMs / 60000);
        if (totalMinutos === 0) {
            const segundos = Math.round(duracaoMs / 1000);
            return segundos > 0 ? `${segundos} s` : "no mesmo instante";
        }

        const horas = Math.floor(totalMinutos / 60);
        const minutos = totalMinutos % 60;
        if (horas > 0 && minutos > 0) return `${horas} h ${minutos} min`;
        if (horas > 0) return `${horas} h`;
        return `${minutos} min`;
    }

    function formatarPontosPercentuais(valor) {
        const sinal = valor > 0 ? "+" : valor < 0 ? "-" : "";
        const numero = Math.abs(valor).toFixed(1).replace(".", ",");
        return `${sinal}${numero} p.p.`;
    }

    function formatarRotuloVariacao(variacao, incluirTempo = false) {
        if (!variacao) return "Sem captura válida anterior para comparar";

        const diferenca = variacao.anterior === 0
            ? null
            : ((variacao.atual - variacao.anterior) / Math.abs(variacao.anterior)) * 100;
        const comparacao =
            `${formatarPercentual(variacao.anterior)} → ${formatarPercentual(variacao.atual)}`;
        const pontosPercentuais = formatarPontosPercentuais(
            variacao.atual - variacao.anterior
        );
        let rotulo;

        if (variacao.anterior === variacao.atual) {
            rotulo = `Sem variação (${comparacao}; ${pontosPercentuais})`;
        } else if (variacao.anterior === 0) {
            rotulo = `Aumentou de ${formatarPercentual(variacao.anterior)} para ${formatarPercentual(variacao.atual)} (${pontosPercentuais}; aumento relativo não calculável)`;
        } else {
            const direcao = diferenca > 0 ? "Aumentou" : "Diminuiu";
            const percentual = Math.abs(diferenca).toLocaleString("pt-BR", {
                minimumFractionDigits: 1,
                maximumFractionDigits: 1
            });
            rotulo = `${direcao} ${percentual}% (${comparacao}; ${pontosPercentuais})`;
        }

        if (!incluirTempo) return `${rotulo} desde a captura válida anterior`;

        const duracao = formatarDuracaoCapturas(
            variacao.tempoAnterior,
            variacao.tempo
        );
        const formatarTempo = periodoAtual >= 1440 ? dataHoraGrafico : horarioGrafico;
        return `${rotulo} em ${duracao} (${formatarTempo(variacao.tempoAnterior)} → ${formatarTempo(variacao.tempo)})`;
    }

    function renderizarResumoCpu(resumo, possuiDadosPeriodo) {
        ancoraSerieCpu.hidden = !possuiDadosPeriodo;
        ancoraMediaCpu.hidden = !possuiDadosPeriodo;
        ancoraPicoCpu.hidden = !resumo || !resumo.pico;
        referenciasCpu.hidden = !possuiDadosPeriodo;

        definirTexto(valorMediaCpu, resumo && resumo.media != null
            ? formatarPercentual(resumo.media)
            : "--");
        definirTexto(valorPicoCpu, resumo && resumo.pico
            ? `${formatarPercentual(resumo.pico.valor)} às ${
                periodoAtual >= 1440
                    ? dataHoraGrafico(resumo.pico.tempo)
                    : horarioGrafico(resumo.pico.tempo)
            }`
            : "--");
    }

    function limparReferenciasCpu() {
        referenciasCpu.hidden = true;
        ancoraSerieCpu.hidden = true;
        ancoraMediaCpu.hidden = true;
        ancoraPicoCpu.hidden = true;
        definirTexto(valorMediaCpu, "--");
        definirTexto(valorPicoCpu, "--");
    }

    function renderizarResumoMemoria(resumo, eventos) {
        const possuiDados = Boolean(resumo && resumo.pico);
        const possuiReinicio = eventos.some(evento => evento.tipo === "reinicio");
        ancoraSerieMemoria.hidden = !possuiDados;
        ancoraMediaMemoria.hidden = !possuiDados;
        ancoraPicoMemoria.hidden = !possuiDados;
        ancoraReinicioMemoria.hidden = !possuiReinicio;
        referenciasMemoria.hidden = !possuiDados && !possuiReinicio;

        definirTexto(valorMediaMemoria, resumo && resumo.media != null
            ? formatarPercentual(resumo.media)
            : "--");
        definirTexto(valorPicoMemoria, resumo && resumo.pico
            ? `${formatarPercentual(resumo.pico.valor)} às ${
                periodoAtual >= 1440
                    ? dataHoraGrafico(resumo.pico.tempo)
                    : horarioGrafico(resumo.pico.tempo)
            }`
            : "--");
    }

    function limparReferenciasMemoria() {
        referenciasMemoria.hidden = true;
        ancoraSerieMemoria.hidden = true;
        ancoraMediaMemoria.hidden = true;
        ancoraPicoMemoria.hidden = true;
        ancoraReinicioMemoria.hidden = true;
        definirTexto(valorMediaMemoria, "--");
        definirTexto(valorPicoMemoria, "--");
    }

    // ------------------------------------------------------------------
    // Recorrência (linhas do service)
    // ------------------------------------------------------------------
    function novaCelula(texto) {
        const td = document.createElement("td");
        td.textContent = texto != null ? texto : "--";
        return td;
    }

    function chaveProcesso(processo) {
        return `${processo.nome || "desconhecido"}|${processo.pid || "--"}`;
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
            tr.dataset.chave = chaveProcesso(item);
            tr.dataset.nomeProcesso = item.nome || "desconhecido";
            tr.dataset.pid = item.pid || "--";
            tr.appendChild(novaCelula(`${item.nome || "desconhecido"} (PID ${item.pid || "--"})`));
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
        dataReferenciaDashboard = dados.data || dataSelecionada;
        const kpis = dados.kpis;
        kpisDoDia = kpis || null;
        if (dados.limiares && kpisDoDia) kpisDoDia.limiares = dados.limiares;
        renderizarKpis(kpis, processosDoDia.length === 0);

        const top5Recursos = Array.isArray(dados.top5Recursos)
            ? [...dados.top5Recursos]
            : [];
        renderizarTabelaTop5Recursos(top5Recursos);

        const picoMemoria = kpis && kpis.picoMemoria;
        definirTexto(metaProcesso, picoMemoria ? identidadeProcesso(picoMemoria) : "--");

        // Plota automaticamente o processo com maior CPU máxima.
        if (top5Recursos.length > 0) {
            carregarHistoricoProcesso(top5Recursos[0].nome, top5Recursos[0].pid);
        } else {
            limparGraficos();
        }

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
     * Uma requisição reúne o período; a API consolida KPIs/ranking no intervalo
     * personalizado e preserva o dia de referência nos filtros predefinidos.
     */
    async function buscarDashboardDoPeriodo(sinal, dias) {
        const opcoes = sinal ? { signal: sinal } : undefined;
        const filtros = {
            mac: servidorSelecionado,
            data: dataSelecionada,
            dias: dias == null
                ? (intervaloPersonalizado ? intervaloPersonalizado.dias : DIAS_HISTORICO)
                : dias
        };
        if (intervaloPersonalizado) {
            filtros.inicio = intervaloPersonalizado.inicio;
            filtros.fim = intervaloPersonalizado.fim;
        }
        const resposta = await fetch(
            urlComAcesso("/processos/dashboard", filtros),
            opcoes
        );

        if (!resposta.ok) {
            const corpo = await resposta.json().catch(() => ({}));
            throw new Error(corpo.erro || `Falha ao consultar capturas (${resposta.status}).`);
        }

        return resposta.json();
    }

    async function carregarDados() {
        if (!servidorSelecionado || !dataSelecionada) return;

        variacaoNoBannerAtiva = false;
        variacoesDoProcessoAtual = { cpu: null, memoria: null };
        chaveProcessoDasVariacoes = null;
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
        let dadosRecentesRenderizados = false;
        try {
            if (DIAS_HISTORICO > 1 && !intervaloPersonalizado) {
                const dadosRecentes = await buscarDashboardDoPeriodo(controle.signal, 1);
                if (geracao !== geracaoCarregamento) return;

                if (dadosRecentes && Number(dadosRecentes.total || 0) > 0) {
                    renderizar(dadosRecentes);
                    dadosRecentesRenderizados = true;
                }
            }

            const dados = await buscarDashboardDoPeriodo(controle.signal);
            if (geracao !== geracaoCarregamento) return;

            if (!dados || Number(dados.total || 0) === 0) {
                renderizar({ processos: [], top5Recursos: [], kpis: null, comparacao: null });
                if (dados && dados.consultaInterrompida) {
                    mostrarErro(
                        "Tempo limite ao carregar os dados de processos. Tente novamente."
                    );
                } else if (dados && (Number(dados.diasComErro || 0) > 0 ||
                    Number(dados.lotesComErro || 0) > 0)) {
                    mostrarErro(
                        "Não foi possível consultar as capturas deste servidor no S3. Verifique a conexão e as permissões."
                    );
                } else {
                    if (intervaloPersonalizado) {
                        mostrarErro("Nenhuma captura encontrada no intervalo personalizado selecionado.");
                    } else {
                        const dias = dados && Number(dados.dias) > 0
                            ? Number(dados.dias)
                            : DIAS_HISTORICO;
                        mostrarErro(
                            `Nenhuma captura encontrada para este servidor nos últimos ${dias} dias.`
                        );
                    }
                }
                return;
            }

            renderizar(dados);

            // Em respostas parciais, a faixa superior destaca a variação do processo.
            const consultaInterrompida = Boolean(dados.consultaInterrompida);
            const diasComErro = Number(dados.diasComErro || 0);
            const lotesComErro = Number(dados.lotesComErro || 0);
            const diasSemDados = Number(dados.diasSemDados || 0);
            if (consultaInterrompida || diasComErro > 0 || lotesComErro > 0 || diasSemDados > 0) {
                variacaoNoBannerAtiva = true;
                atualizarBannerVariacao();
            }
        } catch (erro) {
            if (geracao !== geracaoCarregamento) return;
            const abortado = tempoEsgotado || (erro && erro.name === "AbortError");
            console.error(erro);
            if (dadosRecentesRenderizados) {
                mostrarErro(abortado
                    ? "O histórico completo excedeu o tempo limite. As capturas recentes continuam exibidas."
                    : `Não foi possível carregar o histórico completo. As capturas recentes continuam exibidas. ${erro.message || ""}`.trim());
                return;
            }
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
        const chaveSelecionada = chaveProcesso({ nome: nomeProcesso, pid });
        const filtrados = processosDoDia.filter(
            p => chaveProcesso(p) === chaveSelecionada
        );

        if (filtrados.length === 0) {
            limparGraficos();
            return;
        }

        processoEmFoco = { nome: nomeProcesso, pid };
        chaveProcessoDasVariacoes = chaveSelecionada;
        tbodyTop5Recursos.querySelectorAll("tr").forEach(linha => {
            linha.classList.toggle("linha-ativa", linha.dataset.chave === chaveSelecionada);
        });

        const amostrasDoProcessoNoDia = intervaloPersonalizado
            ? filtrados
            : filtrados.filter(amostra => {
                const instante = Date.parse(amostra.timestamp);
                return Number.isFinite(instante) &&
                    (!dataReferenciaDashboard || dataSaoPaulo(instante) === dataReferenciaDashboard);
            });
        const processosEmLoop =
            (kpisDoDia && kpisDoDia.reiniciandoLoop && kpisDoDia.reiniciandoLoop.processos) || [];
        const reinicioDoProcesso = processosEmLoop.find(
            evento => chaveProcesso(evento) === chaveSelecionada
        );
        const kpisDoProcesso = {
            reiniciandoLoop: reinicioDoProcesso
                ? { total: reinicioDoProcesso.reinicios, processos: [reinicioDoProcesso] }
                : { total: 0, processos: [] },
            picoCpu: obterPicoDoProcesso(amostrasDoProcessoNoDia, "cpu", "valido"),
            picoMemoria: obterPicoDoProcesso(
                amostrasDoProcessoNoDia, "memoria", "memoriaValida", true
            )
        };
        renderizarKpis(kpisDoProcesso, amostrasDoProcessoNoDia.length === 0, processoEmFoco);

        definirTexto(metaProcesso, identidadeProcesso({ nome: nomeProcesso, pid }));

        // Uma única passagem prepara as séries temporais de CPU e memória.
        const historico = ProcessosAgregacao.prepararHistorico(filtrados, periodoAtual);

        // Agrega antes de recortar para não perder o intervalo de referência.
        const limite = limiteDoPeriodo();
        const instantesDisponiveis = processosDoDia
            .map(amostra => Date.parse(amostra.timestamp))
            .filter(Number.isFinite);
        const inicioPeriodo = intervaloPersonalizado
            ? Date.parse(intervaloPersonalizado.inicio)
            : limite;
        const fimPeriodo = intervaloPersonalizado
            ? Date.parse(intervaloPersonalizado.fim)
            : instantesDisponiveis.length > 0
                ? Math.max(...instantesDisponiveis)
                : NaN;
        renderizarComparativoPeriodo(inicioPeriodo, fimPeriodo);

        const pontosCpu = (historico.cpu.pontos || []).filter(
            ponto => limite == null || (ponto.inicio != null && ponto.inicio >= limite)
        );
        const pontosMemoria = (historico.memoria.pontos || []).filter(
            ponto => limite == null || (ponto.inicio != null && ponto.inicio >= limite)
        );
        // As estatísticas devem usar os mesmos buckets que permanecem visíveis no gráfico.
        const limiteResumo = limite != null && pontosCpu.length > 0
            ? pontosCpu[0].inicio
            : limite;

        // Reduz a densidade visual sem alterar a janela, a unidade ou os valores.
        const visual = ProcessosAgregacao.agruparParaExibicao(
            pontosCpu, pontosMemoria, historico.passoMinutos
        );
        const rotulo = rotuloDoPasso(visual.passoMinutos);
        const agrupado = visual.fator > 1;
        const pontosCpuComDados = visual.pontosCpu.filter(ponto => ponto.v != null);
        const ultimaCpu = [...visual.pontosCpu].reverse().find(ponto => ponto.v != null);
        const ultimaMemoria = [...visual.pontosMemoria].reverse().find(ponto => ponto.v != null);

        // Resume as capturas reais dentro do intervalo selecionado.
        const resumoCpu = calcularResumoIntervalo(
            filtrados, "cpu", "valido", limiteResumo, "cpu"
        );
        const resumoMemoria = calcularResumoIntervalo(
            filtrados, "memoria", "memoriaValida", limiteResumo, "memoria"
        );
        variacoesDoProcessoAtual = {
            cpu: resumoCpu.variacao,
            memoria: resumoMemoria.variacao
        };
        chaveProcessoDasVariacoes = chaveSelecionada;

        // Eventos usam o timestamp original, sem perder precisão na agregação visual.
        const eventosReinicio = processosEmLoop
            .filter(evento =>
                chaveProcesso(evento) === chaveSelecionada)
            .map(evento => ({
                tempo: typeof evento.ultimoReinicio === "number"
                    ? evento.ultimoReinicio
                    : Date.parse(evento.ultimoReinicio),
                rotulo: evento.metodo === "create_time"
                    ? "Reinício do processo (CREATE_TIME)"
                    : "Reinício do processo (troca de PID)",
                origem: "reinicio",
                tipo: "reinicio"
            }))
            .filter(evento =>
                Number.isFinite(evento.tempo) &&
                (limiteResumo == null || evento.tempo >= limiteResumo));
        const eventosCpu = resumoCpu.eventos;
        const eventosMemoria = [
            ...resumoMemoria.eventos,
            ...eventosReinicio
        ].sort((a, b) => a.tempo - b.tempo);

        // Exibe os resumos e encaminha os eventos ao gráfico e ao tooltip.
        renderizarResumoCpu(resumoCpu, pontosCpuComDados.length > 0);
        renderizarResumoMemoria(resumoMemoria, eventosMemoria);
        atualizarBannerVariacao();

        definirTexto(cpuValor, ultimaCpu
            ? `Média: ${formatarPercentual(ultimaCpu.v)}`
            : "sem dados no período");
        definirTexto(cpuCaption, ultimaCpu
            ? `Última leitura (${agrupado ? `bloco de ${rotulo}` : rotulo}): ${formatoBrasileiro(ultimaCpu.t)}`
            : "--");

        definirTexto(memoriaValor, ultimaMemoria
            ? `Média: ${formatarPercentual(ultimaMemoria.v)}`
            : "--");
        definirTexto(memoriaCaption, ultimaMemoria
            ? `Última leitura (${agrupado ? `bloco de ${rotulo}` : rotulo}): ${formatoBrasileiro(ultimaMemoria.t)}`
            : "sem dados no período");

        atualizarGraficoCpu(
            visual.pontosCpu,
            rotulo,
            visual.passoMinutos,
            resumoCpu,
            eventosCpu
        );
        atualizarGraficoMemoria(
            visual.pontosMemoria,
            eventosMemoria,
            rotulo,
            visual.passoMinutos,
            visual.fator,
            resumoMemoria
        );
    }

    // ------------------------------------------------------------------
    // Eventos
    // ------------------------------------------------------------------
    filtroServidor.addEventListener("change", async function () {
        servidorSelecionado = this.value;
        if (!servidorSelecionado) return;
        dataSelecionada = intervaloPersonalizado
            ? intervaloPersonalizado.dataFim
            : dataHojeSaoPaulo();
        await carregarDados();
    });

    filtroPeriodo.addEventListener("change", async function () {
        if (this.value === "personalizado") {
            if (!intervaloPersonalizado) {
                periodoAnteriorPersonalizado = periodoAtual;
            }
            abrirPainelPeriodoPersonalizado();
            return;
        }

        const estavaPersonalizado = Boolean(intervaloPersonalizado);
        intervaloPersonalizado = null;
        painelPeriodoPersonalizado.hidden = true;
        definirErroPeriodoPersonalizado("");
        periodoAtual = Number(this.value);
        periodoAnteriorPersonalizado = periodoAtual;

        if (estavaPersonalizado) {
            dataSelecionada = dataHojeSaoPaulo();
            await carregarDados();
            return;
        }

        if (!processoEmFoco) {
            limparGraficos();
            return;
        }
        carregarHistoricoProcesso(processoEmFoco.nome, processoEmFoco.pid);
    });

    aplicarPeriodoPersonalizado.addEventListener("click", async function () {
        const inicioMs = instanteSaoPaulo(
            dataInicioPersonalizado.value,
            horaInicioPersonalizado.value
        );
        const fimSelecionadoMs = instanteSaoPaulo(
            dataFimPersonalizado.value,
            horaFimPersonalizado.value
        );
        const fimMs = Number.isFinite(fimSelecionadoMs)
            ? fimSelecionadoMs + 59999
            : NaN;
        const diaInicioMs = diaEmMilissegundos(dataInicioPersonalizado.value);
        const diaFimMs = diaEmMilissegundos(dataFimPersonalizado.value);

        if (![inicioMs, fimMs, diaInicioMs, diaFimMs].every(Number.isFinite)) {
            definirErroPeriodoPersonalizado("Informe datas e horários válidos.");
            return;
        }
        if (inicioMs > fimMs) {
            definirErroPeriodoPersonalizado("O início deve ser anterior ao fim.");
            return;
        }

        const dias = Math.floor((diaFimMs - diaInicioMs) / 86400000) + 1;
        if (dias < 1 || dias > 31) {
            definirErroPeriodoPersonalizado("O intervalo deve abranger no máximo 31 dias.");
            return;
        }

        intervaloPersonalizado = {
            inicio: new Date(inicioMs).toISOString(),
            fim: new Date(fimMs).toISOString(),
            dataInicio: dataInicioPersonalizado.value,
            horaInicio: horaInicioPersonalizado.value,
            dataFim: dataFimPersonalizado.value,
            horaFim: horaFimPersonalizado.value,
            dias,
            duracaoMinutos: Math.max(1, Math.ceil((fimMs - inicioMs) / 60000))
        };
        dataSelecionada = intervaloPersonalizado.dataFim;
        periodoAtual = intervaloPersonalizado.duracaoMinutos;
        painelPeriodoPersonalizado.hidden = true;
        definirErroPeriodoPersonalizado("");
        await carregarDados();
    });

    cancelarPeriodoPersonalizado.addEventListener("click", function () {
        painelPeriodoPersonalizado.hidden = true;
        definirErroPeriodoPersonalizado("");
        if (!intervaloPersonalizado) {
            filtroPeriodo.value = String(periodoAnteriorPersonalizado);
        }
    });

    tbodyTop5Recursos.addEventListener("click", function (evento) {
        const linha = evento.target.closest("tr");
        if (!linha) return;

        const nomeProcesso = linha.dataset.nomeProcesso;
        const pid = linha.dataset.pid;

        if (nomeProcesso && pid) {
            carregarHistoricoProcesso(nomeProcesso, pid);
        }
    });

    // ------------------------------------------------------------------
    // Inicialização
    // ------------------------------------------------------------------
    inicializarGraficos();
    carregarServidores();
})();
