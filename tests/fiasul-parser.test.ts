import { describe, expect, it } from 'vitest';
import { ScrapeError } from '../src/scrapers/errors.js';
import {
  cardToJob,
  extractExternalIdFromUrl,
  parseDetailPage,
  parseListingPage,
} from '../src/scrapers/fiasul/parser.js';

const LISTING_WITH_JOBS = `
<html>
  <body>
    <section class="bloco-default vagas">
      <div class="container">
        <div class="col-12">
          <a href="https://www.fiasul.com.br/vaga/analista-de-suporte-jr/21">
            <h3>Analista de Suporte JR</h3>
            <p>Tecnologia da Informação (TI)</p>
          </a>
        </div>
        <div class="col-12">
          <a href="/vaga/tecnico-de-seguranca/33">
            <h3>Técnico de Segurança</h3>
            <p>Segurança do Trabalho</p>
          </a>
        </div>
      </div>
    </section>
  </body>
</html>
`;

const LISTING_EMPTY = `
<html>
  <body>
    <section class="bloco-default vagas">
      <div class="container">
        <div class="col-12">
          <h2>Vagas disponíveis</h2>
        </div>
      </div>
    </section>
  </body>
</html>
`;

const DETAIL_HTML = `
<html>
  <body>
    <section class="bloco-default banner-vaga-detalhe">
      <div class="container">
        <small>Vagas</small>
        <h1>Analista de Suporte JR</h1>
      </div>
    </section>
    <section class="bloco-default exibir_vaga">
      <div class="container">
        <div class="row">
          <div class="col-12 description">
            <p><strong>Sobre a vaga:</strong> Suporte ao ERP TOTVS Protheus.</p>
            <ul>
              <li>Atendimento aos usuários</li>
              <li>Consultas SQL</li>
            </ul>
          </div>
          <div class="col-12">
            <div class="row info">
              <div class="col-sm-3 column">
                <span>Área</span>
                <strong>Tecnologia da Informação (TI)</strong>
              </div>
              <div class="col-sm-4 column">
                <span>Turno</span>
                <strong>Comercial</strong>
              </div>
              <div class="col-sm-3 column">
                <span>Cidade</span>
                <strong>Toledo/PR</strong>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  </body>
</html>
`;

describe('Fiasul parser', () => {
  it('extrai vagas da listagem e resolve URLs relativas', () => {
    const result = parseListingPage(
      LISTING_WITH_JOBS,
      'https://www.fiasul.com.br/trabalhe-conosco',
    );

    expect(result.pageState).toBe('jobs');
    expect(result.cards).toEqual([
      {
        index: 0,
        title: 'Analista de Suporte JR',
        url: 'https://www.fiasul.com.br/vaga/analista-de-suporte-jr/21',
        area: 'Tecnologia da Informação (TI)',
      },
      {
        index: 1,
        title: 'Técnico de Segurança',
        url: 'https://www.fiasul.com.br/vaga/tecnico-de-seguranca/33',
        area: 'Segurança do Trabalho',
      },
    ]);
  });

  it('retorna estado vazio quando section.vagas existe sem links', () => {
    const result = parseListingPage(
      LISTING_EMPTY,
      'https://www.fiasul.com.br/trabalhe-conosco',
    );
    expect(result).toEqual({ pageState: 'empty', cards: [] });
  });

  it('lança erro de estrutura quando section.vagas não existe', () => {
    expect(() => parseListingPage('<html><body><p>Manutenção</p></body></html>')).toThrow(
      ScrapeError,
    );
  });

  it('extrai detalhes completos da página da vaga', () => {
    const detail = parseDetailPage(DETAIL_HTML);
    expect(detail).toEqual({
      title: 'Analista de Suporte JR',
      description:
        'Sobre a vaga: Suporte ao ERP TOTVS Protheus.\n• Atendimento aos usuários\n• Consultas SQL',
      area: 'Tecnologia da Informação (TI)',
      shift: 'Comercial',
      city: 'Toledo/PR',
    });
  });

  it('monta JobOpportunity priorizando Cidade como localização', () => {
    const job = cardToJob(
      {
        index: 0,
        title: 'Analista de Suporte JR',
        url: 'https://www.fiasul.com.br/vaga/analista-de-suporte-jr/21',
        area: 'Tecnologia da Informação (TI)',
      },
      'Fiasul',
      parseDetailPage(DETAIL_HTML),
    );

    expect(job).toEqual({
      title: 'Analista de Suporte JR',
      url: 'https://www.fiasul.com.br/vaga/analista-de-suporte-jr/21',
      company: 'Fiasul',
      externalId: '21',
      location: 'Toledo/PR',
      description:
        'Área: Tecnologia da Informação (TI)\nTurno: Comercial\n\nSobre a vaga: Suporte ao ERP TOTVS Protheus.\n• Atendimento aos usuários\n• Consultas SQL',
    });
  });

  it('extrai externalId da URL da Fiasul', () => {
    expect(
      extractExternalIdFromUrl('https://www.fiasul.com.br/vaga/armazenista-expedicao/8'),
    ).toBe('8');
    expect(extractExternalIdFromUrl('https://www.fiasul.com.br/trabalhe-conosco')).toBeUndefined();
  });
});
