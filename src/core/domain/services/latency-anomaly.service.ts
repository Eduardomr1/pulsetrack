import { HealthCheckResult } from '../entities/health-check.entity';
import {
  LatencyAnalyticsService,
  LatencyTelemetrySample,
  SocketPhaseName,
} from './latency-analytics.service';

export type LatencyDegradationSeverity =
  | 'NONE'
  | 'LOW'
  | 'MODERATE'
  | 'HIGH'
  | 'CRITICAL';

export type AnomalyVerdictStatus =
  | 'NORMAL'
  | 'SPIKE_DETECTED'
  | 'TAIL_REGRESSION'
  | 'SUSTAINED_DEGRADATION'
  | 'INSUFFICIENT_DATA';

export type OutlierDetectionMethod = 'MODIFIED_Z_SCORE' | 'IQR';
export type OutlierPointSeverity = 'MODERATE' | 'SEVERE';
export type EwmaTrend = 'STABLE' | 'ELEVATED' | 'ACCELERATING' | 'IMPROVING';

export interface LatencyAnomalySample extends LatencyTelemetrySample {
  readonly sampleId?: string;
}

export interface LatencyAnomalyOptions {
  readonly ewmaAlpha?: number;
  readonly baselineRatio?: number;
  readonly baselineSplitTimestamp?: Date;
  readonly baselineSamples?: readonly LatencyAnomalySample[];
  readonly modifiedZScoreThreshold?: number;
  readonly iqrMultiplier?: number;
  readonly minOutlierDeltaMs?: number;
  readonly p95RegressionRatioThreshold?: number;
  readonly p99RegressionRatioThreshold?: number;
  readonly ewmaShiftRatioThreshold?: number;
  readonly minTailRegressionDeltaMs?: number;
  readonly minSamplesForDetection?: number;
  readonly excludeFailedSamples?: boolean;
  readonly sloTargetP95Ms?: number;
}

export interface EwmaSeriesPoint {
  readonly timestamp: string;
  readonly rawMs: number;
  readonly ewmaMs: number;
  readonly residualMs: number;
}

export interface EwmaSmoothingSummary {
  readonly alpha: number;
  readonly initialEwmaMs: number;
  readonly baselineEndEwmaMs: number;
  readonly currentEndEwmaMs: number;
  readonly peakEwmaMs: number;
  readonly shiftMs: number;
  readonly shiftPercent: number;
  readonly shiftRatio: number;
  readonly trend: EwmaTrend;
  readonly sustainedShiftDetected: boolean;
  readonly series: readonly EwmaSeriesPoint[];
}

export interface RobustDistributionStats {
  readonly sampleCount: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly meanMs: number;
  readonly medianMs: number;
  readonly q1Ms: number;
  readonly q3Ms: number;
  readonly iqrMs: number;
  readonly madMs: number;
  readonly effectiveScaleMs: number;
  readonly iqrUpperFenceMs: number;
  readonly iqrExtremeFenceMs: number;
  readonly p90Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
}

export interface DetectedLatencyOutlier {
  readonly sampleId?: string;
  readonly timestamp: string;
  readonly latencyMs: number;
  readonly baselineMedianMs: number;
  readonly deltaFromMedianMs: number;
  readonly ratioToMedian: number;
  readonly modifiedZScore: number;
  readonly iqrScore: number;
  readonly detectionMethods: readonly OutlierDetectionMethod[];
  readonly severity: OutlierPointSeverity;
  readonly dominantPhase: SocketPhaseName | null;
}

export interface WindowTailMetrics {
  readonly sampleCount: number;
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
  readonly meanMs: number;
  readonly p50Ms: number;
  readonly p90Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly madMs: number;
  readonly iqrMs: number;
  readonly tailAmplificationRatio: number;
}

export interface TailRegressionAnalysis {
  readonly hasBaselineComparison: boolean;
  readonly baseline: WindowTailMetrics;
  readonly current: WindowTailMetrics;
  readonly p50DeltaMs: number;
  readonly p50Ratio: number;
  readonly p95DeltaMs: number;
  readonly p95Ratio: number;
  readonly p99DeltaMs: number;
  readonly p99Ratio: number;
  readonly p95Regressed: boolean;
  readonly p99Regressed: boolean;
  readonly tailAmplificationShift: number;
  readonly sloBreached: boolean;
}

export interface LatencyAnomalyReport {
  readonly status: AnomalyVerdictStatus;
  readonly isAnomalous: boolean;
  readonly degradationSeverity: LatencyDegradationSeverity;
  readonly confidenceScore: number;
  readonly totalInputSamples: number;
  readonly excludedFailedSamples: number;
  readonly analyzedSamples: number;
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
  readonly distribution: RobustDistributionStats;
  readonly ewma: EwmaSmoothingSummary;
  readonly tailRegression: TailRegressionAnalysis;
  readonly outliers: readonly DetectedLatencyOutlier[];
  readonly summary: string;
  readonly recommendedActions: readonly string[];
}

interface ResolvedAnomalyOptions {
  readonly ewmaAlpha: number;
  readonly baselineRatio: number;
  readonly baselineSplitTimestamp?: Date;
  readonly baselineSamples?: readonly LatencyAnomalySample[];
  readonly modifiedZScoreThreshold: number;
  readonly iqrMultiplier: number;
  readonly minOutlierDeltaMs: number;
  readonly p95RegressionRatioThreshold: number;
  readonly p99RegressionRatioThreshold: number;
  readonly ewmaShiftRatioThreshold: number;
  readonly minTailRegressionDeltaMs: number;
  readonly minSamplesForDetection: number;
  readonly excludeFailedSamples: boolean;
  readonly sloTargetP95Ms?: number;
}

interface NormalizedSample {
  readonly sampleId?: string;
  readonly timestamp: Date;
  readonly timestampMs: number;
  readonly totalMs: number;
  readonly isFailed: boolean;
  readonly dnsLookupMs?: number;
  readonly tcpConnectMs?: number;
  readonly tlsHandshakeMs?: number;
  readonly ttfbMs?: number;
  readonly contentTransferMs?: number;
}

