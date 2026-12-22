import { HealthCheckResult } from '../entities/health-check.entity';

export type TrendDirection = 'improving' | 'stable' | 'degrading';

export type ForecastRiskLevel = 'healthy' | 'watch' | 'warning' | 'critical';

export type ForecastConfidence = 'insufficient' | 'low' | 'medium' | 'high';

export interface CapacityProbeSample {
  readonly timestamp: Date;
  readonly responseTimeMs: number;
  readonly isSuccess?: boolean;
  readonly statusCode?: number | null;
  readonly isDegraded?: boolean;
}

export interface CapacityForecastConfig {
  readonly latencyBudgetMs?: number;
  readonly sloAvailabilityTarget?: number;
  readonly horizonHours?: number;
  readonly bucketMinutes?: number;
  readonly sloWindowHours?: number;
  readonly minBucketsForForecast?: number;
  readonly now?: Date;
}

export interface TelemetryTimeBucket {
  readonly bucketStart: string;
  readonly bucketEnd: string;
  readonly sampleCount: number;
  readonly failedCount: number;
  readonly meanLatencyMs: number;
  readonly p95LatencyMs: number;
  readonly errorRate: number;
}

export interface LinearTrendMetrics {
  readonly slopePerHour: number;
  readonly intercept: number;
  readonly rSquared: number;
  readonly trend: TrendDirection;
}

export interface LatencyCapacityForecast {
  readonly budgetMs: number;
  readonly currentP95Ms: number;
  readonly currentMeanMs: number;
  readonly projectedP95AtHorizonMs: number;
  readonly latencyHeadroomRatio: number;
  readonly hoursToLatencySaturation: number | null;
  readonly isBreached: boolean;
  readonly regression: LinearTrendMetrics;
}

export interface SloBudgetForecast {
  readonly availabilityTarget: number;
  readonly allowedErrorRate: number;
  readonly sloWindowHours: number;
  readonly observedWindowHours: number;
  readonly observedAvailability: number;
  readonly observedErrorRate: number;
  readonly currentBurnRate: number;
  readonly errorBudgetConsumedRatio: number;
  readonly errorBudgetRemainingRatio: number;
  readonly projectedErrorRateAtHorizon: number;
  readonly hoursToBudgetExhaustion: number | null;
  readonly isExhausted: boolean;
  readonly regression: LinearTrendMetrics;
}

export interface CapacityForecastReport {
  readonly evaluatedAt: string;
  readonly horizonHours: number;
  readonly bucketMinutes: number;
  readonly totalInputSamples: number;
  readonly validSamples: number;
  readonly bucketCount: number;
  readonly confidence: ForecastConfidence;
  readonly riskLevel: ForecastRiskLevel;
  readonly latency: LatencyCapacityForecast;
  readonly errorBudget: SloBudgetForecast;
  readonly buckets: readonly TelemetryTimeBucket[];
  readonly recommendations: readonly string[];
  readonly summary: string;
}

interface ResolvedForecastConfig {
  readonly latencyBudgetMs: number;
  readonly sloAvailabilityTarget: number;
  readonly horizonHours: number;
  readonly bucketMinutes: number;
  readonly sloWindowHours: number;
  readonly minBucketsForForecast: number;
  readonly now?: Date;
}

interface NormalizedProbeSample {
  readonly timestampMs: number;
  readonly responseTimeMs: number;
  readonly isSuccess: boolean;
}

interface InternalBucket {
  readonly bucketStartMs: number;
  readonly bucketEndMs: number;
  readonly meanTimestampMs: number;
  readonly sampleCount: number;
  readonly failedCount: number;
  readonly meanLatencyMs: number;
  readonly p95LatencyMs: number;
  readonly errorRate: number;
}

const DEFAULT_LATENCY_BUDGET_MS = 500;
const DEFAULT_SLO_AVAILABILITY_TARGET = 0.999;
const DEFAULT_HORIZON_HOURS = 24;
const DEFAULT_BUCKET_MINUTES = 15;
const DEFAULT_SLO_WINDOW_HOURS = 720; // 30 days
const DEFAULT_MIN_BUCKETS = 3;
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const EPSILON = 1e-12;

/**
 * Pure Domain Service implementing the Capacity Headroom & SLO Exhaustion Forecast Engine:
 * - Aggregates chronological probe telemetry into fixed time buckets (mean, P95, error rate, count)
 * - Runs Ordinary Least Squares (OLS) linear regression over bucket P95 latency and error rates
 * - Projects latency across a configurable forecast horizon and computes time-to-saturation ETA
 * - Computes remaining latency headroom ratio and error-budget exhaustion ETA from burn velocity
 * - Classifies operational risk (`healthy | watch | warning | critical`) with prioritized SRE actions
 *
 * Insufficient-data policy: when fewer than `minBucketsForForecast` (default 3) buckets are available,
 * `confidence` is `"insufficient"` and `riskLevel` defaults to `"watch"` (or `"critical"` if observed
 * samples already breach the latency budget or exhaust the error budget), guaranteeing zero `NaN`/`Infinity`.
 */
