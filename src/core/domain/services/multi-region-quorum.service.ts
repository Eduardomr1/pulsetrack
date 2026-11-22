import { LatencyAnalyticsService } from './latency-analytics.service';

export type RegionalProbeStatus = 'OPERATIONAL' | 'DEGRADED' | 'DOWN';
export type RegionalInputStatus = RegionalProbeStatus | 'HEALTHY';

export type GlobalConsensusVerdict =
  | 'GLOBAL_OUTAGE'
  | 'REGIONAL_PARTIAL_OUTAGE'
  | 'GLOBAL_DEGRADATION'
  | 'HEALTHY';

export type GeographicOutlierSeverity = 'MODERATE_OUTLIER' | 'SEVERE_OUTLIER';

export interface RegionalProbeSnapshot {
  readonly region: string;
  readonly regionName?: string;
  readonly status: RegionalInputStatus;
  readonly latencyMs: number;
  readonly statusCode: number | null;
  readonly errorMessage?: string | null;
}

export interface MultiRegionQuorumOptions {
  readonly quorumRatio?: number;
  readonly minRegionsForGlobalQuorum?: number;
  readonly outlierModifiedZScoreThreshold?: number;
  readonly outlierMedianRatioThreshold?: number;
  readonly minOutlierDeltaMs?: number;
  readonly highLatencySpreadThreshold?: number;
}

export interface EdgePopSummary {
  readonly region: string;
  readonly regionName: string;
  readonly status: RegionalProbeStatus;
  readonly latencyMs: number;
  readonly statusCode: number | null;
}

export interface GeographicLatencyOutlier {
  readonly region: string;
  readonly regionName: string;
  readonly status: RegionalProbeStatus;
  readonly latencyMs: number;
  readonly medianLatencyMs: number;
  readonly deltaFromMedianMs: number;
  readonly ratioToMedian: number;
  readonly zScore: number;
  readonly modifiedZScore: number;
  readonly severity: GeographicOutlierSeverity;
}

export interface QuorumCounts {
  readonly totalRegions: number;
  readonly operationalCount: number;
  readonly degradedCount: number;
  readonly downCount: number;
  readonly affectedCount: number;
  readonly downRatio: number;
  readonly degradedRatio: number;
  readonly affectedRatio: number;
  readonly operationalRatio: number;
}

export interface RegionalLatencyMetrics {
  readonly sampleCount: number;
  readonly minLatencyMs: number;
  readonly maxLatencyMs: number;
  readonly medianLatencyMs: number;
  readonly meanLatencyMs: number;
  readonly hasGeographicDrift: boolean;
}

export interface MultiRegionQuorumAnalysis {
  readonly verdict: GlobalConsensusVerdict;
  readonly shouldPageGlobalOnCall: boolean;
  readonly suppressedSingleRegionFalseAlarm: boolean;
  readonly configuredQuorumRatio: number;
  readonly counts: QuorumCounts;
  readonly operationalRegions: readonly string[];
  readonly degradedRegions: readonly string[];
  readonly downRegions: readonly string[];
  readonly affectedRegions: readonly string[];
  readonly healthiestEdgePop: EdgePopSummary | null;
  readonly latencySpreadRatio: number;
  readonly latencyMetrics: RegionalLatencyMetrics;
  readonly latencyOutliers: readonly GeographicLatencyOutlier[];
  readonly diagnosisSummary: string;
  readonly recommendedActions: readonly string[];
}

interface NormalizedSnapshot {
  readonly region: string;
  readonly regionName: string;
  readonly status: RegionalProbeStatus;
  readonly latencyMs: number;
  readonly statusCode: number | null;
  readonly errorMessage: string | null;
}

const DEFAULT_QUORUM_RATIO = 0.6;
const DEFAULT_MIN_REGIONS_FOR_GLOBAL_QUORUM = 2;
const DEFAULT_OUTLIER_MOD_Z_THRESHOLD = 2.5;
const DEFAULT_OUTLIER_MEDIAN_RATIO_THRESHOLD = 2.5;
const DEFAULT_MIN_OUTLIER_DELTA_MS = 40;
const DEFAULT_HIGH_SPREAD_THRESHOLD = 3.0;
const MIN_REGIONS_FOR_OUTLIER_DETECTION = 3;