const DEFAULT_EWMA_ALPHA = 0.3;
const DEFAULT_BASELINE_RATIO = 0.7;
const DEFAULT_MODIFIED_Z_THRESHOLD = 3.5;
const DEFAULT_IQR_MULTIPLIER = 1.5;
const DEFAULT_MIN_OUTLIER_DELTA_MS = 15;
const DEFAULT_P95_REGRESSION_RATIO = 1.35;
const DEFAULT_P99_REGRESSION_RATIO = 1.5;
const DEFAULT_EWMA_SHIFT_RATIO = 1.3;
const DEFAULT_MIN_TAIL_DELTA_MS = 25;
const DEFAULT_MIN_SAMPLES = 6;
const MIN_BASELINE_WINDOW_SAMPLES = 3;
const MIN_CURRENT_WINDOW_SAMPLES = 3;

/**
 * Domain service for Latency Anomaly & Regression Detection:
 * - EWMA (Exponentially Weighted Moving Average) smoothing & shift detection
 * - Robust outlier detection via Modified Z-Score (MAD) and Tukey IQR fences
 * - p95 / p99 tail regression analysis against historical baseline windows
 * - Degradation severity classification & multi-signal confidence scoring
 */
export class LatencyAnomalyService {
  public static fromHealthChecks(
    checks: readonly HealthCheckResult[]
  ): LatencyAnomalySample[] {
    const baseSamples = LatencyAnalyticsService.fromHealthChecks(checks);
    return baseSamples.map((sample, index) => ({
      ...sample,
      sampleId: checks[index]?.id,
    }));
  }

  public analyze(
    samples: readonly LatencyAnomalySample[],
    options: LatencyAnomalyOptions = {}
  ): LatencyAnomalyReport {
    return LatencyAnomalyService.detect(samples, options);
  }

  public detect(
    samples: readonly LatencyAnomalySample[],
    options: LatencyAnomalyOptions = {}
  ): LatencyAnomalyReport {
    return LatencyAnomalyService.detect(samples, options);
  }

  public detectAgainstBaseline(
    baselineSamples: readonly LatencyAnomalySample[],
    currentSamples: readonly LatencyAnomalySample[],
    options: Omit<LatencyAnomalyOptions, 'baselineSamples'> = {}
  ): LatencyAnomalyReport {
    return LatencyAnomalyService.detectAgainstBaseline(
      baselineSamples,
      currentSamples,
      options
    );
  }

  public static detectAgainstBaseline(
    baselineSamples: readonly LatencyAnomalySample[],
    currentSamples: readonly LatencyAnomalySample[],
    options: Omit<LatencyAnomalyOptions, 'baselineSamples'> = {}
  ): LatencyAnomalyReport {
    return LatencyAnomalyService.detect(currentSamples, {
      ...options,
      baselineSamples,
    });
  }

  public static detect(
    samples: readonly LatencyAnomalySample[],
    options: LatencyAnomalyOptions = {}
  ): LatencyAnomalyReport {
    const config = this.resolveOptions(options);

    if (config.baselineSamples !== undefined) {
      return this.evaluateExplicitBaseline(
        config.baselineSamples,
        samples,
        config
      );
    }

    const { chronological, totalInput, excludedFailed } = this.preparePool(
      samples,
      config.excludeFailedSamples
    );

    if (chronological.length === 0) {
      return this.buildEmptyReport(totalInput, excludedFailed, config);
    }

    const { baseline, current, hasBaselineComparison } = this.splitWindows(
      chronological,
      config
    );

    return this.evaluateSplitPools({
      fullChronological: chronological,
      baselinePool: baseline,
      currentPool: current,
      hasBaselineComparison,
      totalInputSamples: totalInput,
      excludedFailedSamples: excludedFailed,
      config,
    });
  }

  private static evaluateExplicitBaseline(
    rawBaseline: readonly LatencyAnomalySample[],
    rawCurrent: readonly LatencyAnomalySample[],
    config: ResolvedAnomalyOptions
  ): LatencyAnomalyReport {
    const basePrepared = this.preparePool(rawBaseline, config.excludeFailedSamples);
    const currPrepared = this.preparePool(rawCurrent, config.excludeFailedSamples);

    const totalInput = basePrepared.totalInput + currPrepared.totalInput;
    const excludedFailed =
      basePrepared.excludedFailed + currPrepared.excludedFailed;

    const combined = [...basePrepared.chronological, ...currPrepared.chronological];
    if (combined.length === 0) {
      return this.buildEmptyReport(totalInput, excludedFailed, config);
    }

    const hasBaselineComparison =
      basePrepared.chronological.length >= MIN_BASELINE_WINDOW_SAMPLES &&
      currPrepared.chronological.length >= MIN_CURRENT_WINDOW_SAMPLES;

    return this.evaluateSplitPools({
      fullChronological: combined,
      baselinePool: basePrepared.chronological,
      currentPool: currPrepared.chronological,
      hasBaselineComparison,
      totalInputSamples: totalInput,
      excludedFailedSamples: excludedFailed,
      config,
    });
  }