export class CapacityForecastService {
  public static fromHealthChecks(
    checks: readonly HealthCheckResult[]
  ): CapacityProbeSample[] {
    return checks.map((check) => ({
      timestamp: check.timestamp,
      responseTimeMs: check.latency.totalMs,
      isSuccess: !check.isFailed(),
      statusCode: check.statusCode,
      isDegraded: check.isDegraded(),
    }));
  }

  public forecast(
    samples: readonly CapacityProbeSample[],
    config: CapacityForecastConfig = {}
  ): CapacityForecastReport {
    return CapacityForecastService.forecast(samples, config);
  }

  public static forecast(
    samples: readonly CapacityProbeSample[],
    config: CapacityForecastConfig = {}
  ): CapacityForecastReport {
    const resolved = this.resolveConfig(config);
    const normalized = this.normalizeSamples(samples);

    const evaluatedAtMs =
      resolved.now !== undefined
        ? resolved.now.getTime()
        : normalized.length > 0
          ? normalized[normalized.length - 1]!.timestampMs
          : Date.now();
    const evaluatedAt = new Date(evaluatedAtMs);

    const allowedErrorRate = 1 - resolved.sloAvailabilityTarget;
    const bucketMs = resolved.bucketMinutes * MS_PER_MINUTE;
    const bucketHours = resolved.bucketMinutes / 60;

    if (normalized.length === 0) {
      return this.buildEmptyReport(
        samples.length,
        evaluatedAt,
        resolved,
        allowedErrorRate
      );
    }

    const internalBuckets = this.aggregateBuckets(normalized, bucketMs);
    const publicBuckets: TelemetryTimeBucket[] = internalBuckets.map((b) => ({
      bucketStart: new Date(b.bucketStartMs).toISOString(),
      bucketEnd: new Date(b.bucketEndMs).toISOString(),
      sampleCount: b.sampleCount,
      failedCount: b.failedCount,
      meanLatencyMs: this.round2(b.meanLatencyMs),
      p95LatencyMs: this.round2(b.p95LatencyMs),
      errorRate: this.round6(b.errorRate),
    }));

    const hasSufficientBuckets =
      internalBuckets.length >= resolved.minBucketsForForecast;

    const originMs = internalBuckets[0]!.meanTimestampMs;
    const lastBucket = internalBuckets[internalBuckets.length - 1]!;
    const lastBucketX = (lastBucket.meanTimestampMs - originMs) / MS_PER_HOUR;
    const rawNowX = (evaluatedAtMs - originMs) / MS_PER_HOUR;
    const anchorX = Math.max(lastBucketX, rawNowX);

    const latencyStabilityThreshold = Math.max(
      0.5,
      resolved.latencyBudgetMs * 0.002
    );
    const errorRateStabilityThreshold = Math.max(
      0.0001,
      allowedErrorRate * 0.05
    );

    const latencyPoints = internalBuckets.map((b) => ({
      x: (b.meanTimestampMs - originMs) / MS_PER_HOUR,
      y: b.p95LatencyMs,
    }));
    const errorRatePoints = internalBuckets.map((b) => ({
      x: (b.meanTimestampMs - originMs) / MS_PER_HOUR,
      y: b.errorRate,
    }));

    const latencyRegression = hasSufficientBuckets
      ? this.computeOlsRegression(latencyPoints, latencyStabilityThreshold, 4)
      : this.buildFlatRegression(lastBucket.p95LatencyMs, 4);

    const errorRateRegression = hasSufficientBuckets
      ? this.computeOlsRegression(
          errorRatePoints,
          errorRateStabilityThreshold,
          6
        )
      : this.buildFlatRegression(lastBucket.errorRate, 6);

    const latencyForecast = this.buildLatencyForecast({
      latestBucket: lastBucket,
      regression: latencyRegression,
      budgetMs: resolved.latencyBudgetMs,
      horizonHours: resolved.horizonHours,
      anchorX,
      hasSufficientBuckets,
    });

    const errorBudgetForecast = this.buildErrorBudgetForecast({
      normalized,
      buckets: internalBuckets,
      bucketHours,
      availabilityTarget: resolved.sloAvailabilityTarget,
      allowedErrorRate,
      sloWindowHours: resolved.sloWindowHours,
      horizonHours: resolved.horizonHours,
      anchorX,
      regression: errorRateRegression,
      hasSufficientBuckets,
    });

    const confidence = this.classifyConfidence({
      bucketCount: internalBuckets.length,
      validSamples: normalized.length,
      minBuckets: resolved.minBucketsForForecast,
      latencyRegression,
      errorRateRegression,
    });

    const riskLevel = this.classifyRiskLevel({
      confidence,
      horizonHours: resolved.horizonHours,
      latency: latencyForecast,
      errorBudget: errorBudgetForecast,
    });

    const recommendations = this.buildRecommendations({
      confidence,
      riskLevel,
      minBuckets: resolved.minBucketsForForecast,
      bucketMinutes: resolved.bucketMinutes,
      horizonHours: resolved.horizonHours,
      latency: latencyForecast,
      errorBudget: errorBudgetForecast,
    });

    const summary = this.buildSummary({
      confidence,
      riskLevel,
      horizonHours: resolved.horizonHours,
      bucketCount: internalBuckets.length,
      latency: latencyForecast,
      errorBudget: errorBudgetForecast,
    });

    return {
      evaluatedAt: evaluatedAt.toISOString(),
      horizonHours: resolved.horizonHours,
      bucketMinutes: resolved.bucketMinutes,
      totalInputSamples: samples.length,
      validSamples: normalized.length,
      bucketCount: internalBuckets.length,
      confidence,
      riskLevel,
      latency: latencyForecast,
      errorBudget: errorBudgetForecast,
      buckets: Object.freeze(publicBuckets),
      recommendations: Object.freeze(recommendations),
      summary,
    };
  }

