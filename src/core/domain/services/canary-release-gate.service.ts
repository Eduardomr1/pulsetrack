import { HealthCheckResult } from '../entities/health-check.entity';
import {
  Incident,
  IncidentSeverity,
  IncidentStatus,
} from '../entities/incident.entity';
import { MaintenanceWindow } from '../entities/maintenance-window.entity';
import { HealthStatusVo } from '../value-objects/health-status.vo';
import { IncidentReliabilityService, EndpointReliabilityReport } from './incident-reliability.service';
import { LatencyAnalyticsService } from './latency-analytics.service';
import {
  LatencyAnomalyReport,
  LatencyAnomalySample,
  LatencyAnomalyService,
} from './latency-anomaly.service';
import {
  BurnStatus,
  SloCalculationParams,
  SloCalculatorService,
  SloReport,
} from './slo-calculator.service';

export type CanaryVerdict = 'PROMOTE' | 'HOLD' | 'ROLLBACK';

export type CanaryCriticalIncidentAction = 'AUTO' | 'HOLD' | 'ROLLBACK';

export type CanaryReasonSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

export type CanaryAuditDimension =
  | 'QUORUM'
  | 'INCIDENT_FREEZE'
  | 'MAINTENANCE'
  | 'ERROR_RATE'
  | 'LATENCY_TAIL'
  | 'ERROR_BUDGET'
  | 'COMPOSITE_SCORE';

export type CanaryGateReasonCode =
  | 'PROMOTION_CRITERIA_MET'
  | 'INSUFFICIENT_BASELINE_TELEMETRY'
  | 'INSUFFICIENT_CANARY_TELEMETRY'
  | 'ACTIVE_CRITICAL_INCIDENT'
  | 'ACTIVE_WARNING_INCIDENT'
  | 'ACTIVE_MAINTENANCE_WINDOW'
  | 'ERROR_RATE_REGRESSION_HOLD'
  | 'ERROR_RATE_REGRESSION_ROLLBACK'
  | 'LATENCY_P95_REGRESSION_HOLD'
  | 'LATENCY_P95_REGRESSION_ROLLBACK'
  | 'LATENCY_P99_REGRESSION_HOLD'
  | 'LATENCY_P99_REGRESSION_ROLLBACK'
  | 'SLO_LATENCY_TARGET_BREACHED'
  | 'ERROR_BUDGET_BURN_ELEVATED'
  | 'ERROR_BUDGET_EXHAUSTED'
  | 'COALESCED_RELIABILITY_DEGRADATION'
  | 'SCORE_BELOW_PROMOTE_THRESHOLD'
  | 'SCORE_BELOW_HOLD_THRESHOLD';

export interface CanaryProbeSample extends LatencyAnomalySample {
  readonly status?: string;
  readonly isDegraded?: boolean;
}

export interface CanaryIncidentSignal {
  readonly id: string;
  readonly endpointId: string;
  readonly status: IncidentStatus;
  readonly severity: IncidentSeverity;
  readonly startedAt: Date;
  readonly resolvedAt?: Date | null;
  readonly summary?: string;
}

export interface CanaryScoreWeights {
  readonly errorRate?: number;
  readonly latency?: number;
  readonly errorBudget?: number;
  readonly incidentStability?: number;
}

export interface CanaryGatePolicyOptions {
  readonly minBaselineSamples?: number;
  readonly minCandidateSamples?: number;
  readonly degradedErrorWeight?: number;
  readonly maxErrorRateDeltaHold?: number;
  readonly maxErrorRateDeltaRollback?: number;
  readonly maxAbsoluteErrorRateRollback?: number;
  readonly p95RegressionHoldRatio?: number;
  readonly p95RegressionRollbackRatio?: number;
  readonly p99RegressionHoldRatio?: number;
  readonly p99RegressionRollbackRatio?: number;
  readonly minLatencyRegressionDeltaMs?: number;
  readonly sloTargetP95Ms?: number;
  readonly rollbackOnSloP95Breach?: boolean;
  readonly targetSloPercentage?: number;
  readonly sloWindowDays?: number;
  readonly checkIntervalSeconds?: number;
  readonly minRemainingErrorBudgetHoldPercent?: number;
  readonly minRemainingErrorBudgetRollbackPercent?: number;
  readonly maxBurnRateHold?: number;
  readonly maxBurnRateRollback?: number;
  readonly freezeOnOpenCriticalIncident?: boolean;
  readonly criticalIncidentVerdict?: CanaryCriticalIncidentAction;
  readonly holdOnOpenWarningIncident?: boolean;
  readonly allowDuringMaintenance?: boolean;
  readonly excludeMaintenanceSamples?: boolean;
  readonly promoteMinScore?: number;
  readonly rollbackMinScore?: number;
  readonly weights?: CanaryScoreWeights;
}

export interface CanaryReleaseGateInput {
  readonly endpointId?: string;
  readonly releaseVersion?: string;
  readonly canaryId?: string;
  readonly evaluationTime?: Date;
  readonly baselineSamples?: readonly CanaryProbeSample[];
  readonly candidateSamples?: readonly CanaryProbeSample[];
  readonly baselineChecks?: readonly HealthCheckResult[];
  readonly candidateChecks?: readonly HealthCheckResult[];
  readonly incidents?: readonly (Incident | CanaryIncidentSignal)[];
  readonly maintenanceWindows?: readonly MaintenanceWindow[];
  readonly sloReport?: SloReport;
  readonly sloWindowParams?: SloCalculationParams;
  readonly sloWindowSamples?: readonly CanaryProbeSample[];
  readonly policy?: CanaryGatePolicyOptions;
}

export interface CanaryAuditReason {
  readonly code: CanaryGateReasonCode;
  readonly severity: CanaryReasonSeverity;
  readonly dimension: CanaryAuditDimension;
  readonly decisionImpact: CanaryVerdict;
  readonly message: string;
  readonly observedValue: number | string | null;
  readonly thresholdValue: number | string | null;
}

export interface CanaryDimensionScore {
  readonly score: number;
  readonly weight: number;
  readonly weightedContribution: number;
}

export interface CanaryScoreBreakdown {
  readonly weights: {
    readonly errorRate: number;
    readonly latency: number;
    readonly errorBudget: number;
    readonly incidentStability: number;
  };
  readonly dimensions: {
    readonly errorRate: CanaryDimensionScore;
    readonly latency: CanaryDimensionScore;
    readonly errorBudget: CanaryDimensionScore;
    readonly incidentStability: CanaryDimensionScore;
  };
  readonly totalScore: number;
}

export interface CanaryErrorRateAnalysis {
  readonly baselineTotalSamples: number;
  readonly baselineHealthySamples: number;
  readonly baselineDegradedSamples: number;
  readonly baselineFailedSamples: number;
  readonly baselineWeightedFailures: number;
  readonly baselineErrorRate: number;
  readonly baselineErrorRatePercent: number;
  readonly candidateTotalSamples: number;
  readonly candidateHealthySamples: number;
  readonly candidateDegradedSamples: number;
  readonly candidateFailedSamples: number;
  readonly candidateWeightedFailures: number;
  readonly candidateErrorRate: number;
  readonly candidateErrorRatePercent: number;
  readonly errorRateDelta: number;
  readonly errorRateDeltaPercent: number;
  readonly status: 'PASS' | 'HOLD' | 'ROLLBACK' | 'INSUFFICIENT_DATA';
}

export interface CanaryLatencySnapshot {
  readonly sampleCount: number;
  readonly meanMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
}

export interface CanaryLatencyAnalysis {
  readonly hasComparison: boolean;
  readonly baselineOperationalSamples: number;
  readonly candidateOperationalSamples: number;
  readonly baseline: CanaryLatencySnapshot;
  readonly candidate: CanaryLatencySnapshot;
  readonly p95DeltaMs: number;
  readonly p95Ratio: number;
  readonly p99DeltaMs: number;
  readonly p99Ratio: number;
  readonly p95Status: 'PASS' | 'HOLD' | 'ROLLBACK';
  readonly p99Status: 'PASS' | 'HOLD' | 'ROLLBACK';
  readonly sloTargetP95Ms: number | null;
  readonly sloLatencyBreached: boolean;
  readonly anomalyReport: LatencyAnomalyReport | null;
}

export interface CanaryIncidentFreezeStatus {
  readonly freezeTriggered: boolean;
  readonly openTotalIncidentsCount: number;
  readonly openCriticalIncidentsCount: number;
  readonly openWarningIncidentsCount: number;
  readonly candidateWindowCriticalIncidentsCount: number;
  readonly blockingIncidentIds: readonly string[];
  readonly reliabilityReport: EndpointReliabilityReport | null;
  readonly status: 'CLEAR' | 'HOLD' | 'ROLLBACK';
}

export interface CanaryErrorBudgetGuardStatus {
  readonly hasDedicatedSloContext: boolean;
  readonly targetSloPercentage: number;
  readonly allowedDowntimeMinutes: number;
  readonly consumedDowntimeMinutes: number;
  readonly remainingBudgetMinutes: number;
  readonly remainingBudgetPercentage: number;
  readonly burnRate: number;
  readonly burnStatus: BurnStatus;
  readonly isSloBreached: boolean;
  readonly status: 'PASS' | 'HOLD' | 'ROLLBACK';
}