  private static evaluateSplitPools(params: {
    fullChronological: readonly NormalizedSample[];
    baselinePool: readonly NormalizedSample[];
    currentPool: readonly NormalizedSample[];
    hasBaselineComparison: boolean;
    totalInputSamples: number;
    excludedFailedSamples: number;
    config: ResolvedAnomalyOptions;
  }): LatencyAnomalyReport {
    const {
      fullChronological,
      baselinePool,
      currentPool,
      hasBaselineComparison,
      totalInputSamples,
      excludedFailedSamples,
      config,
    } = params;

    const analyzedSamples = fullChronological.length;
    const hasEnoughOverall = analyzedSamples >= config.minSamplesForDetection;
    const canCompareWindows = hasEnoughOverall && hasBaselineComparison;

    const referencePool =
      canCompareWindows && baselinePool.length >= MIN_BASELINE_WINDOW_SAMPLES
        ? baselinePool
        : fullChronological;

    const distribution = this.computeRobustDistribution(
      referencePool,
      config.iqrMultiplier,
      config.minOutlierDeltaMs
    );

    const ewma = this.computeEwmaSummary(
      fullChronological,
      baselinePool,
      currentPool,
      canCompareWindows,
      config
    );

    const tailRegression = this.computeTailRegression(
      baselinePool,
      currentPool,
      canCompareWindows,
      config
    );

    const outliers = hasEnoughOverall
      ? this.detectOutliers(fullChronological, distribution, config)
      : [];

    const windowStart =
      fullChronological[0]?.timestamp.toISOString() ?? null;
    const windowEnd =
      fullChronological[fullChronological.length - 1]?.timestamp.toISOString() ??
      null;

    if (!hasEnoughOverall) {
      const insufficientSummary =
        `Insufficient operational latency telemetry (${analyzedSamples}/${config.minSamplesForDetection} required samples) to evaluate anomalies or tail regressions.`;
      return {
        status: 'INSUFFICIENT_DATA',
        isAnomalous: false,
        degradationSeverity: 'NONE',
        confidenceScore: 0,
        totalInputSamples,
        excludedFailedSamples,
        analyzedSamples,
        windowStart,
        windowEnd,
        distribution,
        ewma,
        tailRegression,
        outliers: Object.freeze([]),
        summary: insufficientSummary,
        recommendedActions: Object.freeze([
          `Collect at least ${config.minSamplesForDetection} operational probe samples before triggering latency regression alerts.`,
        ]),
      };
    }

    const hasOutliers = outliers.length > 0;
    const hasTailRegression =
      tailRegression.p95Regressed || tailRegression.p99Regressed;
    const hasSustainedShift = ewma.sustainedShiftDetected;
    const isAnomalous = hasOutliers || hasTailRegression || hasSustainedShift;

    const currentOutlierCount = currentPool.filter((sample) =>
      outliers.some(
        (o) =>
          o.timestamp === sample.timestamp.toISOString() &&
          o.latencyMs === this.round2(sample.totalMs)
      )
    ).length;
    const currentOutlierRate =
      currentPool.length > 0 ? currentOutlierCount / currentPool.length : 0;

    const status = this.classifyStatus({
      isAnomalous,
      hasOutliers,
      hasTailRegression,
      hasSustainedShift,
      currentOutlierRate,
    });

    const degradationSeverity = this.classifySeverity({
      isAnomalous,
      outliers,
      analyzedSamples,
      tailRegression,
      ewma,
    });

    const confidenceScore = this.computeConfidenceScore({
      isAnomalous,
      analyzedSamples,
      minSamples: config.minSamplesForDetection,
      outliers,
      tailRegression,
      ewma,
      config,
    });

    const summary = this.buildSummary({
      status,
      degradationSeverity,
      confidenceScore,
      outliers,
      tailRegression,
      ewma,
      analyzedSamples,
    });

    const recommendedActions = this.buildRecommendedActions({
      status,
      outliers,
      tailRegression,
      ewma,
    });

    return {
      status,
      isAnomalous,
      degradationSeverity,
      confidenceScore,
      totalInputSamples,
      excludedFailedSamples,
      analyzedSamples,
      windowStart,
      windowEnd,
      distribution,
      ewma,
      tailRegression,
      outliers: Object.freeze(outliers),
      summary,
      recommendedActions: Object.freeze(recommendedActions),
    };
  }

  private static resolveOptions(
    options: LatencyAnomalyOptions
  ): ResolvedAnomalyOptions {
    const ewmaAlpha = options.ewmaAlpha ?? DEFAULT_EWMA_ALPHA;
    if (!Number.isFinite(ewmaAlpha) || ewmaAlpha <= 0 || ewmaAlpha > 1) {
      throw new Error('ewmaAlpha must be a finite number in (0, 1]');
    }

    const baselineRatio = options.baselineRatio ?? DEFAULT_BASELINE_RATIO;
    if (
      !Number.isFinite(baselineRatio) ||
      baselineRatio < 0.2 ||
      baselineRatio > 0.9
    ) {
      throw new Error('baselineRatio must be a finite number in [0.2, 0.9]');
    }

    if (
      options.baselineSplitTimestamp !== undefined &&
      !Number.isFinite(options.baselineSplitTimestamp.getTime())
    ) {
      throw new Error('baselineSplitTimestamp must be a valid Date');
    }

    const modifiedZScoreThreshold =
      options.modifiedZScoreThreshold ?? DEFAULT_MODIFIED_Z_THRESHOLD;
    if (
      !Number.isFinite(modifiedZScoreThreshold) ||
      modifiedZScoreThreshold <= 0
    ) {
      throw new Error('modifiedZScoreThreshold must be a finite number > 0');
    }

    const iqrMultiplier = options.iqrMultiplier ?? DEFAULT_IQR_MULTIPLIER;
    if (!Number.isFinite(iqrMultiplier) || iqrMultiplier <= 0) {
      throw new Error('iqrMultiplier must be a finite number > 0');
    }

    const minOutlierDeltaMs =
      options.minOutlierDeltaMs ?? DEFAULT_MIN_OUTLIER_DELTA_MS;
    if (!Number.isFinite(minOutlierDeltaMs) || minOutlierDeltaMs < 0) {
      throw new Error('minOutlierDeltaMs must be a finite number >= 0');
    }

    const p95RegressionRatioThreshold =
      options.p95RegressionRatioThreshold ?? DEFAULT_P95_REGRESSION_RATIO;
    if (
      !Number.isFinite(p95RegressionRatioThreshold) ||
      p95RegressionRatioThreshold <= 1
    ) {
      throw new Error(
        'p95RegressionRatioThreshold must be a finite number > 1'
      );
    }

    const p99RegressionRatioThreshold =
      options.p99RegressionRatioThreshold ?? DEFAULT_P99_REGRESSION_RATIO;
    if (
      !Number.isFinite(p99RegressionRatioThreshold) ||
      p99RegressionRatioThreshold <= 1
    ) {
      throw new Error(
        'p99RegressionRatioThreshold must be a finite number > 1'
      );
    }

    const ewmaShiftRatioThreshold =
      options.ewmaShiftRatioThreshold ?? DEFAULT_EWMA_SHIFT_RATIO;
    if (
      !Number.isFinite(ewmaShiftRatioThreshold) ||
      ewmaShiftRatioThreshold <= 1
    ) {
      throw new Error('ewmaShiftRatioThreshold must be a finite number > 1');
    }

    const minTailRegressionDeltaMs =
      options.minTailRegressionDeltaMs ?? DEFAULT_MIN_TAIL_DELTA_MS;
    if (
      !Number.isFinite(minTailRegressionDeltaMs) ||
      minTailRegressionDeltaMs < 0
    ) {
      throw new Error('minTailRegressionDeltaMs must be a finite number >= 0');
    }

    const minSamplesForDetection =
      options.minSamplesForDetection ?? DEFAULT_MIN_SAMPLES;
    if (
      !Number.isInteger(minSamplesForDetection) ||
      minSamplesForDetection < 4
    ) {
      throw new Error('minSamplesForDetection must be an integer >= 4');
    }

    if (
      options.sloTargetP95Ms !== undefined &&
      (!Number.isFinite(options.sloTargetP95Ms) || options.sloTargetP95Ms <= 0)
    ) {
      throw new Error('sloTargetP95Ms must be a finite number > 0');
    }

    return {
      ewmaAlpha,
      baselineRatio,
      baselineSplitTimestamp: options.baselineSplitTimestamp,
      baselineSamples: options.baselineSamples,
      modifiedZScoreThreshold,
      iqrMultiplier,
      minOutlierDeltaMs,
      p95RegressionRatioThreshold,
      p99RegressionRatioThreshold,
      ewmaShiftRatioThreshold,
      minTailRegressionDeltaMs,
      minSamplesForDetection,
      excludeFailedSamples: options.excludeFailedSamples ?? true,
      sloTargetP95Ms: options.sloTargetP95Ms,
    };
  }