  private static resolveConfig(
    config: CapacityForecastConfig
  ): ResolvedForecastConfig {
    const latencyBudgetMs =
      config.latencyBudgetMs ?? DEFAULT_LATENCY_BUDGET_MS;
    if (!Number.isFinite(latencyBudgetMs) || latencyBudgetMs <= 0) {
      throw new Error('latencyBudgetMs must be a finite number > 0');
    }

    const sloAvailabilityTarget =
      config.sloAvailabilityTarget ?? DEFAULT_SLO_AVAILABILITY_TARGET;
    if (
      !Number.isFinite(sloAvailabilityTarget) ||
      sloAvailabilityTarget <= 0 ||
      sloAvailabilityTarget >= 1
    ) {
      throw new Error(
        'sloAvailabilityTarget must be a finite ratio strictly in (0, 1)'
      );
    }

    const horizonHours = config.horizonHours ?? DEFAULT_HORIZON_HOURS;
    if (!Number.isFinite(horizonHours) || horizonHours <= 0) {
      throw new Error('horizonHours must be a finite number > 0');
    }

    const bucketMinutes = config.bucketMinutes ?? DEFAULT_BUCKET_MINUTES;
    if (!Number.isFinite(bucketMinutes) || bucketMinutes <= 0) {
      throw new Error('bucketMinutes must be a finite number > 0');
    }

    const sloWindowHours = config.sloWindowHours ?? DEFAULT_SLO_WINDOW_HOURS;
    if (!Number.isFinite(sloWindowHours) || sloWindowHours <= 0) {
      throw new Error('sloWindowHours must be a finite number > 0');
    }

    const minBucketsForForecast =
      config.minBucketsForForecast ?? DEFAULT_MIN_BUCKETS;
    if (
      !Number.isInteger(minBucketsForForecast) ||
      minBucketsForForecast < 2
    ) {
      throw new Error('minBucketsForForecast must be an integer >= 2');
    }

    if (config.now !== undefined && !Number.isFinite(config.now.getTime())) {
      throw new Error('now must be a valid Date');
    }

    return {
      latencyBudgetMs,
      sloAvailabilityTarget,
      horizonHours,
      bucketMinutes,
      sloWindowHours,
      minBucketsForForecast,
      now: config.now,
    };
  }

  private static normalizeSamples(
    samples: readonly CapacityProbeSample[]
  ): NormalizedProbeSample[] {
    const normalized: NormalizedProbeSample[] = [];

    for (const sample of samples) {
      const tsMs =
        sample.timestamp instanceof Date ? sample.timestamp.getTime() : NaN;
      if (
        !Number.isFinite(tsMs) ||
        !Number.isFinite(sample.responseTimeMs) ||
        sample.responseTimeMs < 0
      ) {
        continue;
      }

      let isSuccess: boolean;
      if (sample.isSuccess !== undefined) {
        isSuccess = Boolean(sample.isSuccess);
      } else if (
        sample.statusCode !== undefined &&
        sample.statusCode !== null &&
        Number.isFinite(sample.statusCode)
      ) {
        isSuccess = sample.statusCode >= 200 && sample.statusCode < 400;
      } else {
        isSuccess = true;
      }

      normalized.push({
        timestampMs: tsMs,
        responseTimeMs: sample.responseTimeMs,
        isSuccess,
      });
    }

    normalized.sort((a, b) => a.timestampMs - b.timestampMs);
    return normalized;
  }