export interface CanaryMaintenanceStatus {
  readonly inActiveMaintenanceWindow: boolean;
  readonly activeMaintenanceTitles: readonly string[];
  readonly excludedMaintenanceSamplesCount: number;
  readonly allowDuringMaintenance: boolean;
}

export interface CanaryTelemetryQuorum {
  readonly baselineSamples: number;
  readonly candidateSamples: number;
  readonly minBaselineSamples: number;
  readonly minCandidateSamples: number;
  readonly hasSufficientBaseline: boolean;
  readonly hasSufficientCandidate: boolean;
  readonly quorumMet: boolean;
}

export interface CanaryReleaseGateReport {
  readonly endpointId: string | null;
  readonly releaseVersion: string | null;
  readonly canaryId: string | null;
  readonly evaluatedAt: string;
  readonly verdict: CanaryVerdict;
  readonly canPromote: boolean;
  readonly shouldRollback: boolean;
  readonly freezeActive: boolean;
  readonly weightedScore: number;
  readonly scoreBreakdown: CanaryScoreBreakdown;
  readonly errorRateAnalysis: CanaryErrorRateAnalysis;
  readonly latencyAnalysis: CanaryLatencyAnalysis;
  readonly incidentFreeze: CanaryIncidentFreezeStatus;
  readonly errorBudgetGuard: CanaryErrorBudgetGuardStatus;
  readonly maintenanceStatus: CanaryMaintenanceStatus;
  readonly telemetryQuorum: CanaryTelemetryQuorum;
  readonly auditReasons: readonly CanaryAuditReason[];
  readonly summary: string;
  readonly recommendedActions: readonly string[];
}

interface ResolvedCanaryPolicy {
  readonly minBaselineSamples: number;
  readonly minCandidateSamples: number;
  readonly degradedErrorWeight: number;
  readonly maxErrorRateDeltaHold: number;
  readonly maxErrorRateDeltaRollback: number;
  readonly maxAbsoluteErrorRateRollback: number;
  readonly p95RegressionHoldRatio: number;
  readonly p95RegressionRollbackRatio: number;
  readonly p99RegressionHoldRatio: number;
  readonly p99RegressionRollbackRatio: number;
  readonly minLatencyRegressionDeltaMs: number;
  readonly sloTargetP95Ms?: number;
  readonly rollbackOnSloP95Breach: boolean;
  readonly targetSloPercentage: number;
  readonly sloWindowDays: number;
  readonly checkIntervalSeconds: number;
  readonly minRemainingErrorBudgetHoldPercent: number;
  readonly minRemainingErrorBudgetRollbackPercent: number;
  readonly maxBurnRateHold: number;
  readonly maxBurnRateRollback: number;
  readonly freezeOnOpenCriticalIncident: boolean;
  readonly criticalIncidentVerdict: CanaryCriticalIncidentAction;
  readonly holdOnOpenWarningIncident: boolean;
  readonly allowDuringMaintenance: boolean;
  readonly excludeMaintenanceSamples: boolean;
  readonly promoteMinScore: number;
  readonly rollbackMinScore: number;
  readonly weights: {
    readonly errorRate: number;
    readonly latency: number;
    readonly errorBudget: number;
    readonly incidentStability: number;
  };
}

interface NormalizedProbe {
  readonly sampleId?: string;
  readonly timestamp: Date;
  readonly timestampMs: number;
  readonly totalMs: number;
  readonly category: 'HEALTHY' | 'DEGRADED' | 'DOWN';
  readonly dnsLookupMs?: number;
  readonly tcpConnectMs?: number;
  readonly tlsHandshakeMs?: number;
  readonly ttfbMs?: number;
  readonly contentTransferMs?: number;
}

interface WindowErrorCounts {
  readonly total: number;
  readonly healthy: number;
  readonly degraded: number;
  readonly failed: number;
  readonly weightedFailures: number;
  readonly errorRate: number;
}

const DEFAULT_MIN_BASELINE_SAMPLES = 5;
const DEFAULT_MIN_CANDIDATE_SAMPLES = 5;
const DEFAULT_DEGRADED_ERROR_WEIGHT = 0.5;
const DEFAULT_MAX_ERROR_RATE_DELTA_HOLD = 0.01;
const DEFAULT_MAX_ERROR_RATE_DELTA_ROLLBACK = 0.03;
const DEFAULT_MAX_ABS_ERROR_RATE_ROLLBACK = 0.05;
const DEFAULT_P95_HOLD_RATIO = 1.25;
const DEFAULT_P95_ROLLBACK_RATIO = 1.6;
const DEFAULT_P99_HOLD_RATIO = 1.35;
const DEFAULT_P99_ROLLBACK_RATIO = 1.85;
const DEFAULT_MIN_LATENCY_DELTA_MS = 15;
const DEFAULT_TARGET_SLO_PERCENTAGE = 99.9;
const DEFAULT_SLO_WINDOW_DAYS = 30;
const DEFAULT_CHECK_INTERVAL_SECONDS = 30;
const DEFAULT_BUDGET_HOLD_PERCENT = 25;
const DEFAULT_BUDGET_ROLLBACK_PERCENT = 5;
const DEFAULT_MAX_BURN_RATE_HOLD = 2.0;
const DEFAULT_MAX_BURN_RATE_ROLLBACK = 6.0;
const DEFAULT_PROMOTE_MIN_SCORE = 80;
const DEFAULT_ROLLBACK_MIN_SCORE = 50;

const DEFAULT_WEIGHTS = {
  errorRate: 0.35,
  latency: 0.3,
  errorBudget: 0.2,
  incidentStability: 0.15,
} as const;

/**
 * Domain service implementing an SRE Canary Rollout & SLO Release Gate.
 *
 * Evaluates candidate deployment telemetry against a baseline window across:
 * 1. Error-rate delta and absolute candidate failure ceiling
 * 2. Tail latency (p95/p99) regression ratio and optional SLO p95 target
 * 3. Open critical/warning incident freeze & reliability coalescence checks
 * 4. Error-budget guard via `SloCalculatorService`
 *
 * Produces a deterministic weighted Canary Health Score (0-100), a
 * `PROMOTE | HOLD | ROLLBACK` release verdict, and structured audit reasons.
 */
export class CanaryReleaseGateService {
  private readonly defaultPolicy?: CanaryGatePolicyOptions;

  constructor(defaultPolicy?: CanaryGatePolicyOptions) {
    if (defaultPolicy !== undefined) {
      CanaryReleaseGateService.resolvePolicy(defaultPolicy);
    }
    this.defaultPolicy = defaultPolicy;
  }

  public static fromHealthChecks(
    checks: readonly HealthCheckResult[]
  ): CanaryProbeSample[] {
    return checks.map((check) => ({
      sampleId: check.id,
      timestamp: check.timestamp,
      totalMs: check.latency.totalMs,
      status: check.status.value,
      isFailed: check.isFailed(),
      isDegraded: check.isDegraded(),
      dnsLookupMs: check.latency.dnsLookupMs,
      tcpConnectMs: check.latency.tcpConnectMs,
      tlsHandshakeMs: check.latency.tlsHandshakeMs,
      ttfbMs: check.latency.ttfbMs,
      contentTransferMs: check.latency.contentTransferMs,
    }));
  }

  public evaluate(input: CanaryReleaseGateInput): CanaryReleaseGateReport {
    const mergedPolicy: CanaryGatePolicyOptions | undefined =
      this.defaultPolicy || input.policy
        ? {
            ...this.defaultPolicy,
            ...input.policy,
            weights:
              this.defaultPolicy?.weights || input.policy?.weights
                ? {
                    ...this.defaultPolicy?.weights,
                    ...input.policy?.weights,
                  }
                : undefined,
          }
        : undefined;

    return CanaryReleaseGateService.evaluate({
      ...input,
      policy: mergedPolicy,
    });
  }