  private static preparePool(
    samples: readonly LatencyAnomalySample[],
    excludeFailedSamples: boolean
  ): {
    chronological: NormalizedSample[];
    totalInput: number;
    excludedFailed: number;
  } {
    const valid: NormalizedSample[] = [];
    let excludedFailed = 0;

    for (const raw of samples) {
      const tsMs = raw.timestamp instanceof Date ? raw.timestamp.getTime() : NaN;
      if (
        !Number.isFinite(tsMs) ||
        !Number.isFinite(raw.totalMs) ||
        raw.totalMs < 0
      ) {
        continue;
      }

      const isFailed = Boolean(raw.isFailed);
      if (excludeFailedSamples && isFailed) {
        excludedFailed += 1;
        continue;
      }

      valid.push({
        sampleId: raw.sampleId,
        timestamp: new Date(tsMs),
        timestampMs: tsMs,
        totalMs: raw.totalMs,
        isFailed,
        dnsLookupMs: raw.dnsLookupMs,
        tcpConnectMs: raw.tcpConnectMs,
        tlsHandshakeMs: raw.tlsHandshakeMs,
        ttfbMs: raw.ttfbMs,
        contentTransferMs: raw.contentTransferMs,
      });
    }

    valid.sort((a, b) => a.timestampMs - b.timestampMs);

    return {
      chronological: valid,
      totalInput: samples.length,
      excludedFailed,
    };
  }

  private static splitWindows(
    chronological: readonly NormalizedSample[],
    config: ResolvedAnomalyOptions
  ): {
    baseline: readonly NormalizedSample[];
    current: readonly NormalizedSample[];
    hasBaselineComparison: boolean;
  } {
    const n = chronological.length;

    if (config.baselineSplitTimestamp !== undefined) {
      const splitMs = config.baselineSplitTimestamp.getTime();
      const baseline = chronological.filter((s) => s.timestampMs < splitMs);
      const current = chronological.filter((s) => s.timestampMs >= splitMs);
      const hasEnough =
        baseline.length >= MIN_BASELINE_WINDOW_SAMPLES &&
        current.length >= MIN_CURRENT_WINDOW_SAMPLES;
      return { baseline, current, hasBaselineComparison: hasEnough };
    }

    const minCombined =
      MIN_BASELINE_WINDOW_SAMPLES + MIN_CURRENT_WINDOW_SAMPLES;
    if (n < minCombined) {
      return {
        baseline: chronological,
        current: [],
        hasBaselineComparison: false,
      };
    }

    const rawSplit = Math.floor(n * config.baselineRatio);
    const splitIdx = Math.max(
      MIN_BASELINE_WINDOW_SAMPLES,
      Math.min(n - MIN_CURRENT_WINDOW_SAMPLES, rawSplit)
    );

    return {
      baseline: chronological.slice(0, splitIdx),
      current: chronological.slice(splitIdx),
      hasBaselineComparison: true,
    };
  }

  private static computeRobustDistribution(
    pool: readonly NormalizedSample[],
    iqrMultiplier: number,
    minOutlierDeltaMs: number
  ): RobustDistributionStats {
    if (pool.length === 0) {
      return {
        sampleCount: 0,
        minMs: 0,
        maxMs: 0,
        meanMs: 0,
        medianMs: 0,
        q1Ms: 0,
        q3Ms: 0,
        iqrMs: 0,
        madMs: 0,
        effectiveScaleMs: 0,
        iqrUpperFenceMs: 0,
        iqrExtremeFenceMs: 0,
        p90Ms: 0,
        p95Ms: 0,
        p99Ms: 0,
      };
    }

    const sorted = pool.map((s) => s.totalMs).sort((a, b) => a - b);
    const n = sorted.length;
    const sum = sorted.reduce((acc, v) => acc + v, 0);

    const minMs = this.round2(sorted[0] ?? 0);
    const maxMs = this.round2(sorted[n - 1] ?? 0);
    const meanMs = this.round2(sum / n);
    const medianMs = LatencyAnalyticsService.calculateInterpolatedPercentile(
      sorted,
      50
    );
    const q1Ms = LatencyAnalyticsService.calculateInterpolatedPercentile(
      sorted,
      25
    );
    const q3Ms = LatencyAnalyticsService.calculateInterpolatedPercentile(
      sorted,
      75
    );
    const iqrMs = this.round2(Math.max(0, q3Ms - q1Ms));
    const p90Ms = LatencyAnalyticsService.calculateInterpolatedPercentile(
      sorted,
      90
    );
    const p95Ms = LatencyAnalyticsService.calculateInterpolatedPercentile(
      sorted,
      95
    );
    const p99Ms = LatencyAnalyticsService.calculateInterpolatedPercentile(
      sorted,
      99
    );

    const absDeviations = sorted
      .map((val) => Math.abs(val - medianMs))
      .sort((a, b) => a - b);
    const madMs = LatencyAnalyticsService.calculateInterpolatedPercentile(
      absDeviations,
      50
    );

    // When >50% of values are identical, MAD collapses to 0. Use trimmed lower-75%
    // mean deviation or a conservative floor so an isolated spike cannot mask itself.
    let effectiveScaleMs = madMs;
    if (effectiveScaleMs <= 0) {
      const lowerCount = Math.max(1, Math.floor(absDeviations.length * 0.75));
      const trimmedSlice = absDeviations.slice(0, lowerCount);
      const trimmedMean =
        trimmedSlice.reduce((acc, v) => acc + v, 0) / trimmedSlice.length;
      const floorScale = Math.max(
        1,
        medianMs * 0.1,
        minOutlierDeltaMs / 3
      );
      effectiveScaleMs = this.round2(
        Math.max(trimmedMean * 1.2533, floorScale)
      );
    }

    const iqrUpperFenceMs = this.round2(q3Ms + iqrMultiplier * iqrMs);
    const iqrExtremeFenceMs = this.round2(q3Ms + iqrMultiplier * 2 * iqrMs);

    return {
      sampleCount: n,
      minMs,
      maxMs,
      meanMs,
      medianMs,
      q1Ms,
      q3Ms,
      iqrMs,
      madMs,
      effectiveScaleMs,
      iqrUpperFenceMs,
      iqrExtremeFenceMs,
      p90Ms,
      p95Ms,
      p99Ms,
    };
  }

