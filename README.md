# JobScrappper

Monitor de oportunidades públicas com persistência PostgreSQL (Neon), classificação de vagas de TI e alertas opcionais pelo Telegram. A coleta é executada manualmente ou pelo GitHub Actions.

> **Validação local (27/12/2026):** `npm ci`, `npm run typecheck`, `npm test` (18 arquivos, 269 testes) e `npm run build` concluíram com sucesso. O `npm ci` reportou 9 vulnerabilidades (1 moderada, 8 altas); não rodei `npm audit fix`. Nenhuma alteração foi enviada ao GitHub nem aplicada ao Neon por este trabalho.

## Fontes monitoradas

| ID (`ENABLED_COMPANIES`) | Fonte | Coleta |
| --- | --- | --- |
| `fiasul` | [Trabalhe Conosco — Fiasul](https://www.fiasul.com.br/trabalhe-conosco) | Coletor dedicado da página pública de carreiras. |
| `toledo-agency` | [Vagas disponíveis — Agência do Trabalhador de Toledo](https://www.toledo.pr.gov.br/servicos/cidadao/agencia_do_trabalhador/vagas-de-emprego-disponiveis) | HTTP + parser da listagem textual pública do município. |
| `inside` | [Carreiras — Inside Systems](https://talentus.insidesistemas.ai/carreiras) | Playwright; desabilitada por padrão por bloqueio Cloudflare observado anteriormente. |

O padrão é monitorar Fiasul e a Agência do Trabalhador de Toledo. Para selecionar fontes específicas, defina `ENABLED_COMPANIES` como uma lista separada por vírgulas, por exemplo `toledo-agency` ou `fiasul,toledo-agency`.

### Limite importante da fonte de Toledo

A prefeitura publica cargos e quantidades numa listagem geral, mas não fornece um link individual de candidatura por cargo. Por isso cada registro mantém `sourceUrl` para a página oficial e usa uma URL com o parâmetro `jobwatcher_position` apenas para distinguir os cargos internamente. **Esse parâmetro não cria uma página de vaga nem um link de candidatura individual.** Os alertas chamam o endereço de “Listagem oficial (não é link individual de candidatura)” e a descrição orienta a confirmar disponibilidade e candidatura na página municipal.

A listagem pode mudar diariamente e a disponibilidade está sujeita a alterações. O parser valida a estrutura e falha com erro de extração se não reconhecer o conteúdo; não interpreta uma mudança de layout como lista vazia.

## Como funciona

1. Os scrapers coletam as fontes habilitadas e produzem registros padronizados com URL, URL de origem e campos disponíveis.
2. Antes de persistir, o classificador identifica se o cargo é de TI e calcula uma categoria e justificativa.
3. As vagas são reconciliadas no PostgreSQL por identificador externo ou URL normalizada. Novas vagas, atualizações, indisponibilidades e varreduras são persistidas.
4. Somente vagas classificadas como TI e elegíveis por localidade/modalidade podem entrar na fila de alertas. Vagas não-TI continuam armazenadas para auditoria, mas não são notificadas.
5. Se configurado, o alerta é enviado pelo Telegram. Sem as credenciais completas do Telegram, a mensagem fica pendente e é registrada no log.

## Filtro de TI e elegibilidade

A classificação usa sinais no título, na descrição e na área informada, cobrindo, entre outros, desenvolvimento, suporte/service desk, sistemas/ERP, infraestrutura/cloud, dados/BI e QA. Banco de talentos e cadastros genéricos de currículo são descartados como não-TI. A regra é determinística e pode ser ampliada em `src/services/it-classifier.service.ts`.

Uma vaga de TI só é elegível para notificação quando a localidade é Toledo/PR ou a modalidade/texto indica trabalho remoto. Localidade ausente, outra localidade presencial ou remoto restrito a outro país não é elegível. A classificação, categoria e justificativa são guardadas no banco; vagas não-TI permanecem persistidas como `non_IT` com estado de notificação `not_required`.

Registros antigos sem justificativa de classificação não são enviados retroativamente em lote. São atualizados pela próxima coleta bem-sucedida e pendências antigas sem classificação são encerradas de forma segura.

## Execução automática no GitHub Actions

O workflow `.github/workflows/scan.yml` executa diariamente às **08:00 em Brasília** (`11:00 UTC`) e também pode ser iniciado em *Actions → Buscar vagas → Run workflow*. Ele instala dependências, executa os testes e o build antes de fazer uma coleta única.

Em *Settings → Secrets and variables → Actions*, configure:

- `DATABASE_URL`: connection string PostgreSQL do Neon;
- `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID`: opcionais em conjunto. Se ausentes, a coleta persiste as vagas, mas não envia alertas.

O workflow é serializado para evitar execuções simultâneas. O código neste clone não cria nem altera recursos no Neon, secrets, workflows remotos ou configurações do GitHub; isso ainda depende de revisão e publicação autorizada.

## Configuração local

Requisitos: Node.js 22 ou superior e npm.

```bash
cp .env.example .env
# Preencha DATABASE_URL; Telegram é opcional.
npm ci
npm run typecheck
npm test
npm run build
```

Comandos úteis:

| Comando | Ação |
| --- | --- |
| `npm run scan` | Executa uma coleta única usando `tsx`. |
| `npm run start:once` | Executa uma coleta única a partir de `dist/`. |
| `npm start` | Inicia o processo contínuo/agendado. |
| `npm run typecheck` | Checa tipos sem gerar arquivos. |
| `npm test` | Executa a suíte Vitest, sem acessar sites ou serviços externos. |
| `npm run build` | Compila `src/` para `dist/`. |

Variáveis principais:

| Variável | Descrição |
| --- | --- |
| `DATABASE_URL` | Obrigatória; connection string `postgres://` ou `postgresql://`. |
| `ENABLED_COMPANIES` | IDs de fontes separados por vírgulas; vazio usa as fontes padrão do catálogo. |
| `TARGET_URL` | Sobrescreve o endereço quando uma única fonte está explicitamente selecionada. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Configuram alertas quando ambas estão preenchidas. |
| `REQUEST_TIMEOUT_MS` | Timeout das requisições (padrão: 20.000 ms; intervalo aceito: 1.000–120.000). |
| `TIMEZONE` | Fuso de exibição das datas; padrão `America/Sao_Paulo`. |
| `DIAGNOSTICS_DIR` | Diretório para diagnósticos de falhas dos scrapers que os suportam. |
| `LOG_LEVEL` | `debug`, `info`, `warn` ou `error`. |

`TARGET_COMPANY` é legado para a configuração de fonte única; no catálogo, cada scraper define o próprio nome. A configuração de produção do workflow usa `ENABLED_COMPANIES` do repositório/código e os secrets listados acima.

## Persistência e notificações

O schema em `src/database/schema.ts` cria `jobs` e `scan_runs` em PostgreSQL e adiciona de forma compatível as colunas `source_url`, `category`, `classification` e `classification_reason` a instalações anteriores. `classification` aceita `IT`/`non_IT`; vagas antigas recebem o padrão seguro `non_IT` até serem reclassificadas numa coleta válida.

A primeira coleta bem-sucedida de cada fonte cria uma baseline sem alertas retroativos. Em execuções seguintes, somente vagas novas, ativas, elegíveis e classificadas como TI são notificáveis. Falhas de envio permanecem pendentes para retry; a API do Telegram só é considerada confirmada quando responde com `ok === true`. Falhas de rede ou extração não alteram as vagas existentes nem criam uma baseline.

A URL original é conservada em `jobs.url`, e a URL de origem em `jobs.source_url`. Na fonte de Toledo, não confundir a listagem geral com candidatura individual.

## Testes e limitações conhecidas

Os testes usam PGlite (PostgreSQL em memória), fakes e fixtures HTML; não exigem credenciais, não acessam o Neon e não coletam páginas públicas. A cobertura inclui migração aditiva, classificação TI/não-TI, regras de localidade/remoto, persistência de vagas não-TI sem alerta, parser/scraper municipal e rótulo do link de Toledo.

A coleta real de cada site depende da disponibilidade e do HTML público no momento da execução. A fonte da Inside Systems pode bloquear navegadores automatizados. Nenhuma proteção, CAPTCHA ou bloqueio é contornado. As dependências apresentaram 9 vulnerabilidades no `npm ci` deste patch (1 moderada e 8 altas); não foi executado `npm audit fix`.
