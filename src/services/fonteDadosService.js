// Alterna a leitura da Gold inteira, preservando os comandos usados pelos models.
const { S3Client, GetObjectCommand, ListObjectsV2Command } = require("@aws-sdk/client-s3");
const fs = require("node:fs/promises");
const path = require("node:path");
const { Readable } = require("node:stream");
const raiz = path.resolve(__dirname, "../../data");

function local() {
    const fonte = process.env.DASHBOARD_DATA_SOURCE || "s3";
    if (!["s3", "local"].includes(fonte)) throw new Error("DASHBOARD_DATA_SOURCE deve ser local ou s3.");
    return fonte === "local";
}
function caminho(chave) {
    if (typeof chave !== "string" || !chave.startsWith("client/") || chave.includes("\\")
        || chave.split("/").some(p => p === ".." || p === ".")) {
        throw new Error("Caminho de dados locais inválido.");
    }
    return path.join(raiz, chave);
}
async function listar(prefixo = "client/", sinal) {
    caminho(prefixo);
    const arquivos = [];
    async function visitar(pasta) {
        sinal?.throwIfAborted();
        for (const item of await fs.readdir(caminho(pasta), { withFileTypes: true })) {
            const chave = `${pasta}${item.name}`;
            if (item.isDirectory()) await visitar(`${chave}/`);
            else if (item.isFile() && chave.startsWith(prefixo)) {
                const stat = await fs.stat(caminho(chave));
                arquivos.push({ Key: chave, Size: stat.size, LastModified: stat.mtime });
            }
        }
    }
    // Prefixos S3 podem terminar no meio do nome de uma pasta.
    const pasta = prefixo.slice(0, prefixo.lastIndexOf("/") + 1);
    try { await visitar(pasta); } catch (erro) {
        if (erro.code !== "ENOENT") throw erro;
        // Uma instalação sem o backup não deve parecer um bucket vazio.
        await fs.access(caminho("client/"));
    }
    return arquivos.sort((a, b) => a.Key < b.Key ? -1 : a.Key > b.Key ? 1 : 0);
}
async function executarLocal(comando, opcoes = {}) {
    opcoes.abortSignal?.throwIfAborted();
    const entrada = comando.input;
    if (comando instanceof GetObjectCommand) {
        let arquivo;
        try {
            arquivo = await fs.open(caminho(entrada.Key), "r");
            const { size } = await arquivo.stat();
            let inicio = 0;
            let fim = size - 1;
            if (entrada.Range) {
                const intervalo = /^bytes=(\d*)-(\d*)$/.exec(entrada.Range);
                if (!intervalo || (!intervalo[1] && !intervalo[2])) {
                    throw new Error("Intervalo de leitura local inválido.");
                }
                if (!intervalo[1]) inicio = Math.max(0, size - Number(intervalo[2]));
                else {
                    inicio = Number(intervalo[1]);
                    if (intervalo[2]) fim = Math.min(fim, Number(intervalo[2]));
                }
                if (inicio > fim || inicio >= size) {
                    const erro = new Error("Intervalo fora do arquivo local.");
                    erro.name = "InvalidRange";
                    erro.$metadata = { httpStatusCode: 416 };
                    throw erro;
                }
            }
            // Alertas pede apenas a cauda: não carrega o lote inteiro na memória.
            const dados = Buffer.alloc(Math.max(0, fim - inicio + 1));
            let lidos = 0;
            while (lidos < dados.length) {
                opcoes.abortSignal?.throwIfAborted();
                const { bytesRead } = await arquivo.read(dados, lidos, dados.length - lidos, inicio + lidos);
                if (!bytesRead) throw new Error("Arquivo local alterado durante a leitura.");
                lidos += bytesRead;
            }
            opcoes.abortSignal?.throwIfAborted();
            // Atende tanto consumidores de stream quanto os helpers usados nos models.
            const Body = Readable.from([dados]);
            Body.transformToString = async () => dados.toString("utf8");
            Body.transformToByteArray = async () => dados;
            return { Body, ContentLength: dados.length,
                ...(entrada.Range ? { ContentRange: `bytes ${inicio}-${fim}/${size}` } : {}) };
        } catch (erro) {
            if (erro.code === "ENOENT") { erro.name = "NoSuchKey"; erro.$metadata = { httpStatusCode: 404 }; }
            throw erro;
        } finally {
            await arquivo?.close();
        }
    }
    if (comando instanceof ListObjectsV2Command) {
        const prefixo = entrada.Prefix || "client/";
        const arquivos = await listar(prefixo, opcoes.abortSignal);
        const pastas = new Set();
        const itens = [];
        for (const arquivo of arquivos) {
            const posicao = entrada.Delimiter ? arquivo.Key.indexOf(entrada.Delimiter, prefixo.length) : -1;
            if (posicao >= 0) pastas.add(arquivo.Key.slice(0, posicao + entrada.Delimiter.length));
            else itens.push({ chave: arquivo.Key, arquivo });
        }
        for (const Prefix of pastas) itens.push({ chave: Prefix, pasta: { Prefix } });
        const depois = entrada.ContinuationToken || entrada.StartAfter || "";
        const ordenados = itens.filter(i => i.chave > depois).sort((a, b) => a.chave < b.chave ? -1 : 1);
        const pagina = ordenados.slice(0, entrada.MaxKeys ?? 1000);
        const truncado = ordenados.length > pagina.length;
        return {
            Contents: pagina.filter(i => i.arquivo).map(i => i.arquivo),
            CommonPrefixes: pagina.filter(i => i.pasta).map(i => i.pasta),
            IsTruncated: truncado,
            NextContinuationToken: truncado ? pagina.at(-1)?.chave : undefined
        };
    }
    throw new Error("Operação não suportada pela fonte local.");
}
function criarCliente(opcoes = {}) {
    const cliente = new S3Client(opcoes);
    const enviarS3 = cliente.send.bind(cliente);
    cliente.send = (comando, opcoes) => local() ? executarLocal(comando, opcoes) : enviarS3(comando, opcoes);
    return cliente;
}
module.exports = { local, criarCliente, listar };
