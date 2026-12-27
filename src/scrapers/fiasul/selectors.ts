export const FIASUL_SELECTORS = {
  /** Seção principal de listagem de vagas na página /trabalhe-conosco. */
  listingSection: 'section.vagas',
  /** Links de vagas dentro da listagem. */
  listingCardLink: 'section.vagas div.col-12 > a',
  /** Título da vaga na página de detalhes (/vaga/<slug>/<id>). */
  detailTitle: 'section.banner-vaga-detalhe h1',
  /** Container da descrição da vaga na página de detalhes. */
  detailDescription: 'section.exibir_vaga .description',
  /** Colunas de metadados (Área, Turno, Cidade) na página de detalhes. */
  detailInfoColumns: 'section.exibir_vaga .info .column',
} as const;
