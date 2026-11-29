/*
 * Testa a granularidade temporal dos gráficos de processos.
 * Execução: node tests/processosAgregacao.test.js
 */
const assert = require("node:assert/strict");
const {
    prepararHistorico,
    agruparParaExibicao
} = require("../public/scripts/processosAgregacao");

const MINUTO = 60 * 1000;
const inicio = Date.parse("2026-01-01T00:00:00Z");

function amostrasPara(periodoMinutos) {
    return Array.from({ length: periodoMinutos }, (_, indice) => ({
        timestamp: new Date(inicio + indice * MINUTO).toISOString(),
        cpu: indice % 80,
        memoria: indice % 100,
        valido: true,
        memoriaValida: true
    }));
}

for (const [periodo, passo, quantidadeBuckets] of [
    [60, 1, 60],
    [360, 15, 24],
    [1440, 60, 24],
    [10080, 720, 14]
]) {
    const historico = prepararHistorico(amostrasPara(periodo), periodo);
    assert.equal(historico.passoMinutos, passo, `${periodo} minutos usa passo de ${passo} min`);
    assert.equal(historico.cpu.pontos.length, quantidadeBuckets);
    assert.equal(historico.memoria.pontos.length, quantidadeBuckets);
}

const serie = prepararHistorico(amostrasPara(360), 360).cpu.pontos;
assert.equal(serie[0].v, 7, "a CPU do intervalo é a média das leituras válidas");
assert.equal(serie[0].quantidade, 15, "cada ponto reúne 15 minutos de leituras");

const comFalha = amostrasPara(60);
comFalha.slice(0, 60).forEach(amostra => {
    amostra.valido = false;
});
const pontoSemLeitura = prepararHistorico(comFalha, 60).cpu.pontos[0];
assert.equal(pontoSemLeitura.v, null, "intervalos sem CPU válida permanecem como lacunas");

const pontosLongos = Array.from({ length: 301 }, (_, indice) => ({
    t: new Date(inicio + indice * MINUTO).toISOString(),
    v: indice,
    quantidade: 1,
    inicio: inicio + indice * MINUTO,
    fim: inicio + (indice + 1) * MINUTO
}));
const pontosAgrupados = agruparParaExibicao(pontosLongos, pontosLongos, 1);
assert.equal(pontosAgrupados.fator, 2);
assert.equal(pontosAgrupados.pontosCpu.length, 151);
assert.equal(pontosAgrupados.pontosCpu[0].v, 0.5);
assert.equal(pontosAgrupados.pontosCpu.at(-1).v, 300);

console.log("processosAgregacao: granularidade dos períodos validada.");
