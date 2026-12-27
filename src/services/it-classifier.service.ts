import type { JobClassification, JobOpportunity } from '../domain/job.js';

export interface ClassificationResult {
  classification: JobClassification;
  category: string;
  reason: string;
  eligibleForNotification: boolean;
}

function normalizeText(value: string | undefined | null): string {
  if (!value) {
    return '';
  }
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const TALENT_POOL_PATTERNS: readonly RegExp[] = [
  /\bbanco de talentos?\b/,
  /\bcadastro de curriculo\b/,
  /\bcadastre seu curriculo\b/,
  /\benvie seu curriculo\b/,
  /\bdeixe seu curriculo\b/,
  /\btrabalhe conosco\b/,
];

interface CategoryRule {
  category: string;
  patterns: readonly RegExp[];
}

const IT_CATEGORY_RULES: readonly CategoryRule[] = [
  {
    category: 'Desenvolvimento',
    patterns: [
      /\bdesenvolvedor(?:a)?\b/,
      /\bprogramador(?:a)?\b/,
      /\bsoftware engineer\b/,
      /\bengenheiro(?:a)? de software\b/,
      /\bfront[- ]?end\b/,
      /\bback[- ]?end\b/,
      /\bfull[- ]?stack\b/,
      /\bdesenvolvimento (?:web|mobile|de software|de sistemas)\b/,
      /\b(?:javascript|typescript|react|node\.?js|python|c#|\.net|java|php|delphi|advpl|flutter|golang|ruby)\b/,
    ],
  },
  {
    category: 'Suporte / Service Desk',
    patterns: [
      /\bsuporte (?:de |em )?ti\b/,
      /\bsuporte tecnico\b/,
      /\banalista de suporte\b/,
      /\btecnico (?:de |em )?(?:informatica|ti)\b/,
      /\btecnico de rede(?:s)?\b/,
      /\binstalador(?:a)?[- ]reparador(?:a)? de linhas de comunicacao de dados\b/,
      /\bredes de computadores\b/,
      /\bhelp ?desk\b/,
      /\bservice ?desk\b/,
      /\bsuporte n[123]\b/,
      /\bsuporte a sistemas\b/,
      /\bsuporte ao erp\b/,
    ],
  },
  {
    category: 'Sistemas / ERP',
    patterns: [
      /\banalista de sistemas\b/,
      /\bimplantacao de (?:software|sistemas|erp)\b/,
      /\bsustentacao de sistemas\b/,
      /\badministracao de sistemas\b/,
      /\bintegracao de sistemas\b/,
      /\btotvs\b/,
      /\bprotheus\b/,
      /\bsap\b/,
    ],
  },
  {
    category: 'Infraestrutura / Cloud',
    patterns: [
      /\binfraestrutura de ti\b/,
      /\badministrador de redes\b/,
      /\banalista de infraestrutura\b/,
      /\bsysadmin\b/,
      /\bdevops\b/,
      /\bsre\b/,
      /\bwindows server\b/,
      /\bseguranca da informacao\b/,
      /\bcybersecurity\b/,
    ],
  },
  {
    category: 'Dados / BI',
    patterns: [
      /\banalista de dados\b/,
      /\bengenheiro(?:a)? de dados\b/,
      /\bengenharia de dados\b/,
      /\bbusiness intelligence\b/,
      /\banalista de bi\b/,
      /\bpower bi\b/,
      /\bbanco de dados\b/,
      /\bdba\b/,
      /\bconsultas sql\b/,
    ],
  },
  {
    category: 'Qualidade / QA',
    patterns: [
      /\banalista de qa\b/,
      /\bqa\b/,
      /\banalista de testes\b/,
      /\btestes de software\b/,
      /\bautomacao de testes\b/,
      /\bqualidade de software\b/,
    ],
  },
];

const GENERAL_IT_SIGNALS: readonly RegExp[] = [
  /\btecnologia da informacao\b/,
  /\barea de ti\b/,
  /\bsetor de ti\b/,
  /\b(?:estagio|estagiario|aprendiz).{0,25}\b(?:ti|tecnologia|informatica|sistemas|desenvolvimento)\b/,
];

const NON_IT_TITLE_PATTERNS: readonly RegExp[] = [
  /\bestoque\b/,
  /\balmoxarifado\b/,
  /\barmazenista\b/,
  /\babridor de fardos\b/,
  /\boperador(?:a)? de maquinas\b/,
  /\boperador(?:a)? de empilhadeira\b/,
  /\bauxiliar de producao\b/,
  /\bproducao\b/,
  /\blogistica\b/,
  /\bexpedicao\b/,
  /\bmotorista\b/,
  /\bentregador\b/,
  /\blimpeza\b/,
  /\bservicos gerais\b/,
  /\bvendedor(?:a)?\b/,
  /\btelemarketing\b/,
  /\brecepcionista\b/,
  /\bauxiliar administrativo\b/,
  /\bassistente administrativo\b/,
  /\brecursos humanos\b/,
  /\bcontabilidade\b/,
  /\banalista fiscal\b/,
  /\bfinanceiro\b/,
  /\bcomprador(?:a)?\b/,
  /\btecnico de seguranca\b/,
  /\bseguranca do trabalho\b/,
];

const OTHER_CITIES_PARANA_BR: readonly string[] = [
  'cascavel',
  'curitiba',
  'maringa',
  'londrina',
  'foz do iguacu',
  'ponta grossa',
  'sao paulo',
  'florianopolis',
  'porto alegre',
  'belo horizonte',
  'rio de janeiro',
  'campinas',
];

function isRemoteEligible(text: string): boolean {
  if (!/\b(?:remoto|home office|teletrabalho|remote)\b/.test(text)) {
    return false;
  }
  const restrictedForeign =
    /\b(?:only us|usa only|europe only|mexico only|argentina only)\b/.test(text);
  return !restrictedForeign;
}

function checkLocationEligibility(job: JobOpportunity): {
  eligible: boolean;
  reason?: string;
} {
  const locationText = normalizeText(job.location);
  const modalityText = normalizeText(job.modality);
  const combinedLocation = `${locationText} ${modalityText} ${normalizeText(job.description)}`.trim();

  if (isRemoteEligible(combinedLocation)) {
    return { eligible: true };
  }

  if (
    locationText.includes('toledo') &&
    /\b(?:pr|parana)\b/.test(locationText)
  ) {
    return { eligible: true };
  }

  if (!locationText) {
    return {
      eligible: false,
      reason: 'Localidade não informada; somente Toledo/PR ou trabalho remoto é elegível.',
    };
  }

  const outsideToledo = OTHER_CITIES_PARANA_BR.find((city) =>
    locationText.includes(city),
  );
  return {
    eligible: false,
    reason: `Localidade fora de Toledo/PR e não remota (${job.location ?? outsideToledo ?? 'não informada'}).`,
  };
}

/**
 * Classifica uma oportunidade em `IT` ou `non_IT` considerando título, descrição,
 * categoria/área e regras de localidade/modalidade (Toledo/PR ou remoto).
 */
export function classifyJobOpportunity(
  job: JobOpportunity,
): ClassificationResult {
  const titleNorm = normalizeText(job.title);
  const descNorm = normalizeText(job.description);
  const areaNorm = normalizeText(job.category ?? job.location);
  const fullText = `${titleNorm} ${areaNorm} ${descNorm}`.trim();

  for (const pattern of TALENT_POOL_PATTERNS) {
    if (pattern.test(titleNorm)) {
      return {
        classification: 'non_IT',
        category: 'Banco de Talentos',
        reason: 'Descartada: banco de talentos ou cadastro genérico de currículo.',
        eligibleForNotification: false,
      };
    }
  }

  const matchedCategories: string[] = [];
  for (const rule of IT_CATEGORY_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(fullText))) {
      matchedCategories.push(rule.category);
    }
  }

  const hasGeneralItSignal = GENERAL_IT_SIGNALS.some((pattern) =>
    pattern.test(fullText),
  );
  const hasAnyItSignal = matchedCategories.length > 0 || hasGeneralItSignal;

  const hasNonItTitle = NON_IT_TITLE_PATTERNS.some((pattern) =>
    pattern.test(titleNorm),
  );

  // Se o título é claramente não-TI e não há categoria técnica no título/descrição
  // que indique função primária de TI, descarta como non_IT.
  const titleHasItSignal = IT_CATEGORY_RULES.some((rule) =>
    rule.patterns.some((pattern) => pattern.test(titleNorm)),
  );

  if (hasNonItTitle && !titleHasItSignal) {
    return {
      classification: 'non_IT',
      category: job.category?.trim() || 'Não TI',
      reason: `Cargo fora da área de TI (${job.title}).`,
      eligibleForNotification: false,
    };
  }

  if (!hasAnyItSignal) {
    return {
      classification: 'non_IT',
      category: job.category?.trim() || 'Não TI',
      reason: 'Sem atribuições ou requisitos técnicos de TI identificados.',
      eligibleForNotification: false,
    };
  }

  const primaryCategory = matchedCategories[0] ?? 'Tecnologia da Informação';
  const locationCheck = checkLocationEligibility(job);
  if (!locationCheck.eligible) {
    return {
      classification: 'non_IT',
      category: primaryCategory,
      reason: locationCheck.reason ?? 'Localidade inelegível.',
      eligibleForNotification: false,
    };
  }

  return {
    classification: 'IT',
    category: primaryCategory,
    reason: `Vaga de TI (${primaryCategory}) elegível para Toledo/PR ou remoto.`,
    eligibleForNotification: true,
  };
}
