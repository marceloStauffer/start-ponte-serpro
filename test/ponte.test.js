import { test } from "node:test";
import assert from "node:assert/strict";
import { lerServicosPermitidos } from "../src/config.js";
import { identificar, criarClienteSerpro } from "../src/serpro.js";
import { criarApp, chaveConfere, servicoPermitido, mascarar, lerTempoEspera } from "../src/app.js";

const configBase = {
  chavePonte: "chave-de-teste-123",
  consumerKey: "ck",
  consumerSecret: "cs",
  pfx: Buffer.alloc(0),
  senhaCertificado: "",
  cnpjContratante: "70044172000142",
  urlAutenticacao: "https://auth.teste/authenticate",
  urlGateway: "https://gw.teste/integra-contador/v1",
  servicosPermitidos: [],
  timeoutMs: 1000,
};

function transporteFalso(respostas) {
  const chamadas = [];
  const fn = async (req) => {
    chamadas.push(req);
    const r = respostas.shift();
    if (!r) throw new Error("Chamada não esperada");
    return r;
  };
  fn.chamadas = chamadas;
  return fn;
}

const tokenOk = { status: 200, body: JSON.stringify({ access_token: "AT", jwt_token: "JWT", expires_in: 3600 }) };

test("identifica CPF, CNPJ numérico e alfanumérico", () => {
  assert.deepEqual(identificar("529.982.247-25"), { numero: "52998224725", tipo: 1 });
  assert.deepEqual(identificar("70.044.172/0001-42"), { numero: "70044172000142", tipo: 2 });
  assert.deepEqual(identificar("12.abc.345/01de-35"), { numero: "12ABC34501DE35", tipo: 2 });
  assert.equal(identificar("123"), null);
});

test("lê a lista de serviços liberados", () => {
  assert.deepEqual(lerServicosPermitidos("sitfis/*, pagtoweb/pagamentos71"), [
    { sistema: "SITFIS", servico: "*" },
    { sistema: "PAGTOWEB", servico: "PAGAMENTOS71" },
  ]);
  const lista = lerServicosPermitidos("SITFIS/*,PAGTOWEB/PAGAMENTOS71");
  assert.equal(servicoPermitido(lista, "sitfis", "QUALQUER"), true);
  assert.equal(servicoPermitido(lista, "PAGTOWEB", "OUTRO"), false);
  assert.equal(servicoPermitido([], "X", "Y"), true);
});

test("confere a chave sem aceitar vazia", () => {
  assert.equal(chaveConfere("abc", "abc"), true);
  assert.equal(chaveConfere("abd", "abc"), false);
  assert.equal(chaveConfere("", ""), false);
});

test("mascara o documento no log", () => {
  assert.equal(mascarar("70044172000142"), "70***42");
});

test("autentica com Basic, Role-Type e client_credentials", async () => {
  const t = transporteFalso([tokenOk]);
  const s = criarClienteSerpro(configBase, { transporte: t });
  const r = await s.autenticar();
  assert.equal(r.expiraEmSegundos, 3600);
  const req = t.chamadas[0];
  assert.equal(req.url, configBase.urlAutenticacao);
  assert.equal(req.headers.Authorization, `Basic ${Buffer.from("ck:cs").toString("base64")}`);
  assert.equal(req.headers["Role-Type"], "TERCEIROS");
  assert.equal(req.body, "grant_type=client_credentials");
});

test("monta o pedido com a Start como contratante e reaproveita o token", async () => {
  const t = transporteFalso([tokenOk, { status: 200, body: "{}" }, { status: 200, body: "{}" }]);
  const s = criarClienteSerpro(configBase, { transporte: t });
  await s.chamar("Consultar", { contribuinte: "11.222.333/0001-81", idSistema: "SITFIS", idServico: "X", dados: { a: 1 } });
  await s.chamar("Consultar", { contribuinte: "11222333000181", idSistema: "SITFIS", idServico: "X", dados: "" });
  assert.equal(t.chamadas.length, 3, "um token para as duas consultas");
  const req = t.chamadas[1];
  assert.equal(req.url, "https://gw.teste/integra-contador/v1/Consultar");
  assert.equal(req.headers.Authorization, "Bearer AT");
  assert.equal(req.headers.jwt_token, "JWT");
  const corpo = JSON.parse(req.body);
  assert.deepEqual(corpo.contratante, { numero: "70044172000142", tipo: 2 });
  assert.deepEqual(corpo.autorPedidoDados, corpo.contratante);
  assert.deepEqual(corpo.contribuinte, { numero: "11222333000181", tipo: 2 });
  assert.equal(corpo.pedidoDados.dados, '{"a":1}');
  assert.equal(corpo.pedidoDados.versaoSistema, "1.0");
});

test("renova o token e repete uma vez quando o Serpro responde 401", async () => {
  const t = transporteFalso([tokenOk, { status: 401, body: "" }, tokenOk, { status: 200, body: '{"ok":1}' }]);
  const s = criarClienteSerpro(configBase, { transporte: t });
  const r = await s.chamar("Consultar", { contribuinte: "52998224725", idSistema: "S", idServico: "X" });
  assert.equal(r.status, 200);
  assert.equal(t.chamadas.length, 4);
});

test("renova o token perto do vencimento", async () => {
  let agora = 0;
  const t = transporteFalso([tokenOk, { status: 200, body: "{}" }, tokenOk, { status: 200, body: "{}" }]);
  const s = criarClienteSerpro(configBase, { transporte: t, agora: () => agora });
  await s.chamar("Consultar", { contribuinte: "52998224725", idSistema: "S", idServico: "X" });
  agora = 3500 * 1000; // passou de 3600 - 120 segundos
  await s.chamar("Consultar", { contribuinte: "52998224725", idSistema: "S", idServico: "X" });
  assert.equal(t.chamadas.length, 4);
});