/**
 * Servicio de Dominio para Consenso Multi-Región (Quorum) y Deriva Geográfica:
 * - Distingue fallos locales de POP/ISP frente a caídas globales reales mediante quorum configurable.
 * - Previene falsas alarmas de una sola región (single-region false alarms) hacia guardia SRE global.
 * - Identifica regiones degradadas/caídas, el POP edge más saludable, ratio de dispersión
 *   de latencia (maxLatencyMs / minLatencyMs) y outliers geográficos robustos por MAD.
 */
export class MultiRegionQuorumService {
  public evaluate(
    snapshots: readonly RegionalProbeSnapshot[],
    options: MultiRegionQuorumOptions = {}
  ): MultiRegionQuorumAnalysis {
    return MultiRegionQuorumService.evaluate(snapshots, options);
  }

  public static evaluate(
    snapshots: readonly RegionalProbeSnapshot[],
    options: MultiRegionQuorumOptions = {}
  ): MultiRegionQuorumAnalysis {
    const quorumRatio = this.resolveQuorumRatio(options.quorumRatio);
    const minRegionsForGlobalQuorum = this.resolveMinRegions(
      options.minRegionsForGlobalQuorum
    );
    const modZThreshold = Math.max(
      0.5,
      options.outlierModifiedZScoreThreshold ?? DEFAULT_OUTLIER_MOD_Z_THRESHOLD
    );
    const medianRatioThreshold = Math.max(
      1.2,
      options.outlierMedianRatioThreshold ?? DEFAULT_OUTLIER_MEDIAN_RATIO_THRESHOLD
    );
    const minOutlierDeltaMs = Math.max(
      0,
      options.minOutlierDeltaMs ?? DEFAULT_MIN_OUTLIER_DELTA_MS
    );
    const highSpreadThreshold = Math.max(
      1.1,
      options.highLatencySpreadThreshold ?? DEFAULT_HIGH_SPREAD_THRESHOLD
    );

    const normalized = this.normalizeSnapshots(snapshots);

    if (normalized.length === 0) {
      return {
        verdict: 'HEALTHY',
        shouldPageGlobalOnCall: false,
        suppressedSingleRegionFalseAlarm: false,
        configuredQuorumRatio: quorumRatio,
        counts: {
          totalRegions: 0,
          operationalCount: 0,
          degradedCount: 0,
          downCount: 0,
          affectedCount: 0,
          downRatio: 0,
          degradedRatio: 0,
          affectedRatio: 0,
          operationalRatio: 1,
        },
        operationalRegions: Object.freeze([]),
        degradedRegions: Object.freeze([]),
        downRegions: Object.freeze([]),
        affectedRegions: Object.freeze([]),
        healthiestEdgePop: null,
        latencySpreadRatio: 1,
        latencyMetrics: {
          sampleCount: 0,
          minLatencyMs: 0,
          maxLatencyMs: 0,
          medianLatencyMs: 0,
          meanLatencyMs: 0,
          hasGeographicDrift: false,
        },
        latencyOutliers: Object.freeze([]),
        diagnosisSummary:
          'Sin muestras regionales disponibles para evaluar consenso multi-región.',
        recommendedActions: Object.freeze([
          'Ejecutar sondeo multi-región desde al menos dos nodos edge para habilitar evaluación por quorum.',
        ]),
      };
    }

    const operationalList = normalized.filter((s) => s.status === 'OPERATIONAL');
    const degradedList = normalized.filter((s) => s.status === 'DEGRADED');
    const downList = normalized.filter((s) => s.status === 'DOWN');
    const affectedList = normalized.filter((s) => s.status !== 'OPERATIONAL');

    const totalRegions = normalized.length;
    const operationalCount = operationalList.length;
    const degradedCount = degradedList.length;
    const downCount = downList.length;
    const affectedCount = affectedList.length;

    const downRatio = this.roundRatio(downCount / totalRegions);
    const degradedRatio = this.roundRatio(degradedCount / totalRegions);
    const affectedRatio = this.roundRatio(affectedCount / totalRegions);
    const operationalRatio = this.roundRatio(operationalCount / totalRegions);

    const counts: QuorumCounts = {
      totalRegions,
      operationalCount,
      degradedCount,
      downCount,
      affectedCount,
      downRatio,
      degradedRatio,
      affectedRatio,
      operationalRatio,
    };

    const hasEnoughRegionsForQuorum = totalRegions >= minRegionsForGlobalQuorum;
    const verdict = this.classifyVerdict(
      counts,
      quorumRatio,
      hasEnoughRegionsForQuorum
    );

    const shouldPageGlobalOnCall =
      hasEnoughRegionsForQuorum &&
      (verdict === 'GLOBAL_OUTAGE' ||
        verdict === 'GLOBAL_DEGRADATION' ||
        (verdict === 'REGIONAL_PARTIAL_OUTAGE' && affectedRatio >= quorumRatio));

    const suppressedSingleRegionFalseAlarm =
      !shouldPageGlobalOnCall && affectedCount === 1;

    const healthiestEdgePop = this.findHealthiestEdgePop(
      operationalList,
      degradedList
    );

    const { latencySpreadRatio, latencyMetrics, latencyOutliers } =
      this.analyzeLatencyDistribution(
        normalized,
        modZThreshold,
        medianRatioThreshold,
        minOutlierDeltaMs,
        highSpreadThreshold
      );

    const operationalRegions = Object.freeze(operationalList.map((s) => s.region));
    const degradedRegions = Object.freeze(degradedList.map((s) => s.region));
    const downRegions = Object.freeze(downList.map((s) => s.region));
    const affectedRegions = Object.freeze(affectedList.map((s) => s.region));

    const diagnosisSummary = this.buildDiagnosisSummary({
      verdict,
      counts,
      quorumRatio,
      hasEnoughRegionsForQuorum,
      minRegionsForGlobalQuorum,
      shouldPageGlobalOnCall,
      suppressedSingleRegionFalseAlarm,
      degradedRegions,
      downRegions,
      healthiestEdgePop,
      latencySpreadRatio,
      latencyMetrics,
      latencyOutliers,
    });

    const recommendedActions = this.buildRecommendedActions({
      verdict,
      shouldPageGlobalOnCall,
      suppressedSingleRegionFalseAlarm,
      degradedRegions,
      downRegions,
      healthiestEdgePop,
      latencyMetrics,
      latencyOutliers,
    });

    return {
      verdict,
      shouldPageGlobalOnCall,
      suppressedSingleRegionFalseAlarm,
      configuredQuorumRatio: quorumRatio,
      counts,
      operationalRegions,
      degradedRegions,
      downRegions,
      affectedRegions,
      healthiestEdgePop,
      latencySpreadRatio,
      latencyMetrics,
      latencyOutliers: Object.freeze(latencyOutliers),
      diagnosisSummary,
      recommendedActions: Object.freeze(recommendedActions),
    };
  }

