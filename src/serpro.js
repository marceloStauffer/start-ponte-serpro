// Cliente do Integra Contador: autentica com o certificado e-CNPJ (mTLS),
// guarda o token enquanto vale e repete a chamada uma vez se o token vencer.

import https from "node:https";

/** Faz uma requisição HTTPS com o agente que apresenta o certificado. */
export function requisicaoHttps({ url, method = "POST", headers = {}, body = "", agent, timeoutMs = 30000 }) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers, agent, timeout: timeoutMs }, (res) => {
      const partes = [];
      res.on("data", (c) => partes.push(c));
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(partes).toString("utf8") }),
      );
    });
    req.on("timeout", () => req.destroy(new Error("Tempo esgotado na chamada ao Serpro.")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

/** Resume a mensagem de erro do Serpro (até 300 caracteres), sem tokens. */
export function resumirErro(corpo) {
  const texto = String(corpo ?? "")
    .replace(/"(access_token|jwt_token|refresh_token)"\s*:\s*"[^"]*"/g, '"$1":"***"')
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return texto.length > 300 ? `${texto.slice(0, 300)}…` : texto;
}

export function criarAgente(config) {
  return new https.Agent({
    pfx: config.pfx,
    passphrase: config.senhaCertificado,
    keepAlive: true,
    ...(config.caExtra ? { ca: config.caExtra } : {}),
  });
}

/** 11 dígitos = CPF (tipo 1); 14 caracteres = CNPJ, numérico ou alfanumérico (tipo 2). */
export function identificar(numero) {
  const n = String(numero ?? "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  if (/^\d{11}$/.test(n)) return { numero: n, tipo: 1 };
  if (/^[0-9A-Z]{12}\d{2}$/.test(n)) return { numero: n, tipo: 2 };
  return null;
}

export function criarClienteSerpro(config, { transporte = requisicaoHttps, agora = () => Date.now() } = {}) {
  const agent = criarAgente(config);
  let tokens = null; // { accessToken, jwtToken, expiraEm }

  async function autenticar() {
    const basic = Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString("base64");
    const res = await transporte({
      url: config.urlAutenticacao,
      method: "POST",
      agent,
      timeoutMs: config.timeoutMs,
      headers: {
        Authorization: `Basic ${basic}`,
        "Role-Type": "TERCEIROS",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    if (res.status !== 200) {
      // A resposta de erro da autenticação não traz dados fiscais; mostra o motivo para o diagnóstico.
      const motivo = resumirErro(res.body);
      throw Object.assign(
        new Error(`Serpro recusou a autenticação (HTTP ${res.status})${motivo ? `: ${motivo}` : "."}`),
        { status: 502 },
      );
    }
    let dados;
    try {
      dados = JSON.parse(res.body);
    } catch {
      throw Object.assign(new Error("Resposta de autenticação do Serpro inválida."), { status: 502 });
    }
    const accessToken = dados.access_token;
    const jwtToken = dados.jwt_token;
    if (!accessToken || !jwtToken) {
      throw Object.assign(new Error("O Serpro não devolveu os tokens esperados."), { status: 502 });
    }
    const validadeS = Number(dados.expires_in) || 3600;
    // Renova 2 minutos antes do vencimento.
    tokens = { accessToken, jwtToken, expiraEm: agora() + Math.max(validadeS - 120, 30) * 1000 };
    return { expiraEmSegundos: validadeS };
  }

  async function garantirToken() {
    if (!tokens || agora() >= tokens.expiraEm) await autenticar();
    return tokens;
  }

  async function chamar(operacao, pedido) {
    const contribuinte = identificar(pedido.contribuinte);
    if (!contribuinte) throw Object.assign(new Error("CPF ou CNPJ do contribuinte inválido."), { status: 400 });
    const contratante = { numero: config.cnpjContratante, tipo: 2 };
    const corpo = JSON.stringify({
      contratante,
      autorPedidoDados: contratante,
      contribuinte,
      pedidoDados: {
        idSistema: pedido.idSistema,
        idServico: pedido.idServico,
        versaoSistema: pedido.versaoSistema || "1.0",
        dados: typeof pedido.dados === "string" ? pedido.dados : JSON.stringify(pedido.dados ?? ""),
      },
    });

    const enviar = async () => {
      const t = await garantirToken();
      return transporte({
        url: `${config.urlGateway}/${operacao}`,
        method: "POST",
        agent,
        timeoutMs: config.timeoutMs,
        headers: {
          Authorization: `Bearer ${t.accessToken}`,
          jwt_token: t.jwtToken,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: corpo,
      });
    };

    let res = await enviar();
    if (res.status === 401) {
      tokens = null; // token vencido ou revogado: autentica de novo e repete uma vez
      res = await enviar();
    }
    return res;
  }

  return { autenticar, chamar, _tokens: () => tokens };
}
