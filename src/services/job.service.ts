import type { DbConnection } from '../database/client.js';
import type { JobRepository } from '../database/job.repository.js';
import type {
  FinishScanInput,
  ScanRepository,
  StartScanInput,
} from '../database/scan.repository.js';
import type {
  JobChange,
  JobOpportunity,
  JobRecord,
  NormalizedJobOpportunity,
} from '../domain/job.js';
import { ComparisonService } from './comparison.service.js';

export const PENDING_UNAVAILABLE_REASON =
  'Vaga ficou indisponível antes do envio da notificação.';

/**
 * Lançado quando um lote com itens brutos não produz nenhuma vaga válida após
 * a normalização. Nesse caso o resultado é rejeitado como erro de extração,
 * pois tratá-lo como "zero vagas" marcaria indevidamente as vagas ativas como
 * indisponíveis.
 */
export class NoValidJobsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoValidJobsError';
  }
}

export interface ReconcileInput {
  company: string;
  jobs: readonly JobOpportunity[];
  scannedAt: string;
  /** Primeira leitura concluída da empresa: salva vagas sem notificar. */
  isBaseline: boolean;
}

export interface JobUpdate {
  job: JobRecord;
  changes: JobChange[];
}

export interface ReconcileResult {
  /** Vagas válidas e únicas consideradas na leitura. */
  uniqueJobs: number;
  inserted: JobRecord[];
  updated: JobUpdate[];
  /** Vagas que estavam ativas e não apareceram nesta leitura bem-sucedida. */
  unavailable: JobRecord[];
  /** Pendências de notificação encerradas sem envio por indisponibilidade. */
  pendingResolved: number;
}

/**
 * Caso de uso central de persistência: aplica uma leitura bem-sucedida sobre o
 * estado do banco em uma única transação.
 *
 * Garantias:
 *  - falha de consulta/extração nunca chega aqui, logo não altera vagas;
 *  - vagas ausentes viram `unavailable`, nunca são apagadas;
 *  - apenas vagas inéditas nascem com notificação pendente;
 *  - na baseline, todas as vagas nascem com notificação `not_required` (sem envio).
 */
export class JobService {
  constructor(
    private readonly db: DbConnection,
    private readonly jobs: JobRepository,
    private readonly scans: ScanRepository,
    private readonly comparison: ComparisonService = new ComparisonService(),
  ) {}