  private static computeEwmaSummary(
    fullChronological: readonly NormalizedSample[],
    baselinePool: readonly NormalizedSample[],
    currentPool: readonly NormalizedSample[],
    canCompareWindows: boolean,
    config: ResolvedAnomalyOptions
  ): EwmaSmoothingSummary {
    const alpha = config.ewmaAlpha;
    if (fullChronological.length === 0) {
      return {
        alpha,
        initialEwmaMs: 0,
        baselineEndEwmaMs: 0,
        currentEndEwmaMs: 0,
        peakEwmaMs: 0,
        shiftMs: 0,
        shiftPercent: 0,
        shiftRatio: 1,
        trend: 'STABLE',
        sustainedShiftDetected: false,
        series: Object.freeze([]),
      };
    }

    const first = fullChronological[0]!;
    let currentEwma = first.totalMs;
    let peakEwma = currentEwma;
    const series: EwmaSeriesPoint[] = [];

    for (let i = 0; i < fullChronological.length; i += 1) {
      const sample = fullChronological[i]!;
      if (i > 0) {
        currentEwma = alpha * sample.totalMs + (1 - alpha) * currentEwma;
      }
      if (currentEwma > peakEwma) {
        peakEwma = currentEwma;
      }
      const roundedEwma = this.round2(currentEwma);
      series.push({
        timestamp: sample.timestamp.toISOString(),
        rawMs: this.round2(sample.totalMs),
        ewmaMs: roundedEwma,
        residualMs: this.round2(sample.totalMs - roundedEwma),
      });
    }

    const initialEwmaMs = this.round2(first.totalMs);
    const currentEndEwmaMs = series[series.length - 1]?.ewmaMs ?? initialEwmaMs;

    let baselineEndEwmaMs = currentEndEwmaMs;
    if (canCompareWindows && baselinePool.length > 0 && currentPool.length > 0) {
      const baselineIdx = Math.min(series.length - 1, baselinePool.length - 1);
      baselineEndEwmaMs = series[baselineIdx]?.ewmaMs ?? initialEwmaMs;
    }

    const shiftMs = this.round2(currentEndEwmaMs - baselineEndEwmaMs);
    const shiftRatio =
      baselineEndEwmaMs > 0
        ? this.round3(currentEndEwmaMs / baselineEndEwmaMs)
        : currentEndEwmaMs > 0
          ? this.round3(currentEndEwmaMs)
          : 1;
    const shiftPercent =
      baselineEndEwmaMs > 0
        ? this.round2(((currentEndEwmaMs - baselineEndEwmaMs) / baselineEndEwmaMs) * 100)
        : 0;

    let sustainedShiftDetected = false;
    if (
      canCompareWindows &&
      currentPool.length >= 2 &&
      shiftMs >= config.minTailRegressionDeltaMs &&
      shiftRatio >= config.ewmaShiftRatioThreshold
    ) {
      const currentStartIdx = Math.min(series.length - 1, baselinePool.length);
      const currentSlice = series.slice(currentStartIdx);
      const elevatedCount = currentSlice.filter((pt) => {
        const ptDelta = pt.ewmaMs - baselineEndEwmaMs;
        const ptRatio =
          baselineEndEwmaMs > 0 ? pt.ewmaMs / baselineEndEwmaMs : pt.ewmaMs;
        return (
          ptDelta >= config.minTailRegressionDeltaMs &&
          ptRatio >= config.ewmaShiftRatioThreshold
        );
      }).length;
      sustainedShiftDetected = elevatedCount >= 2;
    }

    const trend = this.classifyEwmaTrend({
      series,
      baselineCount: canCompareWindows ? baselinePool.length : 0,
      shiftMs,
      shiftRatio,
      sustainedShiftDetected,
      config,
    });

    return {
      alpha,
      initialEwmaMs,
      baselineEndEwmaMs,
      currentEndEwmaMs,
      peakEwmaMs: this.round2(peakEwma),
      shiftMs,
      shiftPercent,
      shiftRatio,
      trend,
      sustainedShiftDetected,
      series: Object.freeze(series),
    };
  }

  private static classifyEwmaTrend(params: {
    series: readonly EwmaSeriesPoint[];
    baselineCount: number;
    shiftMs: number;
    shiftRatio: number;
    sustainedShiftDetected: boolean;
    config: ResolvedAnomalyOptions;
  }): EwmaTrend {
    const {
      series,
      baselineCount,
      shiftMs,
      shiftRatio,
      sustainedShiftDetected,
      config,
    } = params;

    if (baselineCount === 0 || series.length < 4) {
      return 'STABLE';
    }

    if (shiftMs <= -config.minTailRegressionDeltaMs && shiftRatio <= 0.8) {
      return 'IMPROVING';
    }

    if (sustainedShiftDetected) {
      const currentStartIdx = Math.min(series.length - 1, baselineCount);
      const currentSlice = series.slice(currentStartIdx);
      if (currentSlice.length >= 3) {
        const firstVal = currentSlice[0]?.ewmaMs ?? 0;
        const midVal = currentSlice[Math.floor(currentSlice.length / 2)]?.ewmaMs ?? 0;
        const lastVal = currentSlice[currentSlice.length - 1]?.ewmaMs ?? 0;
        if (lastVal > midVal && midVal > firstVal && lastVal - firstVal >= 10) {
          return 'ACCELERATING';
        }
      }
      return 'ELEVATED';
    }

    return 'STABLE';
  }

