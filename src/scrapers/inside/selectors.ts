/**
 * Seletores e marcadores observados na página pública de carreiras da Inside
 * Systems em 27/12/2026 (https://talentus.insidesistemas.ai/carreiras).
 *
 * A página é uma SPA: o HTML inicial contém apenas o shell e o conteúdo só
 * aparece depois da renderização no navegador. Todos os seletores usados pelo
 * scraper e pelo parser ficam centralizados aqui para facilitar manutenção.
 */
export const INSIDE_SELECTORS = {
  /** Raiz da aplicação React/MUI. */
  appRoot: '#root',
  /** Título da seção que contém a grade de vagas na listagem. */
  listingHeading: 'h5',
  listingHeadingText: 'Vagas abertas',
  /** Cartões MUI; fora do container do título (depoimentos/formulário) são ignorados. */
  jobCard: '.MuiCard-root',
  /** Título da vaga dentro de cada cartão. */
  cardTitle: 'h6',
  /** Chips MUI (modalidade, localização, área, PcD e benefícios). */
  chip: '.MuiChip-root',
  chipLabel: '.MuiChip-label',
  chipFilledClass: 'MuiChip-filled',
  chipInfoClass: 'MuiChip-outlinedInfo',
  chipPrimaryClass: 'MuiChip-outlinedPrimary',
  chipOutlinedDefaultClass: 'MuiChip-outlinedDefault',
  /** Ícone que identifica o chip de localização. */
  locationIcon: '[data-testid="PlaceIcon"]',
  /** Botão que abre os detalhes da vaga em uma nova aba. */
  cardButton: 'button',
  cardButtonText: 'Ver vaga',
  /** Mensagem explícita exibida quando não há vagas abertas (sem filtros). */
  emptyStateText: 'Nenhuma vaga aberta no momento.',
  /** Mensagem exibida apenas quando há filtros aplicados; não é estado vazio global. */
  filteredEmptyStateText: 'Nenhuma vaga encontrada com esses filtros.',
  /** Página de detalhes da vaga. */
  detailTitle: 'h5',
  /** Empresa logo abaixo do título; ausente em algumas vagas. */
  detailCompany: 'h6',
  /** Container HTML da descrição da vaga. */
  detailDescription: '[data-testid="descricao-vaga"]',
  /** Data de publicação, quando a página disponibilizar. */
  detailPublishedTime: 'time[datetime]',
  detailPublishedMeta: 'meta[property="article:published_time"]',
  /** Marcadores de página de desafio/bloqueio (Cloudflare e similares). */
  challengeTitleTexts: [
    'Just a moment...',
    'Um momento…',
    'Um momento...',
    'Attention Required! | Cloudflare',
    'Access denied',
  ],
  challengeBodyMarkers: [
    'Checking your browser before accessing',
    'Verifique se você é humano',
    'Verificando se o site está conectado',
    'Enable JavaScript and cookies to continue',
    'Habilite JavaScript e cookies para continuar',
    '_cf_chl_opt',
    'cf-challenge',
    'challenge-platform',
  ],
  blockedStatusCodes: [403, 429],
} as const;