  private static aggregateBuckets(
    sortedSamples: readonly NormalizedProbeSample[],
    bucketMs: number
  ): InternalBucket[] {
    const groups = new Map<number, NormalizedProbeSample[]>();

    for (const sample of sortedSamples) {
      const bucketStartMs = Math.floor(sample.timestampMs / bucketMs) * bucketMs;
      const list = groups.get(bucketStartMs);
      if (list) {
        list.push(sample);
      } else {
        groups.set(bucketStartMs, [sample]);
      }
    }

    const bucketStarts = Array.from(groups.keys()).sort((a, b) => a - b);
    const buckets: InternalBucket[] = [];

    for (const bucketStartMs of bucketStarts) {
      const group = groups.get(bucketStartMs)!;
      const sampleCount = group.length;
      let latencySum = 0;
      let tsSum = 0;
      let failedCount = 0;
      const latencies: number[] = [];

      for (const item of group) {
        latencySum += item.responseTimeMs;
        tsSum += item.timestampMs;
        if (!item.isSuccess) {
          failedCount += 1;
        }
        latencies.push(item.responseTimeMs);
      }

      latencies.sort((a, b) => a - b);

      buckets.push({
        bucketStartMs,
        bucketEndMs: bucketStartMs + bucketMs,
        meanTimestampMs: tsSum / sampleCount,
        sampleCount,
        failedCount,
        meanLatencyMs: latencySum / sampleCount,
        p95LatencyMs: this.calculatePercentile(latencies, 95),
        errorRate: failedCount / sampleCount,
      });
    }

    return buckets;
  }

  private static calculatePercentile(
    sortedValues: readonly number[],
    percentile: number
  ): number {
    const n = sortedValues.length;
    if (n === 0) return 0;
    if (n === 1) return sortedValues[0] ?? 0;

    const clamped = Math.max(0, Math.min(100, percentile));
    const rank = (clamped / 100) * (n - 1);
    const lowerIdx = Math.floor(rank);
    const upperIdx = Math.ceil(rank);
    const weight = rank - lowerIdx;
    const lower = sortedValues[lowerIdx] ?? 0;
    const upper = sortedValues[upperIdx] ?? lower;

    return lower + (upper - lower) * weight;
  }

  private static computeOlsRegression(
    points: ReadonlyArray<{ readonly x: number; readonly y: number }>,
    stabilitySlopeThreshold: number,
    precisionDecimals: number
  ): LinearTrendMetrics {
    const n = points.length;
    if (n < 2) {
      return this.buildFlatRegression(points[0]?.y ?? 0, precisionDecimals);
    }

    let sumX = 0;
    let sumY = 0;
    for (const pt of points) {
      sumX += pt.x;
      sumY += pt.y;
    }

    const meanX = sumX / n;
    const meanY = sumY / n;

    let sxx = 0;
    let sxy = 0;
    let syy = 0;

    for (const pt of points) {
      const dx = pt.x - meanX;
      const dy = pt.y - meanY;
      sxx += dx * dx;
      sxy += dx * dy;
      syy += dy * dy;
    }

    if (sxx <= EPSILON) {
      return this.buildFlatRegression(meanY, precisionDecimals);
    }

    const rawSlope = sxy / sxx;
    const rawIntercept = meanY - rawSlope * meanX;

    let rawR2 = 0;
    if (syy > EPSILON) {
      let ssRes = 0;
      for (const pt of points) {
        const predicted = rawIntercept + rawSlope * pt.x;
        const residual = pt.y - predicted;
        ssRes += residual * residual;
      }
      rawR2 = this.clamp(1 - ssRes / syy, 0, 1);
    }

    let trend: TrendDirection = 'stable';
    if (rawSlope >= stabilitySlopeThreshold) {
      trend = 'degrading';
    } else if (rawSlope <= -stabilitySlopeThreshold) {
      trend = 'improving';
    }

    return {
      slopePerHour: this.roundTo(rawSlope, precisionDecimals),
      intercept: this.roundTo(rawIntercept, precisionDecimals),
      rSquared: this.roundTo(rawR2, 4),
      trend,
    };
  }

  private static buildFlatRegression(
    level: number,
    precisionDecimals: number
  ): LinearTrendMetrics {
    return {
      slopePerHour: 0,
      intercept: this.roundTo(level, precisionDecimals),
      rSquared: 0,
      trend: 'stable',
    };
  }