  public static evaluate(
    input: CanaryReleaseGateInput
  ): CanaryReleaseGateReport {
    const config = this.resolvePolicy(input.policy);
    const evaluationTime = input.evaluationTime ?? new Date();
    if (!Number.isFinite(evaluationTime.getTime())) {
      throw new Error('evaluationTime must be a valid Date');
    }

    const endpointId = input.endpointId?.trim() || null;
    const releaseVersion = input.releaseVersion?.trim() || null;
    const canaryId = input.canaryId?.trim() || null;

    const rawBaseline: readonly CanaryProbeSample[] =
      input.baselineSamples ??
      (input.baselineChecks
        ? this.fromHealthChecks(input.baselineChecks)
        : []);
    const rawCandidate: readonly CanaryProbeSample[] =
      input.candidateSamples ??
      (input.candidateChecks
        ? this.fromHealthChecks(input.candidateChecks)
        : []);

    const maintenanceWindows = input.maintenanceWindows ?? [];
    const baselineNormalized = this.preparePool(
      rawBaseline,
      config.excludeMaintenanceSamples ? maintenanceWindows : [],
      endpointId
    );
    const candidateNormalized = this.preparePool(
      rawCandidate,
      config.excludeMaintenanceSamples ? maintenanceWindows : [],
      endpointId
    );

    const excludedMaintenanceSamplesCount =
      baselineNormalized.excludedMaintenance +
      candidateNormalized.excludedMaintenance;

    const telemetryQuorum: CanaryTelemetryQuorum = {
      baselineSamples: baselineNormalized.samples.length,
      candidateSamples: candidateNormalized.samples.length,
      minBaselineSamples: config.minBaselineSamples,
      minCandidateSamples: config.minCandidateSamples,
      hasSufficientBaseline:
        baselineNormalized.samples.length >= config.minBaselineSamples,
      hasSufficientCandidate:
        candidateNormalized.samples.length >= config.minCandidateSamples,
      quorumMet:
        baselineNormalized.samples.length >= config.minBaselineSamples &&
        candidateNormalized.samples.length >= config.minCandidateSamples,
    };

    const auditReasons: CanaryAuditReason[] = [];
    if (!telemetryQuorum.hasSufficientBaseline) {
      auditReasons.push({
        code: 'INSUFFICIENT_BASELINE_TELEMETRY',
        severity: 'WARNING',
        dimension: 'QUORUM',
        decisionImpact: 'HOLD',
        message: `Baseline telemetry has ${telemetryQuorum.baselineSamples}/${config.minBaselineSamples} required samples.`,
        observedValue: telemetryQuorum.baselineSamples,
        thresholdValue: config.minBaselineSamples,
      });
    }
    if (!telemetryQuorum.hasSufficientCandidate) {
      auditReasons.push({
        code: 'INSUFFICIENT_CANARY_TELEMETRY',
        severity: 'WARNING',
        dimension: 'QUORUM',
        decisionImpact: 'HOLD',
        message: `Candidate canary telemetry has ${telemetryQuorum.candidateSamples}/${config.minCandidateSamples} required samples.`,
        observedValue: telemetryQuorum.candidateSamples,
        thresholdValue: config.minCandidateSamples,
      });
    }

    const maintenanceStatus = this.evaluateMaintenance(
      maintenanceWindows,
      evaluationTime,
      endpointId,
      excludedMaintenanceSamplesCount,
      config
    );
    if (
      maintenanceStatus.inActiveMaintenanceWindow &&
      !config.allowDuringMaintenance
    ) {
      auditReasons.push({
        code: 'ACTIVE_MAINTENANCE_WINDOW',
        severity: 'WARNING',
        dimension: 'MAINTENANCE',
        decisionImpact: 'HOLD',
        message: `Active maintenance window (${maintenanceStatus.activeMaintenanceTitles.join(', ')}) freezes canary promotion.`,
        observedValue: maintenanceStatus.activeMaintenanceTitles.join(', '),
        thresholdValue: null,
      });
    }

    const errorRateAnalysis = this.evaluateErrorRates({
      baseline: baselineNormalized.samples,
      candidate: candidateNormalized.samples,
      quorum: telemetryQuorum,
      config,
      auditReasons,
    });

    const latencyAnalysis = this.evaluateTailLatency({
      baseline: baselineNormalized.samples,
      candidate: candidateNormalized.samples,
      quorum: telemetryQuorum,
      config,
      auditReasons,
    });

    const incidentFreeze = this.evaluateIncidentFreeze({
      incidents: input.incidents ?? [],
      maintenanceWindows,
      endpointId,
      baselineSamples: baselineNormalized.samples,
      candidateSamples: candidateNormalized.samples,
      evaluationTime,
      config,
      auditReasons,
    });

    const errorBudgetGuard = this.evaluateErrorBudgetGuard({
      sloReport: input.sloReport,
      sloWindowParams: input.sloWindowParams,
      sloWindowSamples: input.sloWindowSamples,
      baseline: baselineNormalized.samples,
      candidate: candidateNormalized.samples,
      config,
      auditReasons,
    });

    const scoreBreakdown = this.computeWeightedScore({
      errorRateAnalysis,
      latencyAnalysis,
      errorBudgetGuard,
      incidentFreeze,
      maintenanceStatus,
      config,
    });

    const verdict = this.resolveFinalVerdict({
      auditReasons,
      weightedScore: scoreBreakdown.totalScore,
      config,
    });

    if (verdict === 'PROMOTE') {
      auditReasons.push({
        code: 'PROMOTION_CRITERIA_MET',
        severity: 'INFO',
        dimension: 'COMPOSITE_SCORE',
        decisionImpact: 'PROMOTE',
        message: `All canary safety gates passed with weighted health score ${scoreBreakdown.totalScore}/100 (>= ${config.promoteMinScore}).`,
        observedValue: scoreBreakdown.totalScore,
        thresholdValue: config.promoteMinScore,
      });
    }

    const summary = this.buildSummary({
      verdict,
      weightedScore: scoreBreakdown.totalScore,
      releaseVersion,
      errorRateAnalysis,
      latencyAnalysis,
      incidentFreeze,
      errorBudgetGuard,
      telemetryQuorum,
    });

    const recommendedActions = this.buildRecommendedActions({
      verdict,
      auditReasons,
      errorRateAnalysis,
      latencyAnalysis,
      incidentFreeze,
      errorBudgetGuard,
    });

    return {
      endpointId,
      releaseVersion,
      canaryId,
      evaluatedAt: evaluationTime.toISOString(),
      verdict,
      canPromote: verdict === 'PROMOTE',
      shouldRollback: verdict === 'ROLLBACK',
      freezeActive:
        incidentFreeze.freezeTriggered ||
        (maintenanceStatus.inActiveMaintenanceWindow &&
          !config.allowDuringMaintenance),
      weightedScore: scoreBreakdown.totalScore,
      scoreBreakdown,
      errorRateAnalysis,
      latencyAnalysis,
      incidentFreeze,
      errorBudgetGuard,
      maintenanceStatus,
      telemetryQuorum,
      auditReasons: Object.freeze(auditReasons),
      summary,
      recommendedActions: Object.freeze(recommendedActions),
    };
  }