  private static computeWindowMetrics(
    samples: readonly NormalizedSample[]
  ): WindowTailMetrics {
    if (samples.length === 0) {
      return {
        sampleCount: 0,
        windowStart: null,
        windowEnd: null,
        meanMs: 0,
        p50Ms: 0,
        p90Ms: 0,
        p95Ms: 0,
        p99Ms: 0,
        madMs: 0,
        iqrMs: 0,
        tailAmplificationRatio: 1,
      };
    }

    const sorted = samples.map((s) => s.totalMs).sort((a, b) => a - b);
    const meanVal = sorted.reduce((acc, v) => acc + v, 0) / sorted.length;
    const p50Ms = LatencyAnalyticsService.calculateInterpolatedPercentile(
      sorted,
      50
    );
    const p90Ms = LatencyAnalyticsService.calculateInterpolatedPercentile(
      sorted,
      90
    );
    const p95Ms = LatencyAnalyticsService.calculateInterpolatedPercentile(
      sorted,
      95
    );
    const p99Ms = LatencyAnalyticsService.calculateInterpolatedPercentile(
      sorted,
      99
    );
    const q1 = LatencyAnalyticsService.calculateInterpolatedPercentile(
      sorted,
      25
    );
    const q3 = LatencyAnalyticsService.calculateInterpolatedPercentile(
      sorted,
      75
    );

    const absDevs = sorted
      .map((val) => Math.abs(val - p50Ms))
      .sort((a, b) => a - b);
    const madMs = LatencyAnalyticsService.calculateInterpolatedPercentile(
      absDevs,
      50
    );

    return {
      sampleCount: samples.length,
      windowStart: samples[0]?.timestamp.toISOString() ?? null,
      windowEnd: samples[samples.length - 1]?.timestamp.toISOString() ?? null,
      meanMs: this.round2(meanVal),
      p50Ms,
      p90Ms,
      p95Ms,
      p99Ms,
      madMs,
      iqrMs: this.round2(Math.max(0, q3 - q1)),
      tailAmplificationRatio: p50Ms > 0 ? this.round2(p99Ms / p50Ms) : 1,
    };
  }

  private static computeTailRegression(
    baselinePool: readonly NormalizedSample[],
    currentPool: readonly NormalizedSample[],
    canCompareWindows: boolean,
    config: ResolvedAnomalyOptions
  ): TailRegressionAnalysis {
    const baseline = this.computeWindowMetrics(baselinePool);
    const current = this.computeWindowMetrics(currentPool);

    if (!canCompareWindows) {
      const sloBreached =
        config.sloTargetP95Ms !== undefined &&
        current.sampleCount > 0 &&
        current.p95Ms > config.sloTargetP95Ms;
      return {
        hasBaselineComparison: false,
        baseline,
        current,
        p50DeltaMs: 0,
        p50Ratio: 1,
        p95DeltaMs: 0,
        p95Ratio: 1,
        p99DeltaMs: 0,
        p99Ratio: 1,
        p95Regressed: false,
        p99Regressed: false,
        tailAmplificationShift: 0,
        sloBreached,
      };
    }

    const p50DeltaMs = this.round2(current.p50Ms - baseline.p50Ms);
    const p50Ratio = this.safeRatio(current.p50Ms, baseline.p50Ms);
    const p95DeltaMs = this.round2(current.p95Ms - baseline.p95Ms);
    const p95Ratio = this.safeRatio(current.p95Ms, baseline.p95Ms);
    const p99DeltaMs = this.round2(current.p99Ms - baseline.p99Ms);
    const p99Ratio = this.safeRatio(current.p99Ms, baseline.p99Ms);

    const p95Regressed =
      p95DeltaMs >= config.minTailRegressionDeltaMs &&
      p95Ratio >= config.p95RegressionRatioThreshold;
    const p99Regressed =
      p99DeltaMs >= config.minTailRegressionDeltaMs &&
      p99Ratio >= config.p99RegressionRatioThreshold;

    const tailAmplificationShift = this.round2(
      current.tailAmplificationRatio - baseline.tailAmplificationRatio
    );
    const sloBreached =
      config.sloTargetP95Ms !== undefined &&
      current.p95Ms > config.sloTargetP95Ms;

    return {
      hasBaselineComparison: true,
      baseline,
      current,
      p50DeltaMs,
      p50Ratio,
      p95DeltaMs,
      p95Ratio,
      p99DeltaMs,
      p99Ratio,
      p95Regressed,
      p99Regressed,
      tailAmplificationShift,
      sloBreached,
    };
  }

  private static detectOutliers(
    samples: readonly NormalizedSample[],
    distribution: RobustDistributionStats,
    config: ResolvedAnomalyOptions
  ): DetectedLatencyOutlier[] {
    if (distribution.sampleCount === 0) {
      return [];
    }

    const outliers: DetectedLatencyOutlier[] = [];
    const minDeltaFloor =
      config.minOutlierDeltaMs > 0 ? config.minOutlierDeltaMs : Number.EPSILON;

    for (const sample of samples) {
      const deltaFromMedian = this.round2(
        sample.totalMs - distribution.medianMs
      );
      if (deltaFromMedian < minDeltaFloor) {
        continue;
      }

      const modifiedZScore =
        distribution.effectiveScaleMs > 0
          ? this.round2(
              (0.6745 * deltaFromMedian) / distribution.effectiveScaleMs
            )
          : 0;

      const iqrScore =
        distribution.iqrMs > 0
          ? this.round2(
              Math.max(0, (sample.totalMs - distribution.q3Ms) / distribution.iqrMs)
            )
          : distribution.effectiveScaleMs > 0
            ? this.round2(
                Math.max(
                  0,
                  (sample.totalMs - distribution.q3Ms) /
                    distribution.effectiveScaleMs
                )
              )
            : 0;

      const exceedsMad = modifiedZScore >= config.modifiedZScoreThreshold;
      const exceedsIqr =
        distribution.iqrMs > 0
          ? sample.totalMs > distribution.iqrUpperFenceMs
          : false;

      if (!exceedsMad && !exceedsIqr) {
        continue;
      }

      const methods: OutlierDetectionMethod[] = [];
      if (exceedsMad) methods.push('MODIFIED_Z_SCORE');
      if (exceedsIqr) methods.push('IQR');

      const ratioToMedian = this.safeRatio(
        sample.totalMs,
        distribution.medianMs
      );

      const isSevere =
        modifiedZScore >= config.modifiedZScoreThreshold * 1.6 ||
        (distribution.iqrMs > 0 &&
          sample.totalMs > distribution.iqrExtremeFenceMs) ||
        ratioToMedian >= 4;

      outliers.push({
        ...(sample.sampleId !== undefined ? { sampleId: sample.sampleId } : {}),
        timestamp: sample.timestamp.toISOString(),
        latencyMs: this.round2(sample.totalMs),
        baselineMedianMs: distribution.medianMs,
        deltaFromMedianMs: deltaFromMedian,
        ratioToMedian,
        modifiedZScore,
        iqrScore,
        detectionMethods: Object.freeze(methods),
        severity: isSevere ? 'SEVERE' : 'MODERATE',
        dominantPhase: this.extractDominantPhase(sample),
      });
    }

    return outliers;
  }