  private static buildLatencyForecast(params: {
    latestBucket: InternalBucket;
    regression: LinearTrendMetrics;
    budgetMs: number;
    horizonHours: number;
    anchorX: number;
    hasSufficientBuckets: boolean;
  }): LatencyCapacityForecast {
    const {
      latestBucket,
      regression,
      budgetMs,
      horizonHours,
      anchorX,
      hasSufficientBuckets,
    } = params;

    const currentP95Ms = this.round2(latestBucket.p95LatencyMs);
    const currentMeanMs = this.round2(latestBucket.meanLatencyMs);
    const isBreached = currentP95Ms >= budgetMs;

    const latencyHeadroomRatio = this.round4(
      this.clamp((budgetMs - currentP95Ms) / budgetMs, 0, 1)
    );

    if (!hasSufficientBuckets) {
      return {
        budgetMs: this.round2(budgetMs),
        currentP95Ms,
        currentMeanMs,
        projectedP95AtHorizonMs: currentP95Ms,
        latencyHeadroomRatio,
        hoursToLatencySaturation: isBreached ? 0 : null,
        isBreached,
        regression,
      };
    }

    const fittedAtAnchor = Math.max(
      0,
      regression.intercept + regression.slopePerHour * anchorX
    );
    const projectedP95AtHorizonMs = this.round2(
      Math.max(
        0,
        regression.intercept +
          regression.slopePerHour * (anchorX + horizonHours)
      )
    );

    let hoursToLatencySaturation: number | null;
    if (isBreached) {
      hoursToLatencySaturation = 0;
    } else if (
      regression.trend === 'degrading' &&
      regression.slopePerHour > 0
    ) {
      const remainingBudgetMs = budgetMs - fittedAtAnchor;
      if (remainingBudgetMs <= 0) {
        hoursToLatencySaturation = 0;
      } else {
        hoursToLatencySaturation = this.round2(
          remainingBudgetMs / regression.slopePerHour
        );
      }
    } else {
      hoursToLatencySaturation = null;
    }

    return {
      budgetMs: this.round2(budgetMs),
      currentP95Ms,
      currentMeanMs,
      projectedP95AtHorizonMs,
      latencyHeadroomRatio,
      hoursToLatencySaturation,
      isBreached,
      regression,
    };
  }

  private static buildErrorBudgetForecast(params: {
    normalized: readonly NormalizedProbeSample[];
    buckets: readonly InternalBucket[];
    bucketHours: number;
    availabilityTarget: number;
    allowedErrorRate: number;
    sloWindowHours: number;
    horizonHours: number;
    anchorX: number;
    regression: LinearTrendMetrics;
    hasSufficientBuckets: boolean;
  }): SloBudgetForecast {
    const {
      normalized,
      buckets,
      bucketHours,
      availabilityTarget,
      allowedErrorRate,
      sloWindowHours,
      horizonHours,
      anchorX,
      regression,
      hasSufficientBuckets,
    } = params;

    const totalSamples = normalized.length;
    const totalFailed = normalized.reduce(
      (acc, sample) => acc + (sample.isSuccess ? 0 : 1),
      0
    );

    const observedErrorRate = totalSamples > 0 ? totalFailed / totalSamples : 0;
    const observedAvailability = this.clamp(1 - observedErrorRate, 0, 1);

    const observedWindowHours = buckets.length * bucketHours;
    const totalBudgetErrorHours = allowedErrorRate * sloWindowHours;
    const consumedErrorHours = buckets.reduce(
      (acc, b) => acc + b.errorRate * bucketHours,
      0
    );

    const rawConsumedRatio =
      totalBudgetErrorHours > EPSILON
        ? consumedErrorHours / totalBudgetErrorHours
        : 1;
    const errorBudgetConsumedRatio = this.round4(
      this.clamp(rawConsumedRatio, 0, 1)
    );
    const errorBudgetRemainingRatio = this.round4(
      this.clamp(1 - rawConsumedRatio, 0, 1)
    );
    const isExhausted = rawConsumedRatio >= 1;

    const currentBurnRate =
      allowedErrorRate > EPSILON
        ? this.round2(observedErrorRate / allowedErrorRate)
        : 0;

    const latestBucket = buckets[buckets.length - 1]!;
    const projectedErrorRateAtHorizon = hasSufficientBuckets
      ? this.round6(
          this.clamp(
            regression.intercept +
              regression.slopePerHour * (anchorX + horizonHours),
            0,
            1
          )
        )
      : this.round6(observedErrorRate);

    const remainingBudgetErrorHours = Math.max(
      0,
      totalBudgetErrorHours - consumedErrorHours
    );

    let hoursToBudgetExhaustion: number | null;
    if (isExhausted) {
      hoursToBudgetExhaustion = 0;
    } else if (
      hasSufficientBuckets &&
      regression.trend === 'degrading' &&
      regression.slopePerHour > 0
    ) {
      // Integrate linearly accelerating error rate r(t) = min(1, r0 + m * t) until remaining budget is exhausted
      const r0 = this.clamp(
        Math.max(observedErrorRate, latestBucket.errorRate),
        0,
        1
      );
      const m = regression.slopePerHour;
      const tCap = (1 - r0) / m;
      const areaBeforeCap = r0 * tCap + 0.5 * m * tCap * tCap;

      if (remainingBudgetErrorHours <= areaBeforeCap) {
        const discriminant = r0 * r0 + 2 * m * remainingBudgetErrorHours;
        const tExhaust = (-r0 + Math.sqrt(Math.max(0, discriminant))) / m;
        hoursToBudgetExhaustion = this.round2(Math.max(0, tExhaust));
      } else {
        const tAfterCap = remainingBudgetErrorHours - areaBeforeCap;
        hoursToBudgetExhaustion = this.round2(Math.max(0, tCap + tAfterCap));
      }
    } else if (observedErrorRate > EPSILON) {
      hoursToBudgetExhaustion = this.round2(
        remainingBudgetErrorHours / observedErrorRate
      );
    } else {
      hoursToBudgetExhaustion = null;
    }

    return {
      availabilityTarget: this.round6(availabilityTarget),
      allowedErrorRate: this.round6(allowedErrorRate),
      sloWindowHours: this.round2(sloWindowHours),
      observedWindowHours: this.round2(observedWindowHours),
      observedAvailability: this.round6(observedAvailability),
      observedErrorRate: this.round6(observedErrorRate),
      currentBurnRate,
      errorBudgetConsumedRatio,
      errorBudgetRemainingRatio,
      projectedErrorRateAtHorizon,
      hoursToBudgetExhaustion,
      isExhausted,
      regression,
    };
  }

