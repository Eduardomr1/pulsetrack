import { describe, it, expect } from 'vitest';
import { HealthCheckResult } from '../entities/health-check.entity';
import { Incident } from '../entities/incident.entity';
import { MaintenanceWindow } from '../entities/maintenance-window.entity';
import { HealthStatusVo } from '../value-objects/health-status.vo';
import { LatencyBreakdownVo } from '../value-objects/latency-breakdown.vo';
import {
  CanaryProbeSample,
  CanaryReleaseGateService,
} from './canary-release-gate.service';
import { SloCalculatorService } from './slo-calculator.service';

const BASELINE_START = new Date('2026-12-17T08:00:00.000Z');
const CANDIDATE_START = new Date('2026-12-17T10:00:00.000Z');
const EVAL_TIME = new Date('2026-12-17T10:15:00.000Z');

function makeSamples(
  latenciesMs: readonly number[],
  options: {
    startMs?: number;
    stepMs?: number;
    failedIndices?: readonly number[];
    degradedIndices?: readonly number[];
    prefix?: string;
  } = {}
): CanaryProbeSample[] {
  const startMs = options.startMs ?? BASELINE_START.getTime();
  const stepMs = options.stepMs ?? 30_000;
  const failed = new Set(options.failedIndices ?? []);
  const degraded = new Set(options.degradedIndices ?? []);
  const prefix = options.prefix ?? 'smp';

  return latenciesMs.map((totalMs, idx) => {
    const isFailed = failed.has(idx);
    const isDegraded = !isFailed && degraded.has(idx);
    return {
      sampleId: `${prefix}-${idx}`,
      timestamp: new Date(startMs + idx * stepMs),
      totalMs,
      status: isFailed ? 'DOWN' : isDegraded ? 'DEGRADED' : 'HEALTHY',
      isFailed,
      isDegraded,
      dnsLookupMs: 2,
      tcpConnectMs: 4,
      tlsHandshakeMs: 8,
      ttfbMs: Math.max(0, totalMs - 16),
      contentTransferMs: 2,
    };
  });
}

function makeHealthChecks(
  latenciesMs: readonly number[],
  startDate: Date,
  statusOverrides: Record<number, 'HEALTHY' | 'DEGRADED' | 'DOWN'> = {}
): HealthCheckResult[] {
  return latenciesMs.map((totalMs, idx) => {
    const statusStr = statusOverrides[idx] ?? 'HEALTHY';
    return new HealthCheckResult({
      id: `hc-${startDate.getTime()}-${idx}`,
      endpointId: 'ep-checkout',
      timestamp: new Date(startDate.getTime() + idx * 30_000),
      status: HealthStatusVo.fromString(statusStr),
      statusCode: statusStr === 'DOWN' ? 503 : 200,
      statusText: statusStr === 'DOWN' ? 'Service Unavailable' : 'OK',
      latency: new LatencyBreakdownVo({
        dnsLookupMs: 2,
        tcpConnectMs: 4,
        tlsHandshakeMs: 8,
        ttfbMs: Math.max(0, totalMs - 16),
        contentTransferMs: 2,
        totalMs,
      }),
      failedAssertions: statusStr === 'DOWN' ? ['statusCode'] : [],
    });
  });
}