  private static extractDominantPhase(
    sample: NormalizedSample
  ): SocketPhaseName | null {
    const candidates: Array<[SocketPhaseName, number]> = [
      ['DNS_LOOKUP', sample.dnsLookupMs ?? 0],
      ['TCP_CONNECT', sample.tcpConnectMs ?? 0],
      ['TLS_HANDSHAKE', sample.tlsHandshakeMs ?? 0],
      ['TTFB', sample.ttfbMs ?? 0],
      ['CONTENT_TRANSFER', sample.contentTransferMs ?? 0],
    ];

    let bestPhase: SocketPhaseName | null = null;
    let bestVal = 0;

    for (const [phase, val] of candidates) {
      if (Number.isFinite(val) && val > bestVal) {
        bestVal = val;
        bestPhase = phase;
      }
    }

    return bestPhase;
  }

  private static classifyStatus(params: {
    isAnomalous: boolean;
    hasOutliers: boolean;
    hasTailRegression: boolean;
    hasSustainedShift: boolean;
    currentOutlierRate: number;
  }): AnomalyVerdictStatus {
    if (!params.isAnomalous) {
      return 'NORMAL';
    }
    if (
      params.hasSustainedShift &&
      (params.hasTailRegression || params.currentOutlierRate >= 0.3)
    ) {
      return 'SUSTAINED_DEGRADATION';
    }
    if (params.hasTailRegression) {
      return 'TAIL_REGRESSION';
    }
    if (params.hasSustainedShift) {
      return 'SUSTAINED_DEGRADATION';
    }
    return 'SPIKE_DETECTED';
  }

  private static classifySeverity(params: {
    isAnomalous: boolean;
    outliers: readonly DetectedLatencyOutlier[];
    analyzedSamples: number;
    tailRegression: TailRegressionAnalysis;
    ewma: EwmaSmoothingSummary;
  }): LatencyDegradationSeverity {
    if (!params.isAnomalous) {
      return 'NONE';
    }

    const { outliers, analyzedSamples, tailRegression, ewma } = params;
    let impactPoints = 0;

    if (outliers.length > 0) {
      const severeCount = outliers.filter((o) => o.severity === 'SEVERE').length;
      const outlierRate = analyzedSamples > 0 ? outliers.length / analyzedSamples : 0;
      const maxRatio = Math.max(...outliers.map((o) => o.ratioToMedian));

      if (severeCount > 0) {
        impactPoints += 2;
        if (maxRatio >= 5) impactPoints += 1;
      } else {
        impactPoints += 1;
      }
      if (outliers.length >= 3 || outlierRate >= 0.15) {
        impactPoints += 1;
      }
    }

    if (tailRegression.p95Regressed) {
      if (tailRegression.p95Ratio >= 2.5) impactPoints += 3;
      else if (tailRegression.p95Ratio >= 1.8) impactPoints += 2;
      else impactPoints += 1;
    }

    if (tailRegression.p99Regressed) {
      impactPoints += tailRegression.p99Ratio >= 3.0 ? 2 : 1;
    }

    if (ewma.sustainedShiftDetected) {
      if (ewma.shiftRatio >= 2.0) impactPoints += 3;
      else if (ewma.shiftRatio >= 1.5) impactPoints += 2;
      else impactPoints += 1;
    }

    if (tailRegression.sloBreached) {
      impactPoints += 2;
    }

    if (impactPoints >= 7) return 'CRITICAL';
    if (impactPoints >= 5) return 'HIGH';
    if (impactPoints >= 3) return 'MODERATE';
    return 'LOW';
  }

  private static computeConfidenceScore(params: {
    isAnomalous: boolean;
    analyzedSamples: number;
    minSamples: number;
    outliers: readonly DetectedLatencyOutlier[];
    tailRegression: TailRegressionAnalysis;
    ewma: EwmaSmoothingSummary;
    config: ResolvedAnomalyOptions;
  }): number {
    if (!params.isAnomalous) {
      return 0;
    }

    const {
      analyzedSamples,
      minSamples,
      outliers,
      tailRegression,
      ewma,
      config,
    } = params;

    let outlierStrength = 0;
    if (outliers.length > 0) {
      const hasDualMethod = outliers.some(
        (o) => o.detectionMethods.length >= 2
      );
      const maxModZ = Math.max(...outliers.map((o) => o.modifiedZScore));
      const zBonus = Math.min(
        12,
        (Math.max(0, maxModZ - config.modifiedZScoreThreshold) /
          config.modifiedZScoreThreshold) *
          6 +
          6
      );
      const recurrenceBonus = Math.min(6, (outliers.length - 1) * 2);
      outlierStrength =
        45 + (hasDualMethod ? 15 : 0) + zBonus + recurrenceBonus;
    }

    let tailStrength = 0;
    if (tailRegression.p95Regressed || tailRegression.p99Regressed) {
      const bothRegressed =
        tailRegression.p95Regressed && tailRegression.p99Regressed;
      const maxRatioDelta = Math.max(
        tailRegression.p95Regressed ? tailRegression.p95Ratio - 1 : 0,
        tailRegression.p99Regressed ? tailRegression.p99Ratio - 1 : 0
      );
      tailStrength =
        (bothRegressed ? 62 : 52) + Math.min(20, maxRatioDelta * 12);
    }

    let ewmaStrength = 0;
    if (ewma.sustainedShiftDetected) {
      ewmaStrength =
        52 +
        Math.min(20, (ewma.shiftRatio - 1) * 18) +
        (ewma.trend === 'ACCELERATING' ? 6 : 0);
    }

    const activeSignals = [
      outlierStrength > 0,
      tailStrength > 0,
      ewmaStrength > 0,
    ].filter(Boolean).length;

    const bestSingle = Math.max(outlierStrength, tailStrength, ewmaStrength);
    const corroborationBonus =
      activeSignals >= 3 ? 22 : activeSignals === 2 ? 12 : 0;

    const adequacySpan = Math.max(1, 24 - minSamples);
    const adequacyProgress = Math.max(
      0,
      Math.min(1, (analyzedSamples - minSamples) / adequacySpan)
    );
    const sampleWeight = 0.78 + 0.22 * adequacyProgress;

    const rawScore = (bestSingle + corroborationBonus) * sampleWeight;
    return Math.max(1, Math.min(100, Math.round(rawScore)));
  }

