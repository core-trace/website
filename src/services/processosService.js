const processosModel = require("../models/processosModel");
const servidorModel = require("../models/servidorModel");

// ---------------------------------------------------------------------------
// Configuração, datas e cache
// ---------------------------------------------------------------------------

/**
 * Limiares padrão quando não há perfil de servidor no banco (ou não foram
 * informados idEmpresa/idUsuario). CPU de processo NÃO é limitada a 100%:
 * pode passar de 100% em servidor multinúcleo. RAM fica em 0..100.
 */
const LIMIARES_PADRAO = {
    cpu: { atencao: 60, critico: 90 },
    rssGb: { atencao: 2.0, critico: 2.5 }
};

// Os lotes do Gold podem ter vários MB; sem cache cada recarga da tela
// baixaria novamente o mesmo JSON do S3.
const CACHE_TTL_MS = 5 * 60 * 1000;
const DIAS_PADRAO_DASHBOARD = 7;
const MAX_DIAS_DASHBOARD = 31;
const DURACAO_DIA_MS = 24 * 60 * 60 * 1000;
const cacheAmostras = new Map();
const cacheAmostrasPorDia = new Map();
const cacheKpisGold = new Map();

// Normalizar o MAC mantém uma chave de cache única para formatos equivalentes.
function chaveCache(mac, data) {
    return `${processosModel.normalizarMac(mac)}|${data}`;
}

function chaveCachePeriodo(mac, datas) {
    return `${processosModel.normalizarMac(mac)}|${datas.join(",")}`;
}

/** Aplica o padrão de sete dias e limita consultas a no máximo 31 dias. */
function normalizarDias(dias) {
    if (dias === undefined || dias === null || dias === "") return DIAS_PADRAO_DASHBOARD;
    const numero = Number(dias);
    if (!Number.isSafeInteger(numero) || numero < 1 || numero > MAX_DIAS_DASHBOARD) {
        throw new Error(`Informe de 1 a ${MAX_DIAS_DASHBOARD} dias.`);
    }
    return numero;
}

/**
 * Gera datas UTC sem permitir que datas impossíveis sejam corrigidas pelo
 * JavaScript (por exemplo, 31 de fevereiro virar uma data de março).
 */
function datasDoPeriodo(data, dias) {
    const partes = String(data || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!partes) throw new Error("Data inválida.");

    const referencia = Date.UTC(Number(partes[1]), Number(partes[2]) - 1, Number(partes[3]));
    if (!Number.isFinite(referencia) ||
        new Date(referencia).toISOString().slice(0, 10) !== String(data)) {
        throw new Error("Data inválida.");
    }

    const quantidade = normalizarDias(dias);
    const datas = [];
    for (let i = 0; i < quantidade; i++) {
        datas.push(new Date(referencia - i * DURACAO_DIA_MS).toISOString().slice(0, 10));
    }
    return datas;
}

function normalizarIntervaloPersonalizado(inicio, fim) {
    if (inicio == null && fim == null) return null;
    if (typeof inicio !== "string" || typeof fim !== "string") {
        throw new Error("Informe início e fim do intervalo personalizado.");
    }

    const inicioMs = Date.parse(inicio);
    const fimMs = Date.parse(fim);
    if (!Number.isFinite(inicioMs) || !Number.isFinite(fimMs) || inicioMs > fimMs) {
        throw new Error("Intervalo personalizado inválido.");
    }

    return { inicio: inicioMs, fim: fimMs };
}

// Um dia por vez multiplicava a espera por 7. Este limite devolve o paralelismo
// que o front tinha antes, sem abrir uma requisição HTTP por dia.
const CONCORRENCIA_MAXIMA_DIAS = 7;
// Lotes demais ao mesmo tempo sobrecarregam o S3 e aumentam retries. O limite
// mantém a leitura rápida sem abrir uma conexão por arquivo do período.
const CONCORRENCIA_MAXIMA_LOTES = 12;
// Menor que o timeout do front (120 s): o backend responde com o que já leu.
const TEMPO_LIMITE_DASHBOARD_MS = 100 * 1000;

