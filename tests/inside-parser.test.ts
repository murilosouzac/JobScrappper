import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ScrapeError } from '../src/scrapers/errors.js';
import {
  cleanInlineText,
  extractExternalIdFromUrl,
  htmlToPlainText,
  parseContractTypeFromDescription,
  parseDetailPage,
  parseListingPage,
  parseModalityFromDescription,
} from '../src/scrapers/inside/parser.js';

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

function expectExtractionError(
  fn: () => unknown,
  options: { stage?: 'structure' | 'extract'; pattern?: RegExp } = {},
): ScrapeError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ScrapeError);
  const error = caught as ScrapeError;
  expect(error.kind).toBe('extraction');
  if (options.stage) {
    expect(error.stage).toBe(options.stage);
  }
  if (options.pattern) {
    expect(error.message).toMatch(options.pattern);
  }
  return error;
}

const DETAIL_FULL_DESCRIPTION = [
  'Venha fazer parte do nosso time!',
  '• Desenvolver APIs em Node.js;',
  '• Participar de revisões de código.',
  'Requisitos:',
  'TypeScript e SQL.',
  'Modalidade de trabalho: Híbrido.',
  'Modalidade de Contratação: CLT.',
  'Salário: A combinar.',
].join('\n');

describe('parseListingPage', () => {
  it('extrai os cartões de vaga da seção "Vagas abertas" com modalidade e localização', () => {
    const result = parseListingPage(fixture('listing-jobs.html'));

    expect(result).toEqual({
      pageState: 'jobs',
      cards: [
        {
          index: 0,
          title: 'Pessoa Desenvolvedora Backend Júnior',
          modality: 'Híbrido',
          location: 'Chapecó - SC',
        },
        {
          index: 1,
          title: 'Analista de Suporte N1',
          modality: 'Remoto',
        },
        {
          index: 2,
          title: 'Pessoa Desenvolvedora Front-end',
        },
        {
          index: 3,
          title: 'Banco de Talentos',
          modality: 'Presencial',
          location: 'Toledo - PR',
        },
      ],
    });
  });

  it('ignora cards fora da seção de vagas e botões de paginação', () => {
    const result = parseListingPage(fixture('listing-jobs.html'));
    const titles = result.cards.map((card) => card.title);

    expect(titles).not.toContain('Depoimento de cliente');
    expect(titles).toHaveLength(4);
    expect(result.cards.every((card) => card.index >= 0 && card.index < 4)).toBe(true);
  });

  it('não inclui campos opcionais quando não há chips correspondentes', () => {
    const card = parseListingPage(fixture('listing-jobs.html')).cards[2];

    expect(card).toBeDefined();
    expect(card).not.toHaveProperty('location');
    expect(card).not.toHaveProperty('modality');
  });

  it('reconhece a mensagem explícita de estado vazio como sucesso sem vagas', () => {
    expect(parseListingPage(fixture('listing-empty.html'))).toEqual({
      pageState: 'empty',
      cards: [],
    });
  });

  it('não confunde mensagem de filtro aplicado com ausência global de vagas', () => {
    expectExtractionError(() => parseListingPage(fixture('listing-filter-empty.html')), {
      stage: 'structure',
      pattern: /Estrutura da página não identificada/,
    });
  });

  it('trata estrutura desconhecida como erro de estrutura', () => {
    const error = expectExtractionError(
      () => parseListingPage(fixture('listing-unknown.html')),
      { stage: 'structure' },
    );
    expect(error.message).toContain('"Vagas abertas"');
  });

  it('trata shell SPA sem conteúdo dinâmico renderizado como erro de estrutura', () => {
    expectExtractionError(() => parseListingPage(fixture('listing-shell.html')), {
      stage: 'structure',
      pattern: /título "Vagas abertas" não encontrado/,
    });
  });

  it('trata cartão sem título reconhecível como erro de extração da etapa extract', () => {
    expectExtractionError(
      () => parseListingPage(fixture('listing-card-missing-title.html')),
      { stage: 'extract', pattern: /posição 0 não possui título/ },
    );
  });

  it.each([
    ['string vazia', ''],
    ['apenas espaços', '   \n  '],
  ])('rejeita HTML %s como erro de estrutura', (_label, html) => {
    expectExtractionError(() => parseListingPage(html), {
      stage: 'structure',
      pattern: /HTML vazio/,
    });
  });

  it('exige que o título da seção seja exatamente "Vagas abertas"', () => {
    const html =
      '<html><body><h5>Outras vagas</h5><div class="MuiStack-root"><p>Nenhuma vaga aberta no momento.</p></div></body></html>';
    // A mensagem explícita de estado vazio ainda é reconhecida pelo texto do body.
    expect(parseListingPage(html).pageState).toBe('empty');

    const htmlWithoutMessage =
      '<html><body><h5>Outras vagas</h5><div class="MuiCard-root"><h6>Vaga</h6></div></body></html>';
    expectExtractionError(() => parseListingPage(htmlWithoutMessage), {
      stage: 'structure',
    });
  });
});