  private static buildSummary(params: {
    status: AnomalyVerdictStatus;
    degradationSeverity: LatencyDegradationSeverity;
    confidenceScore: number;
    outliers: readonly DetectedLatencyOutlier[];
    tailRegression: TailRegressionAnalysis;
    ewma: EwmaSmoothingSummary;
    analyzedSamples: number;
  }): string {
    const {
      status,
      degradationSeverity,
      confidenceScore,
      outliers,
      tailRegression,
      ewma,
      analyzedSamples,
    } = params;

    if (status === 'NORMAL') {
      return `Nominal latency behavior across ${analyzedSamples} samples (EWMA ${ewma.currentEndEwmaMs}ms, baseline p95 ${tailRegression.baseline.p95Ms}ms -> current p95 ${tailRegression.current.p95Ms}ms).`;
    }

    const parts: string[] = [
      `[${degradationSeverity} · ${confidenceScore}% confidence] ${status}:`,
    ];

    if (tailRegression.p95Regressed || tailRegression.p99Regressed) {
      parts.push(
        `tail regression (p95 ${tailRegression.baseline.p95Ms}ms -> ${tailRegression.current.p95Ms}ms [${tailRegression.p95Ratio}x], p99 ${tailRegression.baseline.p99Ms}ms -> ${tailRegression.current.p99Ms}ms [${tailRegression.p99Ratio}x]).`
      );
    }

    if (ewma.sustainedShiftDetected) {
      parts.push(
        `EWMA shifted +${ewma.shiftMs}ms (+${ewma.shiftPercent}%, trend ${ewma.trend}).`
      );
    }

    if (outliers.length > 0) {
      const peakOutlier = outliers.reduce((best, curr) =>
        curr.latencyMs > best.latencyMs ? curr : best
      );
      parts.push(
        `${outliers.length} outlier(s) detected (peak ${peakOutlier.latencyMs}ms, modified Z=${peakOutlier.modifiedZScore}).`
      );
    }

    return parts.join(' ');
  }

  private static buildRecommendedActions(params: {
    status: AnomalyVerdictStatus;
    outliers: readonly DetectedLatencyOutlier[];
    tailRegression: TailRegressionAnalysis;
    ewma: EwmaSmoothingSummary;
  }): string[] {
    const actions: string[] = [];
    const { status, outliers, tailRegression, ewma } = params;

    if (status === 'NORMAL') {
      actions.push(
        'Maintain current polling cadence; no latency outliers or tail regressions detected.'
      );
      return actions;
    }

    if (ewma.sustainedShiftDetected) {
      actions.push(
        'Investigate sustained resource saturation (CPU throttling, DB connection pool queueing, or upstream dependency slowdown).'
      );
    }

    if (tailRegression.p95Regressed || tailRegression.p99Regressed) {
      actions.push(
        'Compare recent deployments, GC pauses, and cache hit ratios against the baseline window to isolate tail latency amplification.'
      );
    }

    if (tailRegression.sloBreached) {
      actions.push(
        'Current window p95 breaches configured SLO latency target; consider triggering circuit breaker or traffic shedding.'
      );
    }

    const dominantPhases = Array.from(
      new Set(
        outliers
          .map((o) => o.dominantPhase)
          .filter((p): p is SocketPhaseName => p !== null)
      )
    );
    if (dominantPhases.length > 0) {
      actions.push(
        `Inspect dominant socket phase(s) during outlier probes: ${dominantPhases.join(', ')}.`
      );
    } else if (outliers.length > 0) {
      actions.push(
        'Correlate transient latency spikes with scheduled cron jobs, cold starts, or network peering jitter.'
      );
    }

    return actions;
  }

  private static buildEmptyReport(
    totalInputSamples: number,
    excludedFailedSamples: number,
    config: ResolvedAnomalyOptions
  ): LatencyAnomalyReport {
    const emptyDistribution = this.computeRobustDistribution(
      [],
      config.iqrMultiplier,
      config.minOutlierDeltaMs
    );
    const emptyEwma = this.computeEwmaSummary([], [], [], false, config);
    const emptyTail = this.computeTailRegression([], [], false, config);

    return {
      status: 'INSUFFICIENT_DATA',
      isAnomalous: false,
      degradationSeverity: 'NONE',
      confidenceScore: 0,
      totalInputSamples,
      excludedFailedSamples,
      analyzedSamples: 0,
      windowStart: null,
      windowEnd: null,
      distribution: emptyDistribution,
      ewma: emptyEwma,
      tailRegression: emptyTail,
      outliers: Object.freeze([]),
      summary:
        'No valid operational latency samples available for anomaly detection.',
      recommendedActions: Object.freeze([
        'Ensure probes are executing and producing operational telemetry samples.',
      ]),
    };
  }

  private static safeRatio(numerator: number, denominator: number): number {
    if (denominator <= 0) {
      return numerator > 0 ? this.round3(numerator) : 1;
    }
    return this.round3(numerator / denominator);
  }

  private static round2(value: number): number {
    return Number(value.toFixed(2));
  }

  private static round3(value: number): number {
    return Number(value.toFixed(3));
  }
}
