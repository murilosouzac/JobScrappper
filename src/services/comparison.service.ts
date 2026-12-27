import type {
  JobChange,
  JobOpportunity,
  JobRecord,
  NormalizedJobOpportunity,
} from '../domain/job.js';
import { normalizeUrl } from '../utils/normalize-url.js';

function cleanInline(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > 0 ? normalized : undefined;
}

function cleanMultiline(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.replace(/\r\n?/g, '\n').trim();
  return normalized.length > 0 ? normalized : undefined;
}

/**
 * Regras puras de normalização, deduplicação e comparação de vagas.
 * Não acessa banco nem rede, o que torna o comportamento fácil de testar.
 */
export class ComparisonService {
  /**
   * Limpa os campos e calcula a URL canônica usada como chave de deduplicação.
   * Retorna null para registros sem título, empresa ou URL HTTP(S) válida.
   */
  normalizeJob(job: JobOpportunity): NormalizedJobOpportunity | null {
    const title = cleanInline(job.title);
    const company = cleanInline(job.company);
    const rawUrl = typeof job.url === 'string' ? job.url.trim() : '';

    if (!title || !company || rawUrl === '') {
      return null;
    }

    let urlNormalized: string;
    try {
      urlNormalized = normalizeUrl(rawUrl);
    } catch {
      return null;
    }

    const normalized: NormalizedJobOpportunity = {
      title,
      url: rawUrl,
      company,
      urlNormalized,
    };

    const sourceUrl = cleanInline(job.sourceUrl);
    if (sourceUrl) normalized.sourceUrl = sourceUrl;
    const category = cleanInline(job.category);
    if (category) normalized.category = category;
    if (job.classification) normalized.classification = job.classification;
    const classificationReason = cleanInline(job.classificationReason);
    if (classificationReason) normalized.classificationReason = classificationReason;

    const externalId = cleanInline(job.externalId);
    if (externalId) {
      normalized.externalId = externalId;
    }

    const description = cleanMultiline(job.description);
    if (description) {
      normalized.description = description;
    }

    const location = cleanInline(job.location);
    if (location) {
      normalized.location = location;
    }

    const modality = cleanInline(job.modality);
    if (modality) {
      normalized.modality = modality;
    }

    const contractType = cleanInline(job.contractType);
    if (contractType) {
      normalized.contractType = contractType;
    }

    const publishedAt = cleanInline(job.publishedAt);
    if (publishedAt) {
      normalized.publishedAt = publishedAt;
    }

    return normalized;
  }

  /**
   * Normaliza e remove duplicatas de um lote.
   *
   * Chaves: `externalId` (quando presente) e URL normalizada (sempre). Quando
   * um duplicado traz campos opcionais que o primeiro item não tinha, eles são
   * aproveitados sem sobrescrever dados já preenchidos.
   */
  deduplicateJobs(jobs: readonly JobOpportunity[]): NormalizedJobOpportunity[] {
    const unique: NormalizedJobOpportunity[] = [];
    const byExternalId = new Map<string, NormalizedJobOpportunity>();
    const byUrl = new Map<string, NormalizedJobOpportunity>();

    for (const raw of jobs) {
      const job = this.normalizeJob(raw);
      if (!job) {
        continue;
      }

      const existing =
        (job.externalId ? byExternalId.get(job.externalId) : undefined) ??
        byUrl.get(job.urlNormalized);

      if (existing) {
        if (existing.externalId === undefined && job.externalId !== undefined) {
          existing.externalId = job.externalId;
        }
        if (existing.description === undefined && job.description !== undefined) {
          existing.description = job.description;
        }
        if (existing.location === undefined && job.location !== undefined) {
          existing.location = job.location;
        }
        if (existing.modality === undefined && job.modality !== undefined) {
          existing.modality = job.modality;
        }
        if (existing.contractType === undefined && job.contractType !== undefined) {
          existing.contractType = job.contractType;
        }
        if (existing.publishedAt === undefined && job.publishedAt !== undefined) {
          existing.publishedAt = job.publishedAt;
        }
        if (existing.sourceUrl === undefined && job.sourceUrl !== undefined) {
          existing.sourceUrl = job.sourceUrl;
        }
        if (existing.category === undefined && job.category !== undefined) {
          existing.category = job.category;
        }
        if (existing.classification === undefined && job.classification !== undefined) {
          existing.classification = job.classification;
        }
        if (
          existing.classificationReason === undefined &&
          job.classificationReason !== undefined
        ) {
          existing.classificationReason = job.classificationReason;
        }
        if (existing.externalId) {
          byExternalId.set(existing.externalId, existing);
        }
        byUrl.set(job.urlNormalized, existing);
        continue;
      }

      unique.push(job);
      byUrl.set(job.urlNormalized, job);
      if (job.externalId) {
        byExternalId.set(job.externalId, job);
      }
    }

    return unique;
  }

  /**
   * Procura a vaga existente correspondente ao candidato.
   * Prioridade: `externalId`; se não houver correspondência, URL normalizada.
   */
  findMatch(
    existing: readonly JobRecord[],
    candidate: NormalizedJobOpportunity,
  ): JobRecord | null {
    if (candidate.externalId) {
      const byId = existing.find((job) => job.externalId === candidate.externalId);
      if (byId) {
        return byId;
      }
    }

    return (
      existing.find((job) => job.urlNormalized === candidate.urlNormalized) ?? null
    );
  }

  /**
   * Lista as mudanças relevantes entre a vaga persistida e o candidato.
   * Campos opcionais ausentes no candidato não apagam os dados existentes e,
   * por isso, não contam como mudança.
   */
  detectChanges(existing: JobRecord, candidate: NormalizedJobOpportunity): JobChange[] {
    const changes: JobChange[] = [];

    if (candidate.title !== existing.title) {
      changes.push('title');
    }
    if (candidate.urlNormalized !== existing.urlNormalized) {
      changes.push('url');
    }
    if (
      candidate.description !== undefined &&
      candidate.description !== existing.description
    ) {
      changes.push('description');
    }
    if (candidate.location !== undefined && candidate.location !== existing.location) {
      changes.push('location');
    }
    if (candidate.modality !== undefined && candidate.modality !== existing.modality) {
      changes.push('modality');
    }
    if (
      candidate.contractType !== undefined &&
      candidate.contractType !== existing.contractType
    ) {
      changes.push('contractType');
    }
    if (
      candidate.publishedAt !== undefined &&
      candidate.publishedAt !== existing.publishedAt
    ) {
      changes.push('publishedAt');
    }
    if (candidate.sourceUrl !== undefined && candidate.sourceUrl !== existing.sourceUrl) {
      changes.push('sourceUrl');
    }
    if (candidate.category !== undefined && candidate.category !== existing.category) {
      changes.push('category');
    }
    if (
      candidate.classification !== undefined &&
      candidate.classification !== existing.classification
    ) {
      changes.push('classification');
    }
    if (
      candidate.externalId !== undefined &&
      candidate.externalId !== existing.externalId
    ) {
      changes.push('externalId');
    }
    if (existing.status === 'unavailable') {
      changes.push('reactivated');
    }

    return changes;
  }
}
