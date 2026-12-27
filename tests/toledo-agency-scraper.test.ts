import { describe, expect, it } from 'vitest';
import { ToledoAgencyScraper } from '../src/scrapers/toledo-agency/scraper.js';

const TARGET_URL = 'https://www.toledo.pr.gov.br/servicos/cidadao/agencia_do_trabalhador/vagas-de-emprego-disponiveis';
const HTML = `<div class="node__content"><div class="field--name-body">
  <p>Vagas disponíveis na Agência do Trabalhador de Toledo</p>
  <p><strong>Técnico de rede 1<br>Auxiliar de produção 2</strong></p>
</div></div>`;

describe('ToledoAgencyScraper', () => {
  it('preserva origem municipal e cria identificadores estáveis para cada cargo', async () => {
    const scraper = new ToledoAgencyScraper({
      targetUrl: TARGET_URL,
      timeoutMs: 5000,
      fetchPage: async (url, timeoutMs) => {
        expect(url).toBe(TARGET_URL);
        expect(timeoutMs).toBe(5000);
        return { html: HTML, url, status: 200 };
      },
    });

    const result = await scraper.scrape();
    expect(result).toMatchObject({
      source: 'toledo-agency-page',
      pageState: 'jobs',
      cardsFound: 2,
    });
    expect(result.jobs).toHaveLength(2);
    expect(result.jobs[0]).toMatchObject({
      title: 'Técnico de rede',
      company: 'Agência do Trabalhador de Toledo',
      sourceUrl: TARGET_URL,
      location: 'Toledo/PR',
      externalId: 'toledo-agency:tecnico-de-rede',
    });
    const jobUrl = new URL(result.jobs[0]!.url);
    const listingUrl = new URL(TARGET_URL);
    expect(jobUrl.origin + jobUrl.pathname).toBe(listingUrl.origin + listingUrl.pathname);
    expect(jobUrl.searchParams.get('jobwatcher_position')).toBe('tecnico-de-rede');
    expect(result.jobs[0]?.description).toContain('não fornece link individual por cargo');
    expect(result.jobs[0]?.description).toContain('Quantidade divulgada pela Agência do Trabalhador: 1.');
  });
});
