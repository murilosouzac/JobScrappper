import { describe, expect, it } from 'vitest';
import type {
  JobOpportunity,
  JobRecord,
  NormalizedJobOpportunity,
} from '../src/domain/job.js';
import { ComparisonService } from '../src/services/comparison.service.js';
import { makeJobRecord } from './helpers.js';

const comparison = new ComparisonService();

function opportunity(overrides: Partial<JobOpportunity> = {}): JobOpportunity {
  return {
    title: 'Desenvolvedor(a) Backend Júnior',
    url: 'https://talentus.insidesistemas.ai/vaga/900001',
    company: 'Inside Systems',
    externalId: '900001',
    ...overrides,
  };
}

function normalized(
  overrides: Partial<NormalizedJobOpportunity> = {},
): NormalizedJobOpportunity {
  return {
    title: 'Desenvolvedor(a) Backend Júnior',
    url: 'https://talentus.insidesistemas.ai/vaga/900001',
    urlNormalized: 'https://talentus.insidesistemas.ai/vaga/900001',
    company: 'Inside Systems',
    externalId: '900001',
    ...overrides,
  };
}

describe('ComparisonService.normalizeJob', () => {
  it('limpa campos, preserva a URL original e calcula a URL normalizada', () => {
    const result = comparison.normalizeJob(
      opportunity({
        title: '  Desenvolvedor(a)   Backend Júnior  ',
        url: 'https://talentus.insidesistemas.ai/vaga/900001/?utm_source=alertas#top',
        description: '  Linha 1\r\n\r\nLinha 2  ',
        location: '  Chapecó - SC ',
        externalId: '  900001 ',
      }),
    );

    expect(result).toEqual({
      title: 'Desenvolvedor(a) Backend Júnior',
      url: 'https://talentus.insidesistemas.ai/vaga/900001/?utm_source=alertas#top',
      urlNormalized: 'https://talentus.insidesistemas.ai/vaga/900001',
      company: 'Inside Systems',
      externalId: '900001',
      description: 'Linha 1\n\nLinha 2',
      location: 'Chapecó - SC',
    });
  });

  it('omite campos opcionais vazios', () => {
    const result = comparison.normalizeJob(
      opportunity({
        externalId: '   ',
        description: '   ',
        location: '',
        modality: '  ',
        contractType: '',
        publishedAt: '   ',
      }),
    );

    expect(result).not.toBeNull();
    expect(result).not.toHaveProperty('externalId');
    expect(result).not.toHaveProperty('description');
    expect(result).not.toHaveProperty('location');
    expect(result).not.toHaveProperty('modality');
    expect(result).not.toHaveProperty('contractType');
    expect(result).not.toHaveProperty('publishedAt');
  });

  it('limpa modalidade, tipo de contratação e data de publicação', () => {
    const result = comparison.normalizeJob(
      opportunity({
        modality: '  Híbrido  ',
        contractType: '  CLT ',
        publishedAt: ' 2026-12-20 ',
      }),
    );

    expect(result).toMatchObject({
      modality: 'Híbrido',
      contractType: 'CLT',
      publishedAt: '2026-12-20',
    });
  });

  it.each([
    ['título vazio', { title: '   ' }],
    ['empresa vazia', { company: '  ' }],
    ['URL vazia', { url: '  ' }],
    ['URL inválida', { url: 'não é url' }],
    ['protocolo não HTTP', { url: 'ftp://example.com/vaga/1' }],
  ])('retorna null para %s', (_label, overrides) => {
    expect(comparison.normalizeJob(opportunity(overrides))).toBeNull();
  });
});

describe('ComparisonService.deduplicateJobs', () => {
  it('remove duplicatas pelo mesmo externalId', () => {
    const jobs = comparison.deduplicateJobs([
      opportunity(),
      opportunity({ url: 'https://talentus.insidesistemas.ai/vaga/outra-url' }),
    ]);

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.url).toBe('https://talentus.insidesistemas.ai/vaga/900001');
  });

  it('remove duplicatas pela URL normalizada, mesmo com IDs diferentes ou ausentes', () => {
    const jobs = comparison.deduplicateJobs([
      opportunity({ externalId: '900001' }),
      opportunity({
        externalId: '999999',
        url: 'https://talentus.insidesistemas.ai/vaga/900001/?utm_source=email#apply',
      }),
      opportunity({
        externalId: undefined,
        url: 'https://TALENTUS.INSIDESISTEMAS.AI/vaga/900001',
      }),
    ]);

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.externalId).toBe('900001');
  });

  it('preenche campos opcionais ausentes a partir do duplicado', () => {
    const jobs = comparison.deduplicateJobs([
      opportunity(),
      opportunity({
        title: 'Outro título não deve sobrescrever',
        description: 'Descrição vinda do duplicado',
        location: 'Chapecó - SC',
        url: 'https://talentus.insidesistemas.ai/vaga/900001?utm_source=x',
      }),
    ]);

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      title: 'Desenvolvedor(a) Backend Júnior',
      description: 'Descrição vinda do duplicado',
      location: 'Chapecó - SC',
    });
  });

  it('preenche modalidade, contratação e data a partir do duplicado', () => {
    const jobs = comparison.deduplicateJobs([
      opportunity(),
      opportunity({
        modality: 'Remoto',
        contractType: 'PJ',
        publishedAt: '2026-12-21',
        url: 'https://talentus.insidesistemas.ai/vaga/900001?utm_source=x',
      }),
    ]);

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      modality: 'Remoto',
      contractType: 'PJ',
      publishedAt: '2026-12-21',
    });
  });

  it('associa posteriormente um ID a uma vaga que chegou primeiro só com URL', () => {
    const jobs = comparison.deduplicateJobs([
      opportunity({ externalId: undefined }),
      opportunity({ externalId: '900001' }),
      opportunity({
        externalId: '900001',
        url: 'https://talentus.insidesistemas.ai/vaga/900001?utm_source=terceira',
      }),
    ]);

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.externalId).toBe('900001');
  });

  it('ignora registros inválidos e preserva a ordem dos válidos', () => {
    const jobs = comparison.deduplicateJobs([
      opportunity({ title: '' }),
      opportunity({ externalId: '1', title: 'Vaga 1' }),
      opportunity({ externalId: '2', title: 'Vaga 2', url: 'https://example.com/vaga/2' }),
      opportunity({ externalId: '3', title: 'Vaga 3', url: 'ftp://example.com/vaga/3' }),
      opportunity({ externalId: '4', title: 'Vaga 4', url: 'https://example.com/vaga/4' }),
    ]);

    expect(jobs.map((job) => job.title)).toEqual(['Vaga 1', 'Vaga 2', 'Vaga 4']);
  });
});

