import { describe, it, expect } from 'vitest';
import { HealthCheckResult } from '../entities/health-check.entity';
import { HealthStatusVo } from '../value-objects/health-status.vo';
import { LatencyBreakdownVo } from '../value-objects/latency-breakdown.vo';
import {
  LatencyAnomalySample,
  LatencyAnomalyService,
} from './latency-anomaly.service';

const BASE_TIME = new Date('2026-12-11T09:00:00.000Z');

function makeSeries(
  latenciesMs: readonly number[],
  options: {
    startMs?: number;
    stepMs?: number;
    failedIndices?: readonly number[];
  } = {}
): LatencyAnomalySample[] {
  const startMs = options.startMs ?? BASE_TIME.getTime();
  const stepMs = options.stepMs ?? 30_000;
  const failedSet = new Set(options.failedIndices ?? []);

  return latenciesMs.map((totalMs, idx) => ({
    sampleId: `smp-${idx}`,
    timestamp: new Date(startMs + idx * stepMs),
    totalMs,
    isFailed: failedSet.has(idx),
  }));
}

describe('LatencyAnomalyService', () => {
  const service = new LatencyAnomalyService();

  describe('option validation', () => {
    it('rejects out-of-range EWMA, baseline ratio, threshold, and sample options', () => {
      const valid = makeSeries([50, 51, 49, 50, 52, 48]);

      expect(() => service.detect(valid, { ewmaAlpha: 0 })).toThrow('ewmaAlpha');
      expect(() => service.detect(valid, { ewmaAlpha: 1.5 })).toThrow('ewmaAlpha');
      expect(() => service.detect(valid, { baselineRatio: 0.1 })).toThrow(
        'baselineRatio'
      );
      expect(() => service.detect(valid, { baselineRatio: 0.95 })).toThrow(
        'baselineRatio'
      );
      expect(() =>
        service.detect(valid, { modifiedZScoreThreshold: 0 })
      ).toThrow('modifiedZScoreThreshold');
      expect(() => service.detect(valid, { iqrMultiplier: -1 })).toThrow(
        'iqrMultiplier'
      );
      expect(() => service.detect(valid, { minOutlierDeltaMs: -5 })).toThrow(
        'minOutlierDeltaMs'
      );
      expect(() =>
        service.detect(valid, { p95RegressionRatioThreshold: 1 })
      ).toThrow('p95RegressionRatioThreshold');
      expect(() =>
        service.detect(valid, { p99RegressionRatioThreshold: 0.9 })
      ).toThrow('p99RegressionRatioThreshold');
      expect(() =>
        service.detect(valid, { ewmaShiftRatioThreshold: 1 })
      ).toThrow('ewmaShiftRatioThreshold');
      expect(() =>
        service.detect(valid, { minSamplesForDetection: 3 })
      ).toThrow('minSamplesForDetection');
      expect(() => service.detect(valid, { sloTargetP95Ms: 0 })).toThrow(
        'sloTargetP95Ms'
      );
      expect(() =>
        service.detect(valid, {
          baselineSplitTimestamp: new Date('invalid-date'),
        })
      ).toThrow('baselineSplitTimestamp');
    });
  });

  describe('empty, sparse, and failed telemetry handling', () => {
    it('returns safe INSUFFICIENT_DATA report when no telemetry samples exist', () => {
      const report = service.detect([]);

      expect(report.status).toBe('INSUFFICIENT_DATA');
      expect(report.isAnomalous).toBe(false);
      expect(report.degradationSeverity).toBe('NONE');
      expect(report.confidenceScore).toBe(0);
      expect(report.totalInputSamples).toBe(0);
      expect(report.analyzedSamples).toBe(0);
      expect(report.outliers).toHaveLength(0);
      expect(report.ewma.series).toHaveLength(0);
      expect(report.tailRegression.hasBaselineComparison).toBe(false);
    });

    it('excludes DOWN failed probes by default and honors excludeFailedSamples=false', () => {
      const samples = makeSeries([4, 2, 5, 3, 1, 2, 5000], {
        failedIndices: [0, 1, 2, 3, 4, 5, 6],
      });

      const excludedReport = service.detect(samples);
      expect(excludedReport.status).toBe('INSUFFICIENT_DATA');
      expect(excludedReport.totalInputSamples).toBe(7);
      expect(excludedReport.excludedFailedSamples).toBe(7);
      expect(excludedReport.analyzedSamples).toBe(0);
      expect(excludedReport.isAnomalous).toBe(false);

      const includedReport = service.detect(samples, {
        excludeFailedSamples: false,
      });
      expect(includedReport.excludedFailedSamples).toBe(0);
      expect(includedReport.analyzedSamples).toBe(7);
      expect(includedReport.isAnomalous).toBe(true);
      expect(includedReport.outliers).toHaveLength(1);
      expect(includedReport.outliers[0]?.latencyMs).toBe(5000);
    });

    it('avoids false alarms on sparse telemetry below minSamplesForDetection', () => {
      const sparse = makeSeries([45, 50, 48, 320]);
      const report = service.detect(sparse);

      expect(report.status).toBe('INSUFFICIENT_DATA');
      expect(report.isAnomalous).toBe(false);
      expect(report.degradationSeverity).toBe('NONE');
      expect(report.confidenceScore).toBe(0);
      expect(report.analyzedSamples).toBe(4);
      expect(report.outliers).toHaveLength(0);
      expect(report.ewma.series).toHaveLength(4);
    });

    it('filters invalid NaN or negative totalMs samples cleanly', () => {
      const mixed: LatencyAnomalySample[] = [
        ...makeSeries([50, 51, 49, 50, 52, 48, 50, 51]),
        { timestamp: new Date(BASE_TIME.getTime() + 999_000), totalMs: -10 },
        { timestamp: new Date(BASE_TIME.getTime() + 1_000_000), totalMs: Number.NaN },
      ];

      const report = service.detect(mixed);
      expect(report.totalInputSamples).toBe(10);
      expect(report.analyzedSamples).toBe(8);
      expect(report.status).toBe('NORMAL');
    });
  });

  describe('clean steady baselines & invariance', () => {
    it('classifies steady jitter within baseline as NORMAL with zero confidence penalty', () => {
      const steady = makeSeries([
        48, 50, 52, 49, 51, 50, 47, 53, 50, 49, 51, 52, 48, 50, 51, 49, 50, 52,
      ]);

      const report = service.detect(steady);

      expect(report.status).toBe('NORMAL');
      expect(report.isAnomalous).toBe(false);
      expect(report.degradationSeverity).toBe('NONE');
      expect(report.confidenceScore).toBe(0);
      expect(report.outliers).toHaveLength(0);
      expect(report.tailRegression.hasBaselineComparison).toBe(true);
      expect(report.tailRegression.p95Regressed).toBe(false);
      expect(report.tailRegression.p99Regressed).toBe(false);
      expect(report.ewma.sustainedShiftDetected).toBe(false);
      expect(report.ewma.trend).toBe('STABLE');
    });

    it('handles zero-variance constant latency series without division-by-zero or NaN', () => {
      const constant = makeSeries(Array(12).fill(50));
      const report = service.detect(constant);

      expect(report.status).toBe('NORMAL');
      expect(report.isAnomalous).toBe(false);
      expect(report.distribution.madMs).toBe(0);
      expect(report.distribution.iqrMs).toBe(0);
      expect(report.distribution.effectiveScaleMs).toBeGreaterThan(0);
      expect(report.outliers).toHaveLength(0);
      expect(Number.isFinite(report.ewma.shiftPercent)).toBe(true);
    });

    it('sorts out-of-order samples chronologically before EWMA and baseline splitting', () => {
      const ordered = makeSeries([50, 51, 49, 50, 52, 48, 50, 180, 190, 200]);
      const shuffled = [
        ordered[9]!,
        ordered[2]!,
        ordered[7]!,
        ordered[0]!,
        ordered[5]!,
        ordered[8]!,
        ordered[1]!,
        ordered[4]!,
        ordered[6]!,
        ordered[3]!,
      ];

      const orderedReport = service.detect(ordered);
      const shuffledReport = service.detect(shuffled);

      expect(shuffledReport.status).toBe(orderedReport.status);
      expect(shuffledReport.degradationSeverity).toBe(
        orderedReport.degradationSeverity
      );
      expect(shuffledReport.ewma.currentEndEwmaMs).toBe(
        orderedReport.ewma.currentEndEwmaMs
      );
      expect(shuffledReport.tailRegression.p95Ratio).toBe(
        orderedReport.tailRegression.p95Ratio
      );
    });
  });

  describe('spike outlier detection (MAD / Modified Z-Score & IQR)', () => {
    it('detects an isolated extreme spike with both MAD and IQR and identifies dominant socket phase', () => {
      const baseline = makeSeries([
        48, 50, 49, 51, 50, 52, 49, 50, 48, 51, 50, 49, 51, 50,
      ]);
      const spikeSample: LatencyAnomalySample = {
        sampleId: 'chk-tls-spike',
        timestamp: new Date(BASE_TIME.getTime() + 4 * 30_000 + 5_000),
        totalMs: 495,
        dnsLookupMs: 4,
        tcpConnectMs: 11,
        tlsHandshakeMs: 410,
        ttfbMs: 65,
        contentTransferMs: 5,
      };
      const samples = [...baseline, spikeSample];

      const report = service.detect(samples);

      expect(report.isAnomalous).toBe(true);
      expect(report.outliers).toHaveLength(1);
      const outlier = report.outliers[0]!;
      expect(outlier.sampleId).toBe('chk-tls-spike');
      expect(outlier.latencyMs).toBe(495);
      expect(outlier.severity).toBe('SEVERE');
      expect(outlier.dominantPhase).toBe('TLS_HANDSHAKE');
      expect(outlier.detectionMethods).toContain('MODIFIED_Z_SCORE');
      expect(outlier.detectionMethods).toContain('IQR');
      expect(outlier.modifiedZScore).toBeGreaterThan(20);
      expect(outlier.iqrScore).toBeGreaterThan(10);
      expect(report.confidenceScore).toBeGreaterThanOrEqual(60);
    });

    it('prevents zero-MAD self-masking when >50% of baseline probes have identical latency', () => {
      const samples = makeSeries([
        50, 50, 50, 50, 50, 50, 50, 50, 420, 50, 50, 50,
      ]);

      const report = service.detect(samples);

      expect(report.distribution.madMs).toBe(0);
      expect(report.isAnomalous).toBe(true);
      expect(report.outliers).toHaveLength(1);
      expect(report.outliers[0]?.latencyMs).toBe(420);
      expect(report.outliers[0]?.detectionMethods).toContain('MODIFIED_Z_SCORE');
    });

    it('suppresses false positives on ultra-fast services using minOutlierDeltaMs', () => {
      const fastService = makeSeries([2, 2, 2, 2, 2, 2, 2, 2, 2, 9]);
      const report = service.detect(fastService);

      expect(report.status).toBe('NORMAL');
      expect(report.isAnomalous).toBe(false);
      expect(report.outliers).toHaveLength(0);
    });

    it('does not classify a single terminal spike as a sustained EWMA shift', () => {
      const samples = makeSeries([
        50, 51, 49, 50, 52, 48, 50, 51, 49, 50, 50, 51, 49, 52, 480,
      ]);

      const report = service.detect(samples);

      expect(report.ewma.sustainedShiftDetected).toBe(false);
      expect(report.outliers).toHaveLength(1);
      expect(report.outliers[0]?.latencyMs).toBe(480);
    });
  });

  describe('p95/p99 tail regression & sustained EWMA shifts', () => {
    it('detects sustained p95/p99 tail regression against the historical baseline window', () => {
      const baselineLatencies = [
        48, 50, 52, 49, 51, 50, 49, 53, 47, 50, 51, 49, 52, 50, 48, 51,
      ];
      // Median (p50) stays near ~50ms while tail (p95/p99) degrades severely
      const currentLatencies = [49, 50, 51, 50, 52, 245, 310];
      const samples = makeSeries([...baselineLatencies, ...currentLatencies]);

      const report = service.detect(samples);

      expect(report.isAnomalous).toBe(true);
      expect(report.tailRegression.hasBaselineComparison).toBe(true);
      expect(report.tailRegression.p50DeltaMs).toBeLessThan(5);
      expect(report.tailRegression.p95Regressed).toBe(true);
      expect(report.tailRegression.p99Regressed).toBe(true);
      expect(report.tailRegression.p95Ratio).toBeGreaterThan(4);
      expect(report.tailRegression.p99Ratio).toBeGreaterThan(4);
      expect(report.tailRegression.tailAmplificationShift).toBeGreaterThan(3);
      expect(['HIGH', 'CRITICAL']).toContain(report.degradationSeverity);
      expect(report.confidenceScore).toBeGreaterThanOrEqual(80);
    });

    it('detects sustained upward EWMA level shift and accelerating trend', () => {
      const baseline = [50, 49, 51, 50, 52, 48, 50, 51, 49, 50];
      const rampShift = [110, 145, 185, 230, 285];
      const samples = makeSeries([...baseline, ...rampShift]);

      const report = service.detect(samples);

      expect(report.status).toBe('SUSTAINED_DEGRADATION');
      expect(report.isAnomalous).toBe(true);
      expect(report.ewma.sustainedShiftDetected).toBe(true);
      expect(report.ewma.trend).toBe('ACCELERATING');
      expect(report.ewma.shiftMs).toBeGreaterThan(100);
      expect(report.ewma.shiftRatio).toBeGreaterThan(2);
      expect(report.degradationSeverity).toBe('CRITICAL');
      expect(report.recommendedActions.length).toBeGreaterThan(0);
    });

    it('supports explicit baseline window comparison and SLO p95 breach escalation', () => {
      const baseline = makeSeries([45, 48, 50, 47, 49, 51, 46, 50], {
        startMs: BASE_TIME.getTime(),
      });
      const current = makeSeries([115, 128, 135, 142, 150, 158], {
        startMs: BASE_TIME.getTime() + 3_600_000,
      });

      const report = LatencyAnomalyService.detectAgainstBaseline(
        baseline,
        current,
        { sloTargetP95Ms: 120 }
      );

      expect(report.tailRegression.hasBaselineComparison).toBe(true);
      expect(report.tailRegression.sloBreached).toBe(true);
      expect(report.tailRegression.p95Regressed).toBe(true);
      expect(report.ewma.sustainedShiftDetected).toBe(true);
      expect(report.status).toBe('SUSTAINED_DEGRADATION');
      expect(['HIGH', 'CRITICAL']).toContain(report.degradationSeverity);
      expect(report.confidenceScore).toBeGreaterThanOrEqual(80);
    });

    it('splits windows via baselineSplitTimestamp and reports IMPROVING trend on recovery', () => {
      const splitAt = new Date(BASE_TIME.getTime() + 10 * 60_000);
      const elevatedPast = makeSeries(
        [210, 220, 205, 215, 225, 200, 210, 215],
        { startMs: BASE_TIME.getTime(), stepMs: 60_000 }
      );
      const recoveredPresent = makeSeries([52, 50, 48, 49, 51, 50], {
        startMs: splitAt.getTime(),
        stepMs: 60_000,
      });

      const report = service.detect([...elevatedPast, ...recoveredPresent], {
        baselineSplitTimestamp: splitAt,
      });

      expect(report.status).toBe('NORMAL');
      expect(report.isAnomalous).toBe(false);
      expect(report.ewma.trend).toBe('IMPROVING');
      expect(report.ewma.shiftMs).toBeLessThan(0);
      expect(report.tailRegression.p95Regressed).toBe(false);
      expect(report.tailRegression.p99Regressed).toBe(false);
    });
  });

  describe('HealthCheckResult domain entity integration', () => {
    it('converts HealthCheckResult entities via fromHealthChecks and excludes DOWN checks', () => {
      const checks: HealthCheckResult[] = [];
      for (let i = 0; i < 12; i += 1) {
        checks.push(
          new HealthCheckResult({
            id: `chk-${i}`,
            endpointId: 'ep-1',
            timestamp: new Date(BASE_TIME.getTime() + i * 30_000),
            status: HealthStatusVo.HEALTHY,
            statusCode: 200,
            statusText: 'OK',
            latency: new LatencyBreakdownVo({
              dnsLookupMs: 3,
              tcpConnectMs: 6,
              tlsHandshakeMs: 9,
              ttfbMs: 32,
              contentTransferMs: 2,
              totalMs: 52 + (i % 3),
            }),
            failedAssertions: [],
          })
        );
      }

      // Add a DOWN connection-refused check (0ms) that must be excluded
      checks.push(
        new HealthCheckResult({
          id: 'chk-down',
          endpointId: 'ep-1',
          timestamp: new Date(BASE_TIME.getTime() + 12 * 30_000),
          status: HealthStatusVo.DOWN,
          statusCode: null,
          statusText: 'ECONNREFUSED',
          latency: LatencyBreakdownVo.zero(),
          failedAssertions: [],
        })
      );

      // Add a DEGRADED slow TTFB check that should be flagged as an outlier
      checks.push(
        new HealthCheckResult({
          id: 'chk-slow',
          endpointId: 'ep-1',
          timestamp: new Date(BASE_TIME.getTime() + 13 * 30_000),
          status: HealthStatusVo.DEGRADED,
          statusCode: 200,
          statusText: 'OK',
          latency: new LatencyBreakdownVo({
            dnsLookupMs: 3,
            tcpConnectMs: 6,
            tlsHandshakeMs: 9,
            ttfbMs: 420,
            contentTransferMs: 2,
            totalMs: 440,
          }),
          failedAssertions: [],
        })
      );

      const samples = LatencyAnomalyService.fromHealthChecks(checks);
      const report = service.analyze(samples);

      expect(report.totalInputSamples).toBe(14);
      expect(report.excludedFailedSamples).toBe(1);
      expect(report.analyzedSamples).toBe(13);
      expect(report.isAnomalous).toBe(true);
      expect(report.outliers).toHaveLength(1);
      expect(report.outliers[0]?.sampleId).toBe('chk-slow');
      expect(report.outliers[0]?.dominantPhase).toBe('TTFB');
    });
  });
});