describe('parseDetailPage', () => {
  it('extrai todos os campos disponíveis da página de detalhes completa', () => {
    expect(parseDetailPage(fixture('detail-full.html'))).toEqual({
      title: 'Pessoa Desenvolvedora Backend Júnior',
      company: 'Inside Sistemas',
      description: DETAIL_FULL_DESCRIPTION,
      location: 'Chapecó - SC',
      modality: 'Híbrido',
      contractType: 'CLT',
      publishedAt: '2026-12-20',
    });
  });

  it('usa fallbacks da descrição e meta tag quando não há empresa nem chips de modalidade/localização', () => {
    expect(parseDetailPage(fixture('detail-minimal.html'))).toEqual({
      title: 'Desenvolvedor .NET [Pleno/Sênior]',
      description: [
        'Responsabilidades: desenvolvimento de APIs e manutenção de sistemas.',
        'Modalidade de trabalho: A combinar.',
        'Modalidade de Contratação: CLT.',
        'Salário: A combinar.',
      ].join('\n'),
      modality: 'A combinar',
      contractType: 'CLT',
      publishedAt: '2026-12-22T09:30:00.000Z',
    });
  });

  it('mantém campos opcionais ausentes quando a página não os informa', () => {
    const detail = parseDetailPage(fixture('detail-no-contract.html'));

    expect(detail).toEqual({
      title: 'Banco de Talentos',
      company: 'Inside Sistemas',
      description: 'Cadastre seu currículo para oportunidades futuras.',
      location: 'Toledo PR',
      modality: 'Presencial',
    });
    expect(detail).not.toHaveProperty('contractType');
    expect(detail).not.toHaveProperty('publishedAt');
  });

  it('aceita página de detalhes com apenas o título obrigatório', () => {
    expect(parseDetailPage('<html><body><h5>Vaga somente título</h5></body></html>')).toEqual({
      title: 'Vaga somente título',
    });
  });

  it('lança erro de extração quando o título não existe', () => {
    expectExtractionError(() => parseDetailPage(fixture('detail-invalid.html')), {
      stage: 'extract',
      pattern: /título da vaga não encontrado/,
    });
  });

  it('lança erro de extração para HTML vazio', () => {
    expectExtractionError(() => parseDetailPage('   '), {
      stage: 'extract',
      pattern: /HTML vazio/,
    });
  });

  it('ignora chips de benefícios fora do cabeçalho da vaga', () => {
    const detail = parseDetailPage(fixture('detail-full.html'));
    expect(detail.modality).toBe('Híbrido');
    expect(detail.location).toBe('Chapecó - SC');
  });

  it('prefere a modalidade do chip à modalidade da descrição', () => {
    const html = `
      <html><body>
        <h5>Vaga híbrida</h5>
        <div class="MuiChip-root MuiChip-filled"><span class="MuiChip-label">Remoto</span></div>
        <div data-testid="descricao-vaga"><p>Modalidade de trabalho: Presencial.</p></div>
      </body></html>`;
    expect(parseDetailPage(html).modality).toBe('Remoto');
  });
});