/**
 * Executa tarefas com limite de trabalhadores e mantém a ordem de entrada
 * no array de resultados, mesmo quando as tarefas terminam fora de ordem.
 */
async function mapaComConcorrencia(itens, limite, tarefa) {
    const resultados = new Array(itens.length);
    let proximo = 0;
    const total = Math.min(
        Math.max(1, Number(limite) || 1),
        Math.max(1, itens.length)
    );

    async function trabalhador() {
        while (true) {
            const indice = proximo++;
            if (indice >= itens.length) return;
            resultados[indice] = await tarefa(itens[indice]);
        }
    }

    await Promise.all(Array.from({ length: total }, trabalhador));
    return resultados;
}

function lerCache(cache, chave) {
    const item = cache.get(chave);
    if (!item) return undefined;
    // Expira sob demanda: entradas antigas são removidas quando consultadas.
    if (Date.now() - item.tempo > CACHE_TTL_MS) {
        cache.delete(chave);
        return undefined;
    }
    return item.valor;
}

function gravarCache(cache, chave, valor) {
    cache.set(chave, { tempo: Date.now(), valor });
}

// ---------------------------------------------------------------------------
// Normalização das leituras Gold
// ---------------------------------------------------------------------------

function extrairValor(leitura) {
    if (!leitura || typeof leitura !== "object") return null;
    if (leitura.valor !== undefined) return leitura.valor;
    if (leitura.ultimo_valor !== undefined) return leitura.ultimo_valor;
    if (leitura.media !== undefined) return leitura.media;
    return null;
}

function statusDaLeitura(leitura) {
    if (!leitura) return "indisponivel";
    return leitura.status || "indisponivel";
}

function toNumber(valor) {
    const n = Number(valor);
    return Number.isFinite(n) ? n : null;
}

/**
 * O Gold guarda em "extras" as colunas que não tem métrica no catálogo
 * (CREATE_TIME, RSS_BYTES etc.). Capturas mais antigas podem trazer o campo
 * direto na raiz do registro, então os dois formatos são aceitos.
 */
function campoAuxiliar(registro, nomes) {
    for (const nome of nomes) {
        if (registro[nome] !== undefined && registro[nome] !== null) {
            return registro[nome];
        }
    }

    if (Array.isArray(registro.extras)) {
        const procurados = nomes.map(nome => String(nome).toUpperCase());
        for (const extra of registro.extras) {
            const origem = String((extra && extra.campo_origem) || "").toUpperCase();
            if (procurados.includes(origem)) {
                return extra.valor;
            }
        }
    }

    return null;
}

/**
 * Normaliza uma amostra de processo vinda do lote JSON do Gold.
 * O Gold grava: cpu.uso (metrica/valor/status) e
 * memoria.uso_percentual (metrica/valor/status).
 */
function normalizarAmostra(registro) {
    if (!registro) return null;

    const cpuLeitura = registro.cpu && registro.cpu.uso;
    const memoriaLeitura =
        registro.memoria &&
        (registro.memoria.uso_percentual || registro.memoria.uso);

    const cpu = toNumber(extrairValor(cpuLeitura));
    const memoriaPercent = toNumber(extrairValor(memoriaLeitura));
    const cpuStatus = statusDaLeitura(cpuLeitura);
    const memoriaStatus = statusDaLeitura(memoriaLeitura);
    const createTimeBruto = campoAuxiliar(registro, ["CREATE_TIME", "create_time"]);
    const rssBruto = campoAuxiliar(registro, ["RSS_BYTES", "rss_bytes"]);

    // Limita RAM a 0..100; CPU de processo não tem teto (multinúcleo).
    let memoriaLimitada = memoriaPercent;
    if (memoriaLimitada != null) {
        memoriaLimitada = Math.max(0, Math.min(100, memoriaLimitada));
    }

    return {
        timestamp: registro.timestamp || null,
        pid: toNumber(registro.pid),
        nome: registro.nome || null,
        usuario: registro.usuario || null,
        cpu: cpu != null ? cpu : null,
        memoria: memoriaLimitada != null ? memoriaLimitada : null,
        cpuStatus,
        memoriaStatus,
        createTime: createTimeBruto != null && String(createTimeBruto).trim()
            ? String(createTimeBruto).trim()
            : null,
        rssBytes: rssBruto == null ? null : toNumber(rssBruto),
        valido: cpuLeitura ? cpuLeitura.status === "ok" : false,
        memoriaValida: memoriaLeitura ? memoriaLeitura.status === "ok" : false
    };
}

