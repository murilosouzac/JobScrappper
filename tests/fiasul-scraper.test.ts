import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ScrapeError } from '../src/scrapers/errors.js';
import { FiasulScraper } from '../src/scrapers/fiasul/scraper.js';
import { createLogger } from '../src/utils/logger.js';

const LISTING_HTML = `
<html><body>
  <section class="bloco-default vagas">
    <div class="col-12">
      <a href="https://www.fiasul.com.br/vaga/analista-de-suporte-jr/21">
        <h3>Analista de Suporte JR</h3>
        <p>Tecnologia da Informação (TI)</p>
      </a>
    </div>
    <div class="col-12">
      <a href="https://www.fiasul.com.br/vaga/analista-de-suporte-jr/21?ref=dup">
        <h3>Analista de Suporte JR</h3>
        <p>Tecnologia da Informação (TI)</p>
      </a>
    </div>
  </section>
</body></html>
`;

const DETAIL_HTML = `
<html><body>
  <section class="bloco-default banner-vaga-detalhe"><h1>Analista de Suporte JR</h1></section>
  <section class="bloco-default exibir_vaga">
    <div class="description"><p>Suporte ao ERP TOTVS Protheus.</p></div>
    <div class="info">
      <div class="column"><span>Área</span><strong>TI</strong></div>
      <div class="column"><span>Turno</span><strong>Comercial</strong></div>
      <div class="column"><span>Cidade</span><strong>Toledo/PR</strong></div>
    </div>
  </section>
</body></html>
`;

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jobwatcher-fiasul-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('FiasulScraper', () => {
  it('extrai listagem + detalhes e deduplica por externalId', async () => {
    const scraper = new FiasulScraper({
      targetUrl: 'https://www.fiasul.com.br/trabalhe-conosco',
      company: 'Fiasul',
      timeoutMs: 5000,
      logger: createLogger('silent'),
      diagnosticsDir: createTempDir(),
      fetchPage: async (url) => {
        if (url.includes('/trabalhe-conosco')) {
          return { html: LISTING_HTML, url, status: 200 };
        }
        return { html: DETAIL_HTML, url, status: 200 };
      },
    });

    const result = await scraper.scrape();
    expect(result.pageState).toBe('jobs');
    expect(result.source).toBe('fiasul-page');
    expect(result.cardsFound).toBe(2);
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]).toMatchObject({
      title: 'Analista de Suporte JR',
      company: 'Fiasul',
      externalId: '21',
      location: 'Toledo/PR',
    });
    expect(result.jobs[0]?.description).toContain('Suporte ao ERP TOTVS Protheus.');
  });

  it('mantém dados da listagem se a página de detalhes falhar', async () => {
    const scraper = new FiasulScraper({
      targetUrl: 'https://www.fiasul.com.br/trabalhe-conosco',
      company: 'Fiasul',
      timeoutMs: 5000,
      logger: createLogger('silent'),
      diagnosticsDir: createTempDir(),
      fetchPage: async (url) => {
        if (url.includes('/trabalhe-conosco')) {
          return { html: LISTING_HTML, url, status: 200 };
        }
        throw new Error('Falha temporária no detalhe');
      },
    });

    const result = await scraper.scrape();
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]).toMatchObject({
      title: 'Analista de Suporte JR',
      location: 'Tecnologia da Informação (TI)',
      externalId: '21',
    });
  });

  it('salva diagnóstico quando a estrutura da listagem é desconhecida', async () => {
    const diagnosticsDir = createTempDir();
    const scraper = new FiasulScraper({
      targetUrl: 'https://www.fiasul.com.br/trabalhe-conosco',
      company: 'Fiasul',
      timeoutMs: 5000,
      logger: createLogger('silent'),
      diagnosticsDir,
      fetchPage: async (url) => ({
        html: '<html><body><h1>Página alterada</h1></body></html>',
        url,
        status: 200,
      }),
    });

    await expect(scraper.scrape()).rejects.toThrow(ScrapeError);
    const files = readdirSync(diagnosticsDir);
    expect(files.some((name) => name.endsWith('.html'))).toBe(true);
    expect(files.some((name) => name.endsWith('.json'))).toBe(true);
  });
});
