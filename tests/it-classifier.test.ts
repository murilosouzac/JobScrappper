import { describe, expect, it } from 'vitest';
import type { JobOpportunity } from '../src/domain/job.js';
import { classifyJobOpportunity } from '../src/services/it-classifier.service.js';

function job(overrides: Partial<JobOpportunity> = {}): JobOpportunity {
  return {
    title: 'Analista de Sistemas',
    url: 'https://jobs.example.test/analista-sistemas',
    company: 'Empresa Teste',
    location: 'Toledo/PR',
    ...overrides,
  };
}

describe('classifyJobOpportunity', () => {
  it.each([
    ['Desenvolvedor(a) Backend', 'Desenvolvimento'],
    ['Analista de Suporte N1', 'Suporte / Service Desk'],
    ['Técnico de rede', 'Suporte / Service Desk'],
    ['Analista de Dados Power BI', 'Dados / BI'],
  ])('classifica "%s" como TI elegível em Toledo/PR', (title, category) => {
    const result = classifyJobOpportunity(job({ title }));
    expect(result).toMatchObject({
      classification: 'IT',
      category,
      eligibleForNotification: true,
    });
  });

  it('classifica vaga não-TI como non_IT', () => {
    const result = classifyJobOpportunity(
      job({ title: 'Auxiliar de Produção', description: 'Atuação na linha de produção.' }),
    );
    expect(result.classification).toBe('non_IT');
    expect(result.eligibleForNotification).toBe(false);
  });

  it('descarta banco de talentos mesmo que a descrição cite tecnologias', () => {
    const result = classifyJobOpportunity(
      job({ title: 'Banco de Talentos', description: 'Vagas para React, Java e suporte de TI.' }),
    );
    expect(result).toMatchObject({
      classification: 'non_IT',
      category: 'Banco de Talentos',
      eligibleForNotification: false,
    });
  });

  it('aceita Toledo quando o estado é Paraná/PR', () => {
    for (const location of ['Toledo/PR', 'Toledo - Paraná']) {
      expect(
        classifyJobOpportunity(job({ location })).eligibleForNotification,
      ).toBe(true);
    }
  });

  it.each(['Toledo', 'Curitiba/PR', 'Toledo/SC'])('recusa localidade "%s" sem correspondência Toledo/PR ou remoto', (location) => {
    const result = classifyJobOpportunity(job({ location }));
    expect(result.classification).toBe('non_IT');
    expect(result.eligibleForNotification).toBe(false);
    expect(result.reason).toMatch(/Localidade/);
  });

  it('recusa vaga de TI sem localidade e sem indicação de remoto', () => {
    const result = classifyJobOpportunity(job({ location: undefined, modality: undefined }));
    expect(result).toMatchObject({
      classification: 'non_IT',
      eligibleForNotification: false,
      reason: 'Localidade não informada; somente Toledo/PR ou trabalho remoto é elegível.',
    });
  });

  it('aceita vaga remota mesmo quando localizada em outra cidade', () => {
    const result = classifyJobOpportunity(
      job({ location: 'Curitiba/PR', modality: 'Remoto' }),
    );
    expect(result.classification).toBe('IT');
    expect(result.eligibleForNotification).toBe(true);
  });

  it('reconhece trabalho remoto indicado na descrição', () => {
    const result = classifyJobOpportunity(
      job({ location: 'Cascavel/PR', description: 'Vaga 100% home office.' }),
    );
    expect(result.classification).toBe('IT');
    expect(result.eligibleForNotification).toBe(true);
  });

  it('não aceita trabalho remoto restrito a outro país', () => {
    const result = classifyJobOpportunity(
      job({ location: 'Curitiba/PR', modality: 'Remote, USA only' }),
    );
    expect(result.classification).toBe('non_IT');
    expect(result.eligibleForNotification).toBe(false);
  });
});
