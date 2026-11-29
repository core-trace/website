/*
 * Teste do prazo explícito nas chamadas S3 da dashboard de processos.
 * Execução: node tests/processosModelTimeout.test.js
 */
const assert = require("node:assert/strict");
const aws = require("@aws-sdk/client-s3");

const chamadas = [];
const temposDeTimeout = [];
const timeoutOriginal = AbortSignal.timeout;
AbortSignal.timeout = function (milissegundos) {
    temposDeTimeout.push(milissegundos);
    return timeoutOriginal.call(this, milissegundos);
};

aws.S3Client.prototype.send = async function (comando, opcoes) {
    chamadas.push({ tipo: comando.constructor.name, opcoes });
    if (comando.constructor.name === "ListObjectsV2Command") {
        return { Contents: [], IsTruncated: false };
    }
    return { Body: { transformToString: async () => "{}" } };
};

const model = require("../src/models/processosModel");

(async () => {
    await model.listarServidores();
    await model.buscarResumoDiario("AA:BB", "2026-11-27");
    await model.listarLotesDoDia("AA:BB", "2026-11-27");
    await model.buscarConteudoLote(
        "client/lotes/maquina=AA:BB/data=2026-11-27/capturas.json"
    );
    const controle = new AbortController();
    await model.buscarConteudoLote(
        "client/lotes/maquina=AA:BB/data=2026-11-27/capturas.json",
        controle.signal
    );

    assert.equal(chamadas.length, 6, "duas listagens de servidores e quatro leituras");
    assert(chamadas.every(item => item.opcoes && item.opcoes.abortSignal),
        "toda chamada S3 recebe sinal de timeout");
    assert(chamadas.every(item => item.opcoes.abortSignal instanceof AbortSignal),
        "o sinal é um AbortSignal válido");
    assert.equal(temposDeTimeout.length, chamadas.length,
        "cada chamada cria seu próprio sinal");
    assert(temposDeTimeout.every(valor => valor === 90000),
        "o prazo é de 90 s, suficiente para lotes grandes");
    const sinalComposto = chamadas.at(-1).opcoes.abortSignal;
    controle.abort();
    assert.equal(sinalComposto.aborted, true,
        "o prazo total do dashboard também cancela a leitura S3");

    AbortSignal.timeout = timeoutOriginal;
    console.log("processosModelTimeout: todos os testes passaram.");
})().catch(erro => {
    console.error(erro);
    process.exitCode = 1;
});