  private static resolveQuorumRatio(raw?: number): number {
    if (raw === undefined) {
      return DEFAULT_QUORUM_RATIO;
    }
    if (!Number.isFinite(raw) || raw <= 0 || raw > 1) {
      throw new Error(
        `quorumRatio debe estar en el rango (0, 1]; recibido: ${String(raw)}`
      );
    }
    return Number(raw.toFixed(4));
  }

  private static resolveMinRegions(raw?: number): number {
    if (raw === undefined) {
      return DEFAULT_MIN_REGIONS_FOR_GLOBAL_QUORUM;
    }
    if (!Number.isInteger(raw) || raw < 1) {
      throw new Error(
        `minRegionsForGlobalQuorum debe ser un entero >= 1; recibido: ${String(raw)}`
      );
    }
    return raw;
  }

  private static normalizeSnapshots(
    snapshots: readonly RegionalProbeSnapshot[]
  ): NormalizedSnapshot[] {
    const deduped = new Map<string, NormalizedSnapshot>();

    for (const snap of snapshots) {
      const region = snap.region.trim();
      if (region.length === 0) {
        throw new Error('Cada snapshot regional debe incluir un identificador "region" válido.');
      }
      if (!Number.isFinite(snap.latencyMs) || snap.latencyMs < 0) {
        throw new Error(
          `Latencia inválida para la región "${region}": ${String(snap.latencyMs)}`
        );
      }

      const normalizedStatus: RegionalProbeStatus =
        snap.status === 'HEALTHY' ? 'OPERATIONAL' : snap.status;

      deduped.set(region, {
        region,
        regionName: snap.regionName?.trim() || region,
        status: normalizedStatus,
        latencyMs: Number(snap.latencyMs.toFixed(2)),
        statusCode: snap.statusCode,
        errorMessage: snap.errorMessage ?? null,
      });
    }

    return Array.from(deduped.values());
  }

