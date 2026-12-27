import { describe, expect, it } from 'vitest';
import { formatNewJobMessage } from '../src/services/notification.service.js';

describe('mensagem para listagem da Agência de Toledo', () => {
  it('não apresenta o link da página municipal como candidatura individual', () => {
    const url = 'https://www.toledo.pr.gov.br/servicos/cidadao/agencia_do_trabalhador/vagas-de-emprego-disponiveis?jobwatcher_position=tecnico-de-rede';
    const message = formatNewJobMessage(
      {
        id: 1,
        title: 'Técnico de rede',
        company: 'Agência do Trabalhador de Toledo',
        location: 'Toledo/PR',
        url,
      },
      '2026-12-27T12:00:00.000Z',
    );
    expect(message).toContain(`Listagem oficial (não é link individual de candidatura): ${url}`);
    expect(message).not.toMatch(/\nLink:/);
  });
});
