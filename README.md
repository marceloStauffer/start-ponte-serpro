# Ponte Serpro – Start - Tax & Tec

Serviço pequeno que liga a plataforma da Start (STARTrct_v2) ao **Integra Contador** do Serpro.

A plataforma roda na Cloudflare e não consegue apresentar o certificado e-CNPJ na conexão com o Serpro. A ponte guarda o certificado, autentica no Serpro e repassa as consultas. A plataforma chama a ponte com uma chave secreta.

- **Hospedagem:** Google Cloud Run, região São Paulo (`southamerica-east1`). Os dados ficam no Brasil e o serviço desliga quando não há uso.
- **Segredos:** Google Secret Manager. Nada de senha, chave ou certificado no código.
- **Sem dependências externas:** só Node.js.
- **Só leitura:** a ponte aceita Apoiar, Consultar, Emitir e Monitorar. Recusa **Declarar**, para não transmitir declaração em nome do cliente.
- **Sigilo:** o log registra só data, serviço, situação e o CPF/CNPJ mascarado (`70***42`). O conteúdo das respostas nunca vai para o log.

## Rotas

| Rota | O que faz |
| --- | --- |
| `GET /health` | Confere se a ponte está no ar. Não exige chave. |
| `POST /v1/autenticar-teste` | Só autentica no Serpro e responde `{"ok":true}`. É o teste da etapa 1. |
| `POST /v1/Consultar` (e `Apoiar`, `Emitir`, `Monitorar`) | Repassa o pedido ao Integra Contador. |

Todas as rotas `/v1` exigem o cabeçalho `Authorization: Bearer <PONTE_API_KEY>`.

Corpo do pedido:

```json
{ "contribuinte": "11.222.333/0001-81", "idSistema": "SITFIS", "idServico": "…", "versaoSistema": "1.0", "dados": "" }
```

A ponte preenche `contratante` e `autorPedidoDados` com o CNPJ da Start e responde `{ "serproStatus": 200, "resposta": { … } }`.

## Variáveis de ambiente

| Variável | Conteúdo |
| --- | --- |
| `SERPRO_CONSUMER_KEY` | Consumer Key da Área do Cliente Serpro |
| `SERPRO_CONSUMER_SECRET` | Consumer Secret da Área do Cliente Serpro |
| `SERPRO_CERT_PFX` | Certificado e-CNPJ A1 (.pfx) em base64 |
| `SERPRO_CERT_PASSWORD` | Senha do .pfx |
| `PONTE_API_KEY` | Chave que a plataforma usa para chamar a ponte |
| `START_CNPJ` | Opcional. Padrão: 70044172000142 |
| `PONTE_SERVICOS` | Opcional. Lista de serviços liberados, ex.: `SITFIS/*,PAGTOWEB/*`. Vazio = todos (menos Declarar) |

## Testes

```bash
npm test
```

São 16 testes. Eles incluem um servidor HTTPS local que, como o Serpro, só aceita conexão com certificado de cliente, testado também com .pfx no formato antigo.

---

# Como publicar (passo a passo)

**Antes de começar:**

1. O Integra Contador precisa estar contratado na Loja Serpro, com o **Consumer Key** e o **Consumer Secret** em mãos.
2. É preciso uma conta Google com o faturamento ativado no Google Cloud (cartão). O nível gratuito do Cloud Run deve cobrir o uso da Start, mas o Google exige o faturamento ativo.
3. O arquivo do certificado: `MARCELO F STAUFFER LTDA_70044172000142.pfx`.

Todos os comandos são rodados no **Cloud Shell**, o terminal que abre dentro do próprio navegador. Não é preciso instalar nada no computador.

## 1. Criar o projeto

1. Acesse https://console.cloud.google.com e entre com a conta Google da Start.
2. No topo, clique no seletor de projetos › **Novo projeto**. Nome: `start-ponte-serpro`. Clique em **Criar**.
3. Selecione o projeto novo e confira, no menu **Faturamento**, se ele está ligado a uma conta de faturamento.
4. Clique no ícone **Ativar o Cloud Shell** (`>_`), no canto superior direito. Um terminal abre na parte de baixo da tela.
5. Confira se o Cloud Shell está no projeto certo. O comando abaixo deve mostrar o ID do projeto (`start-ponte-serpro`, às vezes com números no fim):

```bash
gcloud config get-value project
```

Se aparecer outro projeto ou nada, rode `gcloud config set project ID_DO_PROJETO`, trocando `ID_DO_PROJETO` pelo ID que aparece no seletor de projetos.

## 2. Enviar os arquivos para o Cloud Shell

1. No Cloud Shell, clique nos três pontos (⋮) › **Fazer upload**. Envie o arquivo `start-ponte-serpro.zip`.
2. Envie também o arquivo do certificado `.pfx`.
3. Cole no Cloud Shell e tecle Enter:

```bash
unzip -o start-ponte-serpro.zip -d start-ponte-serpro && cd start-ponte-serpro
```

