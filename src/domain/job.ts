export type JobStatus = 'active' | 'unavailable';

export type NotificationStatus = 'pending' | 'sent' | 'failed' | 'not_required';

export type JobClassification = 'IT' | 'non_IT';

/**
 * Oportunidade extraída de uma fonte pública, antes da persistência.
 */
export interface JobOpportunity {
  title: string;
  /** URL original da candidatura, preservada para o link da notificação. */
  url: string;
  description?: string;
  location?: string;
  /** Modalidade de trabalho (presencial, híbrido, remoto, a combinar...). */
  modality?: string;
  /** Tipo de contratação (CLT, PJ, estágio...). */
  contractType?: string;
  /** Data de publicação informada pela página, quando disponível. */
  publishedAt?: string;
  company: string;
  /** URL da página de origem onde a vaga foi coletada. */
  sourceUrl?: string;
  /** Categoria/área da vaga (ex.: Desenvolvimento, Suporte, Indústria). */
  category?: string;
  /** Classificação automática de relevância para TI. */
  classification?: JobClassification;
  /** Justificativa curta da classificação para auditoria. */
  classificationReason?: string;
  /** Identificador externo (token da URL); se ausente, a URL normalizada é a chave. */
  externalId?: string;
}

/**
 * Oportunidade normalizada e pronta para comparação/persistência.
 */
export interface NormalizedJobOpportunity extends JobOpportunity {
  /** URL canônica usada apenas para deduplicação e chave alternativa. */
  urlNormalized: string;
}

export interface JobRecord {
  id: number;
  company: string;
  sourceUrl: string | null;
  title: string;
  url: string;
  urlNormalized: string;
  externalId: string | null;
  description: string | null;
  location: string | null;
  modality: string | null;
  contractType: string | null;
  category: string | null;
  classification: JobClassification;
  classificationReason: string | null;
  publishedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  status: JobStatus;
  closedAt: string | null;
  notifiedAt: string | null;
  notificationStatus: NotificationStatus;
  notificationAttempts: number;
  lastNotificationError: string | null;
  updatedAt: string;
}

export type JobChange =
  | 'title'
  | 'url'
  | 'description'
  | 'location'
  | 'modality'
  | 'contractType'
  | 'publishedAt'
  | 'sourceUrl'
  | 'category'
  | 'classification'
  | 'externalId'
  | 'reactivated';

export type ScanStatus = 'running' | 'success' | 'empty' | 'error' | 'extraction_error';

export interface ScanRecord {
  id: number;
  company: string;
  startedAt: string;
  finishedAt: string | null;
  status: ScanStatus;
  jobsFound: number;
  newJobs: number;
  errorMessage: string | null;
  isBaseline: boolean;
  jobsInserted: number;
  notificationErrors: number;
}