  private static classifyVerdict(
    counts: QuorumCounts,
    quorumRatio: number,
    hasEnoughRegionsForQuorum: boolean
  ): GlobalConsensusVerdict {
    if (hasEnoughRegionsForQuorum && counts.downRatio >= quorumRatio) {
      return 'GLOBAL_OUTAGE';
    }
    if (counts.downCount > 0) {
      return 'REGIONAL_PARTIAL_OUTAGE';
    }
    if (hasEnoughRegionsForQuorum && counts.degradedRatio >= quorumRatio) {
      return 'GLOBAL_DEGRADATION';
    }
    return 'HEALTHY';
  }

  private static findHealthiestEdgePop(
    operationalList: readonly NormalizedSnapshot[],
    degradedList: readonly NormalizedSnapshot[]
  ): EdgePopSummary | null {
    const candidates =
      operationalList.length > 0
        ? operationalList
        : degradedList.length > 0
          ? degradedList
          : [];

    if (candidates.length === 0) {
      return null;
    }

    const sorted = [...candidates].sort((a, b) => {
      if (a.latencyMs !== b.latencyMs) {
        return a.latencyMs - b.latencyMs;
      }
      return a.region.localeCompare(b.region);
    });

    const best = sorted[0]!;
    return {
      region: best.region,
      regionName: best.regionName,
      status: best.status,
      latencyMs: best.latencyMs,
      statusCode: best.statusCode,
    };
  }

  private static analyzeLatencyDistribution(
    snapshots: readonly NormalizedSnapshot[],
    modZThreshold: number,
    medianRatioThreshold: number,
    minOutlierDeltaMs: number,
    highSpreadThreshold: number
  ): {
    latencySpreadRatio: number;
    latencyMetrics: RegionalLatencyMetrics;
    latencyOutliers: GeographicLatencyOutlier[];
  } {
    // Excluir nodos DOWN (que suelen registrar 0ms por connection refused) si existen nodos que respondieron
    const respondingSnapshots = snapshots.filter((s) => s.status !== 'DOWN');
    const positiveSnapshots = snapshots.filter((s) => s.latencyMs > 0);
    const pool =
      respondingSnapshots.length > 0 ? respondingSnapshots : positiveSnapshots;

    if (pool.length === 0) {
      return {
        latencySpreadRatio: 1,
        latencyMetrics: {
          sampleCount: 0,
          minLatencyMs: 0,
          maxLatencyMs: 0,
          medianLatencyMs: 0,
          meanLatencyMs: 0,
          hasGeographicDrift: false,
        },
        latencyOutliers: [],
      };
    }

    const latencies = pool.map((s) => s.latencyMs);
    const sorted = [...latencies].sort((a, b) => a - b);
    const minLatencyMs = sorted[0] ?? 0;
    const maxLatencyMs = sorted[sorted.length - 1] ?? 0;
    const medianLatencyMs = LatencyAnalyticsService.calculateInterpolatedPercentile(
      sorted,
      50
    );
    const meanVal = latencies.reduce((acc, v) => acc + v, 0) / latencies.length;
    const meanLatencyMs = Number(meanVal.toFixed(2));

    const latencySpreadRatio = this.computeSpreadRatio(minLatencyMs, maxLatencyMs);
    const hasGeographicDrift = latencySpreadRatio >= highSpreadThreshold;

    const latencyOutliers = this.detectLatencyOutliers(
      pool,
      medianLatencyMs,
      meanVal,
      modZThreshold,
      medianRatioThreshold,
      minOutlierDeltaMs
    );

    return {
      latencySpreadRatio,
      latencyMetrics: {
        sampleCount: pool.length,
        minLatencyMs,
        maxLatencyMs,
        medianLatencyMs,
        meanLatencyMs,
        hasGeographicDrift,
      },
      latencyOutliers,
    };
  }