## 3. Ativar os serviços do Google

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com
```

## 4. Guardar os segredos

Cada comando abaixo pede o valor com o texto escondido. Cole o valor e tecle Enter. O valor não fica no histórico do terminal.

**Consumer Key:**

```bash
read -rsp "Cole o Consumer Key e tecle Enter: " V && printf '%s' "$V" | gcloud secrets create serpro-consumer-key --data-file=- && unset V
```

**Consumer Secret:**

```bash
read -rsp "Cole o Consumer Secret e tecle Enter: " V && printf '%s' "$V" | gcloud secrets create serpro-consumer-secret --data-file=- && unset V
```

**Senha do certificado:**

```bash
read -rsp "Digite a senha do certificado e tecle Enter: " V && printf '%s' "$V" | gcloud secrets create serpro-cert-password --data-file=- && unset V
```

**Certificado** (lê o arquivo enviado no passo 2 e depois o apaga do Cloud Shell):

```bash
base64 -w0 ~/"MARCELO F STAUFFER LTDA_70044172000142.pfx" | gcloud secrets create serpro-cert-pfx --data-file=- && rm ~/"MARCELO F STAUFFER LTDA_70044172000142.pfx"
```

**Chave da ponte** (gerada aqui; o comando mostra a chave uma vez, para você copiar):

```bash
CHAVE=$(openssl rand -hex 32) && printf '%s' "$CHAVE" | gcloud secrets create ponte-api-key --data-file=- && echo "PONTE_API_KEY = $CHAVE"
```

Copie a chave que aparecer. Ela vai para os segredos do Lovable no passo 7.

## 5. Dar acesso aos segredos

```bash
PROJETO=$(gcloud config get-value project)
gcloud iam service-accounts create ponte-serpro --display-name="Ponte Serpro"
gcloud projects add-iam-policy-binding "$PROJETO" --member="serviceAccount:ponte-serpro@$PROJETO.iam.gserviceaccount.com" --role="roles/secretmanager.secretAccessor"
```

## 6. Publicar

```bash
PROJETO=$(gcloud config get-value project)
gcloud run deploy ponte-serpro --source . --region southamerica-east1 --service-account "ponte-serpro@$PROJETO.iam.gserviceaccount.com" --allow-unauthenticated --min-instances 0 --max-instances 2 --memory 256Mi --set-secrets "SERPRO_CONSUMER_KEY=serpro-consumer-key:latest,SERPRO_CONSUMER_SECRET=serpro-consumer-secret:latest,SERPRO_CERT_PFX=serpro-cert-pfx:latest,SERPRO_CERT_PASSWORD=serpro-cert-password:latest,PONTE_API_KEY=ponte-api-key:latest"
```

Se o Cloud Shell perguntar se pode criar um repositório no Artifact Registry, responda `Y`. No fim, ele mostra o endereço da ponte (`Service URL`), algo como `https://ponte-serpro-xxxxx.southamerica-east1.run.app`.

`--allow-unauthenticated` deixa o endereço acessível pela internet, mas só `/health` funciona sem a chave da ponte.

## 7. Testar (etapa 1 do plano)

```bash
URL=$(gcloud run services describe ponte-serpro --region southamerica-east1 --format='value(status.url)')
curl -s -X POST "$URL/v1/autenticar-teste" -H "Authorization: Bearer $CHAVE"
```

Se você fechou o Cloud Shell depois do passo 4, recupere a chave antes do teste: `CHAVE=$(gcloud secrets versions access latest --secret=ponte-api-key)`.

- `{"ok":true,"validadeSegundos":…}`: a autenticação no Serpro funcionou. A etapa 1 está concluída.
- `Serpro recusou a autenticação (HTTP 401)`: confira o Consumer Key e o Consumer Secret.
- Erro de certificado: veja os logs em Cloud Run › ponte-serpro › Registros. A mensagem diz se é senha errada ou formato do .pfx.

Depois do teste, cadastre nos segredos do Lovable Cloud (projeto STARTrct_v2):

- `PONTE_URL`: o endereço da ponte (o `Service URL`)
- `PONTE_API_KEY`: a chave gerada no passo 4

E apague do Lovable os segredos `SERPRO_CERT_PFX` e `SERPRO_CERT_PASSWORD`. Eles passam a existir só no Google, e o certificado fica guardado num lugar só.

## Testar os códigos dos serviços

O script `scripts/testar-servicos.sh` chama os serviços da fase 1 usando a própria Start como contribuinte (não precisa de procuração). Mostra só a situação e as mensagens do Serpro, sem os dados fiscais. Cada chamada é cobrada pelo Serpro.

```bash
bash scripts/testar-servicos.sh
```

**Atenção:** a ponte e a plataforma nunca devem abrir o detalhe de uma mensagem da caixa postal. Abrir o detalhe registra a ciência do contribuinte e pode iniciar a contagem de prazo de uma intimação. A plataforma só lista as mensagens e avisa das novas.

## Atualizar a ponte

Envie o zip novo para o Cloud Shell e repita os passos 2 (o unzip) e 6.

## Renovar o certificado

Quando o e-CNPJ A1 for renovado:

```bash
base64 -w0 ~/"NOVO_ARQUIVO.pfx" | gcloud secrets versions add serpro-cert-pfx --data-file=- && rm ~/"NOVO_ARQUIVO.pfx"
read -rsp "Senha do certificado novo: " V && printf '%s' "$V" | gcloud secrets versions add serpro-cert-password --data-file=- && unset V
gcloud run services update ponte-serpro --region southamerica-east1 --update-env-vars CERT_RENOVADO=$(date +%Y%m%d)
```

O último comando cria uma versão nova da ponte, que passa a ler o certificado novo.