/**
 * Lê e normaliza os lotes de um período. Devolve também amostras agrupadas
 * por dia e contadores separados para dias sem captura, erros e cancelamento.
 * Só resultados completos entram no cache; falhas temporárias podem ser tentadas de novo.
 */
async function carregarAmostrasPeriodo(mac, datas, sinal = null) {
    const listaDatas = Array.isArray(datas) ? datas : [datas];
    if (listaDatas.length === 0) {
        return {
            amostras: [],
            porData: new Map(),
            lotesComErro: 0,
            diasComErro: 0,
            diasSemDados: 0,
            consultaInterrompida: false
        };
    }

    // Reusa primeiro o período inteiro; se faltar, reaproveita os dias já lidos.
    const chaveCacheLocal = chaveCachePeriodo(mac, listaDatas);
    const emCache = lerCache(cacheAmostras, chaveCacheLocal);
    if (emCache !== undefined) return emCache;

    const macNormalizado = processosModel.normalizarMac(mac);
    const porData = new Map();
    const datasPendentes = [];
    for (const data of listaDatas) {
        const amostrasCacheadas = lerCache(
            cacheAmostrasPorDia, chaveCache(macNormalizado, data)
        );
        if (amostrasCacheadas === undefined) {
            datasPendentes.push(data);
        } else {
            porData.set(data, [...amostrasCacheadas]);
        }
    }

    // Etapa 1: lista em paralelo os objetos de cada dia, registrando falhas por data.
    const listagens = await mapaComConcorrencia(
        datasPendentes, CONCORRENCIA_MAXIMA_DIAS, async data => {
            try {
                const chaves = (await processosModel.listarLotesDoDia(
                    macNormalizado, data, sinal
                )).filter(chave => chave.endsWith("capturas.json"));
                return { data, chaves };
            } catch (erro) {
                console.warn(`Não foi possível listar lotes de ${data}:`, erro.message);
                return { data, chaves: [], erro };
            }
        }
    );

    const diasComErro = listagens.filter(item => item.erro).length;
    const leituras = [];
    for (const { data, chaves } of listagens) {
        for (const chave of chaves) leituras.push({ data, chave });
    }

    let lotesComErro = 0;
    // Garante a entrada do dia antes de processar os lotes em paralelo.
    for (const data of datasPendentes) {
        if (!porData.has(data)) porData.set(data, []);
    }

    // Etapa 2 e 3 juntas: lê cada lote e já distribui a amostra normalizada
    // no dia dele, em vez de guardar os lotes inteiros do período todo na
    // memória pra só depois processar - com 7 dias de captura isso estourava
    // a RAM da instância (t3.small, 2 GB).
    const resultadosLotes = await mapaComConcorrencia(
        leituras, CONCORRENCIA_MAXIMA_LOTES, async ({ data, chave }) => {
            try {
                const lote = await processosModel.buscarConteudoLote(chave, sinal);
                if (lote && Array.isArray(lote.processos)) {
                    const doDia = porData.get(data);
                    for (const registro of lote.processos) {
                        const amostra = normalizarAmostra(registro);
                        if (amostra) doDia.push(amostra);
                    }
                }
                return { data, erro: null };
            } catch (erro) {
                lotesComErro++;
                console.warn(`Não foi possível ler lote ${chave}:`, erro.message);
                return { data, erro };
            }
        }
    );

    const amostras = [];
    for (const data of listaDatas) {
        const doDia = porData.get(data);
        amostras.push(...doDia);
    }

    amostras.sort(
        (a, b) =>
            new Date(a.timestamp || 0).getTime() -
            new Date(b.timestamp || 0).getTime()
    );

    // Dia vazio é diferente de falha: só conta como vazio quando a listagem deu certo.
    const diasSemDados = listaDatas.filter(
        data => !listagens.find(item => item.data === data && item.erro) &&
            (porData.get(data) || []).length === 0
    ).length;
    const consultaInterrompida = Boolean(sinal && sinal.aborted);
    const diasComLoteErro = new Set(
        resultadosLotes.filter(item => item.erro).map(item => item.data)
    );
    // Um dia só é cacheado se a listagem e todos os seus lotes terminaram sem erro.
    if (!consultaInterrompida) {
        for (const data of datasPendentes) {
            if (listagens.some(item => item.data === data && item.erro) ||
                diasComLoteErro.has(data)) {
                continue;
            }
            gravarCache(
                cacheAmostrasPorDia,
                chaveCache(macNormalizado, data),
                porData.get(data) || []
            );
        }
    }
    const resultado = {
        amostras,
        porData,
        lotesComErro,
        diasComErro,
        diasSemDados,
        consultaInterrompida
    };

    // Resultado parcial não pode virar cache: a próxima consulta deve tentar
    // novamente em vez de repetir dados incompletos por 5 minutos.
    if (!consultaInterrompida && diasComErro === 0 && lotesComErro === 0) {
        gravarCache(cacheAmostras, chaveCacheLocal, resultado);
    }
    return resultado;
}