  private static classifyConfidence(params: {
    bucketCount: number;
    validSamples: number;
    minBuckets: number;
    latencyRegression: LinearTrendMetrics;
    errorRateRegression: LinearTrendMetrics;
  }): ForecastConfidence {
    const {
      bucketCount,
      validSamples,
      minBuckets,
      latencyRegression,
      errorRateRegression,
    } = params;

    if (bucketCount < minBuckets) {
      return 'insufficient';
    }

    const degradingFits: number[] = [];
    if (latencyRegression.trend === 'degrading') {
      degradingFits.push(latencyRegression.rSquared);
    }
    if (errorRateRegression.trend === 'degrading') {
      degradingFits.push(errorRateRegression.rSquared);
    }
    const minDegradingR2 =
      degradingFits.length > 0 ? Math.min(...degradingFits) : null;

    if (bucketCount >= 6 && validSamples >= 18) {
      if (minDegradingR2 !== null) {
        if (minDegradingR2 >= 0.7) return 'high';
        if (minDegradingR2 >= 0.35) return 'medium';
        return 'low';
      }
      return 'high';
    }

    if (bucketCount >= 4 && validSamples >= 8) {
      if (minDegradingR2 !== null && minDegradingR2 < 0.35) {
        return 'low';
      }
      return 'medium';
    }

    return 'low';
  }

  private static classifyRiskLevel(params: {
    confidence: ForecastConfidence;
    horizonHours: number;
    latency: LatencyCapacityForecast;
    errorBudget: SloBudgetForecast;
  }): ForecastRiskLevel {
    const { confidence, horizonHours, latency, errorBudget } = params;

    const criticalLatencyEtaThreshold = Math.min(horizonHours * 0.25, 6);
    const criticalBudgetEtaThreshold = Math.min(horizonHours, 12);

    const isCritical =
      latency.isBreached ||
      latency.latencyHeadroomRatio < 0.1 ||
      (latency.hoursToLatencySaturation !== null &&
        latency.hoursToLatencySaturation <= criticalLatencyEtaThreshold) ||
      errorBudget.isExhausted ||
      errorBudget.errorBudgetRemainingRatio < 0.1 ||
      errorBudget.currentBurnRate >= 14.4 ||
      (errorBudget.hoursToBudgetExhaustion !== null &&
        errorBudget.hoursToBudgetExhaustion <= criticalBudgetEtaThreshold);

    if (isCritical) {
      return 'critical';
    }

    const isWarning =
      latency.latencyHeadroomRatio < 0.25 ||
      (latency.hoursToLatencySaturation !== null &&
        latency.hoursToLatencySaturation <= horizonHours) ||
      errorBudget.errorBudgetRemainingRatio < 0.25 ||
      errorBudget.currentBurnRate >= 6 ||
      (errorBudget.hoursToBudgetExhaustion !== null &&
        errorBudget.hoursToBudgetExhaustion <= Math.max(horizonHours * 2, 48)) ||
      (errorBudget.regression.trend === 'degrading' &&
        errorBudget.projectedErrorRateAtHorizon >=
          errorBudget.allowedErrorRate * 2);

    if (isWarning) {
      return 'warning';
    }

    if (confidence === 'insufficient') {
      return 'watch';
    }

    const isWatch =
      latency.regression.trend === 'degrading' ||
      latency.latencyHeadroomRatio < 0.45 ||
      errorBudget.currentBurnRate > 1 ||
      errorBudget.errorBudgetRemainingRatio < 0.5 ||
      errorBudget.regression.trend === 'degrading';

    if (isWatch) {
      return 'watch';
    }

    return 'healthy';
  }