describe('CanaryReleaseGateService', () => {
  const service = new CanaryReleaseGateService();

  describe('policy validation and input invariants', () => {
    it('rejects invalid quorum, threshold, score, weight, and date parameters', () => {
      const validBase = makeSamples([50, 51, 49, 50, 52]);
      const validCand = makeSamples([50, 50, 51, 49, 50], {
        startMs: CANDIDATE_START.getTime(),
      });

      expect(
        () => new CanaryReleaseGateService({ minBaselineSamples: 0 })
      ).toThrow('minBaselineSamples');
      expect(
        () => new CanaryReleaseGateService({ minCandidateSamples: 1.5 })
      ).toThrow('minCandidateSamples');
      expect(
        () => new CanaryReleaseGateService({ degradedErrorWeight: 1.2 })
      ).toThrow('degradedErrorWeight');
      expect(
        () =>
          new CanaryReleaseGateService({
            maxErrorRateDeltaHold: 0.05,
            maxErrorRateDeltaRollback: 0.02,
          })
      ).toThrow('maxErrorRateDeltaRollback');
      expect(
        () => new CanaryReleaseGateService({ maxAbsoluteErrorRateRollback: 0 })
      ).toThrow('maxAbsoluteErrorRateRollback');
      expect(
        () => new CanaryReleaseGateService({ p95RegressionHoldRatio: 1.0 })
      ).toThrow('p95RegressionHoldRatio');
      expect(
        () =>
          new CanaryReleaseGateService({
            p95RegressionHoldRatio: 1.5,
            p95RegressionRollbackRatio: 1.3,
          })
      ).toThrow('p95RegressionRollbackRatio');
      expect(
        () => new CanaryReleaseGateService({ p99RegressionHoldRatio: 0.9 })
      ).toThrow('p99RegressionHoldRatio');
      expect(
        () =>
          new CanaryReleaseGateService({
            p99RegressionHoldRatio: 1.6,
            p99RegressionRollbackRatio: 1.4,
          })
      ).toThrow('p99RegressionRollbackRatio');
      expect(
        () => new CanaryReleaseGateService({ minLatencyRegressionDeltaMs: -1 })
      ).toThrow('minLatencyRegressionDeltaMs');
      expect(
        () => new CanaryReleaseGateService({ sloTargetP95Ms: 0 })
      ).toThrow('sloTargetP95Ms');
      expect(
        () => new CanaryReleaseGateService({ targetSloPercentage: 100 })
      ).toThrow('targetSloPercentage');
      expect(
        () =>
          new CanaryReleaseGateService({
            minRemainingErrorBudgetHoldPercent: 20,
            minRemainingErrorBudgetRollbackPercent: 30,
          })
      ).toThrow('minRemainingErrorBudgetRollbackPercent');
      expect(
        () =>
          new CanaryReleaseGateService({
            maxBurnRateHold: 4,
            maxBurnRateRollback: 2,
          })
      ).toThrow('maxBurnRateRollback');
      expect(
        () =>
          new CanaryReleaseGateService({
            criticalIncidentVerdict: 'INVALID' as 'AUTO',
          })
      ).toThrow('criticalIncidentVerdict');
      expect(
        () =>
          new CanaryReleaseGateService({
            promoteMinScore: 70,
            rollbackMinScore: 80,
          })
      ).toThrow('rollbackMinScore');
      expect(
        () =>
          new CanaryReleaseGateService({
            weights: {
              errorRate: 0,
              latency: 0,
              errorBudget: 0,
              incidentStability: 0,
            },
          })
      ).toThrow('positive');
      expect(
        () =>
          new CanaryReleaseGateService({
            weights: { errorRate: -0.1 },
          })
      ).toThrow('weights.errorRate');

      expect(() =>
        service.evaluate({
          baselineSamples: validBase,
          candidateSamples: validCand,
          evaluationTime: new Date('invalid-date'),
        })
      ).toThrow('evaluationTime');
    });

    it('sorts out-of-order samples and filters NaN/negative latency records', () => {
      const orderedBase = makeSamples([48, 50, 52, 49, 51, 50]);
      const shuffledBase: CanaryProbeSample[] = [
        orderedBase[4]!,
        orderedBase[1]!,
        orderedBase[5]!,
        orderedBase[0]!,
        orderedBase[3]!,
        orderedBase[2]!,
        {
          timestamp: new Date(BASELINE_START.getTime() + 999_000),
          totalMs: -5,
        },
        {
          timestamp: new Date(BASELINE_START.getTime() + 1_000_000),
          totalMs: Number.NaN,
        },
      ];
      const cand = makeSamples([49, 50, 51, 48, 50], {
        startMs: CANDIDATE_START.getTime(),
      });

      const report = service.evaluate({
        baselineSamples: shuffledBase,
        candidateSamples: cand,
        evaluationTime: EVAL_TIME,
      });

      expect(report.verdict).toBe('PROMOTE');
      expect(report.telemetryQuorum.baselineSamples).toBe(6);
      expect(report.telemetryQuorum.candidateSamples).toBe(5);
    });
  });

  describe('PROMOTE decision paths', () => {
    it('returns PROMOTE with high weighted score when baseline and candidate are healthy and stable', () => {
      const baselineChecks = makeHealthChecks(
        [48, 50, 52, 49, 51, 50, 47, 53],
        BASELINE_START
      );
      const candidateChecks = makeHealthChecks(
        [49, 50, 48, 51, 50, 49],
        CANDIDATE_START
      );

      const resolvedCritical = new Incident({
        id: 'inc-old-resolved',
        endpointId: 'ep-checkout',
        status: 'RESOLVED',
        severity: 'CRITICAL',
        startedAt: new Date('2026-12-17T06:00:00.000Z'),
        resolvedAt: new Date('2026-12-17T06:20:00.000Z'),
        summary: 'Old resolved incident',
        consecutiveFailures: 4,
      });

      const report = service.evaluate({
        endpointId: 'ep-checkout',
        releaseVersion: 'v2.14.0-rc1',
        canaryId: 'canary-01',
        evaluationTime: EVAL_TIME,
        baselineChecks,
        candidateChecks,
        incidents: [resolvedCritical],
        sloReport: SloCalculatorService.calculate({
          totalChecks: 2000,
          healthyChecks: 2000,
          degradedChecks: 0,
          downChecks: 0,
          targetSloPercentage: 99.9,
          windowDays: 30,
          checkIntervalSeconds: 30,
        }),
      });

      expect(report.verdict).toBe('PROMOTE');
      expect(report.canPromote).toBe(true);
      expect(report.shouldRollback).toBe(false);
      expect(report.freezeActive).toBe(false);
      expect(report.weightedScore).toBe(100);
      expect(report.errorRateAnalysis.status).toBe('PASS');
      expect(report.latencyAnalysis.p95Status).toBe('PASS');
      expect(report.latencyAnalysis.p99Status).toBe('PASS');
      expect(report.latencyAnalysis.anomalyReport).not.toBeNull();
      expect(report.incidentFreeze.status).toBe('CLEAR');
      expect(report.errorBudgetGuard.status).toBe('PASS');
      expect(
        report.auditReasons.some((r) => r.code === 'PROMOTION_CRITERIA_MET')
      ).toBe(true);
    });

    it('avoids false latency regression alarms on ultra-fast services below minLatencyRegressionDeltaMs', () => {
      const fastBase = makeSamples([2, 2, 3, 2, 2, 3]);
      const fastCand = makeSamples([4, 5, 4, 5, 4, 5], {
        startMs: CANDIDATE_START.getTime(),
      });

      const report = service.evaluate({
        baselineSamples: fastBase,
        candidateSamples: fastCand,
        evaluationTime: EVAL_TIME,
      });

      expect(report.verdict).toBe('PROMOTE');
      expect(report.latencyAnalysis.p95DeltaMs).toBeLessThan(15);
      expect(report.latencyAnalysis.p95Status).toBe('PASS');
    });
  });

  describe('HOLD decision paths', () => {
    it('returns HOLD on insufficient baseline or candidate telemetry quorum', () => {
      const sparseBase = makeSamples([50, 51, 49]);
      const sparseCand = makeSamples([50, 51], {
        startMs: CANDIDATE_START.getTime(),
      });

      const report = service.evaluate({
        baselineSamples: sparseBase,
        candidateSamples: sparseCand,
        evaluationTime: EVAL_TIME,
      });

      expect(report.verdict).toBe('HOLD');
      expect(report.canPromote).toBe(false);
      expect(report.shouldRollback).toBe(false);
      expect(report.telemetryQuorum.quorumMet).toBe(false);
      expect(report.errorRateAnalysis.status).toBe('INSUFFICIENT_DATA');
      const codes = report.auditReasons.map((r) => r.code);
      expect(codes).toContain('INSUFFICIENT_BASELINE_TELEMETRY');
      expect(codes).toContain('INSUFFICIENT_CANARY_TELEMETRY');
    });

    it('returns HOLD for moderate error-rate delta between hold and rollback thresholds', () => {
      // Baseline: 50 healthy (0% error)
      const base = makeSamples(Array(50).fill(50));
      // Candidate: 49 healthy + 1 down = 2.0% error rate (+2.0pp delta: >= 1pp hold, < 3pp rollback)
      const cand = makeSamples(Array(50).fill(50), {
        startMs: CANDIDATE_START.getTime(),
        failedIndices: [10],
      });

      const report = service.evaluate({
        baselineSamples: base,
        candidateSamples: cand,
        evaluationTime: EVAL_TIME,
      });

      expect(report.verdict).toBe('HOLD');
      expect(report.errorRateAnalysis.candidateErrorRatePercent).toBe(2);
      expect(report.errorRateAnalysis.errorRateDeltaPercent).toBe(2);
      expect(report.errorRateAnalysis.status).toBe('HOLD');
      expect(
        report.auditReasons.some((r) => r.code === 'ERROR_RATE_REGRESSION_HOLD')
      ).toBe(true);
    });

    it('returns HOLD for moderate p95 or p99 tail latency regression and SLO p95 breach', () => {
      const base = makeSamples([50, 51, 49, 50, 52, 48, 50, 51, 49, 50]);
      // Candidate p95 ~ 70ms (ratio ~1.37x: >= 1.25x hold, < 1.6x rollback, delta ~19ms >= 15ms)
      const cand = makeSamples([50, 51, 52, 50, 51, 68, 71], {
        startMs: CANDIDATE_START.getTime(),
      });

      const report = service.evaluate({
        baselineSamples: base,
        candidateSamples: cand,
        evaluationTime: EVAL_TIME,
        policy: {
          sloTargetP95Ms: 65,
        },
      });

      expect(report.verdict).toBe('HOLD');
      expect(report.latencyAnalysis.p95Status).toBe('HOLD');
      expect(report.latencyAnalysis.sloLatencyBreached).toBe(true);
      const codes = report.auditReasons.map((r) => r.code);
      expect(codes).toContain('LATENCY_P95_REGRESSION_HOLD');
      expect(codes).toContain('SLO_LATENCY_TARGET_BREACHED');
    });

    it('freezes promotion with HOLD when a pre-existing CRITICAL incident is open', () => {
      const base = makeSamples([50, 51, 49, 50, 52, 48]);
      const cand = makeSamples([50, 49, 51, 50, 50, 49], {
        startMs: CANDIDATE_START.getTime(),
      });

      const preExistingCritical = new Incident({
        id: 'inc-crit-pre',
        endpointId: 'ep-checkout',
        status: 'INVESTIGATING',
        severity: 'CRITICAL',
        startedAt: new Date('2026-12-17T09:15:00.000Z'),
        summary: 'Upstream payment gateway degraded',
        consecutiveFailures: 5,
      });

      const report = service.evaluate({
        endpointId: 'ep-checkout',
        evaluationTime: EVAL_TIME,
        baselineSamples: base,
        candidateSamples: cand,
        incidents: [preExistingCritical],
      });

      expect(report.verdict).toBe('HOLD');
      expect(report.freezeActive).toBe(true);
      expect(report.incidentFreeze.status).toBe('HOLD');
      expect(report.incidentFreeze.openCriticalIncidentsCount).toBe(1);
      expect(report.incidentFreeze.blockingIncidentIds).toEqual([
        'inc-crit-pre',
      ]);
      expect(
        report.auditReasons.some((r) => r.code === 'ACTIVE_CRITICAL_INCIDENT')
      ).toBe(true);
    });

    it('holds during active maintenance windows and excludes maintenance-covered probes', () => {
      const base = makeSamples([50, 50, 51, 49, 50, 52], {
        startMs: BASELINE_START.getTime(),
      });
      const cand = makeSamples([50, 51, 49, 50, 50, 500], {
        startMs: CANDIDATE_START.getTime(),
        failedIndices: [5],
      });
      // Maintenance window covers the single bad probe at CANDIDATE_START + 5*30s = 10:02:30Z and EVAL_TIME
      const mw = new MaintenanceWindow({
        id: 'mw-deploy-freeze',
        title: 'Database schema migration',
        startTime: new Date('2026-12-17T10:02:15.000Z'),
        endTime: new Date('2026-12-17T10:30:00.000Z'),
        affectedEndpoints: ['ep-checkout'],
      });

      const report = service.evaluate({
        endpointId: 'ep-checkout',
        evaluationTime: EVAL_TIME,
        baselineSamples: base,
        candidateSamples: cand,
        maintenanceWindows: [mw],
      });

      expect(report.verdict).toBe('HOLD');
      expect(report.freezeActive).toBe(true);
      expect(report.maintenanceStatus.inActiveMaintenanceWindow).toBe(true);
      expect(report.maintenanceStatus.excludedMaintenanceSamplesCount).toBe(1);
      expect(report.errorRateAnalysis.candidateFailedSamples).toBe(0);
      expect(
        report.auditReasons.some((r) => r.code === 'ACTIVE_MAINTENANCE_WINDOW')
      ).toBe(true);
    });

    it('holds when SLO error budget remaining is below the hold guard or burn rate is elevated', () => {
      const base = makeSamples([50, 51, 49, 50, 52, 48]);
      const cand = makeSamples([50, 49, 51, 50, 52, 49], {
        startMs: CANDIDATE_START.getTime(),
      });

      const lowBudgetSlo = SloCalculatorService.calculate({
        totalChecks: 86400,
        healthyChecks: 86325,
        degradedChecks: 0,
        downChecks: 75, // 75 * 30s = 37.5 min consumed out of 43.2 min => 13.2% remaining (<25% hold, >5% rollback)
        targetSloPercentage: 99.9,
        windowDays: 30,
        checkIntervalSeconds: 30,
      });

      const report = service.evaluate({
        baselineSamples: base,
        candidateSamples: cand,
        evaluationTime: EVAL_TIME,
        sloReport: lowBudgetSlo,
      });

      expect(report.verdict).toBe('HOLD');
      expect(report.errorBudgetGuard.status).toBe('HOLD');
      expect(report.errorBudgetGuard.remainingBudgetPercentage).toBeLessThan(25);
      expect(
        report.auditReasons.some((r) => r.code === 'ERROR_BUDGET_BURN_ELEVATED')
      ).toBe(true);
    });

    it('holds when composite weighted score falls below custom promoteMinScore without individual hard triggers', () => {
      const base = makeSamples([50, 51, 49, 50, 52, 48, 50, 51, 49, 50]);
      const cand = makeSamples([50, 51, 50, 52, 51, 50, 62, 63], {
        startMs: CANDIDATE_START.getTime(),
      });
      const warnInc = new Incident({
        id: 'inc-warn-soft',
        endpointId: 'ep-checkout',
        status: 'OPEN',
        severity: 'WARNING',
        startedAt: new Date('2026-12-17T09:50:00.000Z'),
        summary: 'Minor queue depth warning',
        consecutiveFailures: 2,
      });

      const report = service.evaluate({
        endpointId: 'ep-checkout',
        baselineSamples: base,
        candidateSamples: cand,
        incidents: [warnInc],
        evaluationTime: EVAL_TIME,
        policy: {
          holdOnOpenWarningIncident: false,
          promoteMinScore: 95,
        },
      });

      expect(report.verdict).toBe('HOLD');
      expect(report.weightedScore).toBeLessThan(95);
      expect(
        report.auditReasons.some(
          (r) => r.code === 'SCORE_BELOW_PROMOTE_THRESHOLD'
        )
      ).toBe(true);
    });
  });

  describe('ROLLBACK decision paths', () => {
    it('triggers ROLLBACK on error-rate delta breach or absolute failure ceiling', () => {
      const base = makeSamples(Array(20).fill(50));
      // 2 failed + 2 degraded (weighted 3.0 / 20 = 15% error rate vs 0% baseline)
      const cand = makeSamples(Array(20).fill(52), {
        startMs: CANDIDATE_START.getTime(),
        failedIndices: [3, 4],
        degradedIndices: [5, 6],
      });

      const report = service.evaluate({
        baselineSamples: base,
        candidateSamples: cand,
        evaluationTime: EVAL_TIME,
      });

      expect(report.verdict).toBe('ROLLBACK');
      expect(report.shouldRollback).toBe(true);
      expect(report.canPromote).toBe(false);
      expect(report.errorRateAnalysis.status).toBe('ROLLBACK');
      expect(report.errorRateAnalysis.candidateErrorRatePercent).toBe(15);
      expect(
        report.auditReasons.some(
          (r) => r.code === 'ERROR_RATE_REGRESSION_ROLLBACK'
        )
      ).toBe(true);
      expect(report.recommendedActions[0]).toContain('Abort canary rollout');
    });

    it('triggers ROLLBACK on severe p95 and p99 tail latency regression', () => {
      const base = makeSamples([48, 50, 52, 49, 51, 50, 49, 50, 51, 48]);
      // Candidate p95 ~ 135ms (~2.6x) and p99 ~ 170ms (~3.3x)
      const cand = makeSamples([55, 60, 62, 65, 95, 130, 175], {
        startMs: CANDIDATE_START.getTime(),
      });

      const report = service.evaluate({
        baselineSamples: base,
        candidateSamples: cand,
        evaluationTime: EVAL_TIME,
      });

      expect(report.verdict).toBe('ROLLBACK');
      expect(report.latencyAnalysis.p95Status).toBe('ROLLBACK');
      expect(report.latencyAnalysis.p99Status).toBe('ROLLBACK');
      const codes = report.auditReasons.map((r) => r.code);
      expect(codes).toContain('LATENCY_P95_REGRESSION_ROLLBACK');
      expect(codes).toContain('LATENCY_P99_REGRESSION_ROLLBACK');
      expect(report.latencyAnalysis.anomalyReport?.isAnomalous).toBe(true);
    });

    it('triggers ROLLBACK when an open CRITICAL incident begins during the canary rollout window', () => {
      const base = makeSamples([50, 49, 51, 50, 52, 48]);
      const cand = makeSamples([52, 51, 50, 49, 53, 50], {
        startMs: CANDIDATE_START.getTime(),
      });

      const canaryCritical = new Incident({
        id: 'inc-crit-canary',
        endpointId: 'ep-checkout',
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: new Date(CANDIDATE_START.getTime() + 60_000),
        summary: 'Panic loop on canary deployment',
        consecutiveFailures: 3,
      });

      const report = service.evaluate({
        endpointId: 'ep-checkout',
        evaluationTime: EVAL_TIME,
        baselineSamples: base,
        candidateSamples: cand,
        incidents: [canaryCritical],
      });

      expect(report.verdict).toBe('ROLLBACK');
      expect(report.freezeActive).toBe(true);
      expect(report.incidentFreeze.status).toBe('ROLLBACK');
      expect(report.incidentFreeze.candidateWindowCriticalIncidentsCount).toBe(
        1
      );
      expect(
        report.auditReasons.some(
          (r) =>
            r.code === 'ACTIVE_CRITICAL_INCIDENT' &&
            r.decisionImpact === 'ROLLBACK'
        )
      ).toBe(true);
    });

    it('triggers ROLLBACK when SLO error budget is exhausted or burn rate exceeds rollback ceiling', () => {
      const base = makeSamples([50, 51, 49, 50, 52, 48]);
      const cand = makeSamples([50, 49, 51, 50, 52, 49], {
        startMs: CANDIDATE_START.getTime(),
      });

      const report = service.evaluate({
        baselineSamples: base,
        candidateSamples: cand,
        evaluationTime: EVAL_TIME,
        sloWindowParams: {
          totalChecks: 86400,
          healthyChecks: 86300,
          degradedChecks: 0,
          downChecks: 100, // 50 min downtime > 43.2 min allowed => 0% budget left
          targetSloPercentage: 99.9,
          windowDays: 30,
          checkIntervalSeconds: 30,
        },
      });

      expect(report.verdict).toBe('ROLLBACK');
      expect(report.errorBudgetGuard.status).toBe('ROLLBACK');
      expect(report.errorBudgetGuard.remainingBudgetPercentage).toBe(0);
      expect(
        report.auditReasons.some((r) => r.code === 'ERROR_BUDGET_EXHAUSTED')
      ).toBe(true);
    });

    it('prioritizes ROLLBACK over HOLD when mixed hold and rollback gates trigger simultaneously', () => {
      // Insufficient baseline (HOLD) + open CRITICAL incident with ROLLBACK policy + 100% failed candidate
      const sparseBase = makeSamples([50, 51]);
      const failingCand = makeSamples([120, 130, 140, 150, 160], {
        startMs: CANDIDATE_START.getTime(),
        failedIndices: [0, 1, 2, 3, 4],
      });

      const report = service.evaluate({
        endpointId: 'ep-checkout',
        baselineSamples: sparseBase,
        candidateSamples: failingCand,
        evaluationTime: EVAL_TIME,
        policy: {
          criticalIncidentVerdict: 'ROLLBACK',
        },
        incidents: [
          {
            id: 'inc-sig',
            endpointId: 'ep-checkout',
            status: 'OPEN',
            severity: 'CRITICAL',
            startedAt: BASELINE_START,
          },
        ],
      });

      expect(report.verdict).toBe('ROLLBACK');
      expect(report.shouldRollback).toBe(true);
      const codes = report.auditReasons.map((r) => r.code);
      expect(codes).toContain('INSUFFICIENT_BASELINE_TELEMETRY');
      expect(codes).toContain('ERROR_RATE_REGRESSION_ROLLBACK');
      expect(codes).toContain('ACTIVE_CRITICAL_INCIDENT');
    });

    it('supports instance defaultPolicy weight overrides and triggers composite score rollback floor', () => {
      const customService = new CanaryReleaseGateService({
        rollbackMinScore: 60,
        promoteMinScore: 85,
        weights: {
          errorRate: 0.4,
          latency: 0.3,
          errorBudget: 0.2,
          incidentStability: 0.1,
        },
      });

      const base = makeSamples([50, 51, 49, 50, 52, 48, 50, 51, 49, 50]);
      // Candidate has 2% error delta (HOLD) + 1.45x p95 latency (HOLD) + warning incident (HOLD)
      const cand = makeSamples(
        [
          52, 54, 55, 58, 60, 62, 65, 68, 70, 72, 74, 76, 78, 80, 82, 84, 86,
          88, 90, 92,
        ],
        {
          startMs: CANDIDATE_START.getTime(),
          degradedIndices: [0], // 0.5 / 20 = 2.5% error rate -> HOLD
        }
      );

      const report = customService.evaluate({
        endpointId: 'ep-checkout',
        baselineSamples: base,
        candidateSamples: cand,
        evaluationTime: EVAL_TIME,
        policy: {
          p95RegressionRollbackRatio: 3.0,
          p99RegressionRollbackRatio: 3.0,
        },
        sloWindowParams: {
          totalChecks: 86400,
          healthyChecks: 86330,
          degradedChecks: 0,
          downChecks: 70, // ~19% budget left -> HOLD
          targetSloPercentage: 99.9,
          windowDays: 30,
          checkIntervalSeconds: 30,
        },
        incidents: [
          new Incident({
            id: 'inc-w1',
            endpointId: 'ep-checkout',
            status: 'OPEN',
            severity: 'WARNING',
            startedAt: BASELINE_START,
            summary: 'Elevated queue',
            consecutiveFailures: 2,
          }),
        ],
      });

      expect(report.scoreBreakdown.weights.errorRate).toBe(0.4);
      expect(report.weightedScore).toBeLessThan(60);
      expect(report.verdict).toBe('ROLLBACK');
      expect(
        report.auditReasons.some((r) => r.code === 'SCORE_BELOW_HOLD_THRESHOLD')
      ).toBe(true);
    });
  });
});