/** Mantém a API de um dia usada pela rota /dados. */
async function carregarAmostras(mac, data) {
    const historico = await carregarAmostrasPeriodo(mac, [data]);
    return historico.amostras;
}

/**
 * Usa os limiares configurados nos componentes do servidor. Sem perfil ou
 * sem IDs válidos, conserva os padrões usados pela dashboard.
 */
async function resolverLimites(filtros = {}) {
    const mac = String(filtros.mac || filtros.servidor || "").trim();
    const empresa = Number(filtros.empresa);
    const usuario = Number(filtros.usuario);

    // Sem empresa e usuário não é possível localizar com segurança o perfil do servidor.
    if (
        mac &&
        Number.isSafeInteger(empresa) &&
        Number.isSafeInteger(usuario)
    ) {
        try {
            const servidores = await servidorModel.listarServidoresPorEmpresa(
                empresa,
                usuario
            );
            const servidor = servidores.find(
                (s) =>
                    String(s.endereco_mac || "").trim().toUpperCase() ===
                    mac.toUpperCase()
            );
            if (servidor && servidor.componentes) {
                // Copia os padrões antes de aplicar configurações específicas do servidor.
                const cpuComp = servidor.componentes.find(
                    (c) =>
                        String(c.coluna || "").toLowerCase() ===
                        "p_cpu_percent"
                );
                const ramComp = servidor.componentes.find(
                    (c) =>
                        String(c.coluna || "").toLowerCase() ===
                        "p_memory_percent"
                );
                const limiares = {
                    cpu: { ...LIMIARES_PADRAO.cpu },
                    rssGb: { ...LIMIARES_PADRAO.rssGb }
                };

                // Cada componente pode sobrescrever atenção e crítico separadamente.
                if (cpuComp) {
                    if (cpuComp.atencao != null)
                        limiares.cpu.atencao = Number(cpuComp.atencao);
                    if (cpuComp.critico != null)
                        limiares.cpu.critico = Number(cpuComp.critico);
                }
                if (ramComp) {
                    if (ramComp.atencao != null)
                        limiares.rssGb.atencao = Number(ramComp.atencao);
                    if (ramComp.critico != null)
                        limiares.rssGb.critico = Number(ramComp.critico);
                }
                return limiares;
            }
        } catch (erro) {
            console.warn(
                "Não foi possível carregar os limiares do perfil; usando padrões:",
                erro.message
            );
        }
    }

    return { ...LIMIARES_PADRAO };
}

// ---------------------------------------------------------------------------
// Regras de negócio da dashboard
// ---------------------------------------------------------------------------

