import { describe, expect, it } from 'vitest';
import { HealthCheckResult } from '../entities/health-check.entity';
import { HealthStatusVo } from '../value-objects/health-status.vo';
import { LatencyBreakdownVo } from '../value-objects/latency-breakdown.vo';
import {
  CapacityForecastReport,
  CapacityForecastService,
  CapacityProbeSample,
} from './capacity-forecast.service';

const BASE_EPOCH_MS = new Date('2026-12-22T00:00:00.000Z').getTime();
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

function buildHourlyBucketSamples(
  buckets: ReadonlyArray<{
    hourOffset: number;
    latenciesMs: readonly number[];
    failedCount?: number;
  }>
): CapacityProbeSample[] {
  const samples: CapacityProbeSample[] = [];
  for (const bucket of buckets) {
    const startMs = BASE_EPOCH_MS + bucket.hourOffset * HOUR_MS;
    const failedCount = bucket.failedCount ?? 0;
    const count = bucket.latenciesMs.length;
    const stepMs = Math.floor((50 * MINUTE_MS) / Math.max(1, count));

    bucket.latenciesMs.forEach((ms, idx) => {
      const isFailed = idx < failedCount;
      samples.push({
        timestamp: new Date(startMs + 5 * MINUTE_MS + idx * stepMs),
        responseTimeMs: ms,
        isSuccess: !isFailed,
        statusCode: isFailed ? 503 : 200,
      });
    });
  }
  return samples;
}

function assertZeroNonFiniteNumbers(value: unknown, path = 'root'): void {
  if (typeof value === 'number') {
    expect(Number.isFinite(value), `${path} must be finite, got ${value}`).toBe(
      true
    );
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) =>
      assertZeroNonFiniteNumbers(item, `${path}[${idx}]`)
    );
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, val] of Object.entries(value)) {
      assertZeroNonFiniteNumbers(val, `${path}.${key}`);
    }
  }
}