  private static resolvePolicy(
    options: CanaryGatePolicyOptions = {}
  ): ResolvedCanaryPolicy {
    const minBaselineSamples =
      options.minBaselineSamples ?? DEFAULT_MIN_BASELINE_SAMPLES;
    if (!Number.isInteger(minBaselineSamples) || minBaselineSamples < 1) {
      throw new Error('minBaselineSamples must be an integer >= 1');
    }

    const minCandidateSamples =
      options.minCandidateSamples ?? DEFAULT_MIN_CANDIDATE_SAMPLES;
    if (!Number.isInteger(minCandidateSamples) || minCandidateSamples < 1) {
      throw new Error('minCandidateSamples must be an integer >= 1');
    }

    const degradedErrorWeight =
      options.degradedErrorWeight ?? DEFAULT_DEGRADED_ERROR_WEIGHT;
    if (
      !Number.isFinite(degradedErrorWeight) ||
      degradedErrorWeight < 0 ||
      degradedErrorWeight > 1
    ) {
      throw new Error('degradedErrorWeight must be a finite number in [0, 1]');
    }

    const maxErrorRateDeltaHold =
      options.maxErrorRateDeltaHold ?? DEFAULT_MAX_ERROR_RATE_DELTA_HOLD;
    if (
      !Number.isFinite(maxErrorRateDeltaHold) ||
      maxErrorRateDeltaHold < 0 ||
      maxErrorRateDeltaHold > 1
    ) {
      throw new Error(
        'maxErrorRateDeltaHold must be a finite fraction in [0, 1]'
      );
    }

    const maxErrorRateDeltaRollback =
      options.maxErrorRateDeltaRollback ??
      DEFAULT_MAX_ERROR_RATE_DELTA_ROLLBACK;
    if (
      !Number.isFinite(maxErrorRateDeltaRollback) ||
      maxErrorRateDeltaRollback < maxErrorRateDeltaHold ||
      maxErrorRateDeltaRollback > 1
    ) {
      throw new Error(
        'maxErrorRateDeltaRollback must be a finite fraction in [maxErrorRateDeltaHold, 1]'
      );
    }

    const maxAbsoluteErrorRateRollback =
      options.maxAbsoluteErrorRateRollback ??
      DEFAULT_MAX_ABS_ERROR_RATE_ROLLBACK;
    if (
      !Number.isFinite(maxAbsoluteErrorRateRollback) ||
      maxAbsoluteErrorRateRollback <= 0 ||
      maxAbsoluteErrorRateRollback > 1
    ) {
      throw new Error(
        'maxAbsoluteErrorRateRollback must be a finite fraction in (0, 1]'
      );
    }

    const p95RegressionHoldRatio =
      options.p95RegressionHoldRatio ?? DEFAULT_P95_HOLD_RATIO;
    if (!Number.isFinite(p95RegressionHoldRatio) || p95RegressionHoldRatio <= 1) {
      throw new Error('p95RegressionHoldRatio must be a finite number > 1');
    }

    const p95RegressionRollbackRatio =
      options.p95RegressionRollbackRatio ?? DEFAULT_P95_ROLLBACK_RATIO;
    if (
      !Number.isFinite(p95RegressionRollbackRatio) ||
      p95RegressionRollbackRatio < p95RegressionHoldRatio
    ) {
      throw new Error(
        'p95RegressionRollbackRatio must be >= p95RegressionHoldRatio'
      );
    }

    const p99RegressionHoldRatio =
      options.p99RegressionHoldRatio ?? DEFAULT_P99_HOLD_RATIO;
    if (!Number.isFinite(p99RegressionHoldRatio) || p99RegressionHoldRatio <= 1) {
      throw new Error('p99RegressionHoldRatio must be a finite number > 1');
    }

    const p99RegressionRollbackRatio =
      options.p99RegressionRollbackRatio ?? DEFAULT_P99_ROLLBACK_RATIO;
    if (
      !Number.isFinite(p99RegressionRollbackRatio) ||
      p99RegressionRollbackRatio < p99RegressionHoldRatio
    ) {
      throw new Error(
        'p99RegressionRollbackRatio must be >= p99RegressionHoldRatio'
      );
    }

    const minLatencyRegressionDeltaMs =
      options.minLatencyRegressionDeltaMs ?? DEFAULT_MIN_LATENCY_DELTA_MS;
    if (
      !Number.isFinite(minLatencyRegressionDeltaMs) ||
      minLatencyRegressionDeltaMs < 0
    ) {
      throw new Error(
        'minLatencyRegressionDeltaMs must be a finite number >= 0'
      );
    }

    if (
      options.sloTargetP95Ms !== undefined &&
      (!Number.isFinite(options.sloTargetP95Ms) || options.sloTargetP95Ms <= 0)
    ) {
      throw new Error('sloTargetP95Ms must be a finite number > 0');
    }

    const targetSloPercentage =
      options.targetSloPercentage ?? DEFAULT_TARGET_SLO_PERCENTAGE;
    if (
      !Number.isFinite(targetSloPercentage) ||
      targetSloPercentage <= 0 ||
      targetSloPercentage >= 100
    ) {
      throw new Error('targetSloPercentage must be strictly in (0, 100)');
    }

    const sloWindowDays = options.sloWindowDays ?? DEFAULT_SLO_WINDOW_DAYS;
    if (!Number.isInteger(sloWindowDays) || sloWindowDays < 1) {
      throw new Error('sloWindowDays must be an integer >= 1');
    }

    const checkIntervalSeconds =
      options.checkIntervalSeconds ?? DEFAULT_CHECK_INTERVAL_SECONDS;
    if (!Number.isFinite(checkIntervalSeconds) || checkIntervalSeconds < 5) {
      throw new Error('checkIntervalSeconds must be a finite number >= 5');
    }

    const minRemainingErrorBudgetHoldPercent =
      options.minRemainingErrorBudgetHoldPercent ?? DEFAULT_BUDGET_HOLD_PERCENT;
    if (
      !Number.isFinite(minRemainingErrorBudgetHoldPercent) ||
      minRemainingErrorBudgetHoldPercent < 0 ||
      minRemainingErrorBudgetHoldPercent > 100
    ) {
      throw new Error(
        'minRemainingErrorBudgetHoldPercent must be a finite number in [0, 100]'
      );
    }

    const minRemainingErrorBudgetRollbackPercent =
      options.minRemainingErrorBudgetRollbackPercent ??
      DEFAULT_BUDGET_ROLLBACK_PERCENT;
    if (
      !Number.isFinite(minRemainingErrorBudgetRollbackPercent) ||
      minRemainingErrorBudgetRollbackPercent < 0 ||
      minRemainingErrorBudgetRollbackPercent > minRemainingErrorBudgetHoldPercent
    ) {
      throw new Error(
        'minRemainingErrorBudgetRollbackPercent must be in [0, minRemainingErrorBudgetHoldPercent]'
      );
    }

    const maxBurnRateHold = options.maxBurnRateHold ?? DEFAULT_MAX_BURN_RATE_HOLD;
    if (!Number.isFinite(maxBurnRateHold) || maxBurnRateHold <= 0) {
      throw new Error('maxBurnRateHold must be a finite number > 0');
    }

    const maxBurnRateRollback =
      options.maxBurnRateRollback ?? DEFAULT_MAX_BURN_RATE_ROLLBACK;
    if (
      !Number.isFinite(maxBurnRateRollback) ||
      maxBurnRateRollback < maxBurnRateHold
    ) {
      throw new Error('maxBurnRateRollback must be >= maxBurnRateHold');
    }

    const criticalIncidentVerdict = options.criticalIncidentVerdict ?? 'AUTO';
    if (
      criticalIncidentVerdict !== 'AUTO' &&
      criticalIncidentVerdict !== 'HOLD' &&
      criticalIncidentVerdict !== 'ROLLBACK'
    ) {
      throw new Error(
        'criticalIncidentVerdict must be "AUTO", "HOLD", or "ROLLBACK"'
      );
    }

    const promoteMinScore = options.promoteMinScore ?? DEFAULT_PROMOTE_MIN_SCORE;
    if (
      !Number.isFinite(promoteMinScore) ||
      promoteMinScore <= 0 ||
      promoteMinScore > 100
    ) {
      throw new Error('promoteMinScore must be a finite number in (0, 100]');
    }

    const rollbackMinScore =
      options.rollbackMinScore ?? DEFAULT_ROLLBACK_MIN_SCORE;
    if (
      !Number.isFinite(rollbackMinScore) ||
      rollbackMinScore < 0 ||
      rollbackMinScore > promoteMinScore
    ) {
      throw new Error(
        'rollbackMinScore must be a finite number in [0, promoteMinScore]'
      );
    }

    const rawWeights = {
      errorRate: options.weights?.errorRate ?? DEFAULT_WEIGHTS.errorRate,
      latency: options.weights?.latency ?? DEFAULT_WEIGHTS.latency,
      errorBudget: options.weights?.errorBudget ?? DEFAULT_WEIGHTS.errorBudget,
      incidentStability:
        options.weights?.incidentStability ?? DEFAULT_WEIGHTS.incidentStability,
    };

    for (const [key, value] of Object.entries(rawWeights)) {
      if (!Number.isFinite(value) || value < 0) {
        throw new Error(`weights.${key} must be a finite number >= 0`);
      }
    }

    const weightSum =
      rawWeights.errorRate +
      rawWeights.latency +
      rawWeights.errorBudget +
      rawWeights.incidentStability;
    if (weightSum <= 0) {
      throw new Error('weights must sum to a positive number');
    }

    return {
      minBaselineSamples,
      minCandidateSamples,
      degradedErrorWeight,
      maxErrorRateDeltaHold,
      maxErrorRateDeltaRollback,
      maxAbsoluteErrorRateRollback,
      p95RegressionHoldRatio,
      p95RegressionRollbackRatio,
      p99RegressionHoldRatio,
      p99RegressionRollbackRatio,
      minLatencyRegressionDeltaMs,
      sloTargetP95Ms: options.sloTargetP95Ms,
      rollbackOnSloP95Breach: options.rollbackOnSloP95Breach ?? false,
      targetSloPercentage,
      sloWindowDays,
      checkIntervalSeconds,
      minRemainingErrorBudgetHoldPercent,
      minRemainingErrorBudgetRollbackPercent,
      maxBurnRateHold,
      maxBurnRateRollback,
      freezeOnOpenCriticalIncident: options.freezeOnOpenCriticalIncident ?? true,
      criticalIncidentVerdict,
      holdOnOpenWarningIncident: options.holdOnOpenWarningIncident ?? true,
      allowDuringMaintenance: options.allowDuringMaintenance ?? false,
      excludeMaintenanceSamples: options.excludeMaintenanceSamples ?? true,
      promoteMinScore,
      rollbackMinScore,
      weights: {
        errorRate: this.round4(rawWeights.errorRate / weightSum),
        latency: this.round4(rawWeights.latency / weightSum),
        errorBudget: this.round4(rawWeights.errorBudget / weightSum),
        incidentStability: this.round4(rawWeights.incidentStability / weightSum),
      },
    };
  }

  private static preparePool(
    rawSamples: readonly CanaryProbeSample[],
    maintenanceWindows: readonly MaintenanceWindow[],
    endpointId: string | null
  ): {
    samples: NormalizedProbe[];
    excludedMaintenance: number;
  } {
    const samples: NormalizedProbe[] = [];
    let excludedMaintenance = 0;

    for (const raw of rawSamples) {
      const tsMs =
        raw.timestamp instanceof Date ? raw.timestamp.getTime() : NaN;
      if (
        !Number.isFinite(tsMs) ||
        !Number.isFinite(raw.totalMs) ||
        raw.totalMs < 0
      ) {
        continue;
      }

      const ts = new Date(tsMs);
      if (
        maintenanceWindows.length > 0 &&
        maintenanceWindows.some((win) =>
          endpointId !== null
            ? win.containsTimestamp(ts, endpointId)
            : win.containsTimestamp(ts)
        )
      ) {
        excludedMaintenance += 1;
        continue;
      }

      const category = this.classifySampleCategory(raw);
      samples.push({
        sampleId: raw.sampleId,
        timestamp: ts,
        timestampMs: tsMs,
        totalMs: raw.totalMs,
        category,
        dnsLookupMs: raw.dnsLookupMs,
        tcpConnectMs: raw.tcpConnectMs,
        tlsHandshakeMs: raw.tlsHandshakeMs,
        ttfbMs: raw.ttfbMs,
        contentTransferMs: raw.contentTransferMs,
      });
    }

    samples.sort((a, b) => a.timestampMs - b.timestampMs);
    return { samples, excludedMaintenance };
  }

  private static classifySampleCategory(
    sample: CanaryProbeSample
  ): 'HEALTHY' | 'DEGRADED' | 'DOWN' {
    if (sample.isFailed) {
      return 'DOWN';
    }
    if (sample.status !== undefined) {
      const vo = HealthStatusVo.fromString(sample.status);
      if (vo.isDown()) return 'DOWN';
      if (vo.isDegraded()) return 'DEGRADED';
      if (vo.isHealthy()) return 'HEALTHY';
    }
    if (sample.isDegraded) {
      return 'DEGRADED';
    }
    return 'HEALTHY';
  }