/**
 * Identifica processos que reiniciaram em loop no período.
 *
 * Quando o lote traz CREATE_TIME (campo do psutil preservado em "extras"), uma
 * mudança no mesmo nome+PID é evidência direta de reinício.
 * Nos lotes atuais o agente não grava CREATE_TIME; nesse caso usamos o fallback
 * por troca de PID entre janelas, apenas para nomes com um PID por janela —
 * assim não confundimos reinício com processos multi-instância (ex.: navegador).
 */
function calcularReiniciandoLoop(amostras) {
    // O caminho preferido compara CREATE_TIME para a mesma combinação nome + PID.
    const porIdentidade = new Map();
    // O fallback compara os PIDs de cada nome em cada instante de captura.
    const porNome = new Map();

    for (const amostra of amostras) {
        if (!amostra.nome || amostra.pid == null) continue;

        // Mantém as séries por nome+PID e, em paralelo, os PIDs de cada captura.
        const chave = `${amostra.nome} | PID ${amostra.pid}`;
        if (!porIdentidade.has(chave)) porIdentidade.set(chave, []);
        porIdentidade.get(chave).push(amostra);

        if (!porNome.has(amostra.nome)) porNome.set(amostra.nome, new Map());
        const janelas = porNome.get(amostra.nome);
        if (!janelas.has(amostra.timestamp)) janelas.set(amostra.timestamp, new Set());
        janelas.get(amostra.timestamp).add(String(amostra.pid));
    }

    const candidatos = [];

    for (const lista of porIdentidade.values()) {
        let primeiroCreate = null;
        let ultimoCreate = null;
        let reinicios = 0;
        let ultimoReinicio = null;

        for (const amostra of lista) {
            if (!amostra.createTime) continue;
            if (primeiroCreate === null) primeiroCreate = amostra.createTime;
            if (ultimoCreate !== null && amostra.createTime !== ultimoCreate) {
                reinicios++;
                ultimoReinicio = amostra.timestamp;
            }
            ultimoCreate = amostra.createTime;
        }

        if (reinicios > 0) {
            candidatos.push({
                nome: lista[0].nome,
                pid: lista[lista.length - 1].pid,
                reinicios,
                metodo: "create_time",
                ultimoReinicio,
                createTimeInicial: primeiroCreate,
                createTimeAtual: ultimoCreate,
                pidsObservados: []
            });
        }
    }

    // Sem CREATE_TIME, só troca de PID é confiável se o nome não for multi-instância.
    for (const [nome, janelas] of porNome) {
        // Nomes com mais de um PID na mesma janela não permitem distinguir
        // reinício de concorrência sem CREATE_TIME.
        let multiInstancia = false;
        for (const pids of janelas.values()) {
            if (pids.size > 1) {
                multiInstancia = true;
                break;
            }
        }
        if (multiInstancia) continue;
        if (candidatos.some(c => c.nome === nome && c.metodo === "create_time")) continue;

        const tempos = Array.from(janelas.keys()).sort();
        const pids = tempos.map(tempo => Array.from(janelas.get(tempo))[0]);
        let reinicios = 0;
        let ultimoReinicio = null;

        for (let i = 1; i < pids.length; i++) {
            if (pids[i] !== pids[i - 1]) {
                reinicios++;
                ultimoReinicio = tempos[i];
            }
        }

        if (reinicios > 0) {
            candidatos.push({
                nome,
                pid: toNumber(pids[pids.length - 1]),
                reinicios,
                metodo: "troca_de_pid",
                ultimoReinicio,
                createTimeInicial: null,
                createTimeAtual: null,
                pidsObservados: Array.from(new Set(pids)).map(pid => toNumber(pid))
            });
        }
    }

    // PID precisa trocar duas vezes para indicar loop; CREATE_TIME já prova um reinício.
    const emLoop = candidatos.filter(
        c => c.reinicios >= 2 || (c.metodo === "create_time" && c.reinicios >= 1)
    );

    emLoop.sort(
        (a, b) => b.reinicios - a.reinicios || String(a.nome).localeCompare(String(b.nome))
    );

    return { total: emLoop.length, processos: emLoop };
}

/**
 * Os picos de CPU/RAM são consolidados na Gold e gravados em resumo.json.
 * O service apenas converte para o formato da tela; não recalcula os picos.
 * Quando o resumo ainda não tem kpis_processos, os picos ficam vazios.
 */
