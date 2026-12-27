import { describe, expect, it } from 'vitest';
import { InvalidUrlError, normalizeUrl } from '../src/utils/normalize-url.js';

describe('normalizeUrl', () => {
  it('remove fragmento e barras finais do caminho', () => {
    expect(normalizeUrl('https://example.com/vaga/900001#candidatar')).toBe(
      'https://example.com/vaga/900001',
    );
    expect(normalizeUrl('https://example.com/vaga/900001///')).toBe(
      'https://example.com/vaga/900001',
    );
  });

  it('preserva a barra da raiz e normaliza host/protocolo', () => {
    expect(normalizeUrl('HTTPS://Example.COM/')).toBe('https://example.com/');
    expect(normalizeUrl('https://Example.com/Vaga/900001/')).toBe(
      'https://example.com/Vaga/900001',
    );
  });

  it('remove parâmetros de rastreamento e ordena os restantes', () => {
    expect(
      normalizeUrl(
        'https://example.com/vaga?b=2&utm_source=alertas&a=1&fbclid=abc&utm_medium=email&a=0#top',
      ),
    ).toBe('https://example.com/vaga?a=0&a=1&b=2');

    expect(
      normalizeUrl(
        'https://example.com/vaga?UTM_Campaign=x&gclid=1&mc_cid=2&mc_eid=3&msclkid=4&dclid=5&yclid=6&igshid=7&twclid=8&ref=parceiro',
      ),
    ).toBe('https://example.com/vaga?ref=parceiro');
  });

  it('não deixa interrogação sobrando quando só havia rastreamento ou fragmento', () => {
    expect(normalizeUrl('https://example.com/vaga?utm_source=x#apply')).toBe(
      'https://example.com/vaga',
    );
  });

  it('preserva porta não padrão e remove a porta padrão', () => {
    expect(normalizeUrl('http://example.com:8080/vaga/900001/')).toBe(
      'http://example.com:8080/vaga/900001',
    );
    expect(normalizeUrl('https://example.com:443/vaga/900001')).toBe(
      'https://example.com/vaga/900001',
    );
  });

  it('resolve URL relativa quando a base é informada', () => {
    expect(
      normalizeUrl(
        '/vaga/900001/?utm_source=alertas#apply',
        'https://talentus.insidesistemas.ai/carreiras',
      ),
    ).toBe('https://talentus.insidesistemas.ai/vaga/900001');

    expect(
      normalizeUrl(
        '//talentus.insidesistemas.ai/vaga/900002/',
        'https://talentus.insidesistemas.ai/carreiras',
      ),
    ).toBe('https://talentus.insidesistemas.ai/vaga/900002');
  });

  it('é idempotente', () => {
    const once = normalizeUrl(
      'https://example.com/vaga/900001/?utm_source=x&b=2&a=1#top',
    );
    expect(normalizeUrl(once)).toBe(once);
  });

  it.each([
    '',
    '   ',
    'não é uma url',
    '/vaga/900001',
    'ftp://example.com/vaga/900001',
    'javascript:alert(1)',
    'mailto:alguem@example.com',
  ])('rejeita URL inválida ou sem base: %j', (input) => {
    expect(() => normalizeUrl(input)).toThrow(InvalidUrlError);
  });
});
