// Servidor HTTP da ponte. Recebe pedidos só da plataforma da Start (chave secreta),
// confere o pedido e repassa ao Integra Contador. Não registra dados fiscais nos logs.

import http from "node:http";
import crypto from "node:crypto";
import { OPERACOES_PERMITIDAS } from "./config.js";

const LIMITE_CORPO = 64 * 1024;

function responder(res, status, objeto) {
  const corpo = JSON.stringify(objeto);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(corpo);
}

export function chaveConfere(recebida, esperada) {
  const a = crypto.createHash("sha256").update(String(recebida ?? "")).digest();
  const b = crypto.createHash("sha256").update(String(esperada ?? "")).digest();
  return crypto.timingSafeEqual(a, b) && String(esperada ?? "").length > 0;
}

export function servicoPermitido(lista, idSistema, idServico) {
  if (!lista.length) return true;
  const s = String(idSistema ?? "").toUpperCase();
  const v = String(idServico ?? "").toUpperCase();
  return lista.some((p) => p.sistema === s && (p.servico === "*" || p.servico === v));
}

function lerCorpo(req) {
  return new Promise((resolve, reject) => {
    let tamanho = 0;
    const partes = [];
    req.on("data", (c) => {
      tamanho += c.length;
      if (tamanho > LIMITE_CORPO) {
        reject(Object.assign(new Error("Pedido grande demais."), { status: 413 }));
        req.destroy();
        return;
      }
      partes.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(partes).toString("utf8")));
    req.on("error", reject);
  });
}

/** Lê o tempo de espera do ETag do Serpro, no formato "tempoEspera:4000" (milissegundos). */
export function lerTempoEspera(etag) {
  const m = String(etag ?? "").match(/tempoEspera\s*:\s*(\d+)/i);
  return m ? Number(m[1]) : undefined;
}

/** Mostra só o começo e o fim do documento, para o log não expor o CPF/CNPJ inteiro. */
export function mascarar(numero) {
  const n = String(numero ?? "").replace(/[^0-9A-Za-z]/g, "");
  return n.length < 6 ? "***" : `${n.slice(0, 2)}***${n.slice(-2)}`;
}

export function criarApp({ config, serpro, log = (o) => console.log(JSON.stringify(o)) }) {
  return http.createServer(async (req, res) => {
    const inicio = Date.now();
    const url = new URL(req.url ?? "/", "http://ponte");
    const registro = { ts: new Date().toISOString(), metodo: req.method, rota: url.pathname };
    try {
      if (req.method === "GET" && url.pathname === "/health") {
        return responder(res, 200, { ok: true });
      }

      const auth = String(req.headers.authorization ?? "");
      const chave = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      if (!chaveConfere(chave, config.chavePonte)) {
        registro.status = 401;
        return responder(res, 401, { erro: "Não autorizado." });
      }

      // Teste da etapa 1: só autentica no Serpro, sem consultar nenhum contribuinte.
      if (req.method === "POST" && url.pathname === "/v1/autenticar-teste") {
        const r = await serpro.autenticar();
        registro.status = 200;
        return responder(res, 200, { ok: true, validadeSegundos: r.expiraEmSegundos });
      }

      const m = url.pathname.match(/^\/v1\/(Apoiar|Consultar|Emitir|Monitorar|Declarar)$/);
      if (req.method !== "POST" || !m) {
        registro.status = 404;
        return responder(res, 404, { erro: "Rota não encontrada." });
      }
      const operacao = m[1];
      if (!OPERACOES_PERMITIDAS.includes(operacao)) {
        registro.status = 403;
        return responder(res, 403, { erro: "A ponte não transmite declarações." });
      }

      let pedido;
      try {
        pedido = JSON.parse(await lerCorpo(req));
      } catch (e) {
        if (e.status) throw e;
        registro.status = 400;
        return responder(res, 400, { erro: "JSON inválido." });
      }
      if (!pedido?.idSistema || !pedido?.idServico || !pedido?.contribuinte) {
        registro.status = 400;
        return responder(res, 400, { erro: "Informe contribuinte, idSistema e idServico." });
      }
      if (!servicoPermitido(config.servicosPermitidos, pedido.idSistema, pedido.idServico)) {
        registro.status = 403;
        return responder(res, 403, { erro: "Serviço não liberado na ponte." });
      }

      Object.assign(registro, {
        operacao,
        idSistema: pedido.idSistema,
        idServico: pedido.idServico,
        contribuinte: mascarar(pedido.contribuinte),
      });
      const r = await serpro.chamar(operacao, pedido);
      registro.status = r.status;
      registro.serproStatus = r.status;
      let corpo = null;
      if (r.body) {
        try {
          corpo = JSON.parse(r.body);
        } catch {
          corpo = { bruto: r.body };
        }
      }
      // Serviços assíncronos (ex.: SITFIS) respondem 204 e informam a espera no ETag ("tempoEspera:4000").
      const etag = r.headers?.etag ? String(r.headers.etag) : undefined;
      const tempoEsperaMs = lerTempoEspera(etag);
      // Repassa a resposta do Serpro como veio, com o status HTTP original.
      return responder(res, 200, {
        serproStatus: r.status,
        ...(etag ? { etag } : {}),
        ...(tempoEsperaMs !== undefined ? { tempoEsperaMs } : {}),
        resposta: corpo,
      });
    } catch (e) {
      const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 502;
      registro.status = status;
      registro.erro = e.message;
      return responder(res, status, { erro: e.message || "Falha na ponte." });
    } finally {
      registro.ms = Date.now() - inicio;
      if (url.pathname !== "/health") log(registro);
    }
  });
}
