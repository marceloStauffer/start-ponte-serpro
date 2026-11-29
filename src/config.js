// Configuração da ponte, lida das variáveis de ambiente (segredos do Cloud Run).
// Nenhum valor secreto tem padrão no código.

const OPERACOES_PERMITIDAS = ["Apoiar", "Consultar", "Emitir", "Monitorar"];

function obrigatoria(env, nome) {
  const valor = env[nome];
  if (!valor || !String(valor).trim()) throw new Error(`Variável de ambiente ausente: ${nome}`);
  return String(valor).trim();
}

/** Lê "SISTEMA/SERVICO" ou "SISTEMA/*", separados por vírgula. Vazio = nenhuma restrição. */
export function lerServicosPermitidos(texto) {
  return String(texto ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
    .map((s) => {
      const [sistema, servico = "*"] = s.split("/");
      return { sistema, servico };
    });
}

export function carregarConfig(env = process.env) {
  const pfxBase64 = obrigatoria(env, "SERPRO_CERT_PFX").replace(/\s+/g, "");
  return {
    porta: Number(env.PORT || 8080),
    chavePonte: obrigatoria(env, "PONTE_API_KEY"),
    consumerKey: obrigatoria(env, "SERPRO_CONSUMER_KEY"),
    consumerSecret: obrigatoria(env, "SERPRO_CONSUMER_SECRET"),
    pfx: Buffer.from(pfxBase64, "base64"),
    senhaCertificado: obrigatoria(env, "SERPRO_CERT_PASSWORD"),
    // CNPJ da Start: contrata o serviço e é a procuradora dos clientes.
    cnpjContratante: String(env.START_CNPJ || "70044172000142").replace(/[^0-9A-Za-z]/g, "").toUpperCase(),
    urlAutenticacao: env.SERPRO_AUTH_URL || "https://autenticacao.sapi.serpro.gov.br/authenticate",
    urlGateway: (env.SERPRO_GATEWAY_URL || "https://gateway.apiserpro.serpro.gov.br/integra-contador/v1").replace(/\/+$/, ""),
    servicosPermitidos: lerServicosPermitidos(env.PONTE_SERVICOS),
    caExtra: env.SERPRO_CA_PEM || undefined,
    timeoutMs: Number(env.PONTE_TIMEOUT_MS || 30000),
  };
}

export { OPERACOES_PERMITIDAS };
