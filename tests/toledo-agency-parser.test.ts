import { describe, expect, it } from 'vitest';
import { ScrapeError } from '../src/scrapers/errors.js';
import { parseAgencyListing } from '../src/scrapers/toledo-agency/parser.js';

function page(content: string): string {
  return `<html><body><div class="node__content"><div class="field--name-body">${content}</div></div></body></html>`;
}

const heading = '<p><strong>Vagas disponíveis na Agência do Trabalhador de Toledo</strong></p>';

describe('parseAgencyListing', () => {
  it('extrai cargo e quantidade separados por quebras de linha HTML', () => {
    const result = parseAgencyListing(
      page(`${heading}<p><strong>Técnico de rede 1<br>Analista de suporte 2</strong></p>`),
    );
    expect(result.pageState).toBe('jobs');
    expect(result.jobs).toEqual([
      { title: 'Técnico de rede', count: 1, slug: 'tecnico-de-rede' },
      { title: 'Analista de suporte', count: 2, slug: 'analista-de-suporte' },
    ]);
  });

  it('normaliza acentos e preserva observação de vaga exclusiva PCD', () => {
    const result = parseAgencyListing(
      page(`${heading}<p>(Exclusiva PCD ou reabilitado pelo INSS) Técnico de informática 1</p>`),
    );
    expect(result.jobs).toEqual([
      {
        title: 'Técnico de informática',
        count: 1,
        slug: 'tecnico-de-informatica',
        note: 'Vaga exclusiva para PCD ou reabilitado pelo INSS.',
      },
    ]);
  });

  it('deduplica cargos repetidos pelo slug', () => {
    const result = parseAgencyListing(
      page(`${heading}<p>Analista de suporte 1<br>Analista de suporte 2</p>`),
    );
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]?.count).toBe(1);
  });

  it('reconhece lista explicitamente sem vagas', () => {
    const result = parseAgencyListing(
      page(`${heading}<p>Nenhuma vaga disponível no momento.</p>`),
    );
    expect(result).toEqual({ pageState: 'empty', jobs: [] });
  });

  it.each([
    '',
    '<html><body><p>Manutenção programada</p></body></html>',
    '<html><body><div class="node__content"><div class="field--name-body"><p>Conteúdo inesperado</p></div></div></body></html>',
  ])('rejeita HTML vazio ou estrutura inesperada sem virar lista vazia', (html) => {
    expect(() => parseAgencyListing(html)).toThrow(ScrapeError);
  });
});