test("erro de autenticação do Serpro vira 502", async () => {
  const t = transporteFalso([{ status: 401, body: "" }]);
  const s = criarClienteSerpro(configBase, { transporte: t });
  await assert.rejects(() => s.autenticar(), (e) => e.status === 502);
});

test("erro de autenticação mostra o motivo do Serpro, sem tokens", async () => {
  const corpo = JSON.stringify({ error: "invalid_request", error_description: "Certificado não informado", access_token: "SEGREDO" });
  const t = transporteFalso([{ status: 400, body: corpo }]);
  const s = criarClienteSerpro(configBase, { transporte: t });
  await assert.rejects(
    () => s.autenticar(),
    (e) => e.message.includes("HTTP 400") && e.message.includes("Certificado não informado") && !e.message.includes("SEGREDO"),
  );
});

// ---------- servidor HTTP ----------

async function subir(app) {
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  const { port } = app.address();
  return { url: `http://127.0.0.1:${port}`, fechar: () => new Promise((r) => app.close(r)) };
}

function serproFalso() {
  const chamadas = [];
  return {
    chamadas,
    autenticar: async () => ({ expiraEmSegundos: 3600 }),
    chamar: async (op, pedido) => {
      chamadas.push({ op, pedido });
      return { status: 200, body: JSON.stringify({ status: 200, dados: "ok" }) };
    },
  };
}

test("servidor: health aberto, resto exige a chave", async () => {
  const logs = [];
  const srv = await subir(criarApp({ config: configBase, serpro: serproFalso(), log: (o) => logs.push(o) }));
  try {
    assert.equal((await fetch(`${srv.url}/health`)).status, 200);
    assert.equal((await fetch(`${srv.url}/v1/Consultar`, { method: "POST" })).status, 401);
    const r = await fetch(`${srv.url}/v1/autenticar-teste`, {
      method: "POST",
      headers: { Authorization: "Bearer chave-de-teste-123" },
    });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, validadeSegundos: 3600 });
  } finally {
    await srv.fechar();
  }
});

test("servidor: repassa a consulta, bloqueia Declarar e não loga o documento inteiro", async () => {
  const logs = [];
  const serpro = serproFalso();
  const srv = await subir(criarApp({ config: configBase, serpro, log: (o) => logs.push(o) }));
  const h = { Authorization: "Bearer chave-de-teste-123", "Content-Type": "application/json" };
  try {
    const pedido = { contribuinte: "70044172000142", idSistema: "SITFIS", idServico: "X", dados: "" };
    const r = await fetch(`${srv.url}/v1/Consultar`, { method: "POST", headers: h, body: JSON.stringify(pedido) });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.serproStatus, 200);
    assert.equal(serpro.chamadas[0].op, "Consultar");

    const d = await fetch(`${srv.url}/v1/Declarar`, { method: "POST", headers: h, body: JSON.stringify(pedido) });
    assert.equal(d.status, 403);

    const faltando = await fetch(`${srv.url}/v1/Consultar`, { method: "POST", headers: h, body: "{}" });
    assert.equal(faltando.status, 400);

    const texto = JSON.stringify(logs);
    assert.ok(!texto.includes("70044172000142"), "o log não pode ter o CNPJ inteiro");
    assert.ok(texto.includes("70***42"));
  } finally {
    await srv.fechar();
  }
});

test("lê o tempo de espera do ETag", () => {
  assert.equal(lerTempoEspera('"tempoEspera:4000"'), 4000);
  assert.equal(lerTempoEspera("tempoEspera: 2500"), 2500);
  assert.equal(lerTempoEspera(undefined), undefined);
});

test("servidor: repassa 204 com ETag e tempo de espera", async () => {
  const serpro = {
    autenticar: async () => ({ expiraEmSegundos: 3600 }),
    chamar: async () => ({ status: 204, headers: { etag: '"tempoEspera:4000"' }, body: "" }),
  };
  const srv = await subir(criarApp({ config: configBase, serpro, log: () => {} }));
  try {
    const r = await fetch(`${srv.url}/v1/Emitir`, {
      method: "POST",
      headers: { Authorization: "Bearer chave-de-teste-123", "Content-Type": "application/json" },
      body: JSON.stringify({ contribuinte: "70044172000142", idSistema: "SITFIS", idServico: "X" }),
    });
    const j = await r.json();
    assert.equal(j.serproStatus, 204);
    assert.equal(j.tempoEsperaMs, 4000);
    assert.equal(j.etag, '"tempoEspera:4000"');
    assert.equal(j.resposta, null);
  } finally {
    await srv.fechar();
  }
});

test("servidor: respeita a lista de serviços liberados", async () => {
  const config = { ...configBase, servicosPermitidos: lerServicosPermitidos("SITFIS/*") };
  const srv = await subir(criarApp({ config, serpro: serproFalso(), log: () => {} }));
  const h = { Authorization: "Bearer chave-de-teste-123", "Content-Type": "application/json" };
  try {
    const ok = { contribuinte: "52998224725", idSistema: "SITFIS", idServico: "X" };
    const bloqueado = { contribuinte: "52998224725", idSistema: "PGDASD", idServico: "X" };
    assert.equal((await fetch(`${srv.url}/v1/Emitir`, { method: "POST", headers: h, body: JSON.stringify(ok) })).status, 200);
    assert.equal(
      (await fetch(`${srv.url}/v1/Consultar`, { method: "POST", headers: h, body: JSON.stringify(bloqueado) })).status,
      403,
    );
  } finally {
    await srv.fechar();
  }
});
