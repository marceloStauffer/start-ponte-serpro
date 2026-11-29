// Ponto de entrada: carrega a configuração, confere o certificado e sobe o servidor.

import tls from "node:tls";
import { carregarConfig } from "./config.js";
import { criarClienteSerpro } from "./serpro.js";
import { criarApp } from "./app.js";

const config = carregarConfig();

// Confere o certificado na subida: senha errada ou formato antigo param a ponte com uma mensagem clara.
try {
  tls.createSecureContext({ pfx: config.pfx, passphrase: config.senhaCertificado });
} catch (e) {
  console.error(
    JSON.stringify({
      erro: "Não foi possível abrir o certificado e-CNPJ.",
      detalhe: e.message,
      dica: "Confira SERPRO_CERT_PASSWORD. Se o detalhe falar em 'unsupported', exporte o .pfx de novo com criptografia AES256-SHA256.",
    }),
  );
  process.exit(1);
}

const serpro = criarClienteSerpro(config);
const app = criarApp({ config, serpro });
app.listen(config.porta, () => {
  console.log(JSON.stringify({ msg: "Ponte Serpro no ar", porta: config.porta }));
});
