#!/usr/bin/env bash
# Testa os códigos dos serviços da fase 1 usando a própria Start como contribuinte
# (dados dela mesma: não precisa de procuração). Mostra só a situação e as mensagens
# do Serpro, nunca o conteúdo dos dados fiscais. Cada chamada é cobrada pelo Serpro (centavos).
#
# Uso no Cloud Shell:  bash scripts/testar-servicos.sh
set -uo pipefail

REGIAO=southamerica-east1
CNPJ_START=70044172000142
URL=${URL:-$(gcloud run services describe ponte-serpro --region "$REGIAO" --format='value(status.url)')}
CHAVE=${CHAVE:-$(gcloud secrets versions access latest --secret=ponte-api-key)}

chamar() {
  local nome="$1" operacao="$2" sistema="$3" servico="$4" versao="$5" dados="$6"
  local corpo
  corpo=$(jq -cn --arg c "$CNPJ_START" --arg s "$sistema" --arg v "$servico" --arg ver "$versao" --arg d "$dados" \
    '{contribuinte:$c, idSistema:$s, idServico:$v, versaoSistema:$ver, dados:$d}')
  local resp
  resp=$(curl -s -X POST "$URL/v1/$operacao" -H "Authorization: Bearer $CHAVE" -H "Content-Type: application/json" -d "$corpo")
  echo "=== $nome ($operacao $sistema/$servico v$versao)"
  echo "$resp" | jq -c '{
      serproStatus,
      tempoEsperaMs,
      erro,
      mensagens: (.resposta.mensagens // null),
      tamanhoDosDados: ((.resposta.dados // "") | tostring | length)
    }' 2>/dev/null || echo "$resp" | head -c 400
  echo
}

HOJE=$(date +%Y-%m-%d)
INICIO=$(date -d "-11 months" +%Y-%m-01)

chamar "Situação fiscal: pedir protocolo" Apoiar SITFIS SOLICITARPROTOCOLO91 2.0 ""
chamar "Pagamentos: listar" Consultar PAGTOWEB PAGAMENTOS71 1.0 \
  "{\"intervaloDataArrecadacao\":{\"dataInicial\":\"$INICIO\",\"dataFinal\":\"$HOJE\"},\"primeiroDaPagina\":0,\"tamanhoDaPagina\":10}"
chamar "Caixa postal: há mensagem nova?" Monitorar CAIXAPOSTAL INNOVAMSG63 1.0 ""
chamar "Caixa postal: listar mensagens (sem abrir)" Consultar CAIXAPOSTAL MSGCONTRIBUINTE61 1.0 ""
