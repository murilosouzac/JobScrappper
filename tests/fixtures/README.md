# Fixtures de teste

Todas as fixtures deste diretório são **sintéticas**. Elas foram modeladas a partir da estrutura pública observada na página de carreiras da Inside Systems (`https://talentus.insidesistemas.ai/carreiras`) em 27/12/2026, mas **não representam vagas reais** nem dados de candidatos.

| Arquivo | Finalidade |
| --- | --- |
| `listing-jobs.html` | Página de carreiras renderizada com cartões de vaga, chips variados, botões de paginação e um card fora da seção de vagas. |
| `listing-empty.html` | Página renderizada com a mensagem explícita `Nenhuma vaga aberta no momento.` e sem cartões. |
| `listing-filter-empty.html` | Mensagem de estado vazio causada apenas por filtros, que não pode ser tratada como ausência global de vagas. |
| `listing-unknown.html` | Página com estrutura desconhecida (manutenção), que deve gerar erro de estrutura. |
| `listing-shell.html` | Shell da SPA sem conteúdo dinâmico renderizado, simulando falha de renderização por JavaScript. |
| `listing-card-missing-title.html` | Cartão de vaga sem título reconhecível, que deve gerar erro de extração. |
| `detail-full.html` | Detalhes completos: empresa, modalidade, localização, data, descrição, contratação e benefícios. |
| `detail-support.html` | Detalhes de vaga de suporte com chips de modalidade/localização, chip informativo PcD e contratação na descrição. |
| `detail-frontend.html` | Detalhes de vaga de desenvolvimento sem empresa/localização no cabeçalho, com modalidade e contratação extraídas da descrição. |
| `detail-minimal.html` | Detalhes sem empresa/chips de modalidade e localização, com data via meta tag e campos extraídos da descrição. |
| `detail-no-contract.html` | Detalhes sem linhas de modalidade/contratação na descrição e sem localização via ícone. |
| `detail-invalid.html` | Detalhes sem o título obrigatório da vaga, que devem gerar erro de extração. |