  private static computeSpreadRatio(minMs: number, maxMs: number): number {
    if (maxMs <= 0) {
      return 1;
    }
    if (minMs <= 0) {
      return Number(maxMs.toFixed(2));
    }
    return Number((maxMs / minMs).toFixed(2));
  }

  private static detectLatencyOutliers(
    pool: readonly NormalizedSnapshot[],
    medianLatencyMs: number,
    meanVal: number,
    modZThreshold: number,
    medianRatioThreshold: number,
    minOutlierDeltaMs: number
  ): GeographicLatencyOutlier[] {
    if (pool.length < MIN_REGIONS_FOR_OUTLIER_DETECTION) {
      return [];
    }

    const variance =
      pool.reduce((acc, s) => {
        const diff = s.latencyMs - meanVal;
        return acc + diff * diff;
      }, 0) / pool.length;
    const stdDev = Math.sqrt(variance);

    const absDeviations = pool
      .map((s) => Math.abs(s.latencyMs - medianLatencyMs))
      .sort((a, b) => a - b);
    const mad = LatencyAnalyticsService.calculateInterpolatedPercentile(
      absDeviations,
      50
    );
    const meanAbsDeviation =
      absDeviations.reduce((acc, v) => acc + v, 0) / absDeviations.length;

    const outliers: GeographicLatencyOutlier[] = [];

    for (const snap of pool) {
      const deltaFromMedian = Number((snap.latencyMs - medianLatencyMs).toFixed(2));
      if (deltaFromMedian <= 0 || deltaFromMedian < minOutlierDeltaMs) {
        continue;
      }

      const ratioToMedian =
        medianLatencyMs > 0
          ? Number((snap.latencyMs / medianLatencyMs).toFixed(2))
          : Number(snap.latencyMs.toFixed(2));

      const zScore =
        stdDev > 0
          ? Number(((snap.latencyMs - meanVal) / stdDev).toFixed(2))
          : 0;

      const scaleDenominator = mad > 0 ? mad : meanAbsDeviation * 1.2533;
      const modifiedZScore =
        scaleDenominator > 0
          ? Number(((0.6745 * deltaFromMedian) / scaleDenominator).toFixed(2))
          : zScore;

      const exceedsRobustZ = modifiedZScore >= modZThreshold;
      const exceedsMedianRatio = ratioToMedian >= medianRatioThreshold;

      if (exceedsRobustZ || exceedsMedianRatio) {
        const severity: GeographicOutlierSeverity =
          modifiedZScore >= 5.0 || ratioToMedian >= 4.0
            ? 'SEVERE_OUTLIER'
            : 'MODERATE_OUTLIER';

        outliers.push({
          region: snap.region,
          regionName: snap.regionName,
          status: snap.status,
          latencyMs: snap.latencyMs,
          medianLatencyMs,
          deltaFromMedianMs: deltaFromMedian,
          ratioToMedian,
          zScore,
          modifiedZScore,
          severity,
        });
      }
    }

    outliers.sort((a, b) => {
      if (b.latencyMs !== a.latencyMs) {
        return b.latencyMs - a.latencyMs;
      }
      return a.region.localeCompare(b.region);
    });

    return outliers;
  }