  private static evaluateMaintenance(
    windows: readonly MaintenanceWindow[],
    evaluationTime: Date,
    endpointId: string | null,
    excludedMaintenanceSamplesCount: number,
    config: ResolvedCanaryPolicy
  ): CanaryMaintenanceStatus {
    const active = windows.filter((win) =>
      endpointId !== null
        ? win.containsTimestamp(evaluationTime, endpointId)
        : win.containsTimestamp(evaluationTime)
    );

    return {
      inActiveMaintenanceWindow: active.length > 0,
      activeMaintenanceTitles: Object.freeze(active.map((w) => w.title)),
      excludedMaintenanceSamplesCount,
      allowDuringMaintenance: config.allowDuringMaintenance,
    };
  }

  private static computeErrorCounts(
    samples: readonly NormalizedProbe[],
    degradedWeight: number
  ): WindowErrorCounts {
    let healthy = 0;
    let degraded = 0;
    let failed = 0;

    for (const s of samples) {
      if (s.category === 'DOWN') failed += 1;
      else if (s.category === 'DEGRADED') degraded += 1;
      else healthy += 1;
    }

    const total = samples.length;
    const weightedFailures = this.round4(failed + degraded * degradedWeight);
    const errorRate = total > 0 ? this.round6(weightedFailures / total) : 0;

    return {
      total,
      healthy,
      degraded,
      failed,
      weightedFailures,
      errorRate,
    };
  }

  private static evaluateErrorRates(params: {
    baseline: readonly NormalizedProbe[];
    candidate: readonly NormalizedProbe[];
    quorum: CanaryTelemetryQuorum;
    config: ResolvedCanaryPolicy;
    auditReasons: CanaryAuditReason[];
  }): CanaryErrorRateAnalysis {
    const { baseline, candidate, quorum, config, auditReasons } = params;
    const baseCounts = this.computeErrorCounts(
      baseline,
      config.degradedErrorWeight
    );
    const candCounts = this.computeErrorCounts(
      candidate,
      config.degradedErrorWeight
    );

    const errorRateDelta = this.round6(
      candCounts.errorRate - baseCounts.errorRate
    );
    const errorRateDeltaPercent = this.round2(errorRateDelta * 100);
    const baselineErrorRatePercent = this.round2(baseCounts.errorRate * 100);
    const candidateErrorRatePercent = this.round2(candCounts.errorRate * 100);

    let status: CanaryErrorRateAnalysis['status'] = 'PASS';

    if (!quorum.hasSufficientCandidate) {
      status = 'INSUFFICIENT_DATA';
    } else {
      const absoluteCeilingBreached =
        candCounts.errorRate >= config.maxAbsoluteErrorRateRollback;
      const deltaRollbackBreached =
        quorum.hasSufficientBaseline &&
        errorRateDelta >= config.maxErrorRateDeltaRollback;
      const deltaHoldBreached =
        quorum.hasSufficientBaseline &&
        errorRateDelta >= config.maxErrorRateDeltaHold;

      if (deltaRollbackBreached || absoluteCeilingBreached) {
        status = 'ROLLBACK';
        const message = deltaRollbackBreached
          ? `Canary error rate ${candidateErrorRatePercent}% increased by +${errorRateDeltaPercent}pp vs baseline ${baselineErrorRatePercent}% (rollback threshold +${this.round2(config.maxErrorRateDeltaRollback * 100)}pp).`
          : `Canary absolute error rate ${candidateErrorRatePercent}% reached rollback ceiling (${this.round2(config.maxAbsoluteErrorRateRollback * 100)}%).`;
        auditReasons.push({
          code: 'ERROR_RATE_REGRESSION_ROLLBACK',
          severity: 'CRITICAL',
          dimension: 'ERROR_RATE',
          decisionImpact: 'ROLLBACK',
          message,
          observedValue: deltaRollbackBreached
            ? errorRateDeltaPercent
            : candidateErrorRatePercent,
          thresholdValue: deltaRollbackBreached
            ? this.round2(config.maxErrorRateDeltaRollback * 100)
            : this.round2(config.maxAbsoluteErrorRateRollback * 100),
        });
      } else if (deltaHoldBreached) {
        status = 'HOLD';
        auditReasons.push({
          code: 'ERROR_RATE_REGRESSION_HOLD',
          severity: 'WARNING',
          dimension: 'ERROR_RATE',
          decisionImpact: 'HOLD',
          message: `Canary error rate ${candidateErrorRatePercent}% increased by +${errorRateDeltaPercent}pp vs baseline ${baselineErrorRatePercent}% (hold threshold +${this.round2(config.maxErrorRateDeltaHold * 100)}pp).`,
          observedValue: errorRateDeltaPercent,
          thresholdValue: this.round2(config.maxErrorRateDeltaHold * 100),
        });
      }
    }

    return {
      baselineTotalSamples: baseCounts.total,
      baselineHealthySamples: baseCounts.healthy,
      baselineDegradedSamples: baseCounts.degraded,
      baselineFailedSamples: baseCounts.failed,
      baselineWeightedFailures: baseCounts.weightedFailures,
      baselineErrorRate: baseCounts.errorRate,
      baselineErrorRatePercent,
      candidateTotalSamples: candCounts.total,
      candidateHealthySamples: candCounts.healthy,
      candidateDegradedSamples: candCounts.degraded,
      candidateFailedSamples: candCounts.failed,
      candidateWeightedFailures: candCounts.weightedFailures,
      candidateErrorRate: candCounts.errorRate,
      candidateErrorRatePercent,
      errorRateDelta,
      errorRateDeltaPercent,
      status,
    };
  }

  private static computeLatencySnapshot(
    operationalSamples: readonly NormalizedProbe[]
  ): CanaryLatencySnapshot {
    if (operationalSamples.length === 0) {
      return {
        sampleCount: 0,
        meanMs: 0,
        p50Ms: 0,
        p95Ms: 0,
        p99Ms: 0,
      };
    }

    const sorted = operationalSamples
      .map((s) => s.totalMs)
      .sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);