describe('CapacityForecastService', () => {
  const service = new CapacityForecastService();

  it('computes exact OLS regression, projected P95, headroom ratio, and saturation ETA for degrading latency', () => {
    // 6 hourly buckets with P95 rising linearly: 100, 120, 140, 160, 180, 200 (+20 ms/h)
    const samples = buildHourlyBucketSamples([
      { hourOffset: 0, latenciesMs: [100, 100, 100, 100] },
      { hourOffset: 1, latenciesMs: [120, 120, 120, 120] },
      { hourOffset: 2, latenciesMs: [140, 140, 140, 140] },
      { hourOffset: 3, latenciesMs: [160, 160, 160, 160] },
      { hourOffset: 4, latenciesMs: [180, 180, 180, 180] },
      { hourOffset: 5, latenciesMs: [200, 200, 200, 200] },
    ]);

    // Mean timestamp of bucket 5: 05:05, 05:17, 05:29, 05:41 -> 05:23:00Z
    const lastBucketMeanMs =
      samples
        .slice(-4)
        .reduce((acc, s) => acc + s.timestamp.getTime(), 0) / 4;

    const report = service.forecast(samples, {
      latencyBudgetMs: 500,
      sloAvailabilityTarget: 0.999,
      horizonHours: 24,
      bucketMinutes: 60,
      now: new Date(lastBucketMeanMs),
    });

    expect(report.bucketCount).toBe(6);
    expect(report.validSamples).toBe(24);
    expect(report.confidence).toBe('high');

    // OLS exact fit: y = 100 + 20 * x, R^2 = 1.0
    expect(report.latency.regression.slopePerHour).toBeCloseTo(20, 2);
    expect(report.latency.regression.intercept).toBeCloseTo(100, 2);
    expect(report.latency.regression.rSquared).toBeCloseTo(1, 4);
    expect(report.latency.regression.trend).toBe('degrading');

    // Current P95 = 200ms, budget = 500ms -> headroom = 300/500 = 0.6
    expect(report.latency.currentP95Ms).toBe(200);
    expect(report.latency.latencyHeadroomRatio).toBeCloseTo(0.6, 4);
    expect(report.latency.isBreached).toBe(false);

    // At now + 24h: 200 + 20 * 24 = 680ms
    expect(report.latency.projectedP95AtHorizonMs).toBeCloseTo(680, 1);

    // Remaining 300ms / 20ms/h = 15.0 hours (within 24h horizon -> warning)
    expect(report.latency.hoursToLatencySaturation).toBeCloseTo(15, 2);
    expect(report.riskLevel).toBe('warning');
    expect(report.recommendations.some((r) => /scale compute capacity/i.test(r))).toBe(
      true
    );
    assertZeroNonFiniteNumbers(report);
  });

  it('classifies stable latency and zero errors as healthy with null saturation and exhaustion ETAs', () => {
    const samples = buildHourlyBucketSamples(
      Array.from({ length: 6 }, (_, hourOffset) => ({
        hourOffset,
        latenciesMs: [78, 80, 81, 82],
      }))
    );

    const report = service.forecast(samples, {
      latencyBudgetMs: 500,
      sloAvailabilityTarget: 0.999,
      horizonHours: 24,
      bucketMinutes: 60,
    });

    expect(report.confidence).toBe('high');
    expect(report.riskLevel).toBe('healthy');
    expect(report.latency.regression.trend).toBe('stable');
    expect(report.latency.hoursToLatencySaturation).toBeNull();
    expect(report.latency.latencyHeadroomRatio).toBeGreaterThan(0.8);
    expect(report.latency.regression.rSquared).toBeGreaterThanOrEqual(0);
    expect(report.latency.regression.rSquared).toBeLessThanOrEqual(1);

    expect(report.errorBudget.observedErrorRate).toBe(0);
    expect(report.errorBudget.errorBudgetRemainingRatio).toBe(1);
    expect(report.errorBudget.hoursToBudgetExhaustion).toBeNull();
    expect(report.recommendations.some((r) => /healthy/i.test(r))).toBe(true);
    assertZeroNonFiniteNumbers(report);
  });

  it('detects improving latency trend with negative slope, null saturation ETA, and non-negative projection floor', () => {
    // Latency dropping sharply: 300 -> 240 -> 180 -> 120 -> 60 (-60 ms/h)
    const samples = buildHourlyBucketSamples([
      { hourOffset: 0, latenciesMs: [300, 300, 300, 300] },
      { hourOffset: 1, latenciesMs: [240, 240, 240, 240] },
      { hourOffset: 2, latenciesMs: [180, 180, 180, 180] },
      { hourOffset: 3, latenciesMs: [120, 120, 120, 120] },
      { hourOffset: 4, latenciesMs: [60, 60, 60, 60] },
    ]);

    const report = service.forecast(samples, {
      latencyBudgetMs: 500,
      horizonHours: 24,
      bucketMinutes: 60,
    });

    expect(report.latency.regression.trend).toBe('improving');
    expect(report.latency.regression.slopePerHour).toBeCloseTo(-60, 2);
    expect(report.latency.regression.rSquared).toBeCloseTo(1, 4);
    expect(report.latency.hoursToLatencySaturation).toBeNull();
    // Projection must clamp cleanly at 0ms rather than going negative
    expect(report.latency.projectedP95AtHorizonMs).toBe(0);
    expect(report.riskLevel).toBe('healthy');
    assertZeroNonFiniteNumbers(report);
  });

  it('reports hoursToLatencySaturation = 0, headroom = 0, and critical risk when latency budget is already breached', () => {
    const samples = buildHourlyBucketSamples([
      { hourOffset: 0, latenciesMs: [480, 510, 520, 530] },
      { hourOffset: 1, latenciesMs: [540, 560, 580, 600] },
      { hourOffset: 2, latenciesMs: [610, 620, 640, 660] },
      { hourOffset: 3, latenciesMs: [650, 670, 690, 710] },
    ]);

    const report = service.forecast(samples, {
      latencyBudgetMs: 500,
      horizonHours: 12,
      bucketMinutes: 60,
    });

    expect(report.latency.isBreached).toBe(true);
    expect(report.latency.hoursToLatencySaturation).toBe(0);
    expect(report.latency.latencyHeadroomRatio).toBe(0);
    expect(report.riskLevel).toBe('critical');
    expect(
      report.recommendations.some((r) => /already breached/i.test(r))
    ).toBe(true);
    assertZeroNonFiniteNumbers(report);
  });

  it('computes accurate error-budget remaining ratio and exhaustion ETA under steady elevated burn rate', () => {
    // 6 hourly buckets, each with 50 probes and 1 failure -> 2% constant error rate
    // SLO = 0.999 -> allowedErrorRate = 0.001, sloWindowHours = 720 -> total budget = 0.72 error-hours
    // Consumed in 6h = 6 * 0.02 = 0.12 error-hours -> remaining = 0.60 error-hours (83.33%)
    // Burn rate = 0.02 / 0.001 = 20x -> ETA = 0.60 / 0.02 = 30.0h
    const samples = buildHourlyBucketSamples(
      Array.from({ length: 6 }, (_, hourOffset) => ({
        hourOffset,
        latenciesMs: Array.from({ length: 50 }, () => 95),
        failedCount: 1,
      }))
    );

    const report = service.forecast(samples, {
      latencyBudgetMs: 500,
      sloAvailabilityTarget: 0.999,
      sloWindowHours: 720,
      horizonHours: 24,
      bucketMinutes: 60,
    });

    expect(report.errorBudget.observedErrorRate).toBeCloseTo(0.02, 4);
    expect(report.errorBudget.currentBurnRate).toBeCloseTo(20, 1);
    expect(report.errorBudget.errorBudgetRemainingRatio).toBeCloseTo(
      0.6 / 0.72,
      3
    );
    expect(report.errorBudget.hoursToBudgetExhaustion).toBeCloseTo(30, 1);
    expect(report.errorBudget.isExhausted).toBe(false);
    // Burn rate >= 14.4 triggers Google SRE critical threshold
    expect(report.riskLevel).toBe('critical');
    assertZeroNonFiniteNumbers(report);
  });

  it('accelerates error-budget exhaustion ETA when error rate trend is degrading and detects exhausted budget', () => {
    // Accelerating error rate across 6 hourly buckets: 0%, 1%, 2%, 3%, 4%, 5%
    const acceleratingSamples = buildHourlyBucketSamples([
      { hourOffset: 0, latenciesMs: Array(100).fill(90), failedCount: 0 },
      { hourOffset: 1, latenciesMs: Array(100).fill(90), failedCount: 1 },
      { hourOffset: 2, latenciesMs: Array(100).fill(90), failedCount: 2 },
      { hourOffset: 3, latenciesMs: Array(100).fill(90), failedCount: 3 },
      { hourOffset: 4, latenciesMs: Array(100).fill(90), failedCount: 4 },
      { hourOffset: 5, latenciesMs: Array(100).fill(90), failedCount: 5 },
    ]);

    const accelReport = service.forecast(acceleratingSamples, {
      latencyBudgetMs: 500,
      sloAvailabilityTarget: 0.995, // allowedErrorRate = 0.005, 720h budget = 3.6 error-hours
      sloWindowHours: 720,
      horizonHours: 24,
      bucketMinutes: 60,
    });

    expect(accelReport.errorBudget.regression.trend).toBe('degrading');
    expect(accelReport.errorBudget.regression.slopePerHour).toBeCloseTo(0.01, 4);
    expect(accelReport.errorBudget.regression.rSquared).toBeCloseTo(1, 4);
    expect(accelReport.errorBudget.hoursToBudgetExhaustion).not.toBeNull();
    // Quadratic integral with r0=0.05, m=0.01, remaining=3.45 -> ~21.7h (far faster than linear average 138h)
    expect(accelReport.errorBudget.hoursToBudgetExhaustion!).toBeLessThan(25);
    expect(accelReport.errorBudget.hoursToBudgetExhaustion!).toBeGreaterThan(15);

    // Completely exhausted budget: 25% error rate over 6h -> 1.5 error-hours > 0.72 budget
    const exhaustedSamples = buildHourlyBucketSamples(
      Array.from({ length: 6 }, (_, hourOffset) => ({
        hourOffset,
        latenciesMs: Array(20).fill(80),
        failedCount: 5,
      }))
    );

    const exhaustedReport = service.forecast(exhaustedSamples, {
      latencyBudgetMs: 500,
      sloAvailabilityTarget: 0.999,
      sloWindowHours: 720,
      horizonHours: 24,
      bucketMinutes: 60,
    });

    expect(exhaustedReport.errorBudget.isExhausted).toBe(true);
    expect(exhaustedReport.errorBudget.errorBudgetRemainingRatio).toBe(0);
    expect(exhaustedReport.errorBudget.errorBudgetConsumedRatio).toBe(1);
    expect(exhaustedReport.errorBudget.hoursToBudgetExhaustion).toBe(0);
    expect(exhaustedReport.riskLevel).toBe('critical');
    expect(
      exhaustedReport.recommendations.some((r) => /exhausted/i.test(r))
    ).toBe(true);
    assertZeroNonFiniteNumbers(accelReport);
    assertZeroNonFiniteNumbers(exhaustedReport);
  });

  it('keeps R-squared strictly within [0, 1] for constant, noisy, and non-monotonic telemetry', () => {
    const constantSamples = buildHourlyBucketSamples(
      Array.from({ length: 5 }, (_, hourOffset) => ({
        hourOffset,
        latenciesMs: [120, 120, 120],
      }))
    );
    const noisySamples = buildHourlyBucketSamples([
      { hourOffset: 0, latenciesMs: [90, 110, 130] },
      { hourOffset: 1, latenciesMs: [210, 240, 260] },
      { hourOffset: 2, latenciesMs: [80, 95, 105] },
      { hourOffset: 3, latenciesMs: [250, 270, 290] },
      { hourOffset: 4, latenciesMs: [100, 115, 125] },
      { hourOffset: 5, latenciesMs: [260, 280, 310] },
    ]);

    const constantReport = service.forecast(constantSamples, {
      bucketMinutes: 60,
    });
    const noisyReport = service.forecast(noisySamples, {
      bucketMinutes: 60,
    });

    for (const report of [constantReport, noisyReport]) {
      expect(report.latency.regression.rSquared).toBeGreaterThanOrEqual(0);
      expect(report.latency.regression.rSquared).toBeLessThanOrEqual(1);
      expect(report.errorBudget.regression.rSquared).toBeGreaterThanOrEqual(0);
      expect(report.errorBudget.regression.rSquared).toBeLessThanOrEqual(1);
      assertZeroNonFiniteNumbers(report);
    }

    // Perfectly flat series should have R^2 = 0 (zero variance) without NaN
    expect(constantReport.latency.regression.rSquared).toBe(0);
    expect(noisyReport.latency.regression.rSquared).toBeLessThan(0.35);
    expect(noisyReport.confidence).toBe('low');
  });

  it('handles empty samples, single bucket, and fewer than 3 buckets gracefully with confidence = insufficient', () => {
    const emptyReport: CapacityForecastReport = service.forecast([], {
      latencyBudgetMs: 500,
      horizonHours: 24,
      bucketMinutes: 15,
      now: new Date('2026-12-22T12:00:00.000Z'),
    });

    expect(emptyReport.validSamples).toBe(0);
    expect(emptyReport.bucketCount).toBe(0);
    expect(emptyReport.confidence).toBe('insufficient');
    expect(emptyReport.riskLevel).toBe('watch');
    expect(emptyReport.latency.hoursToLatencySaturation).toBeNull();
    expect(emptyReport.errorBudget.hoursToBudgetExhaustion).toBeNull();
    expect(emptyReport.buckets).toHaveLength(0);
    expect(
      emptyReport.recommendations.some((r) => /insufficient telemetry/i.test(r))
    ).toBe(true);
    assertZeroNonFiniteNumbers(emptyReport);

    // Single healthy bucket
    const singleBucket = buildHourlyBucketSamples([
      { hourOffset: 0, latenciesMs: [95, 100, 105] },
    ]);
    const singleReport = service.forecast(singleBucket, {
      latencyBudgetMs: 500,
      bucketMinutes: 60,
    });
    expect(singleReport.bucketCount).toBe(1);
    expect(singleReport.confidence).toBe('insufficient');
    expect(singleReport.riskLevel).toBe('watch');
    expect(singleReport.latency.hoursToLatencySaturation).toBeNull();
    assertZeroNonFiniteNumbers(singleReport);

    // Two buckets (< default minBucketsForForecast = 3), second bucket already breaches latency budget
    const twoBucketsBreached = buildHourlyBucketSamples([
      { hourOffset: 0, latenciesMs: [350, 380, 400] },
      { hourOffset: 1, latenciesMs: [520, 550, 590] },
    ]);
    const breachedSmallReport = service.forecast(twoBucketsBreached, {
      latencyBudgetMs: 500,
      bucketMinutes: 60,
    });
    expect(breachedSmallReport.bucketCount).toBe(2);
    expect(breachedSmallReport.confidence).toBe('insufficient');
    expect(breachedSmallReport.latency.isBreached).toBe(true);
    expect(breachedSmallReport.latency.hoursToLatencySaturation).toBe(0);
    expect(breachedSmallReport.riskLevel).toBe('critical');
    assertZeroNonFiniteNumbers(breachedSmallReport);
  });

  it('sanitizes malformed samples, handles unsorted timestamps and statusCode fallback, and validates config invariants', () => {
    const unsortedAndMalformed: CapacityProbeSample[] = [
      {
        timestamp: new Date(BASE_EPOCH_MS + 2 * HOUR_MS + 10 * MINUTE_MS),
        responseTimeMs: 160,
        statusCode: 200,
      },
      {
        timestamp: new Date('invalid-date'),
        responseTimeMs: 9999,
        statusCode: 500,
      },
      {
        timestamp: new Date(BASE_EPOCH_MS + 1 * HOUR_MS + 10 * MINUTE_MS),
        responseTimeMs: Number.NaN,
        statusCode: 200,
      },
      {
        timestamp: new Date(BASE_EPOCH_MS + 1 * HOUR_MS + 15 * MINUTE_MS),
        responseTimeMs: -50,
        statusCode: 200,
      },
      {
        timestamp: new Date(BASE_EPOCH_MS + 0 * HOUR_MS + 10 * MINUTE_MS),
        responseTimeMs: 100,
        statusCode: 200,
      },
      {
        timestamp: new Date(BASE_EPOCH_MS + 1 * HOUR_MS + 10 * MINUTE_MS),
        responseTimeMs: 130,
        statusCode: 502, // inferred failure via HTTP status code >= 400
      },
      {
        timestamp: new Date(BASE_EPOCH_MS + 3 * HOUR_MS + 10 * MINUTE_MS),
        responseTimeMs: 190,
        statusCode: 204, // inferred success via HTTP 2xx
      },
    ];

    const report = service.forecast(unsortedAndMalformed, {
      latencyBudgetMs: 500,
      bucketMinutes: 60,
    });

    expect(report.totalInputSamples).toBe(7);
    expect(report.validSamples).toBe(4);
    expect(report.bucketCount).toBe(4);
    expect(report.buckets[1]!.failedCount).toBe(1);
    expect(report.buckets[1]!.errorRate).toBe(1);
    expect(report.buckets[3]!.failedCount).toBe(0);
    expect(report.latency.regression.slopePerHour).toBeCloseTo(30, 1);
    assertZeroNonFiniteNumbers(report);

    // Config validation errors
    expect(() =>
      service.forecast([], { latencyBudgetMs: 0 })
    ).toThrow(/latencyBudgetMs/i);
    expect(() =>
      service.forecast([], { sloAvailabilityTarget: 1 })
    ).toThrow(/sloAvailabilityTarget/i);
    expect(() =>
      service.forecast([], { sloAvailabilityTarget: 0 })
    ).toThrow(/sloAvailabilityTarget/i);
    expect(() =>
      service.forecast([], { horizonHours: -2 })
    ).toThrow(/horizonHours/i);
    expect(() =>
      service.forecast([], { bucketMinutes: 0 })
    ).toThrow(/bucketMinutes/i);
    expect(() =>
      service.forecast([], { minBucketsForForecast: 1 })
    ).toThrow(/minBucketsForForecast/i);
    expect(() =>
      service.forecast([], { now: new Date('not-a-date') })
    ).toThrow(/now/i);
  });

  it('converts HealthCheckResult domain entities cleanly via fromHealthChecks()', () => {
    const makeCheck = (
      id: string,
      offsetMin: number,
      totalMs: number,
      status: 'HEALTHY' | 'DEGRADED' | 'DOWN'
    ) =>
      new HealthCheckResult({
        id,
        endpointId: 'ep-1',
        timestamp: new Date(BASE_EPOCH_MS + offsetMin * MINUTE_MS),
        status: HealthStatusVo.fromString(status),
        statusCode: status === 'DOWN' ? 503 : 200,
        statusText: status === 'DOWN' ? 'Service Unavailable' : 'OK',
        latency: new LatencyBreakdownVo({
          dnsLookupMs: 2,
          tcpConnectMs: 3,
          tlsHandshakeMs: 5,
          ttfbMs: Math.max(0, totalMs - 10),
          contentTransferMs: 0,
          totalMs,
        }),
        failedAssertions: [],
      });

    const checks = [
      makeCheck('c1', 0, 80, 'HEALTHY'),
      makeCheck('c2', 15, 220, 'DEGRADED'),
      makeCheck('c3', 30, 410, 'DOWN'),
    ];

    const samples = CapacityForecastService.fromHealthChecks(checks);
    expect(samples).toHaveLength(3);
    expect(samples[0]).toMatchObject({
      responseTimeMs: 80,
      isSuccess: true,
      isDegraded: false,
      statusCode: 200,
    });
    expect(samples[1]).toMatchObject({
      responseTimeMs: 220,
      isSuccess: true,
      isDegraded: true,
      statusCode: 200,
    });
    expect(samples[2]).toMatchObject({
      responseTimeMs: 410,
      isSuccess: false,
      isDegraded: false,
      statusCode: 503,
    });
  });
});