async function carregarKpisGold(mac, data, sinal = null) {
    const chaveCacheLocal = chaveCache(mac, data);
    const emCache = lerCache(cacheKpisGold, chaveCacheLocal);
    if (emCache !== undefined) return emCache;

    try {
        const resumo = await processosModel.buscarResumoDiario(
            processosModel.normalizarMac(mac),
            data,
            sinal
        );
        return resumo && resumo.kpis_processos ? resumo.kpis_processos : null;
    } catch (erro) {
        console.warn("Não foi possível ler kpis_processos do resumo diário:", erro.message);
        return null;
    }
}

function campoGold(destaque, nome) {
    if (!destaque || destaque[nome] === undefined || destaque[nome] === null) return null;
    const numero = Number(destaque[nome]);
    return Number.isFinite(numero) ? numero : null;
}

/**
 * O resumo Gold não repete o usuário nem o RSS do pico; quando o lote da mesma
 * captura traz esses campos, usamos apenas para completar o que a tela mostra.
 */
function amostraDoPico(amostras, destaque) {
    if (!destaque) return null;
    const instante = Date.parse(destaque.instante_pico);
    return amostras.find((amostra) =>
        String(amostra.pid) === String(destaque.pid) &&
        Number.isFinite(instante) &&
        Date.parse(amostra.timestamp) === instante
    ) || amostras.find((amostra) =>
        String(amostra.pid) === String(destaque.pid)
    ) || null;
}

function picoDaGold(destaque, amostras, campoValor, comRss = false) {
    const valor = campoGold(destaque, campoValor);
    if (valor === null) return null;

    const amostra = amostraDoPico(amostras, destaque);
    const pico = {
        valor,
        unidade: "%",
        nome: (destaque && destaque.nome) || (amostra && amostra.nome) || null,
        pid: campoGold(destaque, "pid"),
        usuario: (amostra && amostra.usuario) || null,
        timestamp: (destaque && destaque.instante_pico) || null
    };
    if (comRss && amostra && amostra.rssBytes != null) {
        pico.rssBytes = amostra.rssBytes;
    }
    return pico;
}

function picosDaGold(kpisGold, amostras) {
    if (!kpisGold || typeof kpisGold !== "object") return { memoria: null, cpu: null };

    // Os valores vêm do resumo Gold; as amostras completam usuário e RSS do destaque.
    return {
        memoria: picoDaGold(
            kpisGold.pico_memoria && kpisGold.pico_memoria.destaque,
            amostras,
            "pico_memoria_percent",
            true
        ),
        cpu: picoDaGold(
            kpisGold.pico_cpu && kpisGold.pico_cpu.destaque,
            amostras,
            "pico_cpu_percent"
        )
    };
}

/**
 * Calcula os KPIs da tela: loop vem das amostras; picos vêm da Gold.
 */
function calcularKpis(amostras, kpisGold = null) {
    const picos = picosDaGold(kpisGold, amostras);

    return {
        reiniciandoLoop: calcularReiniciandoLoop(amostras),
        picoMemoria: picos.memoria,
        picoCpu: picos.cpu
    };
}

