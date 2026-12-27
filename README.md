# JobWatcher

Monitor automático das vagas abertas na **Inside Systems** com persistência em SQLite, detecção de novas oportunidades, notificação pelo Telegram e agendamento configurável.

A única fonte de dados é a página pública de carreiras da Inside Systems, renderizada em navegador real:

- **URL padrão:** `https://talentus.insidesistemas.ai/carreiras`
- **Arquitetura:** Playwright renderiza a página e o Cheerio interpreta o HTML renderizado; nenhuma API, endpoint interno ou fonte alternativa é consultado.
- **Persistência:** SQLite com migração não destrutiva (schema v2), vagas ausentes viram `unavailable` e nunca são apagadas.
- **Notificações:** Telegram com estados `pending`, `sent`, `failed` e `not_required`, confirmação estrita por `ok === true` e retry automático.

> **Situação validada em 27/12/2026:** a extração real pela página pública encontrou **8 vagas** (títulos, URLs `/vaga/<token>`, descrições, localização, modalidade e tipo de contratação), e a segunda leitura registrou **0 vagas novas e 0 duplicatas**. A suíte tem **232 testes passando**. Como o Telegram não estava configurado, as 8 notificações permaneceram em `pending`, com a mensagem completa registrada no log. O Chromium headless padrão (no host e no container Docker) recebeu desafio/bloqueio HTTP 403 da proteção do site e falhou de forma segura, sem alterar vagas e com diagnóstico salvo; por isso a extração real no host foi validada conectando o Playwright a um Chromium convencional iniciado pelo usuário via `BROWSER_CDP_URL`.

## Sumário