  private static buildRecommendations(params: {
    confidence: ForecastConfidence;
    riskLevel: ForecastRiskLevel;
    minBuckets: number;
    bucketMinutes: number;
    horizonHours: number;
    latency: LatencyCapacityForecast;
    errorBudget: SloBudgetForecast;
  }): string[] {
    const {
      confidence,
      riskLevel,
      minBuckets,
      bucketMinutes,
      horizonHours,
      latency,
      errorBudget,
    } = params;

    const actions: string[] = [];

    if (confidence === 'insufficient') {
      actions.push(
        `Insufficient telemetry for trend projection: collect at least ${minBuckets} time buckets (${bucketMinutes}m each) before relying on saturation ETAs.`
      );
    }

    if (latency.isBreached) {
      actions.push(
        `Latency budget (${latency.budgetMs}ms) is already breached (current P95: ${latency.currentP95Ms}ms); scale horizontal capacity, shed non-critical traffic, or adjust upstream timeouts immediately.`
      );
    } else if (
      latency.hoursToLatencySaturation !== null &&
      latency.hoursToLatencySaturation <= horizonHours
    ) {
      actions.push(
        `Projected P95 latency (${latency.projectedP95AtHorizonMs}ms) will breach the ${latency.budgetMs}ms budget in ~${latency.hoursToLatencySaturation}h (+${latency.regression.slopePerHour}ms/h); scale compute capacity proactively.`
      );
    } else if (latency.regression.trend === 'degrading') {
      actions.push(
        `Upward P95 latency drift detected (+${latency.regression.slopePerHour}ms/h, R²=${latency.regression.rSquared}); investigate downstream bottlenecks, DB saturation, and connection pool contention.`
      );
    } else if (latency.latencyHeadroomRatio < 0.25) {
      const headroomPct = this.round2(latency.latencyHeadroomRatio * 100);
      actions.push(
        `Latency headroom is narrow (${headroomPct}% below ${latency.budgetMs}ms budget); tune timeout budgets and reserve burst autoscaling capacity.`
      );
    }

    if (errorBudget.isExhausted) {
      const sloPct = this.round2(errorBudget.availabilityTarget * 100);
      actions.push(
        `SLO error budget (${sloPct}%) is exhausted; freeze non-essential releases and prioritize reliability remediation.`
      );
    } else if (
      errorBudget.hoursToBudgetExhaustion !== null &&
      (errorBudget.hoursToBudgetExhaustion <= Math.max(horizonHours * 2, 48) ||
        errorBudget.currentBurnRate >= 6)
    ) {
      const remPct = this.round2(errorBudget.errorBudgetRemainingRatio * 100);
      actions.push(
        `Error budget (${remPct}% remaining) is burning at ${errorBudget.currentBurnRate}x and projected to exhaust in ~${errorBudget.hoursToBudgetExhaustion}h; engage rollback/circuit-breaker guardrails and triage failing probes.`
      );
    } else if (
      errorBudget.currentBurnRate > 1 ||
      errorBudget.regression.trend === 'degrading'
    ) {
      actions.push(
        `Elevated error-budget consumption (${errorBudget.currentBurnRate}x burn rate); inspect upstream HTTP 5xx and timeout failures before depletion accelerates.`
      );
    }

    if (actions.length === 0 && riskLevel === 'healthy') {
      const headroomPct = this.round2(latency.latencyHeadroomRatio * 100);
      const remPct = this.round2(errorBudget.errorBudgetRemainingRatio * 100);
      actions.push(
        `Capacity headroom (${headroomPct}%) and SLO error budget (${remPct}% remaining) are healthy across the ${horizonHours}h horizon; maintain current autoscaling policy.`
      );
    }

    return actions;
  }