describe('ComparisonService.findMatch', () => {
  const jobA = makeJobRecord({
    id: 1,
    externalId: '900001',
    urlNormalized: 'https://example.com/vaga/900001',
  });
  const jobB = makeJobRecord({
    id: 2,
    externalId: '900002',
    urlNormalized: 'https://example.com/vaga/900002',
  });

  it('prioriza a correspondência por externalId', () => {
    const candidate = normalized({
      externalId: '900002',
      urlNormalized: 'https://example.com/vaga/900001',
    });
    expect(comparison.findMatch([jobA, jobB], candidate)?.id).toBe(jobB.id);
  });

  it('usa a URL normalizada quando não há correspondência por ID', () => {
    const candidate = normalized({
      externalId: '999999',
      urlNormalized: 'https://example.com/vaga/900002',
    });
    expect(comparison.findMatch([jobA, jobB], candidate)?.id).toBe(jobB.id);

    const withoutId = normalized({
      externalId: undefined,
      urlNormalized: 'https://example.com/vaga/900001',
    });
    expect(comparison.findMatch([jobA, jobB], withoutId)?.id).toBe(jobA.id);
  });

  it('retorna null quando não há correspondência', () => {
    const candidate = normalized({
      externalId: '999999',
      urlNormalized: 'https://example.com/vaga/999999',
    });
    expect(comparison.findMatch([jobA, jobB], candidate)).toBeNull();
    expect(comparison.findMatch([], candidate)).toBeNull();
  });
});

describe('ComparisonService.detectChanges', () => {
  const base: JobRecord = makeJobRecord();

  it('não retorna mudanças quando nada relevante mudou', () => {
    expect(
      comparison.detectChanges(base, normalized({ description: base.description ?? undefined, location: base.location ?? undefined })),
    ).toEqual([]);
  });

  it('detecta título, URL, descrição, localização e externalId', () => {
    const changes = comparison.detectChanges(base, {
      title: 'Novo título',
      url: 'https://example.com/vaga/900001-nova',
      urlNormalized: 'https://example.com/vaga/900001-nova',
      company: base.company,
      description: 'Nova descrição',
      location: 'Florianópolis - SC',
      externalId: '900010',
    });

    expect(changes).toEqual([
      'title',
      'url',
      'description',
      'location',
      'externalId',
    ]);
  });

  it('detecta mudança de URL quando a URL normalizada difere', () => {
    const changes = comparison.detectChanges(base, {
      ...normalized(),
      url: 'https://example.com/vaga/900001?pagina=2',
      urlNormalized: 'https://example.com/vaga/900001?pagina=2',
    });
    expect(changes).toEqual(['url']);
  });

  it('não considera mudança variações que normalizam para a mesma URL', () => {
    const changes = comparison.detectChanges(base, {
      ...normalized(),
      url: `${base.url}?utm_source=email#topo`,
      urlNormalized: base.urlNormalized,
    });
    expect(changes).toEqual([]);
  });

  it('não apaga nem considera mudança campos opcionais ausentes no candidato', () => {
    const existing = makeJobRecord({
      description: 'Descrição existente',
      location: 'Chapecó - SC',
    });
    const candidate: NormalizedJobOpportunity = {
      title: existing.title,
      url: existing.url,
      urlNormalized: existing.urlNormalized,
      company: existing.company,
    };

    expect(comparison.detectChanges(existing, candidate)).toEqual([]);
  });

  it('detecta mudanças de modalidade, contratação e data de publicação', () => {
    const changes = comparison.detectChanges(base, {
      ...normalized(),
      description: base.description ?? undefined,
      location: base.location ?? undefined,
      modality: 'Remoto',
      contractType: 'PJ',
      publishedAt: '2026-12-21',
    });

    expect(changes).toEqual(['modality', 'contractType', 'publishedAt']);
  });

  it('marca reactivated quando a vaga estava indisponível', () => {
    const existing = makeJobRecord({
      status: 'unavailable',
      closedAt: '2026-12-26T12:00:00.000Z',
    });
    expect(comparison.detectChanges(existing, normalized())).toEqual([
      'reactivated',
    ]);
  });
});
