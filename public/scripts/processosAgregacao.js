(function (global, factory) {
    const agregacao = factory();
    global.ProcessosAgregacao = agregacao;
    if (typeof module !== "undefined" && module.exports) {
        module.exports = agregacao;
    }
})(typeof window !== "undefined" ? window : globalThis, function () {
    const PASSOS_POR_JANELA = Object.freeze({
        60: 1,
        360: 15,
        1440: 60,
        10080: 720
    });

    function instante(valor) {
        return typeof valor === "number" ? valor : Date.parse(valor);
    }

    function valorValido(valor, valido) {
        const numero = Number(valor);
        return valor != null && valido !== false && Number.isFinite(numero)
            ? numero
            : null;
    }

    function prepararHistorico(amostras, periodoMinutos) {
        const registros = (Array.isArray(amostras) ? amostras : [])
            .map(amostra => ({
                timestamp: instante(amostra.timestamp),
                cpu: valorValido(amostra.cpu, amostra.valido),
                memoria: valorValido(amostra.memoria, amostra.memoriaValida),
                rssBytes: valorValido(amostra.rssBytes, true)
            }))
            .filter(amostra => Number.isFinite(amostra.timestamp))
            .sort((a, b) => a.timestamp - b.timestamp);

        if (registros.length === 0) {
            return {
                cpu: { pontos: [] },
                memoria: { pontos: [] },
                passoMinutos: 1
            };
        }

        const periodo = Number(periodoMinutos);
        const janelaMinutos = Number.isFinite(periodo) && periodo > 0
            ? periodo
            : 1;
        const passoMinutos = PASSOS_POR_JANELA[janelaMinutos] ||
            Math.max(1, Math.ceil(janelaMinutos / 300));
        const passoMs = passoMinutos * 60000;
        const primeiroIndice = Math.floor(registros[0].timestamp / passoMs);
        const ultimoIndice = Math.floor(registros[registros.length - 1].timestamp / passoMs);
        const bucketsCpu = new Map();
        const bucketsMemoria = new Map();

        for (let indice = primeiroIndice; indice <= ultimoIndice; indice++) {
            const inicio = indice * passoMs;
            const fim = inicio + passoMs;
            bucketsCpu.set(indice, {
                inicio,
                fim,
                soma: 0,
                quantidade: 0
            });
            bucketsMemoria.set(indice, {
                inicio,
                fim,
                soma: 0,
                quantidade: 0,
                somaRss: 0,
                quantidadeRss: 0
            });
        }

        registros.forEach(registro => {
            const indice = Math.floor(registro.timestamp / passoMs);
            const bucketCpu = bucketsCpu.get(indice);
            const bucketMemoria = bucketsMemoria.get(indice);
            if (bucketCpu && registro.cpu != null) {
                bucketCpu.soma += registro.cpu;
                bucketCpu.quantidade++;
            }
            if (bucketMemoria) {
                if (registro.memoria != null) {
                    bucketMemoria.soma += registro.memoria;
                    bucketMemoria.quantidade++;
                }
                if (registro.rssBytes != null) {
                    bucketMemoria.somaRss += registro.rssBytes;
                    bucketMemoria.quantidadeRss++;
                }
            }

        });

        const pontosCpu = Array.from(bucketsCpu.values()).map(bucket => ({
            t: new Date(bucket.inicio + passoMs / 2).toISOString(),
            v: bucket.quantidade > 0 ? bucket.soma / bucket.quantidade : null,
            quantidade: bucket.quantidade,
            inicio: bucket.inicio,
            fim: bucket.fim
        }));

        const pontosMemoria = Array.from(bucketsMemoria.values()).map(bucket => ({
            t: new Date(bucket.inicio + passoMs / 2).toISOString(),
            v: bucket.quantidade > 0 ? bucket.soma / bucket.quantidade : null,
            rssBytes: bucket.quantidadeRss > 0
                ? bucket.somaRss / bucket.quantidadeRss
                : null,
            quantidade: bucket.quantidade,
            quantidadeRss: bucket.quantidadeRss,
            inicio: bucket.inicio,
            fim: bucket.fim
        }));

        return {
            cpu: { pontos: pontosCpu },
            memoria: { pontos: pontosMemoria },
            passoMinutos
        };
    }

    function agruparParaExibicao(pontosCpu, pontosMemoria, passoMinutos) {
        const amostrasCpu = Array.isArray(pontosCpu) ? pontosCpu : [];
        const amostrasMemoria = Array.isArray(pontosMemoria) ? pontosMemoria : [];
        const fator = Math.max(1, Math.ceil(Math.max(
            amostrasCpu.length,
            amostrasMemoria.length
        ) / 300));

        const agruparMedia = pontos => {
            const agrupados = [];
            for (let inicio = 0; inicio < pontos.length; inicio += fator) {
                const grupo = pontos.slice(inicio, inicio + fator);
                const leituras = grupo.filter(ponto => ponto.v != null);
                const leiturasRss = grupo.filter(ponto => ponto.rssBytes != null);
                const inicioBucket = grupo[0].inicio;
                const fimBucket = grupo[grupo.length - 1].fim;
                const quantidade = leituras.reduce(
                    (total, ponto) => total + (ponto.quantidade || 1), 0
                );
                const soma = leituras.reduce(
                    (total, ponto) => total + ponto.v * (ponto.quantidade || 1), 0
                );
                const quantidadeRss = leiturasRss.reduce(
                    (total, ponto) => total + (ponto.quantidadeRss || 1), 0
                );
                const somaRss = leiturasRss.reduce(
                    (total, ponto) => total + ponto.rssBytes * (ponto.quantidadeRss || 1), 0
                );

                agrupados.push({
                    t: new Date((inicioBucket + fimBucket) / 2).toISOString(),
                    v: quantidade > 0 ? soma / quantidade : null,
                    quantidade,
                    rssBytes: quantidadeRss > 0 ? somaRss / quantidadeRss : null,
                    quantidadeRss,
                    inicio: inicioBucket,
                    fim: fimBucket
                });
            }
            return agrupados;
        };

        return {
            pontosCpu: agruparMedia(amostrasCpu),
            pontosMemoria: agruparMedia(amostrasMemoria),
            passoMinutos: passoMinutos * fator,
            fator
        };
    }

    return Object.freeze({
        prepararHistorico,
        agruparParaExibicao
    });
});
