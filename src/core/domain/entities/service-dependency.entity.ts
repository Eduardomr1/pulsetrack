export type DependencyCriticality = 'TIER_0' | 'TIER_1' | 'TIER_2';
export type DependencyType = 'HARD' | 'SOFT' | 'FALLBACK';

const VALID_DEPENDENCY_TYPES = new Set<DependencyType>(['HARD', 'SOFT', 'FALLBACK']);
const TIER_0_TAGS = new Set([
  'tier-0',
  'tier0',
  'tier_0',
  'critical',
  'core',
  'auth',
  'payments',
  'database',
  'db',
]);
const TIER_1_TAGS = new Set(['tier-1', 'tier1', 'tier_1', 'high']);
const TIER_2_TAGS = new Set([
  'tier-2',
  'tier2',
  'tier_2',
  'low',
  'async',
  'batch',
  'analytics',
  'notifications',
]);

export interface ServiceNode {
  readonly id: string;
  readonly name: string;
  readonly tier: DependencyCriticality;
  readonly baseAvailabilityPercentage: number; // e.g. 99.95
  readonly isHealthy: boolean;
  readonly tags?: readonly string[];
}

export interface DependencyEdge {
  readonly sourceServiceId: string;
  readonly targetServiceId: string;
  readonly type: DependencyType;
  readonly timeoutMs?: number;
  readonly fallbackServiceId?: string;
}

export interface ServiceDependencyProps {
  readonly id: string;
  readonly sourceServiceId: string;
  readonly targetServiceId: string;
  readonly type: DependencyType;
  readonly timeoutMs?: number | null;
  readonly fallbackServiceId?: string | null;
  readonly createdAt?: Date;
  readonly updatedAt?: Date;
}

export interface CascadingImpactSummary {
  readonly failedServiceId: string;
  readonly failedServiceName: string;
  readonly blastRadiusScore: number; // 0 - 100
  readonly directDownstreamCount: number;
  readonly transitiveDownstreamCount: number;
  readonly affectedTiers: readonly DependencyCriticality[];
  readonly unreachableServiceIds: readonly string[];
  readonly degradedServiceIds: readonly string[];
  readonly singlePointOfFailureRisk: boolean;
  readonly mitigationRecommendations: readonly string[];
}

/**
 * Infiere el nivel de criticidad operativa (Tier 0, 1 o 2) a partir de las etiquetas
 * configuradas en un endpoint monitoreado.
 */
export function inferServiceCriticalityFromTags(
  tags: readonly string[]
): DependencyCriticality {
  const normalized = tags.map((tag) => tag.trim().toLowerCase());

  if (normalized.some((tag) => TIER_0_TAGS.has(tag))) {
    return 'TIER_0';
  }
  if (normalized.some((tag) => TIER_1_TAGS.has(tag))) {
    return 'TIER_1';
  }
  if (normalized.some((tag) => TIER_2_TAGS.has(tag))) {
    return 'TIER_2';
  }
  return 'TIER_1';
}

/**
 * Entidad de Dominio que representa una relación dirigida de dependencia persistible
 * entre un servicio consumidor (source) y un servicio proveedor (target), con soporte
 * de timeout y contingencia (fallback).
 */
export class ServiceDependency {
  public readonly id: string;
  public readonly sourceServiceId: string;
  public readonly targetServiceId: string;
  public readonly type: DependencyType;
  public readonly timeoutMs: number | null;
  public readonly fallbackServiceId: string | null;
  public readonly createdAt: Date;
  public readonly updatedAt: Date;

  constructor(props: ServiceDependencyProps) {
    const id = props.id.trim();
    const sourceServiceId = props.sourceServiceId.trim();
    const targetServiceId = props.targetServiceId.trim();
    const fallbackServiceId =
      props.fallbackServiceId && props.fallbackServiceId.trim().length > 0
        ? props.fallbackServiceId.trim()
        : null;

    if (id.length === 0) {
      throw new Error('El identificador de la dependencia no puede estar vacío');
    }
    if (sourceServiceId.length === 0 || targetServiceId.length === 0) {
      throw new Error('Los identificadores de servicio origen y destino son obligatorios');
    }
    if (sourceServiceId === targetServiceId) {
      throw new Error('Un servicio no puede depender de sí mismo (auto-dependencia)');
    }
    if (!VALID_DEPENDENCY_TYPES.has(props.type)) {
      throw new Error(`Tipo de dependencia inválido: "${String(props.type)}"`);
    }
    if (props.type === 'FALLBACK' && !fallbackServiceId) {
      throw new Error(
        'Una dependencia de tipo FALLBACK requiere especificar fallbackServiceId'
      );
    }
    if (
      fallbackServiceId !== null &&
      (fallbackServiceId === sourceServiceId || fallbackServiceId === targetServiceId)
    ) {
      throw new Error(
        'El servicio de fallback debe ser distinto al servicio origen y al servicio destino'
      );
    }

    let timeoutMs: number | null = null;
    if (props.timeoutMs !== undefined && props.timeoutMs !== null) {
      if (!Number.isFinite(props.timeoutMs) || props.timeoutMs <= 0 || props.timeoutMs > 120_000) {
        throw new Error('El timeout de dependencia debe ubicarse entre 1ms y 120000ms');
      }
      timeoutMs = Math.round(props.timeoutMs);
    }

    const now = new Date();
    this.id = id;
    this.sourceServiceId = sourceServiceId;
    this.targetServiceId = targetServiceId;
    this.type = props.type;
    this.timeoutMs = timeoutMs;
    this.fallbackServiceId = fallbackServiceId;
    this.createdAt = props.createdAt ?? now;
    this.updatedAt = props.updatedAt ?? this.createdAt;
  }

  public hasFallback(): boolean {
    return this.fallbackServiceId !== null;
  }

  public isCriticalPath(): boolean {
    return this.type === 'HARD' && this.fallbackServiceId === null;
  }

  public toEdge(): DependencyEdge {
    return {
      sourceServiceId: this.sourceServiceId,
      targetServiceId: this.targetServiceId,
      type: this.type,
      ...(this.timeoutMs !== null ? { timeoutMs: this.timeoutMs } : {}),
      ...(this.fallbackServiceId !== null
        ? { fallbackServiceId: this.fallbackServiceId }
        : {}),
    };
  }

  public toJSON() {
    return {
      id: this.id,
      sourceServiceId: this.sourceServiceId,
      targetServiceId: this.targetServiceId,
      type: this.type,
      timeoutMs: this.timeoutMs,
      fallbackServiceId: this.fallbackServiceId,
      isCriticalPath: this.isCriticalPath(),
      createdAt: this.createdAt.toISOString(),
      updatedAt: this.updatedAt.toISOString(),
    };
  }
}