  private static buildDiagnosisSummary(params: {
    verdict: GlobalConsensusVerdict;
    counts: QuorumCounts;
    quorumRatio: number;
    hasEnoughRegionsForQuorum: boolean;
    minRegionsForGlobalQuorum: number;
    shouldPageGlobalOnCall: boolean;
    suppressedSingleRegionFalseAlarm: boolean;
    degradedRegions: readonly string[];
    downRegions: readonly string[];
    healthiestEdgePop: EdgePopSummary | null;
    latencySpreadRatio: number;
    latencyMetrics: RegionalLatencyMetrics;
    latencyOutliers: readonly GeographicLatencyOutlier[];
  }): string {
    const {
      verdict,
      counts,
      quorumRatio,
      hasEnoughRegionsForQuorum,
      minRegionsForGlobalQuorum,
      shouldPageGlobalOnCall,
      suppressedSingleRegionFalseAlarm,
      degradedRegions,
      downRegions,
      healthiestEdgePop,
      latencySpreadRatio,
      latencyMetrics,
      latencyOutliers,
    } = params;

    const quorumPct = Math.round(quorumRatio * 100);
    const healthiestLabel = healthiestEdgePop
      ? `POP más saludable: ${healthiestEdgePop.region} (${healthiestEdgePop.latencyMs}ms)`
      : 'Sin POP edge operativo disponible';

    switch (verdict) {
      case 'GLOBAL_OUTAGE': {
        const downPct = Math.round(counts.downRatio * 100);
        return (
          `Consenso de caída global (GLOBAL_OUTAGE): ${counts.downCount}/${counts.totalRegions} regiones (${downPct}%) ` +
          `en estado DOWN alcanzan el quorum de ${quorumPct}% [${downRegions.join(', ')}]. ` +
          `Escalar alerta crítica a guardia SRE global. ${healthiestLabel}.`
        );
      }

      case 'GLOBAL_DEGRADATION': {
        const degPct = Math.round(counts.degradedRatio * 100);
        return (
          `Degradación global generalizada (GLOBAL_DEGRADATION): ${counts.degradedCount}/${counts.totalRegions} regiones (${degPct}%) ` +
          `degradadas alcanzan el quorum de ${quorumPct}% [${degradedRegions.join(', ')}]. ` +
          `Dispersión de latencia ${latencySpreadRatio}x (${latencyMetrics.minLatencyMs}ms–${latencyMetrics.maxLatencyMs}ms); ${healthiestLabel}.`
        );
      }

      case 'REGIONAL_PARTIAL_OUTAGE': {
        if (!hasEnoughRegionsForQuorum) {
          return (
            `Muestra insuficiente para consenso global (${counts.totalRegions} región reportada < mínimo ${minRegionsForGlobalQuorum}): ` +
            `[${downRegions.join(', ')}] en DOWN. Alarma global suprimida para prevenir falso positivo de guardia SRE.`
          );
        }

        if (suppressedSingleRegionFalseAlarm) {
          return (
            `Falla aislada en región única [${downRegions.join(', ')}] (${counts.downCount}/${counts.totalRegions} DOWN < quorum ${quorumPct}%). ` +
            `Alarma global suprimida para evitar falso positivo de guardia SRE; ${healthiestLabel}.`
          );
        }

        if (shouldPageGlobalOnCall) {
          const affectedPct = Math.round(counts.affectedRatio * 100);
          return (
            `Impacto multi-región mixto (REGIONAL_PARTIAL_OUTAGE): ${counts.downCount} DOWN [${downRegions.join(', ')}] y ` +
            `${counts.degradedCount} DEGRADED [${degradedRegions.join(', ')}] (${affectedPct}% afectado >= quorum ${quorumPct}%). ` +
            `Escalar a guardia SRE global. ${healthiestLabel}.`
          );
        }

        const downPct = Math.round(counts.downRatio * 100);
        return (
          `Caída regional parcial [${downRegions.join(', ')}] (${counts.downCount}/${counts.totalRegions} DOWN, ${downPct}% < quorum ${quorumPct}%). ` +
          `Alarma global suprimida; ${healthiestLabel} con dispersión ${latencySpreadRatio}x.`
        );
      }

      case 'HEALTHY': {
        if (degradedRegions.length > 0) {
          const degPct = Math.round(counts.degradedRatio * 100);
          return (
            `Consenso global saludable (HEALTHY) con degradación localizada en [${degradedRegions.join(', ')}] ` +
            `(${counts.degradedCount}/${counts.totalRegions} DEGRADED, ${degPct}% < quorum ${quorumPct}%). ` +
            `Alarma global suprimida; ${healthiestLabel}.`
          );
        }

        if (latencyOutliers.length > 0) {
          const outlierDesc = latencyOutliers
            .map((o) => `${o.region} (${o.latencyMs}ms, ${o.ratioToMedian}x mediana)`)
            .join(', ');
          return (
            `Consenso global operativo (HEALTHY) con anomalía geográfica de latencia en [${outlierDesc}] ` +
            `(dispersión ${latencySpreadRatio}x). ${healthiestLabel}.`
          );
        }

        if (latencyMetrics.hasGeographicDrift) {
          return (
            `Consenso global saludable (HEALTHY): ${counts.operationalCount}/${counts.totalRegions} regiones operativas. ` +
            `Dispersión inter-regional notable (${latencySpreadRatio}x: ${latencyMetrics.minLatencyMs}ms–${latencyMetrics.maxLatencyMs}ms). ${healthiestLabel}.`
          );
        }

        return (
          `Consenso global saludable (HEALTHY): ${counts.operationalCount}/${counts.totalRegions} regiones operativas ` +
          `(dispersión ${latencySpreadRatio}x). ${healthiestLabel}.`
        );
      }
    }
  }