    return {
      sampleCount: sorted.length,
      meanMs: this.round2(sum / sorted.length),
      p50Ms: LatencyAnalyticsService.calculateInterpolatedPercentile(sorted, 50),
      p95Ms: LatencyAnalyticsService.calculateInterpolatedPercentile(sorted, 95),
      p99Ms: LatencyAnalyticsService.calculateInterpolatedPercentile(sorted, 99),
    };
  }

  private static evaluateTailLatency(params: {
    baseline: readonly NormalizedProbe[];
    candidate: readonly NormalizedProbe[];
    quorum: CanaryTelemetryQuorum;
    config: ResolvedCanaryPolicy;
    auditReasons: CanaryAuditReason[];
  }): CanaryLatencyAnalysis {
    const { baseline, candidate, quorum, config, auditReasons } = params;

    const baselineOp = baseline.filter((s) => s.category !== 'DOWN');
    const candidateOp = candidate.filter((s) => s.category !== 'DOWN');

    const baselineSnap = this.computeLatencySnapshot(baselineOp);
    const candidateSnap = this.computeLatencySnapshot(candidateOp);

    const hasComparison =
      quorum.quorumMet && baselineOp.length > 0 && candidateOp.length > 0;

    const p95DeltaMs = hasComparison
      ? this.round2(candidateSnap.p95Ms - baselineSnap.p95Ms)
      : 0;
    const p95Ratio = hasComparison
      ? this.safeRatio(candidateSnap.p95Ms, baselineSnap.p95Ms)
      : 1;
    const p99DeltaMs = hasComparison
      ? this.round2(candidateSnap.p99Ms - baselineSnap.p99Ms)
      : 0;
    const p99Ratio = hasComparison
      ? this.safeRatio(candidateSnap.p99Ms, baselineSnap.p99Ms)
      : 1;

    let p95Status: CanaryLatencyAnalysis['p95Status'] = 'PASS';
    let p99Status: CanaryLatencyAnalysis['p99Status'] = 'PASS';

    if (hasComparison) {
      if (p95DeltaMs >= config.minLatencyRegressionDeltaMs) {
        if (p95Ratio >= config.p95RegressionRollbackRatio) {
          p95Status = 'ROLLBACK';
          auditReasons.push({
            code: 'LATENCY_P95_REGRESSION_ROLLBACK',
            severity: 'CRITICAL',
            dimension: 'LATENCY_TAIL',
            decisionImpact: 'ROLLBACK',
            message: `Candidate p95 latency regressed to ${candidateSnap.p95Ms}ms vs baseline ${baselineSnap.p95Ms}ms (${p95Ratio}x >= ${config.p95RegressionRollbackRatio}x rollback threshold).`,
            observedValue: p95Ratio,
            thresholdValue: config.p95RegressionRollbackRatio,
          });
        } else if (p95Ratio >= config.p95RegressionHoldRatio) {
          p95Status = 'HOLD';
          auditReasons.push({
            code: 'LATENCY_P95_REGRESSION_HOLD',
            severity: 'WARNING',
            dimension: 'LATENCY_TAIL',
            decisionImpact: 'HOLD',
            message: `Candidate p95 latency regressed to ${candidateSnap.p95Ms}ms vs baseline ${baselineSnap.p95Ms}ms (${p95Ratio}x >= ${config.p95RegressionHoldRatio}x hold threshold).`,
            observedValue: p95Ratio,
            thresholdValue: config.p95RegressionHoldRatio,
          });
        }
      }

      if (p99DeltaMs >= config.minLatencyRegressionDeltaMs) {
        if (p99Ratio >= config.p99RegressionRollbackRatio) {
          p99Status = 'ROLLBACK';
          auditReasons.push({
            code: 'LATENCY_P99_REGRESSION_ROLLBACK',
            severity: 'CRITICAL',
            dimension: 'LATENCY_TAIL',
            decisionImpact: 'ROLLBACK',
            message: `Candidate p99 tail latency regressed to ${candidateSnap.p99Ms}ms vs baseline ${baselineSnap.p99Ms}ms (${p99Ratio}x >= ${config.p99RegressionRollbackRatio}x rollback threshold).`,
            observedValue: p99Ratio,
            thresholdValue: config.p99RegressionRollbackRatio,
          });
        } else if (p99Ratio >= config.p99RegressionHoldRatio) {
          p99Status = 'HOLD';
          auditReasons.push({
            code: 'LATENCY_P99_REGRESSION_HOLD',
            severity: 'WARNING',
            dimension: 'LATENCY_TAIL',
            decisionImpact: 'HOLD',
            message: `Candidate p99 tail latency regressed to ${candidateSnap.p99Ms}ms vs baseline ${baselineSnap.p99Ms}ms (${p99Ratio}x >= ${config.p99RegressionHoldRatio}x hold threshold).`,
            observedValue: p99Ratio,
            thresholdValue: config.p99RegressionHoldRatio,
          });
        }
      }
    }

    const sloLatencyBreached =
      config.sloTargetP95Ms !== undefined &&
      quorum.hasSufficientCandidate &&
      candidateSnap.sampleCount > 0 &&
      candidateSnap.p95Ms > config.sloTargetP95Ms;

    if (sloLatencyBreached && config.sloTargetP95Ms !== undefined) {
      const impact: CanaryVerdict = config.rollbackOnSloP95Breach
        ? 'ROLLBACK'
        : 'HOLD';
      auditReasons.push({
        code: 'SLO_LATENCY_TARGET_BREACHED',
        severity: impact === 'ROLLBACK' ? 'CRITICAL' : 'WARNING',
        dimension: 'LATENCY_TAIL',
        decisionImpact: impact,
        message: `Candidate p95 latency ${candidateSnap.p95Ms}ms exceeds SLO target ${config.sloTargetP95Ms}ms.`,
        observedValue: candidateSnap.p95Ms,
        thresholdValue: config.sloTargetP95Ms,
      });
    }

    let anomalyReport: LatencyAnomalyReport | null = null;
    if (baselineOp.length >= 3 && candidateOp.length >= 3) {
      const toAnomalySample = (s: NormalizedProbe): LatencyAnomalySample => ({
        sampleId: s.sampleId,
        timestamp: s.timestamp,
        totalMs: s.totalMs,
        isFailed: false,
        dnsLookupMs: s.dnsLookupMs,
        tcpConnectMs: s.tcpConnectMs,
        tlsHandshakeMs: s.tlsHandshakeMs,
        ttfbMs: s.ttfbMs,
        contentTransferMs: s.contentTransferMs,
      });
      anomalyReport = LatencyAnomalyService.detectAgainstBaseline(
        baselineOp.map(toAnomalySample),
        candidateOp.map(toAnomalySample),
        {
          minSamplesForDetection: Math.min(
            6,
            baselineOp.length + candidateOp.length
          ),
          p95RegressionRatioThreshold: config.p95RegressionHoldRatio,
          p99RegressionRatioThreshold: config.p99RegressionHoldRatio,
          minTailRegressionDeltaMs: config.minLatencyRegressionDeltaMs,
          sloTargetP95Ms: config.sloTargetP95Ms,
          excludeFailedSamples: false,
        }
      );
    }

    return {
      hasComparison,
      baselineOperationalSamples: baselineOp.length,
      candidateOperationalSamples: candidateOp.length,
      baseline: baselineSnap,
      candidate: candidateSnap,
      p95DeltaMs,
      p95Ratio,
      p99DeltaMs,
      p99Ratio,
      p95Status,
      p99Status,
      sloTargetP95Ms: config.sloTargetP95Ms ?? null,
      sloLatencyBreached,
      anomalyReport,
    };
  }

  private static evaluateIncidentFreeze(params: {
    incidents: readonly (Incident | CanaryIncidentSignal)[];
    maintenanceWindows: readonly MaintenanceWindow[];
    endpointId: string | null;
    baselineSamples: readonly NormalizedProbe[];
    candidateSamples: readonly NormalizedProbe[];
    evaluationTime: Date;
    config: ResolvedCanaryPolicy;
    auditReasons: CanaryAuditReason[];
  }): CanaryIncidentFreezeStatus {
    const {
      incidents,
      maintenanceWindows,
      endpointId,
      baselineSamples,
      candidateSamples,
      evaluationTime,
      config,
      auditReasons,
    } = params;

    const scopedIncidents = endpointId
      ? incidents.filter((inc) => inc.endpointId === endpointId)
      : [...incidents];

    const openIncidents = scopedIncidents.filter(
      (inc) => inc.status === 'OPEN' || inc.status === 'INVESTIGATING'
    );
    const openCritical = openIncidents.filter(
      (inc) => inc.severity === 'CRITICAL'
    );
    const openWarning = openIncidents.filter(
      (inc) => inc.severity === 'WARNING'
    );

    const candidateEarliestMs =
      candidateSamples.length > 0 ? candidateSamples[0]!.timestampMs : null;

    const candidateWindowCritical =
      candidateEarliestMs !== null
        ? openCritical.filter(
            (inc) => inc.startedAt.getTime() >= candidateEarliestMs
          )
        : [];

    let reliabilityReport: EndpointReliabilityReport | null = null;
    const entityIncidents = scopedIncidents.filter(
      (inc): inc is Incident => inc instanceof Incident
    );

    if (endpointId && entityIncidents.length > 0) {
      const timestampsMs = [
        ...baselineSamples.map((s) => s.timestampMs),
        ...candidateSamples.map((s) => s.timestampMs),
        ...entityIncidents.map((i) => i.startedAt.getTime()),
      ];
      const minTsMs =
        timestampsMs.length > 0
          ? Math.min(...timestampsMs)
          : evaluationTime.getTime() - 3_600_000;
      const windowEndMs = Math.max(evaluationTime.getTime(), minTsMs + 60_000);
      const reliabilityService = new IncidentReliabilityService();
      reliabilityReport = reliabilityService.evaluate(
        entityIncidents,
        maintenanceWindows,
        {
          endpointId,
          windowStart: new Date(minTsMs),
          windowEnd: new Date(windowEndMs),
          probeIntervalSeconds: config.checkIntervalSeconds,
        }
      );
    }

    let status: CanaryIncidentFreezeStatus['status'] = 'CLEAR';
    const blockingIds: string[] = [];
    let freezeTriggered = false;

    if (config.freezeOnOpenCriticalIncident && openCritical.length > 0) {
      freezeTriggered = true;
      for (const inc of openCritical) {
        blockingIds.push(inc.id);
      }

      let impact: CanaryVerdict;
      if (config.criticalIncidentVerdict === 'ROLLBACK') {
        impact = 'ROLLBACK';
      } else if (config.criticalIncidentVerdict === 'HOLD') {
        impact = 'HOLD';
      } else {
        impact = candidateWindowCritical.length > 0 ? 'ROLLBACK' : 'HOLD';
      }

      status = impact;
      auditReasons.push({
        code: 'ACTIVE_CRITICAL_INCIDENT',
        severity: 'CRITICAL',
        dimension: 'INCIDENT_FREEZE',
        decisionImpact: impact,
        message:
          impact === 'ROLLBACK'
            ? `${openCritical.length} open CRITICAL incident(s) detected during canary rollout (${blockingIds.join(', ')}); rolling back release.`
            : `${openCritical.length} open CRITICAL incident(s) active (${blockingIds.join(', ')}); deployment freeze enforces HOLD.`,
        observedValue: openCritical.length,
        thresholdValue: 0,
      });
    } else if (config.holdOnOpenWarningIncident && openWarning.length > 0) {
      freezeTriggered = true;
      for (const inc of openWarning) {
        blockingIds.push(inc.id);
      }
      status = 'HOLD';
      auditReasons.push({
        code: 'ACTIVE_WARNING_INCIDENT',
        severity: 'WARNING',
        dimension: 'INCIDENT_FREEZE',
        decisionImpact: 'HOLD',
        message: `${openWarning.length} open WARNING incident(s) active (${blockingIds.join(', ')}); holding promotion until resolved.`,
        observedValue: openWarning.length,
        thresholdValue: 0,
      });
    }

    if (
      reliabilityReport &&
      reliabilityReport.flappingEpisodesCount > 0 &&
      status === 'CLEAR'
    ) {
      status = 'HOLD';
      freezeTriggered = true;
      auditReasons.push({
        code: 'COALESCED_RELIABILITY_DEGRADATION',
        severity: 'WARNING',
        dimension: 'INCIDENT_FREEZE',
        decisionImpact: 'HOLD',
        message: `Incident reliability analysis detected ${reliabilityReport.flappingEpisodesCount} flapping episode(s) in evaluation window.`,
        observedValue: reliabilityReport.flappingEpisodesCount,
        thresholdValue: 0,
      });
    }

    return {
      freezeTriggered,
      openTotalIncidentsCount: openIncidents.length,
      openCriticalIncidentsCount: openCritical.length,
      openWarningIncidentsCount: openWarning.length,
      candidateWindowCriticalIncidentsCount: candidateWindowCritical.length,
      blockingIncidentIds: Object.freeze(blockingIds),
      reliabilityReport,
      status,
    };
  }

  private static evaluateErrorBudgetGuard(params: {
    sloReport?: SloReport;
    sloWindowParams?: SloCalculationParams;
    sloWindowSamples?: readonly CanaryProbeSample[];
    baseline: readonly NormalizedProbe[];
    candidate: readonly NormalizedProbe[];
    config: ResolvedCanaryPolicy;
    auditReasons: CanaryAuditReason[];
  }): CanaryErrorBudgetGuardStatus {
    const {
      sloReport: providedReport,
      sloWindowParams,
      sloWindowSamples,
      baseline,
      candidate,
      config,
      auditReasons,
    } = params;

    let hasDedicatedSloContext = false;
    let resolvedSlo: SloReport;

    if (providedReport) {
      hasDedicatedSloContext = true;
      resolvedSlo = providedReport;
    } else if (sloWindowParams) {
      hasDedicatedSloContext = true;
      resolvedSlo = SloCalculatorService.calculate({
        ...sloWindowParams,
        targetSloPercentage:
          sloWindowParams.targetSloPercentage ?? config.targetSloPercentage,
        windowDays: sloWindowParams.windowDays ?? config.sloWindowDays,
      });
    } else if (sloWindowSamples && sloWindowSamples.length > 0) {
      hasDedicatedSloContext = true;
      const prepared = this.preparePool(sloWindowSamples, [], null);
      const counts = this.computeErrorCounts(
        prepared.samples,
        config.degradedErrorWeight
      );
      resolvedSlo = SloCalculatorService.calculate({
        totalChecks: counts.total,
        healthyChecks: counts.healthy,
        degradedChecks: counts.degraded,
        downChecks: counts.failed,
        targetSloPercentage: config.targetSloPercentage,
        windowDays: config.sloWindowDays,
        checkIntervalSeconds: config.checkIntervalSeconds,
      });
    } else {
      const combined = [...baseline, ...candidate];
      const counts = this.computeErrorCounts(
        combined,
        config.degradedErrorWeight
      );
      resolvedSlo = SloCalculatorService.calculate({
        totalChecks: counts.total,
        healthyChecks: counts.healthy,
        degradedChecks: counts.degraded,
        downChecks: counts.failed,
        targetSloPercentage: config.targetSloPercentage,
        windowDays: config.sloWindowDays,
        checkIntervalSeconds: config.checkIntervalSeconds,
      });
    }

    let status: CanaryErrorBudgetGuardStatus['status'] = 'PASS';

    const budgetExhausted =
      resolvedSlo.remainingBudgetPercentage <=
      config.minRemainingErrorBudgetRollbackPercent;
    const burnRollback =
      hasDedicatedSloContext &&
      resolvedSlo.burnRate >= config.maxBurnRateRollback;

    const budgetLow =
      resolvedSlo.remainingBudgetPercentage <
      config.minRemainingErrorBudgetHoldPercent;
    const burnHold =
      hasDedicatedSloContext && resolvedSlo.burnRate > config.maxBurnRateHold;

    if (budgetExhausted || burnRollback) {
      status = 'ROLLBACK';
      auditReasons.push({
        code: 'ERROR_BUDGET_EXHAUSTED',
        severity: 'CRITICAL',
        dimension: 'ERROR_BUDGET',
        decisionImpact: 'ROLLBACK',
        message: budgetExhausted
          ? `Remaining SLO error budget is ${resolvedSlo.remainingBudgetPercentage}% (<= ${config.minRemainingErrorBudgetRollbackPercent}% rollback floor).`
          : `SLO error-budget burn rate is ${resolvedSlo.burnRate}x (>= ${config.maxBurnRateRollback}x rollback ceiling).`,
        observedValue: budgetExhausted
          ? resolvedSlo.remainingBudgetPercentage
          : resolvedSlo.burnRate,
        thresholdValue: budgetExhausted
          ? config.minRemainingErrorBudgetRollbackPercent
          : config.maxBurnRateRollback,
      });
    } else if (budgetLow || burnHold) {
      status = 'HOLD';
      auditReasons.push({
        code: 'ERROR_BUDGET_BURN_ELEVATED',
        severity: 'WARNING',
        dimension: 'ERROR_BUDGET',
        decisionImpact: 'HOLD',
        message: budgetLow
          ? `Remaining SLO error budget is ${resolvedSlo.remainingBudgetPercentage}% (< ${config.minRemainingErrorBudgetHoldPercent}% promotion guard).`
          : `SLO error-budget burn rate is ${resolvedSlo.burnRate}x (> ${config.maxBurnRateHold}x hold guard).`,
        observedValue: budgetLow
          ? resolvedSlo.remainingBudgetPercentage
          : resolvedSlo.burnRate,
        thresholdValue: budgetLow
          ? config.minRemainingErrorBudgetHoldPercent
          : config.maxBurnRateHold,
      });
    }

    return {
      hasDedicatedSloContext,
      targetSloPercentage: resolvedSlo.targetSloPercentage,
      allowedDowntimeMinutes: resolvedSlo.allowedDowntimeMinutes,
      consumedDowntimeMinutes: resolvedSlo.consumedDowntimeMinutes,
      remainingBudgetMinutes: resolvedSlo.remainingBudgetMinutes,
      remainingBudgetPercentage: resolvedSlo.remainingBudgetPercentage,
      burnRate: resolvedSlo.burnRate,
      burnStatus: resolvedSlo.burnStatus,
      isSloBreached: resolvedSlo.isBreached,
      status,
    };
  }

  private static computeWeightedScore(params: {
    errorRateAnalysis: CanaryErrorRateAnalysis;
    latencyAnalysis: CanaryLatencyAnalysis;
    errorBudgetGuard: CanaryErrorBudgetGuardStatus;
    incidentFreeze: CanaryIncidentFreezeStatus;
    maintenanceStatus: CanaryMaintenanceStatus;
    config: ResolvedCanaryPolicy;
  }): CanaryScoreBreakdown {
    const {
      errorRateAnalysis,
      latencyAnalysis,
      errorBudgetGuard,
      incidentFreeze,
      maintenanceStatus,
      config,
    } = params;

    // 1. Error-rate dimension score (0-100)
    let errorScore = 100;
    if (errorRateAnalysis.candidateTotalSamples === 0) {
      errorScore = 50;
    } else {
      const positiveDelta = Math.max(0, errorRateAnalysis.errorRateDelta);
      const deltaPenalty =
        config.maxErrorRateDeltaRollback > 0
          ? (positiveDelta / config.maxErrorRateDeltaRollback) * 100
          : 0;
      const absPenalty =
        (errorRateAnalysis.candidateErrorRate /
          config.maxAbsoluteErrorRateRollback) *
        85;
      errorScore = this.clampScore(100 - Math.max(deltaPenalty, absPenalty));
    }

    // 2. Tail latency dimension score (0-100)
    let latencyScore = 100;
    if (
      errorRateAnalysis.candidateTotalSamples > 0 &&
      latencyAnalysis.candidateOperationalSamples === 0
    ) {
      latencyScore = 0;
    } else if (
      latencyAnalysis.baselineOperationalSamples === 0 &&
      latencyAnalysis.candidateOperationalSamples === 0
    ) {
      latencyScore = 50;
    } else if (latencyAnalysis.hasComparison) {
      let p95Penalty = 0;
      if (
        latencyAnalysis.p95DeltaMs >= config.minLatencyRegressionDeltaMs &&
        latencyAnalysis.p95Ratio > 1
      ) {
        const span = Math.max(0.05, config.p95RegressionRollbackRatio - 1);
        p95Penalty = ((latencyAnalysis.p95Ratio - 1) / span) * 100;
      }

      let p99Penalty = 0;
      if (
        latencyAnalysis.p99DeltaMs >= config.minLatencyRegressionDeltaMs &&
        latencyAnalysis.p99Ratio > 1
      ) {
        const span = Math.max(0.05, config.p99RegressionRollbackRatio - 1);
        p99Penalty = ((latencyAnalysis.p99Ratio - 1) / span) * 100;
      }

      const sloPenalty = latencyAnalysis.sloLatencyBreached ? 30 : 0;
      latencyScore = this.clampScore(
        100 - Math.max(p95Penalty, p99Penalty * 0.9) - sloPenalty
      );
    }

    // 3. Error-budget guard dimension score (0-100)
    let budgetScore = errorBudgetGuard.remainingBudgetPercentage;
    if (errorBudgetGuard.hasDedicatedSloContext) {
      const burnExcess = Math.max(0, errorBudgetGuard.burnRate - 1);
      const burnSpan = Math.max(0.5, config.maxBurnRateRollback - 1);
      const burnScore = this.clampScore(100 - (burnExcess / burnSpan) * 100);
      budgetScore = Math.min(budgetScore, burnScore);
    }
    budgetScore = this.clampScore(budgetScore);

    // 4. Incident & operational stability dimension score (0-100)
    let incidentScore = 100;
    if (incidentFreeze.openCriticalIncidentsCount > 0) {
      incidentScore = 0;
    } else if (incidentFreeze.openWarningIncidentsCount > 0) {
      incidentScore = 40;
    } else if (
      incidentFreeze.reliabilityReport &&
      incidentFreeze.reliabilityReport.flappingEpisodesCount > 0
    ) {
      incidentScore = 50;
    } else if (
      maintenanceStatus.inActiveMaintenanceWindow &&
      !config.allowDuringMaintenance
    ) {
      incidentScore = 70;
    } else if (incidentFreeze.openTotalIncidentsCount > 0) {
      incidentScore = 80;
    }

    const w = config.weights;
    const errorContrib = this.round2(errorScore * w.errorRate);
    const latencyContrib = this.round2(latencyScore * w.latency);
    const budgetContrib = this.round2(budgetScore * w.errorBudget);
    const incidentContrib = this.round2(incidentScore * w.incidentStability);

    const totalScore = this.clampScore(
      this.round2(
        errorContrib + latencyContrib + budgetContrib + incidentContrib
      )
    );

    return {
      weights: w,
      dimensions: {
        errorRate: {
          score: this.round2(errorScore),
          weight: w.errorRate,
          weightedContribution: errorContrib,
        },
        latency: {
          score: this.round2(latencyScore),
          weight: w.latency,
          weightedContribution: latencyContrib,
        },
        errorBudget: {
          score: this.round2(budgetScore),
          weight: w.errorBudget,
          weightedContribution: budgetContrib,
        },
        incidentStability: {
          score: this.round2(incidentScore),
          weight: w.incidentStability,
          weightedContribution: incidentContrib,
        },
      },
      totalScore,
    };
  }

  private static resolveFinalVerdict(params: {
    auditReasons: CanaryAuditReason[];
    weightedScore: number;
    config: ResolvedCanaryPolicy;
  }): CanaryVerdict {
    const { auditReasons, weightedScore, config } = params;

    const hasRollbackReason = auditReasons.some(
      (r) => r.decisionImpact === 'ROLLBACK'
    );
    if (hasRollbackReason) {
      return 'ROLLBACK';
    }

    if (weightedScore < config.rollbackMinScore) {
      auditReasons.push({
        code: 'SCORE_BELOW_HOLD_THRESHOLD',
        severity: 'CRITICAL',
        dimension: 'COMPOSITE_SCORE',
        decisionImpact: 'ROLLBACK',
        message: `Weighted canary health score ${weightedScore}/100 fell below rollback floor (${config.rollbackMinScore}).`,
        observedValue: weightedScore,
        thresholdValue: config.rollbackMinScore,
      });
      return 'ROLLBACK';
    }

    const hasHoldReason = auditReasons.some((r) => r.decisionImpact === 'HOLD');
    if (hasHoldReason) {
      return 'HOLD';
    }

    if (weightedScore < config.promoteMinScore) {
      auditReasons.push({
        code: 'SCORE_BELOW_PROMOTE_THRESHOLD',
        severity: 'WARNING',
        dimension: 'COMPOSITE_SCORE',
        decisionImpact: 'HOLD',
        message: `Weighted canary health score ${weightedScore}/100 is below promotion threshold (${config.promoteMinScore}).`,
        observedValue: weightedScore,
        thresholdValue: config.promoteMinScore,
      });
      return 'HOLD';
    }

    return 'PROMOTE';
  }

  private static buildSummary(params: {
    verdict: CanaryVerdict;
    weightedScore: number;
    releaseVersion: string | null;
    errorRateAnalysis: CanaryErrorRateAnalysis;
    latencyAnalysis: CanaryLatencyAnalysis;
    incidentFreeze: CanaryIncidentFreezeStatus;
    errorBudgetGuard: CanaryErrorBudgetGuardStatus;
    telemetryQuorum: CanaryTelemetryQuorum;
  }): string {
    const {
      verdict,
      weightedScore,
      releaseVersion,
      errorRateAnalysis,
      latencyAnalysis,
      incidentFreeze,
      errorBudgetGuard,
      telemetryQuorum,
    } = params;

    const releaseLabel = releaseVersion ? ` (${releaseVersion})` : '';
    const metricsClause =
      `score=${weightedScore}/100, ` +
      `errorRate=${errorRateAnalysis.candidateErrorRatePercent}% (delta ${errorRateAnalysis.errorRateDeltaPercent >= 0 ? '+' : ''}${errorRateAnalysis.errorRateDeltaPercent}pp), ` +
      `p95=${latencyAnalysis.candidate.p95Ms}ms (${latencyAnalysis.p95Ratio}x), ` +
      `p99=${latencyAnalysis.candidate.p99Ms}ms (${latencyAnalysis.p99Ratio}x), ` +
      `budgetRemaining=${errorBudgetGuard.remainingBudgetPercentage}%, ` +
      `openCriticalIncidents=${incidentFreeze.openCriticalIncidentsCount}, ` +
      `samples=${telemetryQuorum.candidateSamples}/${telemetryQuorum.baselineSamples}`;

    if (verdict === 'PROMOTE') {
      return `PROMOTE${releaseLabel}: Canary satisfies all SLO and stability gates (${metricsClause}).`;
    }
    if (verdict === 'ROLLBACK') {
      return `ROLLBACK${releaseLabel}: Canary breached critical reliability or SLO regression gates (${metricsClause}).`;
    }
    return `HOLD${releaseLabel}: Canary requires manual review or additional soak telemetry before promotion (${metricsClause}).`;
  }

  private static buildRecommendedActions(params: {
    verdict: CanaryVerdict;
    auditReasons: readonly CanaryAuditReason[];
    errorRateAnalysis: CanaryErrorRateAnalysis;
    latencyAnalysis: CanaryLatencyAnalysis;
    incidentFreeze: CanaryIncidentFreezeStatus;
    errorBudgetGuard: CanaryErrorBudgetGuardStatus;
  }): string[] {
    const {
      verdict,
      auditReasons,
      errorRateAnalysis,
      latencyAnalysis,
      incidentFreeze,
      errorBudgetGuard,
    } = params;

    if (verdict === 'PROMOTE') {
      return [
        'Proceed with progressive traffic shift to 100% and continue standard SLO monitoring.',
      ];
    }

    const actions: string[] = [];
    const codes = new Set(auditReasons.map((r) => r.code));

    if (verdict === 'ROLLBACK') {
      actions.push(
        'Abort canary rollout immediately, drain canary traffic back to baseline revision, and verify probe recovery.'
      );
    }

    if (
      codes.has('ACTIVE_CRITICAL_INCIDENT') ||
      codes.has('ACTIVE_WARNING_INCIDENT')
    ) {
      actions.push(
        `Freeze production promotions until active incident(s) [${incidentFreeze.blockingIncidentIds.join(', ')}] are resolved.`
      );
    }

    if (
      codes.has('ERROR_RATE_REGRESSION_ROLLBACK') ||
      codes.has('ERROR_RATE_REGRESSION_HOLD')
    ) {
      actions.push(
        `Inspect HTTP 5xx/assertion failures in canary logs (candidate error rate ${errorRateAnalysis.candidateErrorRatePercent}% vs baseline ${errorRateAnalysis.baselineErrorRatePercent}%).`
      );
    }

    if (
      codes.has('LATENCY_P95_REGRESSION_ROLLBACK') ||
      codes.has('LATENCY_P95_REGRESSION_HOLD') ||
      codes.has('LATENCY_P99_REGRESSION_ROLLBACK') ||
      codes.has('LATENCY_P99_REGRESSION_HOLD') ||
      codes.has('SLO_LATENCY_TARGET_BREACHED')
    ) {
      actions.push(
        `Profile tail latency bottlenecks (p95 ${latencyAnalysis.p95Ratio}x, p99 ${latencyAnalysis.p99Ratio}x) across DB queries, downstream dependencies, and TLS/connection pools.`
      );
    }

    if (
      codes.has('ERROR_BUDGET_EXHAUSTED') ||
      codes.has('ERROR_BUDGET_BURN_ELEVATED')
    ) {
      actions.push(
        `Enforce SLO error-budget protection (${errorBudgetGuard.remainingBudgetPercentage}% remaining, burn rate ${errorBudgetGuard.burnRate}x) and prioritize reliability work before new releases.`
      );
    }

    if (
      codes.has('INSUFFICIENT_BASELINE_TELEMETRY') ||
      codes.has('INSUFFICIENT_CANARY_TELEMETRY')
    ) {
      actions.push(
        'Extend canary soak duration or probe cadence until minimum baseline and candidate sample quorums are collected.'
      );
    }

    if (codes.has('ACTIVE_MAINTENANCE_WINDOW')) {
      actions.push(
        'Wait for the scheduled maintenance window to conclude before evaluating promotion.'
      );
    }

    return actions;
  }

  private static safeRatio(numerator: number, denominator: number): number {
    if (denominator <= 0) {
      return numerator > 0 ? this.round3(numerator) : 1;
    }
    return this.round3(numerator / denominator);
  }

  private static clampScore(value: number): number {
    return Math.max(0, Math.min(100, this.round2(value)));
  }

  private static round2(value: number): number {
    return Number(value.toFixed(2));
  }

  private static round3(value: number): number {
    return Number(value.toFixed(3));
  }

  private static round4(value: number): number {
    return Number(value.toFixed(4));
  }

  private static round6(value: number): number {
    return Number(value.toFixed(6));
  }
}