function picoDasAmostras(amostras, metrica, campoValido, comRss = false) {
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

function calcularKpisDoIntervalo(amostras) {
    return {
        reiniciandoLoop: calcularReiniciandoLoop(amostras),
        picoMemoria: picoDasAmostras(amostras, "memoria", "memoriaValida", true),
        picoCpu: picoDasAmostras(amostras, "cpu", "valido")
    };
}

/**
 * Agrupa por nome + PID e ordena pelos máximos do conjunto recebido. O ranking não representa
 * severidade: identifica os processos que mais consumiram CPU e memória.
 */
function calcularTop5Recursos(amostras) {
    const grupos = new Map();

    for (const a of amostras) {
        const chave = `${a.nome || "desconhecido"} | PID ${a.pid || "--"}`;
        if (!grupos.has(chave)) {
            grupos.set(chave, {
                nome: a.nome || "desconhecido",
                pid: a.pid || "--",
                cpuMax: 0,
                memoriaMax: 0,
                ultimoPico: null
            });
        }

        const grupo = grupos.get(chave);

        if (a.cpu != null && a.valido !== false) {
            grupo.cpuMax = Math.max(grupo.cpuMax, a.cpu);
        }
        if (a.memoria != null && a.memoriaValida !== false) {
            grupo.memoriaMax = Math.max(grupo.memoriaMax, a.memoria);
        }

        if (
            a.cpu != null && a.valido !== false &&
            (!grupo.ultimoPico || a.cpu >= grupo.cpuMax)
        ) {
            grupo.ultimoPico = a.timestamp;
        }
    }

    const resultado = Array.from(grupos.values()).map((g) => ({
        nome: g.nome,
        pid: g.pid,
        cpuMax: g.cpuMax,
        memoriaMax: g.memoriaMax,
        ultimoPico: g.ultimoPico
    }));

    // Ordena por CPU máxima descrescente; desempate por memória máxima.
    resultado.sort((a, b) => b.cpuMax - a.cpuMax || b.memoriaMax - a.memoriaMax);
    return resultado.slice(0, 5);
}

/**
 * Extrai a série temporal (pontos {t, v}) de um processo específico.
 * Só entra leitura com status "ok".
 */
function obterSerie(amostras, nomeProcesso, pid, metrica = "cpu") {
    const filtrados = amostras.filter(
        (p) =>
            (p.nome || "") === nomeProcesso &&
            String(p.pid) === String(pid)
    );

    const pontos = [];
    for (const p of filtrados) {
        const valor = metrica === "cpu" ? p.cpu : p.memoria;
        const valido = metrica === "cpu" ? p.valido : p.memoriaValida;
        if (valor != null && valido) {
            pontos.push({ t: p.timestamp, v: valor });
        }
    }

    return pontos;
}

/**
 * Compara os dois últimos instantes distintos (momento A → momento B).
 */
function compararMomentos(amostras) {
    const temposUnicos = [
        ...new Set(amostras.map((p) => p.timestamp).filter(Boolean))
    ].sort();

    if (temposUnicos.length < 2) return null;

    const a = temposUnicos[temposUnicos.length - 2];
    const b = temposUnicos[temposUnicos.length - 1];

    const grupoA = amostras.filter((p) => p.timestamp === a);
    const grupoB = amostras.filter((p) => p.timestamp === b);

    const mediaCpuA = mediaValores(grupoA, "cpu");
    const mediaCpuB = mediaValores(grupoB, "cpu");
    const mediaMemA = mediaValores(grupoA, "memoria");
    const mediaMemB = mediaValores(grupoB, "memoria");

    return {
        momentoA: a,
        momentoB: b,
        cpu: mediaCpuA != null && mediaCpuB != null
            ? { a: mediaCpuA, b: mediaCpuB, delta: mediaCpuB - mediaCpuA }
            : null,
        memoria: mediaMemA != null && mediaMemB != null
            ? { a: mediaMemA, b: mediaMemB, delta: mediaMemB - mediaMemA }
            : null
    };
}

// Compara médias apenas de leituras válidas; status inválido não vira zero.
function mediaValores(grupo, metrica) {
    const validos = grupo.filter((p) => {
        const v = metrica === "cpu" ? p.cpu : p.memoria;
        const ok = metrica === "cpu" ? p.valido : p.memoriaValida;
        return v != null && ok;
    });
    if (validos.length === 0) return null;
    const soma = validos.reduce((acc, p) => acc + (metrica === "cpu" ? p.cpu : p.memoria), 0);
    return soma / validos.length;
}

/**
 * Monta a resposta agregada para a tela de processos. Períodos predefinidos
 * usam o dia mais recente em KPIs/ranking; o personalizado consolida o intervalo.
 */
async function obterDashboard(filtros = {}) {
    const { mac, data } = filtros;
    if (!mac || !data) {
        throw new Error("Parâmetros 'mac' e 'data' são obrigatórios.");
    }

    // Monta a janela antes de consultar: a data recebida é o fim do período.
    const dias = normalizarDias(filtros.dias);
    const datas = datasDoPeriodo(data, dias);
    const intervalo = normalizarIntervaloPersonalizado(filtros.inicio, filtros.fim);
    const controle = new AbortController();
    const timer = setTimeout(() => controle.abort(), TEMPO_LIMITE_DASHBOARD_MS);

    try {
        const [limiares, historico] = await Promise.all([
            resolverLimites(filtros),
            carregarAmostrasPeriodo(mac, datas, controle.signal)
        ]);

        const estaNoIntervalo = amostra => {
            if (!intervalo) return true;
            const instante = Date.parse(amostra.timestamp);
            return Number.isFinite(instante) &&
                instante >= intervalo.inicio && instante <= intervalo.fim;
        };
        const amostrasDoIntervalo = intervalo
            ? historico.amostras.filter(estaNoIntervalo)
            : historico.amostras;
        const temDadosNoDia = dia =>
            (historico.porData.get(dia) || []).some(estaNoIntervalo);

        // Períodos personalizados consolidam as capturas exatas selecionadas.
        // Filtros predefinidos mantêm KPIs e ranking do dia de referência.
        const dataReferencia = datas.find(d => temDadosNoDia(d)) || data;
        const amostrasDoResumo = intervalo
            ? amostrasDoIntervalo
            : historico.porData.get(dataReferencia) || [];
        const kpisGold = intervalo
            ? null
            : await carregarKpisGold(mac, dataReferencia, controle.signal);

        const kpis = intervalo
            ? calcularKpisDoIntervalo(amostrasDoResumo)
            : calcularKpis(amostrasDoResumo, kpisGold);
        const top5Recursos = calcularTop5Recursos(amostrasDoResumo);
        const comparacao = compararMomentos(amostrasDoResumo);
        // Os gráficos só precisam do histórico dos processos que aparecem no ranking.
        const identidadesTop5 = new Set(top5Recursos.map(
            processo => `${processo.nome || "desconhecido"} | PID ${processo.pid || "--"}`
        ));
        const processosParaGraficos = amostrasDoIntervalo
            .filter(amostra => identidadesTop5.has(
                `${amostra.nome || "desconhecido"} | PID ${amostra.pid || "--"}`
            ))
            .map(amostra => ({
                timestamp: amostra.timestamp,
                pid: amostra.pid,
                nome: amostra.nome,
                usuario: amostra.usuario,
                cpu: amostra.cpu,
                memoria: amostra.memoria,
                rssBytes: amostra.rssBytes,
                valido: amostra.valido,
                memoriaValida: amostra.memoriaValida
            }));

        return {
            mac,
            data: dataReferencia,
            dataConsulta: data,
            dias,
            periodo: intervalo
                ? {
                    inicio: new Date(intervalo.inicio).toISOString(),
                    fim: new Date(intervalo.fim).toISOString()
                }
                : { inicio: datas[datas.length - 1], fim: datas[0] },
            diasComDados: datas.filter(temDadosNoDia).length,
            diasComErro: historico.diasComErro,
            diasSemDados: intervalo
                ? Math.max(0, dias - datas.filter(temDadosNoDia).length - historico.diasComErro)
                : historico.diasSemDados,
            lotesComErro: historico.lotesComErro,
            consultaInterrompida: historico.consultaInterrompida || controle.signal.aborted,
            limiares,
            kpis,
            top5Recursos,
            comparacao,
            total: amostrasDoIntervalo.length,
            ultimaColeta: amostrasDoIntervalo.length > 0
                ? amostrasDoIntervalo[amostrasDoIntervalo.length - 1].timestamp
                : null,
            processos: processosParaGraficos
        };
    } finally {
        clearTimeout(timer);
    }
}

module.exports = {
    normalizarAmostra,
    carregarAmostras,
    carregarAmostrasPeriodo,
    datasDoPeriodo,
    normalizarDias,
    resolverLimites,
    calcularKpis,
    calcularKpisDoIntervalo,
    calcularReiniciandoLoop,
    calcularTop5Recursos,
    obterSerie,
    compararMomentos,
    obterDashboard,
    LIMIARES_PADRAO
};