- [Como funciona](#como-funciona)
- [Fonte e decisões de investigação](#fonte-e-decisões-de-investigação)
- [Estrutura do projeto](#estrutura-do-projeto)
- [Requisitos](#requisitos)
- [Instalação e configuração](#instalação-e-configuração)
- [Telegram](#telegram)
- [Execução local](#execução-local)
- [Regras de negócio](#regras-de-negócio)
- [Banco de dados](#banco-de-dados)
- [Docker](#docker)
- [Testes](#testes)
- [Resultados da validação](#resultados-da-validação)
- [Limitações e pendências](#limitações-e-pendências)
- [Adicionando outra fonte](#adicionando-outra-fonte)

## Como funciona

A cada verificação o JobWatcher:

1. Abre a página pública de carreiras (`TARGET_URL`) no Playwright (Chromium), aguarda o conteúdo dinâmico ser renderizado e captura o HTML final e a URL efetiva.
2. Interpreta o HTML renderizado com Cheerio usando os seletores centralizados em `src/scrapers/inside/selectors.ts`.
3. Para cada cartão de vaga encontrado na seção **“Vagas abertas”**, aciona o botão **“Ver vaga”** na própria interface; a página de detalhes abre em uma nova aba, que também é renderizada e interpretada pelo Cheerio.
4. Classifica a página em um dos três estados:
   - **vagas encontradas:** extrai cada oportunidade e segue para persistência;
   - **zero vagas explícito:** somente quando a página exibe `Nenhuma vaga aberta no momento.`, tratado como sucesso sem vagas;
   - **estrutura desconhecida:** qualquer outra estrutura (shell sem renderizar, HTML vazio, manutenção, mensagem apenas de filtro) gera erro de estrutura/extração, **sem alterar o banco, sem criar baseline, sem marcar vagas como indisponíveis e sem notificar**, salvando screenshot, HTML e metadados de diagnóstico.
5. Persiste o resultado em uma transação SQLite: vagas novas são inseridas, vagas conhecidas são atualizadas, vagas ativas ausentes em uma leitura bem-sucedida viram `unavailable` (nunca são excluídas).
6. Na primeira leitura concluída (**baseline**), salva as vagas sem notificar. Nas leituras seguintes, notifica as vagas pendentes pelo Telegram; sem Telegram configurado, registra a mensagem no log e mantém a vaga `pending`.
7. Registra o resultado em `scan_runs` e encerra.

```text
src/index.ts (CLI / daemon)
  ├── config/env.ts                    validação das variáveis de ambiente
  ├── scheduler/scheduler.ts           node-cron + bloqueio de sobreposição
  ├── database/                        better-sqlite3 + schema/migração + repositórios
  ├── scraper: InsideScraper
  │     ├── scrapers/inside/scraper.ts       orquestra listagem + detalhes + deduplicação
  │     ├── scrapers/inside/browser.ts       Playwright (launch local ou conexão CDP)
  │     ├── scrapers/inside/parser.ts        Cheerio: listagem, detalhes e fallbacks
  │     ├── scrapers/inside/selectors.ts     seletores e marcadores centralizados
  │     └── scrapers/inside/diagnostics.ts   HTML + screenshot + JSON em falhas
  └── services/
        ├── scan.service.ts            orquestra uma verificação completa
        ├── job.service.ts             reconciliação transacional (baseline/novas/unavailable)
        ├── comparison.service.ts      normalização, deduplicação e detecção de mudanças
        └── notification.service.ts    template e envio/registro da notificação
              └── notifications/telegram.ts  Bot API + sanitização de erros
```

Nenhuma requisição HTTP própria é feita à página ou a uma API de vagas: a navegação ocorre exclusivamente dentro da sessão do navegador (Playwright/Cheerio sobre o DOM renderizado).

## Fonte e decisões de investigação

| Tema | Decisão | Motivo |
| --- | --- | --- |
| URL oficial | `https://talentus.insidesistemas.ai/carreiras` | É o link público de carreiras no rodapé do site oficial. A URL `https://talentos.insidesystems.ai/carreiras` não existe em DNS (`NXDOMAIN`), verificado em 27/12/2026. |
| Renderização | Playwright + Chromium aguardando marcadores de conteúdo dinâmico | O HTML inicial é um shell de SPA; as vagas só existem no DOM depois da renderização JavaScript. |
| Extração | Cheerio sobre o HTML renderizado da listagem e das páginas de detalhes abertas pelo botão “Ver vaga” | Fonte única: o DOM público que qualquer visitante vê. Sem API interna, endpoint privado ou fonte alternativa. |
| Seletores | Centralizados em `src/scrapers/inside/selectors.ts` | Facilita manutenção quando o site muda e mantém o parser testável com fixtures sintéticas. |
| Paginação de vagas | Não existe paginação de vagas observada em 27/12/2026 | Os botões de página do carrossel pertencem à seção de depoimentos; eles são ignorados. Se o site passar a paginar vagas, o parser precisa ser estendido. |
| Bloqueios | Detecta HTTP 403/429 e marcadores de desafio; não tenta contornar | O JobWatcher não resolve CAPTCHA nem burla proteção. Em bloqueio, falha de forma segura com diagnóstico. `BROWSER_CDP_URL` permite conectar a um Chromium convencional já aberto pelo usuário. |
| Libs | `playwright` (navegador), `cheerio` (HTML), `axios` (apenas Telegram), `node-cron`, `better-sqlite3`, `dotenv` | Apenas o necessário; nenhum serviço externo de scraping ou IA. |
| Módulos | ESM + `NodeNext` (`"type": "module"`, imports com `.js`) | Alinhado ao ecossistema Node atual; exige Node.js >= 22. |

### Campos extraídos

| Campo | Origem no DOM / página | Obrigatório |
| --- | --- | --- |
| `title` | Título do cartão (`h6`) e título da página de detalhes (`h5`) | Sim |
| `url` | URL original da aba de detalhes (`/vaga/<token>`), preservada para notificação e banco | Sim |
| `externalId` | Token extraído da URL `/vaga/<token>` | Quando presente |
| `description` | Container `[data-testid="descricao-vaga"]` convertido de HTML para texto legível | Quando presente |
| `location` | Chip de localização (ícone `PlaceIcon` ou chip contornado padrão); fallback do cartão da listagem | Quando presente |
| `modality` | Chip preenchido de modalidade; fallback de `Modalidade de trabalho: ...` na descrição | Quando presente |
| `contractType` | Linha `Modalidade de Contratação: ...` na descrição (ex.: `CLT`) | Quando presente |
| `publishedAt` | `time[datetime]` ou `meta[property="article:published_time"]` | Quando a página informar |
| `firstSeenAt` | Data/hora da primeira persistência no SQLite | Gerado pelo banco |

Em 27/12/2026 a página não exibia data de publicação; o campo é suportado e testado, mas veio ausente nas vagas reais. As linhas de modalidade e contratação, quando presentes no texto da descrição, são normalizadas (sem pontuação final).

### Estados da página

- **Vagas encontradas:** cartões dentro do container do título `h5` “Vagas abertas”. Cartões fora dessa seção (depoimentos, formulários etc.) são ignorados.
- **Vazio explícito:** ausência de cartões + texto `Nenhuma vaga aberta no momento.` → sucesso com `pageState: "empty"` e `status: "empty"`.
- **Estrutura desconhecida:** ausência do título, shell sem renderização, HTML vazio, cartão sem título ou qualquer HTML inesperado → `ScrapeError` com estágio `structure` ou `extract`; nunca vira “zero vagas”. A mensagem `Nenhuma vaga encontrada com esses filtros.` é tratada como estado desconhecido, pois só vale para filtros aplicados.

## Estrutura do projeto

```text
jobwatcher/
├── src/
│   ├── index.ts                     entrypoint: modo contínuo e --once
│   ├── config/env.ts                carregamento e validação de variáveis
│   ├── domain/job.ts                tipos de vaga, status e scan
│   ├── database/
│   │   ├── schema.ts                DDL SQLite v2 + migração/backfill
│   │   ├── client.ts                abertura, diretório, PRAGMAs e migração
│   │   ├── job.repository.ts        consultas/escritas de vagas
│   │   └── scan.repository.ts       histórico de execuções
│   ├── scrapers/
│   │   ├── errors.ts                ScrapeError (browser/network/timeout/http/blocked/extraction)
│   │   ├── scraper.interface.ts     contrato JobScraper e ScrapeResult
│   │   └── inside/
│   │       ├── scraper.ts           InsideScraper (listagem + detalhes + deduplicação)
│   │       ├── browser.ts           Playwright: launch, CDP, popup e bloqueio
│   │       ├── parser.ts            Cheerio: listagem, detalhes e fallbacks
│   │       ├── selectors.ts         seletores observados no site real
│   │       └── diagnostics.ts       HTML, screenshot e JSON de falhas
│   ├── services/
│   │   ├── comparison.service.ts    normalização, deduplicação, mudanças
│   │   ├── job.service.ts           reconciliação transacional
│   │   ├── notification.service.ts  template e orquestração da notificação
│   │   └── scan.service.ts          orquestração da verificação
│   ├── notifications/telegram.ts    cliente da Bot API + sanitização
│   ├── scheduler/scheduler.ts       cron, fuso, sem sobreposição, parada segura
│   └── utils/
│       ├── logger.ts                logger estruturado
│       └── normalize-url.ts         normalização canônica de URL
├── tests/
│   ├── helpers.ts                   fakes, logger capturador, relógio
│   ├── fixtures/                    HTML sintético (ver tests/fixtures/README.md)
│   └── *.test.ts                    10 arquivos, 232 testes
├── data/                            banco local, backups e diagnósticos (ignorado pelo git)
├── Dockerfile                       multi-stage com Playwright, usuário node
├── docker-compose.yml               restart automático, volume persistente, logs rotacionados
├── .env.example                     modelo de configuração
├── package.json / package-lock.json
├── tsconfig.json / vitest.config.ts
└── README.md
```

## Requisitos

- **Node.js >= 22** e npm. O `better-sqlite3` pode exigir `python3`, `make` e `g++` caso não haja binário pré-compilado.
- **Chromium do Playwright** com bibliotecas de sistema. No host:

  ```bash
  npx playwright install --with-deps chromium
  ```

- **Docker e Docker Compose** são opcionais; a imagem já inclui Chromium e as bibliotecas de sistema.
- Para contornar uma eventual indisponibilidade do navegador headless padrão sem burlar proteções, é possível informar `BROWSER_CDP_URL` apontando para um Chromium convencional iniciado manualmente pelo usuário.

## Instalação e configuração

```bash
cd /home/murilo/jobwatcher
cp .env.example .env      # se o .env ainda não existir
npm ci
npx playwright install --with-deps chromium
npm run typecheck
npm test
npm run build
```

O `.env` é lido apenas pelo processo local (`dotenv`, com `quiet: true`); ele está no `.gitignore` e **não** entra na imagem Docker. Preencha apenas o que precisar — todos os campos têm padrão.

### Variáveis de ambiente

| Variável | Padrão | Validação / observações |
| --- | --- | --- |
| `NODE_ENV` | `production` | Informativa; aparece no log de inicialização. |
| `SCAN_INTERVAL_HOURS` | `6` | Apenas `1`, `6`, `12` ou `24`. Outro valor encerra com erro de configuração. |
| `TARGET_COMPANY` | `Inside Systems` | Nome gravado em `jobs.company` e usado como chave de baseline e nas notificações. |
| `TARGET_URL` | `https://talentus.insidesistemas.ai/carreiras` | URL HTTP(S) da página pública de carreiras. |
| `TELEGRAM_BOT_TOKEN` | vazio | Token do bot. Vazio (junto com o chat ID) desabilita o envio real; notificações ficam pendentes e são registradas no log. |
| `TELEGRAM_CHAT_ID` | vazio | ID do chat/grupo que receberá as mensagens. |
| `REQUEST_TIMEOUT_MS` | `20000` | Inteiro entre `1000` e `120000`; aplicado a navegação/renderização, abertura de detalhes, captura de screenshot e requisições ao Telegram. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` ou `error`. |
| `DATABASE_PATH` | `./data/jobwatcher.sqlite` | Caminho do arquivo SQLite. O diretório é criado se não existir. No Docker é fixado em `/app/data/jobwatcher.sqlite`. |
| `DIAGNOSTICS_DIR` | `./data/diagnostics` | Diretório onde HTML, screenshot e JSON de falhas são salvos. No Docker é `/app/data/diagnostics` (volume persistente). |
| `PLAYWRIGHT_HEADLESS` | `true` | `true/false` (aceita `1/0`, `yes/no`, `on/off`). Em `false`, o Chromium abre com interface quando houver display. |
| `BROWSER_CDP_URL` | vazio | URL `http`, `https`, `ws` ou `wss` de um navegador já aberto via CDP (ex.: `http://127.0.0.1:9222`). Vazio = o Playwright inicia o próprio navegador. |
| `TIMEZONE` | `America/Sao_Paulo` | Identificador IANA validado; usado no cron e na data da notificação. |
| `RUN_ON_START` | `true` | `true/false` (`1/0`, `yes/no`, `on/off`). No modo contínuo, executa uma verificação ao iniciar além do agendamento. |

Regras de configuração:

- Erros de validação (intervalo inválido, timeout fora da faixa, URL inválida, timezone inválido etc.) são agregados em uma única mensagem e encerram o processo com código `1`.
- Telegram com **apenas uma** das duas variáveis preenchidas gera um aviso na inicialização e é tratado como desabilitado.
- Tokens nunca são impressos em logs, mensagens de erro ou notificações; erros do Telegram são sanitizados em `src/notifications/telegram.ts`.
- Valores vazios em variáveis com padrão usam o padrão. `BROWSER_CDP_URL` vazio significa conexão CDP desabilitada.

Expressões cron geradas:

| `SCAN_INTERVAL_HOURS` | Cron | Observação |
| --- | --- | --- |
| `1` | `0 */1 * * *` | A cada hora cheia |
| `6` | `0 */6 * * *` | A cada 6 horas |
| `12` | `0 */12 * * *` | A cada 12 horas |
| `24` | `0 0 * * *` | Meia-noite no fuso configurado |

## Telegram

1. No Telegram, fale com o **@BotFather**, use `/newbot` e guarde o token.
2. Envie `/start` (ou qualquer mensagem) para o seu bot; para um grupo, adicione o bot ao grupo e envie uma mensagem.
3. Descubra o `chat_id` com `getUpdates` em um terminal privado (a URL contém o token):

   ```bash
   curl -s "https://api.telegram.org/bot<SEU_TOKEN>/getUpdates"
   ```

   O campo `result[].message.chat.id` é o chat ID (em grupos costuma ser negativo). Você também pode testar o token com `https://api.telegram.org/bot<SEU_TOKEN>/getMe`.
4. Preencha `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID` no `.env`.
5. Em execução local, rode `npm run scan` ou reinicie `npm start`. No Docker, rode `docker compose up -d` para recriar o container com o novo ambiente (`docker compose restart` não relê o `.env`).

Comportamento do JobWatcher:

- **Sem Telegram** (variáveis vazias) ou com configuração parcial: a vaga nova nasce com `notification_status = 'pending'` e `notified_at = NULL`. A mensagem completa é registrada no log (`Telegram não configurado; notificação registrada apenas no log e mantida pendente.`) e **não** é contabilizada como enviada. A vaga permanece pendente para envio futuro.
- **Com Telegram:** o envio via `sendMessage` só é considerado confirmado quando a resposta HTTP é 2xx **e** o JSON contém `ok === true`. Só então a vaga recebe `notification_status = 'sent'` e `notified_at`. Resposta sem `ok === true` (inclusive `ok: false`), HTTP de erro, timeout ou falha de conexão marcam `notification_status = 'failed'`, incrementam `notification_attempts`, guardam o motivo sanitizado em `last_notification_error` e mantêm a vaga para nova tentativa na próxima verificação.
- **Sem duplicatas:** cada vaga é notificada no máximo uma vez; o retry atua apenas sobre vagas `pending`/`failed` ainda não entregues. Se uma vaga pendente ficar `unavailable` antes da entrega, a pendência é encerrada como `not_required` sem envio (`last_notification_error` registra o motivo).
- **Baseline:** vagas da primeira leitura concluída nascem com `notified_at` preenchido e `notification_status = 'not_required'`, sem envio retroativo.
- **Segredos:** tokens e URLs da Bot API são redigidos das mensagens de erro antes de logar ou propagar.

Template da notificação:

```text
Nova vaga encontrada!

Cargo: <título>
Empresa: <empresa>
Localização: <localização ou "Não informada">
Link: <URL original da vaga>
Data: <dd/MM/yyyy no fuso configurado>
```

A data é a do primeiro avistamento da vaga (`first_seen_at`) formatada no fuso de `TIMEZONE` (padrão `America/Sao_Paulo`).

## Execução local

| Comando | O que faz |
| --- | --- |
| `npm run scan` | Uma verificação e encerra (usa `tsx src/index.ts --once`). Ideal para testar. |
| `npm run start:once` | O mesmo, usando o build compilado (`node dist/index.js --once`). |
| `npm start` | Modo contínuo: agenda o cron e executa no startup se `RUN_ON_START=true`. |
| `npm run dev` | Modo contínuo com recarga automática (`tsx watch`), para desenvolvimento. |
| `npm run typecheck` | Checagem de tipos sem gerar arquivos. |
| `npm test` | Executa a suíte Vitest uma vez. |
| `npm run build` | Compila `src/` para `dist/`. |

Códigos de saída do modo `--once`: `0` para `success`, `empty` ou `skipped`; `1` para `error`, `extraction_error` ou configuração inválida. No modo contínuo, `SIGINT`/`SIGTERM` aguardam a verificação em andamento, fecham o banco, registram `Encerrando JobWatcher...` e encerram com código `0`.

### Usando um Chromium iniciado pelo usuário (CDP)

Quando o Chromium headless padrão for desafiado/bloqueado pelo site, o JobWatcher **não tenta contornar a proteção**. Uma alternativa suportada é iniciar manualmente um Chromium convencional com depuração remota e apontar `BROWSER_CDP_URL` para ele:

```bash
# exemplo: navegador convencional iniciado pelo usuário, com porta de depuração local
google-chrome --remote-debugging-port=9222

# em outro terminal
BROWSER_CDP_URL=http://127.0.0.1:9222 npm run scan
```

O JobWatcher apenas se conecta ao navegador informado; não automatiza a resolução de desafios. Sem `BROWSER_CDP_URL`, o Playwright inicia o próprio Chromium conforme `PLAYWRIGHT_HEADLESS`.

Exemplo de execução real bem-sucedida (segunda leitura, via CDP, em 27/12/2026):

```text
[INFO] JobWatcher iniciado. {... "targetUrl":"https://talentus.insidesistemas.ai/carreiras","browserCdpUrl":"configurado","telegram":"desconfigurado","mode":"once"}
[INFO] Consultando Inside Systems. {"company":"Inside Systems","scanId":5,"trigger":"manual","baseline":false}
[INFO] Acessando página de carreiras. {"url":"https://talentus.insidesistemas.ai/carreiras"}
[INFO] Página renderizada. {"finalUrl":"https://talentus.insidesistemas.ai/carreiras","status":200}
[INFO] 8 cartão(ões) de vaga encontrado(s) na página. {"cardsFound":8,"pageState":"jobs"}
[INFO] 8 vaga(s) extraída(s) da página. {"jobsExtracted":8,"cardsFound":8,"duplicatesRemoved":0}
[INFO] 8 vaga(s) encontrada(s). {"company":"Inside Systems","scanId":5,"source":"inside-page","cardsFound":8}
[INFO] 0 nova(s) oportunidade(s) identificada(s). {"company":"Inside Systems","scanId":5,"newJobs":0,"jobsUpdated":0,"jobsUnavailable":0,"pendingResolved":0}
[INFO] Notificações mantidas pendentes porque o Telegram não está configurado. {"company":"Inside Systems","scanId":5,"pending":8}
[INFO] Verificação concluída. {"company":"Inside Systems","scanId":5,"status":"success","jobsFound":8,"newJobs":0,"jobsInserted":0,"notificationsSent":0,"notificationsPending":8,"notificationErrors":0,"baseline":false}
[INFO] Execução única finalizada. {"status":"success","jobsFound":8,"newJobs":0,"notificationsSent":0,"notificationErrors":0}
```

Os logs usam o formato `[NÍVEL] mensagem {json opcional}`. O logger próprio (`src/utils/logger.ts`) e o `dotenv` com `quiet: true` mantêm a saída limpa e previsível.

Logs obrigatórios emitidos pelo fluxo:

- **Informação:** acesso à página (`Acessando página de carreiras.`), URL final e status (`Página renderizada.`), renderização, cartões encontrados, vagas extraídas, vaga nova (`Nova vaga encontrada: ...`), vaga salva (`Vaga salva: ...`) e notificação enviada (`Notificação enviada.`).
- **Erro:** falha ao carregar (`Falha ao carregar página: ...`), estrutura não identificada (`Estrutura da página não identificada: ...`), falha de extração (`Erro de extração: ...`) e erro de notificação (`Erro de notificação: ...`).

## Regras de negócio

### Baseline e execuções (`scan_runs`)

- Status possíveis: `running`, `success` (≥ 1 vaga), `empty` (0 vagas, consulta bem-sucedida), `error` (rede/timeout/HTTP/bloqueio/navegador/erro interno) e `extraction_error` (estrutura desconhecida, HTML/API mudou, cartão inválido, lote sem vagas válidas).
- A **primeira execução concluída com sucesso** (`success` ou `empty`) de uma empresa é a baseline (`is_baseline = 1`, `jobs_inserted = N`, `new_jobs = 0`). Ela é registrada em `scan_runs`; logo, um `empty` na primeira vez também cria baseline e a próxima vaga nova já será notificada.
- Falhas (`error`/`extraction_error`) **não criam baseline** (`is_baseline = 0`) e **não alteram nenhuma vaga**.
- Execuções que ficaram como `running` após uma queda abrupta são marcadas como `error` na inicialização seguinte, sem tocar em vagas.
- No máximo uma verificação por vez: o `Scheduler` ignora disparos sobrepostos (além de usar `noOverlap: true` no `node-cron`) e o `ScanService` tem sua própria guarda, retornando `skipped`.

### Reconciliação de vagas

- Correspondência: primeiro por `externalId` (token público da URL `/vaga/<token>`), depois por URL normalizada.
- URL normalizada: remove fragmento, parâmetros de rastreamento (`utm_*`, `mc_cid`, `mc_eid`, `fbclid`, `gclid`, `dclid`, `msclkid`, `igshid`, `yclid`, `twclid`), barras finais do caminho e ordena os parâmetros restantes. A URL original é preservada em `jobs.url` e usada no link da notificação.
- Vaga nova em leitura não-baseline nasce com `notification_status = 'pending'` e `notified_at = NULL`; é notificada após a transação.
- Vaga já conhecida é atualizada (`title`, `url`, `description`, `location`, `modality`, `contractType`, `publishedAt`, `externalId`, `last_seen_at`); mudanças são registradas em log (`debug`) e **não geram notificação**. Campos opcionais ausentes no candidato não apagam os dados existentes; variações de URL que normalizam igual não alteram a URL armazenada.
- Vaga ativa que não aparece em uma leitura **bem-sucedida** vira `unavailable` com `closed_at`; o registro nunca é excluído. Se voltar a aparecer, é reativada (`reactivated`) e também não gera nova notificação, pois já era conhecida.
- Um lote com itens brutos que não produz nenhuma vaga válida após a normalização é rejeitado (`NoValidJobsError` → `extraction_error`) para não marcar indevidamente as vagas ativas como indisponíveis.
- Duplicatas dentro da mesma extração são removidas antes da persistência, preferindo o item com mais campos preenchidos.

## Banco de dados

Arquivo SQLite com `journal_mode = WAL`, `foreign_keys = ON` e `busy_timeout = 5000`. O schema atual é a **versão 2** (`SCHEMA_VERSION = 2`, `PRAGMA user_version = 2`).

### Migração e backup

- A migração é **não destrutiva**: cria tabelas/índices com `IF NOT EXISTS`, adiciona colunas faltantes com `ALTER TABLE` e faz backfill de `notification_status`; vagas e histórico de execuções existentes são preservados.
- Antes de migrar o banco local em 27/12/2026 foi criado o backup `data/backups/jobwatcher-20261227T171023Z.sqlite` (e arquivo `-wal`). Antes de migrar o volume Docker foi criado `/app/data/backups/jobwatcher-pre-v2-docker-20261227.sqlite` dentro do volume `jobwatcher_data`.
- Backfill de `notification_status` para bancos existentes: `notified_at` preenchido e `notification_attempts > 0` → `sent`; `notified_at` preenchido sem tentativas → `not_required`; vaga `unavailable` sem `notified_at` → `not_required`; demais → `pending`.
- A coluna legada `notified_at` é preservada: baseline e pendências resolvidas sem envio a preenchem com `not_required`; falhas de envio a deixam nula (`failed`); entrega confirmada a preenche (`sent`).
- O schema tem `CHECK` em `status` e `notification_status`, rejeitando valores inválidos.

**`jobs`** — uma linha por vaga/conhecimento da empresa:

| Campo | Descrição |
| --- | --- |
| `id` | Chave primária. |
| `company` | Empresa monitorada (`TARGET_COMPANY`). |
| `title`, `url`, `url_normalized` | Título, URL original e URL canônica. |
| `external_id` | Token público da vaga na URL `/vaga/<token>` (pode ser nulo). |
| `description`, `location` | Descrição em texto e localização (`Cidade - UF` ou variação). |
| `modality`, `contract_type` | Modalidade de trabalho e tipo de contratação, quando disponíveis. |
| `published_at` | Data de publicação informada pela página, quando disponível. |
| `first_seen_at`, `last_seen_at`, `updated_at` | Primeiro avistamento, última aparição e última atualização (ISO 8601 UTC). |
| `status` | `active` ou `unavailable`. |
| `closed_at` | Quando ficou indisponível. |
| `notified_at` | Data em que a notificação foi entregue ou resolvida sem envio; nula em `pending`/`failed`. |
| `notification_status` | `pending`, `sent`, `failed` ou `not_required`. |
| `notification_attempts` | Tentativas de envio (sucessos e falhas). |
| `last_notification_error` | Último erro de envio (sanitizado) ou motivo de resolução de pendência. |

Índices únicos: `(company, external_id)` quando `external_id` não é nulo e `(company, url_normalized)`. Índices adicionais por `(company, status)` e `(company, notification_status)`.

**`scan_runs`** — histórico de verificações: `company`, `started_at`, `finished_at`, `status`, `jobs_found`, `new_jobs`, `jobs_inserted`, `is_baseline`, `notification_errors`, `error_message`.

Para inspecionar o banco local:

```bash
node --input-type=module -e "
import Database from 'better-sqlite3';
const db = new Database('./data/jobwatcher.sqlite', { readonly: true });
console.log('user_version', db.pragma('user_version', { simple: true }));
console.table(db.prepare('SELECT id, title, location, modality, contract_type, status, notification_status FROM jobs ORDER BY id').all());
console.table(db.prepare('SELECT id, status, jobs_found, new_jobs, jobs_inserted, is_baseline FROM scan_runs ORDER BY id').all());
db.close();
"
```

## Docker

O `Dockerfile` é multi-stage:

- **builder:** `node:22-bookworm-slim` + ferramentas de compilação (`python3`, `make`, `g++`) para compilar `better-sqlite3` se necessário; instala dependências e roda `npm run build`.
- **prod-deps:** instala apenas dependências de produção (`npm ci --omit=dev`, sem TypeScript e devDependencies).
- **playwright-browsers:** baixa o Chromium do Playwright em `/ms-playwright`.
- **runner:** `node:22-bookworm-slim`, copia `/ms-playwright`, `node_modules` de produção e `dist`; executa `playwright install-deps chromium` para instalar as bibliotecas de sistema do Chromium (X11, NSS, GBM, ATK etc.); cria `/app/data/diagnostics` e roda como usuário `node` (uid 1000), sem compilador e sem devDependencies. Define `STOPSIGNAL SIGTERM`.

O `docker-compose.yml` configura:

- `restart: unless-stopped` e `init: true` (encaminhamento de sinais), com `stop_grace_period: 30s`;
- volume nomeado `jobwatcher_data` montado em `/app/data` e `DATABASE_PATH=/app/data/jobwatcher.sqlite` dentro do container;
- `DIAGNOSTICS_DIR=/app/data/diagnostics` no mesmo volume persistente (HTML, screenshot e JSON sobrevivem a recriações);
- variáveis interpoladas do `.env` da raiz (ou do ambiente do shell, que tem precedência), com padrões seguros;
- logs `json-file` com rotação (10 MB × 3 arquivos);
- nenhuma porta exposta (é um worker).

Uso:

```bash
cp .env.example .env        # se ainda não existir; preencha o Telegram se quiser notificações reais
docker compose build
docker compose up -d
docker compose logs -f jobwatcher
docker compose ps
docker compose down         # remove container e rede; o volume jobwatcher_data é preservado
docker compose up -d        # recria o container; histórico, vagas e diagnósticos continuam no volume
docker compose down -v      # remove também o volume (apaga o banco e os diagnósticos)
```

Observações:

- Com `RUN_ON_START=true`, cada `up -d`/start executa uma verificação imediatamente, além do cron.
- Mudou o `.env`? Use `docker compose up -d` para recriar o container com o novo ambiente; `restart` não atualiza variáveis de ambiente.
- O Chromium headless dentro do container pode receber o mesmo desafio/bloqueio HTTP 403 do site; nesse caso o JobWatcher registra `error` (sem alterar vagas) e salva o diagnóstico em `/app/data/diagnostics`. Para usar um Chromium via CDP do host a partir do container, informe `BROWSER_CDP_URL` acessível pelo container (por exemplo, via `host.docker.internal` com `--add-host=host.docker.internal:host-gateway`), sem expor a porta de depuração para redes não confiáveis.
- Para consultar o banco dentro do container:

  ```bash
  docker compose exec jobwatcher node --input-type=module -e "
  import Database from 'better-sqlite3';
  const db = new Database(process.env.DATABASE_PATH, { readonly: true });
  console.log('user_version', db.pragma('user_version', { simple: true }));
  console.table(db.prepare('SELECT id, company, status, jobs_found, new_jobs, is_baseline FROM scan_runs ORDER BY id').all());
  db.close();
  "
  ```

- O volume só deve ser usado por uma instância do JobWatcher por vez (não há lock entre processos; a exclusão mútua é feita dentro do processo).

## Testes

```bash
npm test
```

Resultado atual: **10 arquivos, 232 testes passando** (`vitest run`). Os testes não acessam a rede: usam `FakeScraper`, `FakeBrowserSession`, `FakeTelegram`, logger capturador, relógio controlável, bancos SQLite temporários e **fixtures HTML sintéticas** em `tests/fixtures/` (ver `tests/fixtures/README.md`).

| Arquivo | Testes | Cobertura principal |
| --- | ---: | --- |
| `tests/normalize-url.test.ts` | 14 | Remoção de fragmento/rastreadores/barras finais, ordenação de parâmetros, porta, URL relativa, idempotência. |
| `tests/comparison.service.test.ts` | 24 | Normalização de campos, deduplicação por ID e URL, preenchimento de campos, correspondência e detecção de mudanças. |
| `tests/config.test.ts` | 26 | Padrões, intervalos permitidos, timeout, timezone, Telegram completo/parcial/vazio, booleanos, `BROWSER_CDP_URL`, diretório de diagnóstico, erros agregados sem vazar segredos. |
| `tests/migration.test.ts` | 4 | Criação do schema v2, migração v1→v2 preservando vagas/histórico, backfill de `notification_status`, reabertura idempotente e `CHECK` de valores inválidos. |
| `tests/inside-parser.test.ts` | 54 | Cartões da seção “Vagas abertas”, chips (modalidade/localização/área/PcD), estado vazio explícito vs. filtro, estrutura desconhecida/shell, campos da página de detalhes, fallbacks, descrição HTML → texto, contratação/modalidade. |
| `tests/inside-scraper.test.ts` | 45 | Extração de todos os campos e URL original, logs obrigatórios, página vazia, HTML desconhecido/shell, site inacessível, falha de navegador/renderização, bloqueio 403, detalhes sem título, URL inválida, deduplicação, ausência de paginação de vagas, nenhuma chamada HTTP própria, diagnóstico HTML/PNG/JSON, fechamento de sessão. |
| `tests/scan.service.test.ts` | 18 | Fluxo completo com SQLite: baseline sem notificação, notificação só de vagas inéditas, sem repetição, `unavailable`/reativação, falha de conexão/estrutura/extração sem alterar vagas, lote inválido, notificações `pending` sem Telegram, retry de falhas, confirmação `ok === true`, pendência resolvida por indisponibilidade, persistência ao reabrir o banco, bloqueio de concorrência, scans órfãos. |
| `tests/notification.service.test.ts` | 11 | Template exato, localização ausente, fuso, envio confirmado, fallback para log mantendo pendência (retorna `channel: "log"`), propagação de falha como `NotificationError`. |
| `tests/telegram.test.ts` | 14 | `sendMessage` (payload, timeout), `ok: false`, resposta sem `ok: true`, HTTP inválido, timeouts, falhas de conexão e sanitização/redação de token e URLs. |
| `tests/scheduler.test.ts` | 22 | Expressões cron aceitas pelo `node-cron`, fuso, `runOnStart`, idempotência, bloqueio de sobreposição, `stop()` aguardando execução em andamento, integração com o `node-cron` real. |
| **Total** | **232** | **10 arquivos** |

Cobertura direta dos cenários obrigatórios: extração de todos os campos; vaga nova vs. duplicada; estado vazio explícito; HTML desconhecido; site inacessível; falha de renderização JavaScript; ausência de paginação de vagas (e uma abertura de listagem por verificação); persistência em SQLite; notificações pendentes sem canal; retry de falhas; nenhuma chamada à API/fonte externa; migração de schema/backfill; confirmação de envio; diagnóstico de falhas.

## Resultados da validação

Validações reais executadas em **27/12/2026** neste ambiente:

| Verificação | Resultado |
| --- | --- |
| `npm run typecheck` | Sucesso (código de saída 0). |
| `npm run build` | Sucesso; `dist/` gerado a partir do código atual. |
| `npm test` | 10 arquivos, **232 testes passando**. |
| Extração real — 1ª leitura via CDP (`BROWSER_CDP_URL=http://127.0.0.1:9222 npm run scan`) | `status: "success"`, página renderizada com HTTP 200, `cardsFound: 8`, 8 vagas extraídas e inseridas (`Nova vaga encontrada` + `Vaga salva` para cada), `newJobs: 8`, `jobsInserted: 8`, `notificationsSent: 0`, 8 notificações `pending` (Telegram desconfigurado), saída 0. |
| Extração real — 2ª leitura via CDP | 8 cartões, 8 vagas extraídas, `newJobs: 0`, `jobsInserted: 0`, `jobsUpdated: 0`, `jobsUnavailable: 0`, nenhuma duplicata, `notificationsPending: 8`, `status: "success"`, saída 0. |
| Banco local após as leituras | Schema v2 (`user_version = 2`); 8 vagas `active` com URL `/vaga/<token>`, `external_id`, descrições (344–3839 caracteres), localização, modalidade (`Presencial` ou `A combinar`), contratação (`CLT` ou nula), `notification_status = 'pending'`, `notification_attempts = 0`; histórico de `scan_runs` anterior preservado e duas novas execuções `success` (ids 4 e 5). |
| Vagas reais encontradas | Analista de Marketing - Videomaker; Pré-vendas BDR [PRESENCIAL]; Analista de Sucesso do Cliente Junior [PRESENCIAL]; Analista Fiscal [PRESENCIAL]; Vendedor [PRESENCIAL]; Banco de Talentos; Analista de Atendimento e Suporte [PRESENCIAL]; Desenvolvedor .NET [Pleno/Sênior]. |
| Chromium headless padrão no host | Página responde com desafio/bloqueio; JobWatcher classifica como `blocked`, salva diagnóstico e não altera vagas. A extração real dependia de CDP com navegador convencional iniciado pelo usuário. |
| Build da imagem Docker | `docker compose build` concluiu com sucesso; Chromium e bibliotecas de sistema presentes no runner; processo roda como `node` (uid 1000). |
| Execução real no container (`docker compose up -d`) | Chromium headless iniciado com sucesso no container; página real respondeu HTTP 403 (desafio/bloqueio); JobWatcher registrou `error`, `is_baseline = 0`, sem alterar vagas, e salvou `scrape-error-...-load.html`, `.png` e `.json` em `/app/data/diagnostics` no volume persistente. |
| Migração no container | Volume `jobwatcher_data` estava em schema v1 com 3 execuções (`empty`, 0 vagas); backup criado em `/app/data/backups/`; após iniciar a nova imagem o banco passou a `user_version = 2` preservando as 3 execuções e registrando as novas falhas sem criar baseline. |
| Encerramento gracioso no container | `docker stop` enviou `SIGTERM`, o log registrou `Encerrando JobWatcher...` e o container saiu com código 0, sem OOM. |
| Persistência no Docker | `restart: unless-stopped` configurado no Compose; banco, backup e diagnósticos permanecem no volume `jobwatcher_data` entre recriações do container (validado ao recriar o container com a nova imagem sobre o volume existente). |

> As notificações reais pelo Telegram e o envio de uma vaga nova real não foram exercitados porque não havia `TELEGRAM_BOT_TOKEN`/`TELEGRAM_CHAT_ID` disponíveis. Esse fluxo está coberto por testes de integração com SQLite e cliente HTTP falso. Nenhum resultado foi simulado.

## Limitações e pendências

- **Telegram real (ação do usuário):** preencher `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID` no `.env` e reiniciar o processo/container. As 8 vagas atualmente `pending` no banco local serão notificadas na próxima verificação bem-sucedida (e permanecem pendentes até lá). O envio real ao Telegram, o retry real e a confirmação `ok === true` contra a API do Telegram ainda não foram testados com credenciais reais; estão cobertos por testes com cliente HTTP falso.
- **Desafio/bloqueio do site:** tanto o Chromium headless padrão quanto o container Docker receberam HTTP 403 da proteção do site em 27/12/2026. O JobWatcher não contorna CAPTCHA/bloqueios; ele falha com segurança e salva diagnóstico. Para extração real neste ambiente foi necessário conectar via `BROWSER_CDP_URL` a um Chromium convencional iniciado pelo usuário. A disponibilidade futura do acesso headless depende do site/rede e pode mudar.
- **Publicação:** `published_at` é extraído se a página fornecer `time[datetime]` ou `meta[property="article:published_time"]`; em 27/12/2026 nenhuma vaga real traz essa informação, então o campo ficou nulo.
- **Paginação de vagas:** não foi observada paginação de vagas na página; o carrossel de depoimentos é ignorado. Se o site adicionar paginação, será necessário atualizar `browser.ts`/`parser.ts`/`selectors.ts` e os testes.
- **Mudanças no site:** alterações de DOM/seletores geram `extraction_error`/`structure` com diagnóstico salvo e sem tocar nas vagas existentes; nesse caso, atualize `src/scrapers/inside/selectors.ts` e `parser.ts`.
- **CDP:** `BROWSER_CDP_URL` exige um navegador já iniciado manualmente pelo usuário. O JobWatcher não inicia esse navegador nem resolve desafios automaticamente. Não exponha a porta de depuração em redes não confiáveis.
- **Uma empresa por processo:** `TARGET_COMPANY`/`TARGET_URL` definem o alvo; o `InsideScraper` implementa os seletores específicos da página pública da Inside Systems. Para monitorar outra empresa, use outro `DATABASE_PATH`/instância e um scraper adequado.
- **Sem lock entre processos:** não execute duas instâncias simultâneas sobre o mesmo banco/volume; a proteção de concorrência é dentro do processo.
- **Dependências:** o `npm audit` aponta vulnerabilidades transitivas em dependências de parsing do `cheerio`; não há correção compatível sem downgrade com quebra. O HTML analisado vem apenas da página monitorada e é obtido por navegador com timeout.

## Adicionando outra fonte

Para outra empresa ou página pública:

1. Implemente `JobScraper` (`src/scrapers/scraper.interface.ts`) retornando `ScrapeResult` com `jobs`, `source`, `pageState` (`jobs`/`empty`) e `cardsFound`.
2. Use `ScrapeError` com os estágios `load`, `structure` e `extract` (e tipos `browser`, `network`, `timeout`, `http`, `blocked`, `extraction`) para que o `ScanService` classifique falhas sem alterar vagas e salve diagnósticos quando aplicável.
3. Centralize seletores e marcadores em um módulo próprio e escreva fixtures sintéticas para os estados vazio, desconhecido e shell.
4. Registre o scraper em `src/index.ts` (ou selecione por configuração). O restante do fluxo — reconciliação, baseline, notificações, banco, agendador e Docker — é reutilizado sem alterações.