  private static buildSummary(params: {
    confidence: ForecastConfidence;
    riskLevel: ForecastRiskLevel;
    horizonHours: number;
    bucketCount: number;
    latency: LatencyCapacityForecast;
    errorBudget: SloBudgetForecast;
  }): string {
    const {
      confidence,
      riskLevel,
      horizonHours,
      bucketCount,
      latency,
      errorBudget,
    } = params;

    if (confidence === 'insufficient') {
      return `Insufficient telemetry (${bucketCount} bucket${bucketCount === 1 ? '' : 's'}) for full OLS capacity projection; current risk classified as ${riskLevel} with P95 ${latency.currentP95Ms}ms/${latency.budgetMs}ms and ${this.round2(errorBudget.errorBudgetRemainingRatio * 100)}% error budget remaining.`;
    }

    const latEtaText =
      latency.hoursToLatencySaturation === null
        ? 'no saturation projected'
        : latency.hoursToLatencySaturation === 0
          ? 'budget already breached'
          : `saturation ETA ${latency.hoursToLatencySaturation}h`;

    const budgetEtaText =
      errorBudget.hoursToBudgetExhaustion === null
        ? 'no exhaustion projected'
        : errorBudget.hoursToBudgetExhaustion === 0
          ? 'budget exhausted'
          : `exhaustion ETA ${errorBudget.hoursToBudgetExhaustion}h`;

    return `Capacity forecast (${riskLevel}, ${confidence} confidence, ${horizonHours}h horizon): P95 ${latency.currentP95Ms}ms -> ${latency.projectedP95AtHorizonMs}ms (${latency.regression.trend}, ${latEtaText}); SLO budget ${this.round2(errorBudget.errorBudgetRemainingRatio * 100)}% remaining (${errorBudget.currentBurnRate}x burn, ${budgetEtaText}).`;
  }

  private static buildEmptyReport(
    totalInputSamples: number,
    evaluatedAt: Date,
    config: ResolvedForecastConfig,
    allowedErrorRate: number
  ): CapacityForecastReport {
    const flatLatencyRegression = this.buildFlatRegression(0, 4);
    const flatErrorRegression = this.buildFlatRegression(0, 6);

    const latency: LatencyCapacityForecast = {
      budgetMs: this.round2(config.latencyBudgetMs),
      currentP95Ms: 0,
      currentMeanMs: 0,
      projectedP95AtHorizonMs: 0,
      latencyHeadroomRatio: 1,
      hoursToLatencySaturation: null,
      isBreached: false,
      regression: flatLatencyRegression,
    };

    const errorBudget: SloBudgetForecast = {
      availabilityTarget: this.round6(config.sloAvailabilityTarget),
      allowedErrorRate: this.round6(allowedErrorRate),
      sloWindowHours: this.round2(config.sloWindowHours),
      observedWindowHours: 0,
      observedAvailability: 1,
      observedErrorRate: 0,
      currentBurnRate: 0,
      errorBudgetConsumedRatio: 0,
      errorBudgetRemainingRatio: 1,
      projectedErrorRateAtHorizon: 0,
      hoursToBudgetExhaustion: null,
      isExhausted: false,
      regression: flatErrorRegression,
    };

    const recommendations = [
      `Insufficient telemetry for trend projection: collect at least ${config.minBucketsForForecast} time buckets (${config.bucketMinutes}m each) before relying on saturation ETAs.`,
    ];

    return {
      evaluatedAt: evaluatedAt.toISOString(),
      horizonHours: config.horizonHours,
      bucketMinutes: config.bucketMinutes,
      totalInputSamples,
      validSamples: 0,
      bucketCount: 0,
      confidence: 'insufficient',
      riskLevel: 'watch',
      latency,
      errorBudget,
      buckets: Object.freeze([]),
      recommendations: Object.freeze(recommendations),
      summary: `Insufficient telemetry (0 buckets) for full OLS capacity projection; current risk classified as watch with P95 0ms/${latency.budgetMs}ms and 100% error budget remaining.`,
    };
  }

  private static clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    return Math.max(min, Math.min(max, value));
  }

  private static round2(value: number): number {
    return this.roundTo(value, 2);
  }

  private static round4(value: number): number {
    return this.roundTo(value, 4);
  }

  private static round6(value: number): number {
    return this.roundTo(value, 6);
  }

  private static roundTo(value: number, decimals: number): number {
    if (!Number.isFinite(value)) return 0;
    const factor = 10 ** decimals;
    const rounded = Math.round(value * factor) / factor;
    return Object.is(rounded, -0) ? 0 : rounded;
  }
}