  private static buildRecommendedActions(params: {
    verdict: GlobalConsensusVerdict;
    shouldPageGlobalOnCall: boolean;
    suppressedSingleRegionFalseAlarm: boolean;
    degradedRegions: readonly string[];
    downRegions: readonly string[];
    healthiestEdgePop: EdgePopSummary | null;
    latencyMetrics: RegionalLatencyMetrics;
    latencyOutliers: readonly GeographicLatencyOutlier[];
  }): string[] {
    const actions: string[] = [];
    const {
      verdict,
      shouldPageGlobalOnCall,
      suppressedSingleRegionFalseAlarm,
      degradedRegions,
      downRegions,
      healthiestEdgePop,
      latencyMetrics,
      latencyOutliers,
    } = params;

    if (shouldPageGlobalOnCall) {
      actions.push(
        verdict === 'GLOBAL_OUTAGE'
          ? 'Activar incidente global P1 y notificar a guardia SRE primaria inmediatamente.'
          : 'Notificar degradación global a guardia SRE e inspeccionar origen compartido, pool de base de datos o saturación de CPU.'
      );
    } else if (suppressedSingleRegionFalseAlarm) {
      actions.push(
        'Suprimir escalamiento global on-call; auditar conectividad ISP/BGP o salud del agente edge en la región aislada.'
      );
    }

    if (downRegions.length > 0 && healthiestEdgePop) {
      actions.push(
        `Drenar tráfico DNS/Anycast fuera de [${downRegions.join(', ')}] y priorizar balanceo hacia ${healthiestEdgePop.region} (${healthiestEdgePop.latencyMs}ms).`
      );
    }

    if (degradedRegions.length > 0 && verdict !== 'GLOBAL_DEGRADATION') {
      actions.push(
        `Verificar congestión de tránsito, peering o hit-ratio de caché CDN en regiones degradadas [${degradedRegions.join(', ')}].`
      );
    }

    if (latencyOutliers.length > 0) {
      actions.push(
        `Investigar anomalía de latencia en [${latencyOutliers.map((o) => o.region).join(', ')}] (revisión de rutas TLS/TCP o replicación de borde).`
      );
    } else if (verdict === 'HEALTHY' && latencyMetrics.hasGeographicDrift) {
      actions.push(
        'Evaluar replicación de origen o caché CDN regional para reducir dispersión de latencia entre continentes.'
      );
    }

    if (actions.length === 0) {
      actions.push(
        'Mantener telemetría multi-región continua; sin anomalías geográficas ni quiebres de quorum detectados.'
      );
    }

    return actions;
  }

  private static roundRatio(value: number): number {
    return Number(value.toFixed(4));
  }
}
