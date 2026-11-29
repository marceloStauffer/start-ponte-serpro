// Teste de ponta a ponta do certificado de cliente: um servidor HTTPS local que,
// como o Serpro, só aceita a conexão com certificado. Gera as chaves com o openssl.

import { test } from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { criarClienteSerpro, requisicaoHttps, criarAgente } from "../src/serpro.js";

function temOpenssl() {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function gerarCertificados(legado) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ponte-mtls-"));
  const o = (...args) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
  o("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "1", "-subj", "/CN=CA Teste");
  o("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "srv.key", "-out", "srv.csr", "-subj", "/CN=localhost");
  fs.writeFileSync(path.join(dir, "srv.ext"), "subjectAltName=DNS:localhost,IP:127.0.0.1\n");
  o("x509", "-req", "-in", "srv.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "srv.pem", "-days", "1", "-extfile", "srv.ext");
  o("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "cli.key", "-out", "cli.csr", "-subj", "/CN=MARCELO F STAUFFER LTDA:70044172000142");
  o("x509", "-req", "-in", "cli.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "cli.pem", "-days", "1");
  const exportar = ["pkcs12", "-export", "-inkey", "cli.key", "-in", "cli.pem", "-out", "cli.pfx", "-passout", "pass:senha-teste"];
  // Formato antigo (RC2/3DES), comum em certificados exportados pelo Windows.
  if (legado) exportar.push("-legacy");
  o(...exportar);
  const ler = (f) => fs.readFileSync(path.join(dir, f));
  return { ca: ler("ca.pem"), srvKey: ler("srv.key"), srvCert: ler("srv.pem"), pfx: ler("cli.pfx") };
}

async function servidorQueExigeCertificado(c) {
  const vistos = [];
  const srv = https.createServer(
    { key: c.srvKey, cert: c.srvCert, ca: c.ca, requestCert: true, rejectUnauthorized: true },
    (req, res) => {
      const cert = req.socket.getPeerCertificate();
      vistos.push({ url: req.url, cn: cert?.subject?.CN, auth: req.headers.authorization });
      let corpo = "";
      req.on("data", (d) => (corpo += d));
      req.on("end", () => {
        res.setHeader("Content-Type", "application/json");
        if (req.url === "/authenticate") {
          res.end(JSON.stringify({ access_token: "AT", jwt_token: "JWT", expires_in: 3600 }));
        } else {
          res.end(JSON.stringify({ status: 200, dados: "{}", eco: JSON.parse(corpo).contribuinte }));
        }
      });
    },
  );
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { srv, vistos, porta: srv.address().port };
}

for (const legado of [false, true]) {
  test(`mTLS com .pfx e senha${legado ? " (formato antigo -legacy)" : ""}`, { skip: !temOpenssl() }, async () => {
    const c = gerarCertificados(legado);
    const { srv, vistos, porta } = await servidorQueExigeCertificado(c);
    try {
      const config = {
        consumerKey: "ck",
        consumerSecret: "cs",
        pfx: c.pfx,
        senhaCertificado: "senha-teste",
        cnpjContratante: "70044172000142",
        urlAutenticacao: `https://localhost:${porta}/authenticate`,
        urlGateway: `https://localhost:${porta}/integra-contador/v1`,
        caExtra: c.ca,
        timeoutMs: 5000,
      };
      const s = criarClienteSerpro(config);
      const r = await s.chamar("Consultar", { contribuinte: "52998224725", idSistema: "SITFIS", idServico: "X" });
      assert.equal(r.status, 200);
      assert.equal(vistos.length, 2);
      assert.equal(vistos[0].cn, "MARCELO F STAUFFER LTDA:70044172000142");
      assert.equal(vistos[1].url, "/integra-contador/v1/Consultar");
      assert.equal(vistos[1].auth, "Bearer AT");
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });
}

test("sem certificado o servidor recusa a conexão", { skip: !temOpenssl() }, async () => {
  const c = gerarCertificados(false);
  const { srv, porta } = await servidorQueExigeCertificado(c);
  try {
    await assert.rejects(() =>
      requisicaoHttps({ url: `https://localhost:${porta}/authenticate`, agent: new https.Agent({ ca: c.ca }), body: "x" }),
    );
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test("senha errada do certificado é detectada", { skip: !temOpenssl() }, () => {
  const c = gerarCertificados(false);
  const agent = criarAgente({ pfx: c.pfx, senhaCertificado: "errada" });
  assert.throws(() => https.request("https://localhost:1/", { agent }).end());
});
