const { criarCliente } = require("../services/fonteDadosService");
const {
    ListObjectsV2Command,
    GetObjectCommand
} = require("@aws-sdk/client-s3");

// Este model só conhece os caminhos Gold; decisões sobre dados parciais e cache
// ficam no service, que consome estas operações.
const s3 = criarCliente({
    region: process.env.AWS_REGION || "us-east-1"
});

const BUCKET = process.env.BUCKET_DADOS_GOLD || "bucket-coretrace";

const PREFIXO_LOTES = "client/lotes/";
const PREFIXO_RESUMOS = "client/resumos/";

const TEMPO_LIMITE_S3_MS = 90 * 1000;

// Cada operação tem prazo próprio e também respeita o cancelamento da dashboard.
function opcoesS3(sinal = null) {
    const timeout = AbortSignal.timeout(TEMPO_LIMITE_S3_MS);
    return {
        abortSignal: sinal
            ? AbortSignal.any([timeout, sinal])
            : timeout
    };
}

function normalizarMac(enderecoMac) {
    return String(enderecoMac || "").trim().toUpperCase();
}

/**
 * Lista todos os endereços MAC únicos que possuem dados no S3.
 * Olha tanto os lotes de captura (client/lotes/maquina=<MAC>/...)
 * quanto os resumos diários (client/resumos/maquina=<MAC>/...),
 * para que apareçam servidores que tenham processos mesmo sem
 * resumo diário gerado ainda.
 */
async function listarServidores() {
    const macs = new Set();

    for (const prefixo of [PREFIXO_LOTES, PREFIXO_RESUMOS]) {
        let token;
        do {
            const resposta = await s3.send(
                new ListObjectsV2Command({
                    Bucket: BUCKET,
                    Prefix: `${prefixo}maquina=`,
                    ContinuationToken: token
                }),
                opcoesS3()
            );

            for (const arquivo of resposta.Contents || []) {
                const chave = arquivo.Key;
                const match = chave.match(/maquina=([^/]+)/);
                if (match) {
                    macs.add(normalizarMac(match[1]));
                }
            }

            token = resposta.IsTruncated ? resposta.NextContinuationToken : undefined;
        } while (token);
    }

    return Array.from(macs).sort();
}

/**
 * Busca o resumo diário de um servidor em uma data.
 * Caminho: client/resumos/maquina=<MAC>/data=<DATA>/resumo.json
 */
async function buscarResumoDiario(enderecoMac, data, sinal = null) {
    const mac = normalizarMac(enderecoMac);
    const chave = `${PREFIXO_RESUMOS}maquina=${mac}/data=${data}/resumo.json`;
    const resposta = await s3.send(
        new GetObjectCommand({ Bucket: BUCKET, Key: chave }),
        opcoesS3(sinal)
    );
    const texto = await resposta.Body.transformToString();
    return JSON.parse(texto);
}

/**
 * Lista as chaves dos lotes de captura de um servidor/dia.
 * Prefixo: client/lotes/maquina=<MAC>/data=<DATA>/
 */
async function listarLotesDoDia(enderecoMac, data, sinal = null) {
    const mac = normalizarMac(enderecoMac);
    const prefixo = `${PREFIXO_LOTES}maquina=${mac}/data=${data}/`;
    const chaves = [];
    let token;

    // O token permite percorrer prefixos que tenham mais de uma página de objetos.
    do {
        const resposta = await s3.send(
            new ListObjectsV2Command({
                Bucket: BUCKET,
                Prefix: prefixo,
                ContinuationToken: token
            }),
            opcoesS3(sinal)
        );

        for (const arquivo of resposta.Contents || []) {
            chaves.push(arquivo.Key);
        }

        token = resposta.IsTruncated ? resposta.NextContinuationToken : undefined;
    } while (token);

    return chaves.sort();
}

/**
 * Busca o conteúdo JSON de um lote específico.
 */
async function buscarConteudoLote(chave, sinal = null) {
    // Não captura erros aqui: o service precisa contar e expor falhas por lote.
    const resposta = await s3.send(
        new GetObjectCommand({ Bucket: BUCKET, Key: chave }),
        opcoesS3(sinal)
    );
    const texto = await resposta.Body.transformToString();
    return JSON.parse(texto);
}

module.exports = {
    listarServidores,
    buscarResumoDiario,
    listarLotesDoDia,
    buscarConteudoLote,
    normalizarMac
};