describe('htmlToPlainText', () => {
  it('converte descrição HTML em texto legível, preservando parágrafos, listas e quebras', () => {
    const html =
      '<p>Venha fazer parte do nosso time!</p><ul><li>Desenvolver APIs em Node.js;</li><li>Participar de revisões de código.</li></ul><p>Requisitos:<br>TypeScript e SQL.<br>Modalidade de trabalho: Híbrido.<br>Modalidade de Contratação: CLT.<br>Salário: A combinar.</p>';
    expect(htmlToPlainText(html)).toBe(DETAIL_FULL_DESCRIPTION);
  });

  it('remove scripts/styles e normaliza espaços', () => {
    expect(
      htmlToPlainText(
        '<div><p>  Texto &amp; <strong>negrito</strong>  </p><style>.x{color:red}</style><script>alert(1)</script><p>Segunda&nbsp;linha<br>Terceira</p></div>',
      ),
    ).toBe('Texto & negrito\nSegunda linha\nTerceira');
  });

  it.each([
    undefined,
    null,
    '',
    '   ',
    123,
    {},
    '<p> </p>',
    '<script>alert(1)</script>',
  ])('retorna undefined para entrada sem texto: %j', (value) => {
    expect(htmlToPlainText(value)).toBeUndefined();
  });
});

describe('cleanInlineText', () => {
  it('colapsa espaços e remove bordas', () => {
    expect(cleanInlineText('  a   b\n\tc  ')).toBe('a b c');
  });

  it('retorna undefined para valores vazios ou não textuais', () => {
    expect(cleanInlineText('   ')).toBeUndefined();
    expect(cleanInlineText(undefined)).toBeUndefined();
    expect(cleanInlineText(42)).toBeUndefined();
  });
});

describe('parseModalityFromDescription', () => {
  it.each([
    ['Modalidade de trabalho: Presencial.', 'Presencial'],
    ['Modalidade de trabalho: A combinar.', 'A combinar'],
    ['modalidade de trabalho: Híbrido;', 'Híbrido'],
    ['Linha\nModalidade de trabalho: Remoto\nOutra', 'Remoto'],
  ])('extrai modalidade de %j', (description, expected) => {
    expect(parseModalityFromDescription(description)).toBe(expected);
  });

  it.each([undefined, '', 'Sem a linha de modalidade', 'Modalidade de contratação: CLT.'])(
    'retorna undefined para %j',
    (description) => {
      expect(parseModalityFromDescription(description)).toBeUndefined();
    },
  );
});

describe('parseContractTypeFromDescription', () => {
  it.each([
    ['Modalidade de Contratação: CLT.', 'CLT'],
    ['Modalidade de Contratacao: PJ;', 'PJ'],
    ['Modalidade de contratação: Estágio', 'Estágio'],
  ])('extrai contratação de %j', (description, expected) => {
    expect(parseContractTypeFromDescription(description)).toBe(expected);
  });

  it.each([undefined, '', 'Sem contratação informada', 'Modalidade de trabalho: Remoto.'])(
    'retorna undefined para %j',
    (description) => {
      expect(parseContractTypeFromDescription(description)).toBeUndefined();
    },
  );
});

describe('extractExternalIdFromUrl', () => {
  it.each([
    ['https://talentus.insidesistemas.ai/vaga/abc123', 'abc123'],
    ['https://talentus.insidesistemas.ai/vaga/abc123/', 'abc123'],
    ['https://talentus.insidesistemas.ai/vaga/abc-123_x?utm_source=x', 'abc-123_x'],
    ['https://talentus.insidesistemas.ai/vaga/token%20codificado', 'token codificado'],
  ])('extrai o identificador de %s', (url, expected) => {
    expect(extractExternalIdFromUrl(url)).toBe(expected);
  });

  it.each([
    'https://talentus.insidesistemas.ai/carreiras',
    'https://talentus.insidesistemas.ai/vaga/',
    'https://talentus.insidesistemas.ai/vaga/abc/extra',
    'nao-e-url',
  ])('retorna undefined para %s', (url) => {
    expect(extractExternalIdFromUrl(url)).toBeUndefined();
  });
});
