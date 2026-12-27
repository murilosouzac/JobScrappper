export class InvalidUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidUrlError';
  }
}

const TRACKING_PARAM_PATTERNS: RegExp[] = [
  /^utm_/i,
  /^mc_(cid|eid)$/i,
  /^(fbclid|gclid|dclid|msclkid|igshid|yclid|twclid)$/i,
];

function isTrackingParam(name: string): boolean {
  return TRACKING_PARAM_PATTERNS.some((pattern) => pattern.test(name));
}

/**
 * Normaliza uma URL HTTP(S) para uso como chave de deduplicação.
 *
 * - valida protocolo HTTP/HTTPS;
 * - resolve URLs relativas quando `base` é informada;
 * - remove fragmento (#), parâmetros de rastreamento e barras finais do caminho;
 * - ordena os parâmetros restantes para que a ordem não gere chaves diferentes;
 * - preserva o caminho, demais parâmetros e a porta quando não for a padrão.
 *
 * A URL original da candidatura não é alterada por esta função; ela é
 * armazenada separadamente em `jobs.url`.
 */
export function normalizeUrl(input: string, base?: string): string {
  const raw = input.trim();
  if (!raw) {
    throw new InvalidUrlError('URL vazia.');
  }

  let url: URL;
  try {
    url = base ? new URL(raw, base) : new URL(raw);
  } catch {
    throw new InvalidUrlError(`URL inválida: ${raw}`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new InvalidUrlError(`Protocolo não suportado em URL: ${raw}`);
  }

  url.hash = '';

  const params = [...url.searchParams.entries()]
    .filter(([name]) => !isTrackingParam(name))
    .sort(([aName, aValue], [bName, bValue]) => {
      const byName = aName.localeCompare(bName);
      return byName !== 0 ? byName : aValue.localeCompare(bValue);
    });

  url.search = '';
  for (const [name, value] of params) {
    url.searchParams.append(name, value);
  }

  if (url.pathname.length > 1) {
    url.pathname = url.pathname.replace(/\/+$/, '');
  }

  return url.toString();
}