  reconcileSuccessfulScan(input: ReconcileInput): ReconcileResult {
    const { company, scannedAt, isBaseline } = input;
    const normalized = this.comparison.deduplicateJobs(input.jobs);

    if (input.jobs.length > 0 && normalized.length === 0) {
      throw new NoValidJobsError(
        'Nenhuma vaga válida restou após a normalização; o resultado da extração foi rejeitado para não marcar as vagas existentes como indisponíveis.',
      );
    }

    const run = this.db.transaction((): ReconcileResult => {
      // Cópia de trabalho: reflete inserções e atualizações desta leitura, para
      // que os próximos candidatos sejam comparados com o estado mais recente.
      const working: JobRecord[] = this.jobs.findByCompany(company);
      const seenIds = new Set<number>();
      const inserted: JobRecord[] = [];
      const updated: JobUpdate[] = [];

      for (const candidate of normalized) {
        const match = this.comparison.findMatch(working, candidate);

        if (!match) {
          const created = this.jobs.insert({
            company,
            title: candidate.title,
            url: candidate.url,
            urlNormalized: candidate.urlNormalized,
            externalId: candidate.externalId ?? null,
            description: candidate.description ?? null,
            location: candidate.location ?? null,
            modality: candidate.modality ?? null,
            contractType: candidate.contractType ?? null,
            publishedAt: candidate.publishedAt ?? null,
            firstSeenAt: scannedAt,
            lastSeenAt: scannedAt,
            status: 'active',
            closedAt: null,
            // Baseline não gera notificação; leituras seguintes deixam a vaga
            // pendente para envio (e retry em caso de falha).
            notifiedAt: isBaseline ? scannedAt : null,
            notificationStatus: isBaseline ? 'not_required' : 'pending',
            notificationAttempts: 0,
            lastNotificationError: null,
            updatedAt: scannedAt,
          });
          inserted.push(created);
          working.push(created);
          seenIds.add(created.id);
          continue;
        }

        seenIds.add(match.id);

        // Se a URL ou o ID do candidato já pertence a outra vaga, não
        // sobrescrevemos o índice único: mantemos o valor atual da vaga casada.
        const effective: NormalizedJobOpportunity = { ...candidate };

        const urlOwner = working.find(
          (job) => job.id !== match.id && job.urlNormalized === candidate.urlNormalized,
        );
        if (urlOwner) {
          effective.url = match.url;
          effective.urlNormalized = match.urlNormalized;
        } else if (
          effective.urlNormalized === match.urlNormalized &&
          effective.url !== match.url
        ) {
          // Mesma URL canônica (variação apenas de rastreamento, barra ou
          // fragmento): preserva o link original já armazenado.
          effective.url = match.url;
        }

        if (candidate.externalId !== undefined) {
          const idOwner = working.find(
            (job) =>
              job.id !== match.id && job.externalId === candidate.externalId,
          );
          if (idOwner) {
            if (match.externalId !== null) {
              effective.externalId = match.externalId;
            } else {
              delete effective.externalId;
            }
          }
        }

        const changes = this.comparison.detectChanges(match, effective);
        const nextExternalId = effective.externalId ?? match.externalId;
        const nextDescription = effective.description ?? match.description;
        const nextLocation = effective.location ?? match.location;
        const nextModality = effective.modality ?? match.modality;
        const nextContractType = effective.contractType ?? match.contractType;
        const nextPublishedAt = effective.publishedAt ?? match.publishedAt;

        this.jobs.updateSeen({
          id: match.id,
          title: effective.title,
          url: effective.url,
          urlNormalized: effective.urlNormalized,
          externalId: nextExternalId,
          description: nextDescription,
          location: nextLocation,
          modality: nextModality,
          contractType: nextContractType,
          publishedAt: nextPublishedAt,
          lastSeenAt: scannedAt,
          updatedAt: scannedAt,
        });

        const refreshed: JobRecord = {
          ...match,
          title: effective.title,
          url: effective.url,
          urlNormalized: effective.urlNormalized,
          externalId: nextExternalId,
          description: nextDescription,
          location: nextLocation,
          modality: nextModality,
          contractType: nextContractType,
          publishedAt: nextPublishedAt,
          lastSeenAt: scannedAt,
          updatedAt: scannedAt,
          status: 'active',
          closedAt: null,
        };

        const index = working.findIndex((job) => job.id === match.id);
        if (index >= 0) {
          working[index] = refreshed;
        }

        if (changes.length > 0) {
          updated.push({ job: refreshed, changes });
        }
      }

      // Somente após uma leitura bem-sucedida: vagas ativas não vistas nesta
      // consulta passam a indisponíveis, sem exclusão.
      const unavailable: JobRecord[] = [];
      for (const job of working) {
        if (job.status === 'active' && !seenIds.has(job.id)) {
          this.jobs.markUnavailable(job.id, scannedAt);
          unavailable.push({
            ...job,
            status: 'unavailable',
            closedAt: scannedAt,
            updatedAt: scannedAt,
          });
        }
      }

      const pendingResolved = this.jobs.resolvePendingForUnavailable(
        company,
        scannedAt,
        PENDING_UNAVAILABLE_REASON,
      );

      return {
        uniqueJobs: normalized.length,
        inserted,
        updated,
        unavailable,
        pendingResolved,
      };
    });

    return run();
  }

  hasCompletedScan(company: string): boolean {
    return this.scans.hasCompletedScan(company);
  }

  startScan(input: StartScanInput): number {
    return this.scans.start(input);
  }

  finishScan(input: FinishScanInput): void {
    this.scans.finish(input);
  }

  failStaleRunningScans(now: string): number {
    return this.scans.failStaleRunning(now);
  }

  getPendingNotifications(company: string): JobRecord[] {
    return this.jobs.getPendingNotifications(company);
  }

  markNotified(id: number, at: string): void {
    this.jobs.markNotified(id, at);
  }

  markNotificationFailed(id: number, at: string, errorMessage: string): void {
    this.jobs.markNotificationFailed(id, at, errorMessage);
  }
}
