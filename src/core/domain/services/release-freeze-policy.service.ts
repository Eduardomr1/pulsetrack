import { Incident, IncidentSeverity, IncidentStatus } from '../entities/incident.entity';
import { MaintenanceWindow } from '../entities/maintenance-window.entity';
import { CircuitBreakerState } from './endpoint-circuit-breaker.service';
import { MultiWindowBurnReport } from './multi-window-burn-rate.service';
import { SloReport } from './slo-calculator.service';
import { SloBurnTier } from '../value-objects/burn-rate-window.vo';

export type ReleaseDeploymentPosture = 'ALLOW' | 'CANARY_ONLY' | 'FREEZE';

export type DeploymentRiskTier = 'STANDARD' | 'HIGH_RISK' | 'EMERGENCY_HOTFIX';

export type ReleaseIncidentSeverity = 'CRITICAL' | 'MAJOR' | 'MINOR';

export type ReleaseOverrideApprovalRole =
  | 'SRE_ON_CALL'
  | 'SERVICE_OWNER'
  | 'INCIDENT_COMMANDER'
  | 'ENGINEERING_DIRECTOR';

export type ReleaseFreezeRationaleCode =
  | 'ALL_GATES_HEALTHY'
  | 'ACTIVE_MAINTENANCE_SUPPRESSION'
  | 'MAINTENANCE_CHANGE_HOLD'
  | 'OPEN_CRITICAL_INCIDENT'
  | 'OPEN_MAJOR_INCIDENT'
  | 'OPEN_MINOR_INCIDENTS_ELEVATED'
  | 'CIRCUIT_BREAKER_OPEN'
  | 'CIRCUIT_BREAKER_HALF_OPEN'
  | 'ERROR_BUDGET_EXHAUSTED'
  | 'ERROR_BUDGET_BELOW_THRESHOLD'
  | 'ERROR_BUDGET_CAUTION_BUFFER'
  | 'MULTI_WINDOW_BURN_FAST_FIRING'
  | 'MULTI_WINDOW_BURN_SLOW_ELEVATED'
  | 'IMMINENT_BUDGET_EXHAUSTION'
  | 'HIGH_RISK_TIER_TIGHTENING'
  | 'EMERGENCY_HOTFIX_OVERRIDE_APPLIED'
  | 'EMERGENCY_HOTFIX_APPROVAL_REQUIRED';

export interface OpenIncidentSeverityCounts {
  readonly critical: number;
  readonly major: number;
  readonly minor: number;
}

export interface OpenIncidentBreakdown extends OpenIncidentSeverityCounts {
  readonly total: number;
  readonly blockingIncidentIds: readonly string[];
}

export interface ReleaseIncidentSignal {
  readonly id?: string;
  readonly endpointId?: string;
  readonly status: IncidentStatus;
  readonly severity: IncidentSeverity | ReleaseIncidentSeverity;
}

export interface MultiWindowBurnInput {
  readonly fastBurnRate?: number;
  readonly slowBurnRate?: number;
  readonly ticketBurnRate?: number;
  readonly sustainedBurnRate?: number;
  readonly isFastBurnFiring?: boolean;
  readonly isSlowBurnFiring?: boolean;
  readonly isBurnFiring?: boolean;
  readonly highestFiringTier?: SloBurnTier | null;
  readonly estimatedExhaustionHours?: number | null;
}

export interface MaintenanceSuppressionInput {
  readonly inMaintenanceWindow?: boolean;
  readonly activeWindowIds?: readonly string[];
  readonly activeWindowTitles?: readonly string[];
  readonly maintenanceEndsAt?: Date | string | null;
  readonly excludedMaintenanceProbesCount?: number;
}

export interface ReleaseFreezePolicyOptions {
  readonly minRemainingBudgetPct?: number;
  readonly canaryBudgetBufferPct?: number;
  readonly canaryRemainingBudgetPct?: number;
  readonly resumeRemainingBudgetPct?: number;
  readonly sloWindowDays?: number;
  readonly fastBurnFreezeThreshold?: number;
  readonly slowBurnCanaryThreshold?: number;
  readonly slowBurnFreezeThreshold?: number;
  readonly imminentExhaustionFreezeHours?: number;
  readonly imminentExhaustionCanaryHours?: number;
  readonly highRiskBudgetMultiplier?: number;
  readonly highRiskMinorIncidentThreshold?: number;
  readonly standardMinorIncidentCanaryThreshold?: number;
  readonly suppressFreezeDuringMaintenance?: boolean;
  readonly suppressCriticalIncidentsDuringMaintenance?: boolean;
  readonly blockDeployDuringMaintenanceWhenUnsuppressed?: boolean;
}

export interface ReleaseFreezeEvaluationInput {
  readonly endpointId?: string;
  readonly evaluationTime?: Date;
  readonly tier?: DeploymentRiskTier;
  readonly emergencyHotfixOverride?: boolean;
  readonly remainingBudgetPct?: number;
  readonly sloReport?: SloReport;
  readonly burnReport?: MultiWindowBurnReport;
  readonly burnInput?: MultiWindowBurnInput;
  readonly openIncidents?: Partial<OpenIncidentSeverityCounts>;
  readonly incidents?: readonly (Incident | ReleaseIncidentSignal)[];
  readonly circuitState?: CircuitBreakerState;
  readonly circuitCooldownRemainingSeconds?: number;
  readonly maintenance?: MaintenanceSuppressionInput;
  readonly maintenanceWindows?: readonly MaintenanceWindow[];
  readonly inMaintenanceWindow?: boolean;
  readonly policy?: ReleaseFreezePolicyOptions;
}

export interface MultiWindowBurnProjection {
  readonly fastBurnRate: number;
  readonly slowBurnRate: number;
  readonly ticketBurnRate: number;
  readonly sustainedBurnRate: number;
  readonly peakBurnRate: number;
  readonly isFastBurnFiring: boolean;
  readonly isSlowBurnFiring: boolean;
  readonly isBurnFiring: boolean;
  readonly highestFiringTier: SloBurnTier | null;
  readonly projectedExhaustionHours: number | null;
  readonly projectedExhaustionMinutes: number | null;
}

export interface BudgetRegenerationProjection {
  readonly remainingBudgetPct: number;
  readonly effectiveFreezeThresholdPct: number;
  readonly effectiveCanaryThresholdPct: number;
  readonly resumeThresholdPct: number;
  readonly budgetDeficitToResumePct: number;
  readonly sloWindowDays: number;
  readonly complianceMinutes: number;
  readonly ongoingBurnRate: number;
  readonly netRegenerationPctPerHour: number;
  readonly zeroBurnRecoveryMinutes: number;
  readonly estimatedUnfreezeEtaMinutes: number | null;
}

export interface MaintenanceSuppressionStatus {
  readonly inActiveMaintenanceWindow: boolean;
  readonly suppressionEnabled: boolean;
  readonly suppressionApplied: boolean;
  readonly activeWindowIds: readonly string[];
  readonly activeWindowTitles: readonly string[];
  readonly maintenanceEndsAt: string | null;
  readonly excludedMaintenanceProbesCount: number;
  readonly suppressedSignals: readonly ReleaseFreezeRationaleCode[];
}

export interface RequiredOverrideApproval {
  readonly role: ReleaseOverrideApprovalRole;
  readonly minApprovers: number;
  readonly reason: string;
}

export interface ReleaseOverridePolicySummary {
  readonly overrideEligible: boolean;
  readonly overrideApplied: boolean;
  readonly preOverridePosture: ReleaseDeploymentPosture;
  readonly finalPosture: ReleaseDeploymentPosture;
  readonly requiredApprovalCount: number;
  readonly requiredApprovals: readonly RequiredOverrideApproval[];
  readonly advisoryNote: string;
}

export interface ReleaseFreezeDecisionSignal {
  readonly code: ReleaseFreezeRationaleCode;
  readonly postureImpact: ReleaseDeploymentPosture;
  readonly suppressed: boolean;
  readonly message: string;
}

export interface ReleaseFreezeEvaluationReport {
  readonly endpointId: string | null;
  readonly evaluatedAt: string;
  readonly tier: DeploymentRiskTier;
  readonly posture: ReleaseDeploymentPosture;
  readonly deploymentAllowed: boolean;
  readonly canaryRequired: boolean;
  readonly freezeActive: boolean;
  readonly remainingBudgetPct: number;
  readonly effectiveThresholds: {
    readonly freezeBelowBudgetPct: number;
    readonly canaryBelowBudgetPct: number;
    readonly resumeAboveBudgetPct: number;
    readonly fastBurnFreezeThreshold: number;
    readonly slowBurnCanaryThreshold: number;
    readonly slowBurnFreezeThreshold: number;
    readonly imminentExhaustionFreezeHours: number;
    readonly imminentExhaustionCanaryHours: number;
  };
  readonly burnProjection: MultiWindowBurnProjection;
  readonly regenerationProjection: BudgetRegenerationProjection;
  readonly estimatedUnfreezeEtaMinutes: number | null;
  readonly openIncidents: OpenIncidentBreakdown;
  readonly circuitBreaker: {
    readonly state: CircuitBreakerState;
    readonly cooldownRemainingSeconds: number | null;
  };
  readonly maintenanceStatus: MaintenanceSuppressionStatus;
  readonly overridePolicy: ReleaseOverridePolicySummary;
  readonly rationaleCodes: readonly ReleaseFreezeRationaleCode[];
  readonly signals: readonly ReleaseFreezeDecisionSignal[];
  readonly summary: string;
  readonly recommendedActions: readonly string[];
}

interface ResolvedPolicy {
  readonly minRemainingBudgetPct: number;
  readonly canaryRemainingBudgetPct: number;
  readonly resumeRemainingBudgetPct?: number;
  readonly sloWindowDays: number;
  readonly fastBurnFreezeThreshold: number;
  readonly slowBurnCanaryThreshold: number;
  readonly slowBurnFreezeThreshold: number;
  readonly imminentExhaustionFreezeHours: number;
  readonly imminentExhaustionCanaryHours: number;
  readonly highRiskBudgetMultiplier: number;
  readonly highRiskMinorIncidentThreshold: number;
  readonly standardMinorIncidentCanaryThreshold: number;
  readonly suppressFreezeDuringMaintenance: boolean;
  readonly suppressCriticalIncidentsDuringMaintenance: boolean;
  readonly blockDeployDuringMaintenanceWhenUnsuppressed: boolean;
}

interface EffectiveThresholds {
  readonly freezeBelowBudgetPct: number;
  readonly canaryBelowBudgetPct: number;
  readonly resumeAboveBudgetPct: number;
}

const VALID_TIERS: ReadonlySet<DeploymentRiskTier> = new Set([
  'STANDARD',
  'HIGH_RISK',
  'EMERGENCY_HOTFIX',
]);

const VALID_CIRCUIT_STATES: ReadonlySet<CircuitBreakerState> = new Set([
  'CLOSED',
  'OPEN',
  'HALF_OPEN',
]);

const DEFAULT_MIN_REMAINING_BUDGET_PCT = 10;
const DEFAULT_CANARY_BUFFER_PCT = 15;
const DEFAULT_SLO_WINDOW_DAYS = 30;
const DEFAULT_FAST_BURN_FREEZE_THRESHOLD = 14.4;
const DEFAULT_SLOW_BURN_CANARY_THRESHOLD = 3.0;
const DEFAULT_SLOW_BURN_FREEZE_THRESHOLD = 6.0;
const DEFAULT_EXHAUSTION_FREEZE_HOURS = 6;
const DEFAULT_EXHAUSTION_CANARY_HOURS = 24;
const DEFAULT_HIGH_RISK_MULTIPLIER = 1.5;
const DEFAULT_HIGH_RISK_MINOR_THRESHOLD = 1;
const DEFAULT_STANDARD_MINOR_THRESHOLD = 3;
const MINUTES_PER_DAY = 1440;

const POSTURE_RANK: Readonly<Record<ReleaseDeploymentPosture, number>> = {
  ALLOW: 0,
  CANARY_ONLY: 1,
  FREEZE: 2,
};

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function assertNonNegativeInteger(value: unknown, fieldName: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0
  ) {
    throw new Error(`${fieldName} must be an integer >= 0`);
  }
  return value;
}

function assertNonNegativeFinite(value: unknown, fieldName: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0
  ) {
    throw new Error(`${fieldName} must be a finite number >= 0`);
  }
  return value;
}

function assertPercentage(value: unknown, fieldName: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 100
  ) {
    throw new Error(`${fieldName} must be a finite percentage in [0, 100]`);
  }
  return value;
}

function parseOptionalDate(
  value: Date | string | null | undefined,
  fieldName: string
): Date | null {
  if (value === undefined || value === null) {
    return null;
  }
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    throw new Error(`${fieldName} must be a valid Date or ISO string`);
  }
  return parsed;
}

function maxPosture(
  a: ReleaseDeploymentPosture,
  b: ReleaseDeploymentPosture
): ReleaseDeploymentPosture {
  return POSTURE_RANK[a] >= POSTURE_RANK[b] ? a : b;
}

/**
 * Pure helper validating and normalizing policy options into concrete thresholds.
 */
export function resolveReleaseFreezePolicy(
  options: ReleaseFreezePolicyOptions = {}
): ResolvedPolicy {
  if (options === null || typeof options !== 'object') {
    throw new Error('policy must be an object');
  }

  const minRemainingBudgetPct =
    options.minRemainingBudgetPct !== undefined
      ? assertPercentage(options.minRemainingBudgetPct, 'policy.minRemainingBudgetPct')
      : DEFAULT_MIN_REMAINING_BUDGET_PCT;

  const hasExplicitMinOnly =
    options.minRemainingBudgetPct !== undefined &&
    options.canaryBudgetBufferPct === undefined &&
    options.canaryRemainingBudgetPct === undefined;

  const canaryBudgetBufferPct =
    options.canaryBudgetBufferPct !== undefined
      ? assertPercentage(options.canaryBudgetBufferPct, 'policy.canaryBudgetBufferPct')
      : hasExplicitMinOnly
        ? 0
        : DEFAULT_CANARY_BUFFER_PCT;

  const canaryRemainingBudgetPct =
    options.canaryRemainingBudgetPct !== undefined
      ? assertPercentage(
          options.canaryRemainingBudgetPct,
          'policy.canaryRemainingBudgetPct'
        )
      : Math.min(100, round2(minRemainingBudgetPct + canaryBudgetBufferPct));

  if (canaryRemainingBudgetPct < minRemainingBudgetPct) {
    throw new Error(
      'policy.canaryRemainingBudgetPct must be >= policy.minRemainingBudgetPct'
    );
  }

  const resumeRemainingBudgetPct =
    options.resumeRemainingBudgetPct !== undefined
      ? assertPercentage(
          options.resumeRemainingBudgetPct,
          'policy.resumeRemainingBudgetPct'
        )
      : undefined;

  const sloWindowDays = options.sloWindowDays ?? DEFAULT_SLO_WINDOW_DAYS;
  if (!Number.isFinite(sloWindowDays) || sloWindowDays < 1) {
    throw new Error('policy.sloWindowDays must be a finite number >= 1');
  }

  const fastBurnFreezeThreshold =
    options.fastBurnFreezeThreshold ?? DEFAULT_FAST_BURN_FREEZE_THRESHOLD;
  if (!Number.isFinite(fastBurnFreezeThreshold) || fastBurnFreezeThreshold <= 0) {
    throw new Error('policy.fastBurnFreezeThreshold must be a finite number > 0');
  }

  const slowBurnCanaryThreshold =
    options.slowBurnCanaryThreshold ?? DEFAULT_SLOW_BURN_CANARY_THRESHOLD;
  if (!Number.isFinite(slowBurnCanaryThreshold) || slowBurnCanaryThreshold <= 0) {
    throw new Error('policy.slowBurnCanaryThreshold must be a finite number > 0');
  }

  const slowBurnFreezeThreshold =
    options.slowBurnFreezeThreshold ?? DEFAULT_SLOW_BURN_FREEZE_THRESHOLD;
  if (
    !Number.isFinite(slowBurnFreezeThreshold) ||
    slowBurnFreezeThreshold < slowBurnCanaryThreshold
  ) {
    throw new Error(
      'policy.slowBurnFreezeThreshold must be >= policy.slowBurnCanaryThreshold'
    );
  }

  const imminentExhaustionFreezeHours =
    options.imminentExhaustionFreezeHours ?? DEFAULT_EXHAUSTION_FREEZE_HOURS;
  if (
    !Number.isFinite(imminentExhaustionFreezeHours) ||
    imminentExhaustionFreezeHours <= 0
  ) {
    throw new Error(
      'policy.imminentExhaustionFreezeHours must be a finite number > 0'
    );
  }

  const imminentExhaustionCanaryHours =
    options.imminentExhaustionCanaryHours ?? DEFAULT_EXHAUSTION_CANARY_HOURS;
  if (
    !Number.isFinite(imminentExhaustionCanaryHours) ||
    imminentExhaustionCanaryHours < imminentExhaustionFreezeHours
  ) {
    throw new Error(
      'policy.imminentExhaustionCanaryHours must be >= policy.imminentExhaustionFreezeHours'
    );
  }

  const highRiskBudgetMultiplier =
    options.highRiskBudgetMultiplier ?? DEFAULT_HIGH_RISK_MULTIPLIER;
  if (!Number.isFinite(highRiskBudgetMultiplier) || highRiskBudgetMultiplier < 1) {
    throw new Error('policy.highRiskBudgetMultiplier must be a finite number >= 1');
  }

  const highRiskMinorIncidentThreshold =
    options.highRiskMinorIncidentThreshold ?? DEFAULT_HIGH_RISK_MINOR_THRESHOLD;
  if (
    !Number.isInteger(highRiskMinorIncidentThreshold) ||
    highRiskMinorIncidentThreshold < 1
  ) {
    throw new Error('policy.highRiskMinorIncidentThreshold must be an integer >= 1');
  }

  const standardMinorIncidentCanaryThreshold =
    options.standardMinorIncidentCanaryThreshold ?? DEFAULT_STANDARD_MINOR_THRESHOLD;
  if (
    !Number.isInteger(standardMinorIncidentCanaryThreshold) ||
    standardMinorIncidentCanaryThreshold < 1
  ) {
    throw new Error(
      'policy.standardMinorIncidentCanaryThreshold must be an integer >= 1'
    );
  }

  return {
    minRemainingBudgetPct,
    canaryRemainingBudgetPct,
    resumeRemainingBudgetPct,
    sloWindowDays,
    fastBurnFreezeThreshold,
    slowBurnCanaryThreshold,
    slowBurnFreezeThreshold,
    imminentExhaustionFreezeHours,
    imminentExhaustionCanaryHours,
    highRiskBudgetMultiplier,
    highRiskMinorIncidentThreshold,
    standardMinorIncidentCanaryThreshold,
    suppressFreezeDuringMaintenance: options.suppressFreezeDuringMaintenance ?? true,
    suppressCriticalIncidentsDuringMaintenance:
      options.suppressCriticalIncidentsDuringMaintenance ?? false,
    blockDeployDuringMaintenanceWhenUnsuppressed:
      options.blockDeployDuringMaintenanceWhenUnsuppressed ?? true,
  };
}

/**
 * Pure helper normalizing open incidents into `CRITICAL | MAJOR | MINOR` counts.
 * Supports both domain `Incident` severity (`CRITICAL | WARNING | INFO`) and
 * explicit `CRITICAL | MAJOR | MINOR` severity values.
 */
export function countOpenIncidentsBySeverity(
  incidents: readonly (Incident | ReleaseIncidentSignal)[] = [],
  endpointId?: string | null
): OpenIncidentBreakdown {
  let critical = 0;
  let major = 0;
  let minor = 0;
  const blockingIncidentIds: string[] = [];

  for (const incident of incidents) {
    if (
      endpointId &&
      incident.endpointId !== undefined &&
      incident.endpointId !== endpointId
    ) {
      continue;
    }

    const isOpen =
      incident.status === 'OPEN' || incident.status === 'INVESTIGATING';
    if (!isOpen) {
      continue;
    }

    if (incident.id) {
      blockingIncidentIds.push(incident.id);
    }

    if (incident.severity === 'CRITICAL') {
      critical += 1;
    } else if (incident.severity === 'MAJOR' || incident.severity === 'WARNING') {
      major += 1;
    } else {
      minor += 1;
    }
  }

  return {
    critical,
    major,
    minor,
    total: critical + major + minor,
    blockingIncidentIds: Object.freeze(blockingIncidentIds),
  };
}

function resolveOpenIncidentCounts(
  input: ReleaseFreezeEvaluationInput,
  endpointId: string | null
): OpenIncidentBreakdown {
  if (input.openIncidents !== undefined) {
    if (input.openIncidents === null || typeof input.openIncidents !== 'object') {
      throw new Error('openIncidents must be an object');
    }
    const critical =
      input.openIncidents.critical !== undefined
        ? assertNonNegativeInteger(
            input.openIncidents.critical,
            'openIncidents.critical'
          )
        : 0;
    const major =
      input.openIncidents.major !== undefined
        ? assertNonNegativeInteger(input.openIncidents.major, 'openIncidents.major')
        : 0;
    const minor =
      input.openIncidents.minor !== undefined
        ? assertNonNegativeInteger(input.openIncidents.minor, 'openIncidents.minor')
        : 0;

    return {
      critical,
      major,
      minor,
      total: critical + major + minor,
      blockingIncidentIds: Object.freeze([]),
    };
  }

  if (input.incidents !== undefined) {
    return countOpenIncidentsBySeverity(input.incidents, endpointId);
  }

  return {
    critical: 0,
    major: 0,
    minor: 0,
    total: 0,
    blockingIncidentIds: Object.freeze([]),
  };
}

/**
 * Pure helper computing multi-window burn-rate exhaustion projections from either
 * a `MultiWindowBurnReport` or explicit burn-rate snapshot inputs.
 */
export function projectMultiWindowBurnExhaustion(params: {
  readonly remainingBudgetPct: number;
  readonly sloWindowDays: number;
  readonly sloReport?: SloReport;
  readonly burnReport?: MultiWindowBurnReport;
  readonly burnInput?: MultiWindowBurnInput;
  readonly fastBurnFreezeThreshold: number;
  readonly slowBurnFreezeThreshold: number;
}): MultiWindowBurnProjection {
  const {
    remainingBudgetPct,
    sloWindowDays,
    sloReport,
    burnReport,
    burnInput,
    fastBurnFreezeThreshold,
    slowBurnFreezeThreshold,
  } = params;

  if (burnInput) {
    if (burnInput.fastBurnRate !== undefined) {
      assertNonNegativeFinite(burnInput.fastBurnRate, 'burnInput.fastBurnRate');
    }
    if (burnInput.slowBurnRate !== undefined) {
      assertNonNegativeFinite(burnInput.slowBurnRate, 'burnInput.slowBurnRate');
    }
    if (burnInput.ticketBurnRate !== undefined) {
      assertNonNegativeFinite(burnInput.ticketBurnRate, 'burnInput.ticketBurnRate');
    }
    if (burnInput.sustainedBurnRate !== undefined) {
      assertNonNegativeFinite(
        burnInput.sustainedBurnRate,
        'burnInput.sustainedBurnRate'
      );
    }
    if (
      burnInput.estimatedExhaustionHours !== undefined &&
      burnInput.estimatedExhaustionHours !== null
    ) {
      assertNonNegativeFinite(
        burnInput.estimatedExhaustionHours,
        'burnInput.estimatedExhaustionHours'
      );
    }
  }

  const fastTier = burnReport?.tiers.find((t) => t.tier === 'PAGE_FAST');
  const slowTier = burnReport?.tiers.find((t) => t.tier === 'PAGE_SLOW');
  const ticketTier = burnReport?.tiers.find((t) => t.tier === 'TICKET');

  const fastBurnRate = round2(
    burnInput?.fastBurnRate ??
      (fastTier
        ? Math.max(fastTier.shortWindow.burnRate, fastTier.longWindow.burnRate)
        : 0)
  );
  const slowBurnRate = round2(
    burnInput?.slowBurnRate ??
      (slowTier
        ? Math.max(slowTier.shortWindow.burnRate, slowTier.longWindow.burnRate)
        : 0)
  );
  const ticketBurnRate = round2(
    burnInput?.ticketBurnRate ??
      (ticketTier
        ? Math.max(ticketTier.shortWindow.burnRate, ticketTier.longWindow.burnRate)
        : 0)
  );
  const sustainedBurnRate = round2(
    burnInput?.sustainedBurnRate ?? sloReport?.burnRate ?? 0
  );

  const isFastBurnFiring =
    burnInput?.isFastBurnFiring ??
    (fastTier?.isFiring ||
      Boolean(burnInput?.isBurnFiring && fastBurnRate >= fastBurnFreezeThreshold) ||
      (burnReport === undefined && fastBurnRate >= fastBurnFreezeThreshold));

  const isSlowBurnFiring =
    burnInput?.isSlowBurnFiring ??
    (slowTier?.isFiring ||
      ticketTier?.isFiring ||
      Boolean(burnInput?.isBurnFiring && slowBurnRate >= slowBurnFreezeThreshold) ||
      (burnReport === undefined && slowBurnRate >= slowBurnFreezeThreshold));

  const isBurnFiring = Boolean(
    burnInput?.isBurnFiring ??
      burnReport?.isFiring ??
      (isFastBurnFiring || isSlowBurnFiring)
  );

  const highestFiringTier: SloBurnTier | null =
    burnInput?.highestFiringTier ??
    burnReport?.highestFiringTier ??
    (isFastBurnFiring
      ? 'PAGE_FAST'
      : isSlowBurnFiring
        ? slowBurnRate >= slowBurnFreezeThreshold
          ? 'PAGE_SLOW'
          : 'TICKET'
        : null);

  const peakBurnRate = round2(
    Math.max(fastBurnRate, slowBurnRate, ticketBurnRate, sustainedBurnRate)
  );

  const complianceHours = sloWindowDays * 24;
  let projectedExhaustionHours: number | null = null;

  if (remainingBudgetPct <= 0) {
    projectedExhaustionHours = 0;
  } else if (
    burnInput?.estimatedExhaustionHours !== undefined &&
    burnInput.estimatedExhaustionHours !== null
  ) {
    projectedExhaustionHours = round2(burnInput.estimatedExhaustionHours);
  } else {
    // When multi-window report exists, avoid projecting imminent exhaustion from stale
    // long-window history once short confirmation windows have recovered to 0.
    let activeProjectionBurn = 0;
    if (burnReport) {
      if (burnReport.isFiring) {
        const firingTier = burnReport.tiers.find(
          (t) => t.tier === burnReport.highestFiringTier
        );
        activeProjectionBurn = firingTier?.longWindow.burnRate ?? peakBurnRate;
      } else {
        activeProjectionBurn = Math.max(
          fastTier?.shortWindow.burnRate ?? 0,
          slowTier?.shortWindow.burnRate ?? 0,
          sustainedBurnRate
        );
      }
    } else {
      activeProjectionBurn = Math.max(fastBurnRate, slowBurnRate, sustainedBurnRate);
    }

    if (activeProjectionBurn > 0) {
      projectedExhaustionHours = round2(
        (remainingBudgetPct / 100) * (complianceHours / activeProjectionBurn)
      );
    }
  }

  const projectedExhaustionMinutes =
    projectedExhaustionHours !== null
      ? round2(projectedExhaustionHours * 60)
      : null;

  return {
    fastBurnRate,
    slowBurnRate,
    ticketBurnRate,
    sustainedBurnRate,
    peakBurnRate,
    isFastBurnFiring,
    isSlowBurnFiring,
    isBurnFiring,
    highestFiringTier,
    projectedExhaustionHours,
    projectedExhaustionMinutes,
  };
}

function resolveEffectiveThresholds(
  tier: DeploymentRiskTier,
  policy: ResolvedPolicy
): EffectiveThresholds {
  const freezeBelowBudgetPct =
    tier === 'HIGH_RISK'
      ? Math.min(
          100,
          round2(policy.minRemainingBudgetPct * policy.highRiskBudgetMultiplier)
        )
      : policy.minRemainingBudgetPct;

  const canaryBelowBudgetPct =
    tier === 'HIGH_RISK'
      ? Math.min(
          100,
          Math.max(
            freezeBelowBudgetPct,
            round2(policy.canaryRemainingBudgetPct * policy.highRiskBudgetMultiplier)
          )
        )
      : policy.canaryRemainingBudgetPct;

  const resumeAboveBudgetPct = Math.max(
    freezeBelowBudgetPct,
    policy.resumeRemainingBudgetPct ?? freezeBelowBudgetPct
  );

  return {
    freezeBelowBudgetPct,
    canaryBelowBudgetPct,
    resumeAboveBudgetPct,
  };
}

/**
 * Pure helper estimating minutes until error budget regenerates above the resume threshold
 * across a rolling SLO compliance window (`sloWindowDays * 1440` minutes).
 *
 * Returns `0` if budget already meets/exceeds the resume floor and no freeze is active,
 * a finite positive number of minutes when net regeneration rate is positive (`burnRate < 1x`),
 * or `null` when ongoing burn (`>= 1x`) or an active outage prevents budget recovery.
 */
export function estimateBudgetUnfreezeEtaMinutes(params: {
  readonly remainingBudgetPct: number;
  readonly thresholds: EffectiveThresholds;
  readonly sloWindowDays: number;
  readonly burnProjection: MultiWindowBurnProjection;
  readonly openIncidents: OpenIncidentBreakdown;
  readonly circuitState: CircuitBreakerState;
  readonly circuitCooldownRemainingSeconds: number | null;
  readonly maintenanceSuppressedSignals: ReadonlySet<ReleaseFreezeRationaleCode>;
  readonly preOverridePosture: ReleaseDeploymentPosture;
}): BudgetRegenerationProjection {
  const {
    remainingBudgetPct,
    thresholds,
    sloWindowDays,
    burnProjection,
    openIncidents,
    circuitState,
    circuitCooldownRemainingSeconds,
    maintenanceSuppressedSignals,
    preOverridePosture,
  } = params;

  const complianceMinutes = round2(sloWindowDays * MINUTES_PER_DAY);
  // Ensure 0% remaining budget still projects at least minimal non-zero recovery target
  const effectiveResumeTargetPct =
    remainingBudgetPct <= 0
      ? Math.max(thresholds.resumeAboveBudgetPct, 0.1)
      : thresholds.resumeAboveBudgetPct;

  const budgetDeficitToResumePct = Math.max(
    0,
    round2(effectiveResumeTargetPct - remainingBudgetPct)
  );

  const baselineRegenPctPerMinute = 100 / complianceMinutes;
  const zeroBurnRecoveryMinutes =
    budgetDeficitToResumePct > 0
      ? round2((budgetDeficitToResumePct / 100) * complianceMinutes)
      : 0;

  // Use short/recent rate when fast burn already recovered; otherwise peak active burn.
  const ongoingBurnRate = burnProjection.isBurnFiring
    ? burnProjection.peakBurnRate
    : round2(
        Math.max(
          burnProjection.fastBurnRate,
          burnProjection.sustainedBurnRate
        )
      );

  const netRegenFactor = Math.max(0, 1 - ongoingBurnRate);
  const netRegenerationPctPerHour = round2(
    baselineRegenPctPerMinute * 60 * netRegenFactor
  );

  let estimatedUnfreezeEtaMinutes: number | null = 0;

  if (preOverridePosture !== 'FREEZE') {
    estimatedUnfreezeEtaMinutes = 0;
  } else if (budgetDeficitToResumePct > 0) {
    const hasUnsuppressedCritical =
      openIncidents.critical > 0 &&
      !maintenanceSuppressedSignals.has('OPEN_CRITICAL_INCIDENT');
    const hasUnsuppressedOpenCircuit =
      circuitState === 'OPEN' &&
      !maintenanceSuppressedSignals.has('CIRCUIT_BREAKER_OPEN');

    if (
      burnProjection.isBurnFiring ||
      ongoingBurnRate >= 1 ||
      hasUnsuppressedCritical ||
      hasUnsuppressedOpenCircuit
    ) {
      estimatedUnfreezeEtaMinutes = null;
    } else {
      estimatedUnfreezeEtaMinutes = round2(
        zeroBurnRecoveryMinutes / netRegenFactor
      );
    }
  } else if (
    circuitState === 'OPEN' &&
    !maintenanceSuppressedSignals.has('CIRCUIT_BREAKER_OPEN') &&
    circuitCooldownRemainingSeconds !== null &&
    openIncidents.critical === 0
  ) {
    estimatedUnfreezeEtaMinutes = Math.max(
      1,
      Math.ceil(circuitCooldownRemainingSeconds / 60)
    );
  } else {
    // Freeze is due to ongoing critical incident, firing burn spike, or unknown cooldown.
    estimatedUnfreezeEtaMinutes = null;
  }

  return {
    remainingBudgetPct: round2(remainingBudgetPct),
    effectiveFreezeThresholdPct: thresholds.freezeBelowBudgetPct,
    effectiveCanaryThresholdPct: thresholds.canaryBelowBudgetPct,
    resumeThresholdPct: thresholds.resumeAboveBudgetPct,
    budgetDeficitToResumePct,
    sloWindowDays,
    complianceMinutes,
    ongoingBurnRate,
    netRegenerationPctPerHour,
    zeroBurnRecoveryMinutes,
    estimatedUnfreezeEtaMinutes,
  };
}

/**
 * Pure helper resolving required override approvals and final emergency hotfix posture.
 */
export function determineRequiredOverrideApprovals(params: {
  readonly tier: DeploymentRiskTier;
  readonly emergencyHotfixOverride: boolean;
  readonly preOverridePosture: ReleaseDeploymentPosture;
  readonly activeSignalCodes: ReadonlySet<ReleaseFreezeRationaleCode>;
  readonly maintenanceSuppressedSignals?: ReadonlySet<ReleaseFreezeRationaleCode>;
  readonly openIncidents: OpenIncidentBreakdown;
  readonly circuitState: CircuitBreakerState;
}): ReleaseOverridePolicySummary {
  const {
    tier,
    emergencyHotfixOverride,
    preOverridePosture,
    activeSignalCodes,
    maintenanceSuppressedSignals,
    openIncidents,
    circuitState,
  } = params;

  if (preOverridePosture === 'ALLOW') {
    return {
      overrideEligible: false,
      overrideApplied: false,
      preOverridePosture,
      finalPosture: 'ALLOW',
      requiredApprovalCount: 0,
      requiredApprovals: Object.freeze([]),
      advisoryNote: 'All release safety gates passed; no override approvals required.',
    };
  }

  const approvals: RequiredOverrideApproval[] = [];
  const addedRoles = new Set<ReleaseOverrideApprovalRole>();
  const addApproval = (
    role: ReleaseOverrideApprovalRole,
    minApprovers: number,
    reason: string
  ) => {
    if (!addedRoles.has(role)) {
      addedRoles.add(role);
      approvals.push({ role, minApprovers, reason });
    }
  };

  if (preOverridePosture === 'CANARY_ONLY') {
    if (tier === 'HIGH_RISK') {
      addApproval(
        'SERVICE_OWNER',
        1,
        'High-risk deployment tier requires service-owner sign-off during canary gating.'
      );
      addApproval(
        'SRE_ON_CALL',
        1,
        'High-risk canary rollout requires SRE on-call verification.'
      );
    } else if (
      openIncidents.major > 0 ||
      circuitState === 'HALF_OPEN' ||
      activeSignalCodes.has('MULTI_WINDOW_BURN_SLOW_ELEVATED')
    ) {
      addApproval(
        'SRE_ON_CALL',
        1,
        'Elevated reliability signal requires SRE on-call sign-off for canary promotion.'
      );
    }

    const totalCount = approvals.reduce((sum, item) => sum + item.minApprovers, 0);
    return {
      overrideEligible: false,
      overrideApplied: false,
      preOverridePosture,
      finalPosture: 'CANARY_ONLY',
      requiredApprovalCount: totalCount,
      requiredApprovals: Object.freeze(approvals),
      advisoryNote:
        totalCount > 0
          ? `Canary-only rollout permitted with ${totalCount} required approval(s).`
          : 'Canary-only rollout permitted under standard automated progressive verification.',
    };
  }

  // preOverridePosture === 'FREEZE'
  addApproval(
    'SRE_ON_CALL',
    1,
    'Primary SRE on-call must acknowledge error-budget or reliability freeze state.'
  );
  addApproval(
    'SERVICE_OWNER',
    1,
    'Service owner must confirm blast-radius mitigation and rollback plan.'
  );

  const hasActiveCritical =
    openIncidents.critical > 0 &&
    !maintenanceSuppressedSignals?.has('OPEN_CRITICAL_INCIDENT');
  const hasActiveOpenCircuit =
    circuitState === 'OPEN' &&
    !maintenanceSuppressedSignals?.has('CIRCUIT_BREAKER_OPEN');

  if (hasActiveCritical || hasActiveOpenCircuit) {
    addApproval(
      'INCIDENT_COMMANDER',
      1,
      'Active CRITICAL incident or OPEN circuit breaker requires Incident Commander authorization.'
    );
  }

  if (tier === 'HIGH_RISK') {
    addApproval(
      'ENGINEERING_DIRECTOR',
      1,
      'HIGH_RISK tier deployment under active freeze requires Engineering Director sign-off.'
    );
  }

  const requiredApprovalCount = approvals.reduce(
    (sum, item) => sum + item.minApprovers,
    0
  );
  const overrideApplied =
    tier === 'EMERGENCY_HOTFIX' && emergencyHotfixOverride;
  const finalPosture: ReleaseDeploymentPosture = overrideApplied
    ? 'CANARY_ONLY'
    : 'FREEZE';

  const advisoryNote = overrideApplied
    ? `EMERGENCY_HOTFIX override applied: deployment downgraded from FREEZE to CANARY_ONLY pending ${requiredApprovalCount} required approval(s).`
    : tier === 'EMERGENCY_HOTFIX'
      ? `Deployment frozen: set emergencyHotfixOverride=true with ${requiredApprovalCount} required approval(s) to permit staged canary hotfix.`
      : `Deployment frozen: escalate to tier=EMERGENCY_HOTFIX with emergencyHotfixOverride=true and ${requiredApprovalCount} required approval(s) to permit canary hotfix.`;

  return {
    overrideEligible: true,
    overrideApplied,
    preOverridePosture,
    finalPosture,
    requiredApprovalCount,
    requiredApprovals: Object.freeze(approvals),
    advisoryNote,
  };
}

function evaluateMaintenanceContext(params: {
  readonly input: ReleaseFreezeEvaluationInput;
  readonly endpointId: string | null;
  readonly evaluationTime: Date;
  readonly policy: ResolvedPolicy;
}): {
  readonly inMaintenanceWindow: boolean;
  readonly activeWindowIds: readonly string[];
  readonly activeWindowTitles: readonly string[];
  readonly maintenanceEndsAt: string | null;
  readonly excludedMaintenanceProbesCount: number;
} {
  const { input, endpointId, evaluationTime, policy } = params;
  const maintInput = input.maintenance;

  if (maintInput?.excludedMaintenanceProbesCount !== undefined) {
    assertNonNegativeInteger(
      maintInput.excludedMaintenanceProbesCount,
      'maintenance.excludedMaintenanceProbesCount'
    );
  }

  const explicitEndDate = parseOptionalDate(
    maintInput?.maintenanceEndsAt,
    'maintenance.maintenanceEndsAt'
  );

  const activeWindows = (input.maintenanceWindows ?? []).filter((win) =>
    endpointId !== null
      ? win.containsTimestamp(evaluationTime, endpointId)
      : win.containsTimestamp(evaluationTime)
  );

  const idSet = new Set<string>(maintInput?.activeWindowIds ?? []);
  const titleSet = new Set<string>(maintInput?.activeWindowTitles ?? []);
  let latestEndMs = explicitEndDate ? explicitEndDate.getTime() : -Infinity;

  for (const win of activeWindows) {
    idSet.add(win.id);
    titleSet.add(win.title);
    if (win.endTime.getTime() > latestEndMs) {
      latestEndMs = win.endTime.getTime();
    }
  }

  const inMaintenanceWindow = Boolean(
    input.inMaintenanceWindow ||
      maintInput?.inMaintenanceWindow ||
      activeWindows.length > 0 ||
      idSet.size > 0
  );

  // Validate policy boolean combination even if maintenance inactive
  void policy;

  return {
    inMaintenanceWindow,
    activeWindowIds: Object.freeze(Array.from(idSet)),
    activeWindowTitles: Object.freeze(Array.from(titleSet)),
    maintenanceEndsAt: Number.isFinite(latestEndMs)
      ? new Date(latestEndMs).toISOString()
      : null,
    excludedMaintenanceProbesCount:
      maintInput?.excludedMaintenanceProbesCount ?? 0,
  };
}

type SignalRecorder = (
  code: ReleaseFreezeRationaleCode,
  impact: ReleaseDeploymentPosture,
  message: string,
  suppressibleDuringMaintenance: boolean
) => void;

function evaluateErrorBudgetSignals(
  remainingBudgetPct: number,
  effectiveThresholds: EffectiveThresholds,
  recordSignal: SignalRecorder
): void {
  if (remainingBudgetPct <= 0) {
    recordSignal(
      'ERROR_BUDGET_EXHAUSTED',
      'FREEZE',
      `SLO error budget is completely exhausted (${round2(remainingBudgetPct)}% remaining).`,
      false
    );
  } else if (remainingBudgetPct < effectiveThresholds.freezeBelowBudgetPct) {
    recordSignal(
      'ERROR_BUDGET_BELOW_THRESHOLD',
      'FREEZE',
      `Remaining SLO error budget (${round2(remainingBudgetPct)}%) is below the ${effectiveThresholds.freezeBelowBudgetPct}% freeze threshold.`,
      false
    );
  } else if (remainingBudgetPct < effectiveThresholds.canaryBelowBudgetPct) {
    recordSignal(
      'ERROR_BUDGET_CAUTION_BUFFER',
      'CANARY_ONLY',
      `Remaining SLO error budget (${round2(remainingBudgetPct)}%) is inside the canary caution zone (< ${effectiveThresholds.canaryBelowBudgetPct}%).`,
      false
    );
  }
}

function evaluateBurnRateSignals(
  burnProjection: MultiWindowBurnProjection,
  tier: DeploymentRiskTier,
  policy: ResolvedPolicy,
  recordSignal: SignalRecorder
): void {
  if (
    burnProjection.isFastBurnFiring ||
    burnProjection.fastBurnRate >= policy.fastBurnFreezeThreshold
  ) {
    recordSignal(
      'MULTI_WINDOW_BURN_FAST_FIRING',
      'FREEZE',
      `Fast multi-window burn rate (${burnProjection.fastBurnRate}x) breached >= ${policy.fastBurnFreezeThreshold}x freeze threshold.`,
      true
    );
  } else if (
    burnProjection.isSlowBurnFiring ||
    burnProjection.slowBurnRate >= policy.slowBurnFreezeThreshold
  ) {
    const slowImpact: ReleaseDeploymentPosture =
      tier === 'HIGH_RISK' ? 'FREEZE' : 'CANARY_ONLY';
    recordSignal(
      'MULTI_WINDOW_BURN_SLOW_ELEVATED',
      slowImpact,
      `Sustained multi-window burn rate (${burnProjection.slowBurnRate}x) exceeded >= ${policy.slowBurnFreezeThreshold}x threshold.`,
      true
    );
  } else if (burnProjection.peakBurnRate >= policy.slowBurnCanaryThreshold) {
    recordSignal(
      'MULTI_WINDOW_BURN_SLOW_ELEVATED',
      'CANARY_ONLY',
      `Elevated burn rate (${burnProjection.peakBurnRate}x >= ${policy.slowBurnCanaryThreshold}x) requires canary rollout gating.`,
      true
    );
  }

  const activeBurnConsumption =
    burnProjection.isBurnFiring || burnProjection.peakBurnRate > 1;
  if (activeBurnConsumption && burnProjection.projectedExhaustionHours !== null) {
    if (
      burnProjection.projectedExhaustionHours <=
      policy.imminentExhaustionFreezeHours
    ) {
      recordSignal(
        'IMMINENT_BUDGET_EXHAUSTION',
        'FREEZE',
        `Projected error-budget exhaustion in ${burnProjection.projectedExhaustionHours}h (<= ${policy.imminentExhaustionFreezeHours}h freeze horizon).`,
        true
      );
    } else if (
      burnProjection.projectedExhaustionHours <=
      policy.imminentExhaustionCanaryHours
    ) {
      recordSignal(
        'IMMINENT_BUDGET_EXHAUSTION',
        'CANARY_ONLY',
        `Projected error-budget exhaustion in ${burnProjection.projectedExhaustionHours}h (<= ${policy.imminentExhaustionCanaryHours}h canary guard).`,
        true
      );
    }
  }
}

function evaluateIncidentAndCircuitSignals(
  openIncidents: OpenIncidentBreakdown,
  circuitState: CircuitBreakerState,
  tier: DeploymentRiskTier,
  policy: ResolvedPolicy,
  recordSignal: SignalRecorder
): void {
  if (openIncidents.critical > 0) {
    recordSignal(
      'OPEN_CRITICAL_INCIDENT',
      'FREEZE',
      `${openIncidents.critical} open CRITICAL incident(s) blocking unrestricted production deployments.`,
      policy.suppressCriticalIncidentsDuringMaintenance
    );
  }
  if (openIncidents.major > 0) {
    recordSignal(
      'OPEN_MAJOR_INCIDENT',
      tier === 'HIGH_RISK' ? 'FREEZE' : 'CANARY_ONLY',
      `${openIncidents.major} open MAJOR incident(s) active.`,
      true
    );
  }
  const minorThreshold =
    tier === 'HIGH_RISK'
      ? policy.highRiskMinorIncidentThreshold
      : policy.standardMinorIncidentCanaryThreshold;
  if (openIncidents.minor >= minorThreshold) {
    recordSignal(
      'OPEN_MINOR_INCIDENTS_ELEVATED',
      'CANARY_ONLY',
      `${openIncidents.minor} open MINOR incident(s) reached ${tier} canary threshold (${minorThreshold}).`,
      true
    );
  }

  if (circuitState === 'OPEN') {
    recordSignal(
      'CIRCUIT_BREAKER_OPEN',
      'FREEZE',
      'Endpoint circuit breaker is OPEN due to recent availability or burn-rate trips.',
      true
    );
  } else if (circuitState === 'HALF_OPEN') {
    recordSignal(
      'CIRCUIT_BREAKER_HALF_OPEN',
      tier === 'HIGH_RISK' ? 'FREEZE' : 'CANARY_ONLY',
      'Endpoint circuit breaker is HALF_OPEN awaiting canary recovery verification.',
      true
    );
  }
}

/**
 * Pure top-level evaluation function for the SLO Error-Budget Deployment Freeze Policy Engine.
 */
export function evaluateReleaseFreezePolicy(
  input: ReleaseFreezeEvaluationInput
): ReleaseFreezeEvaluationReport {
  if (input === null || typeof input !== 'object') {
    throw new Error('ReleaseFreezeEvaluationInput must be an object');
  }

  const evaluationTime = input.evaluationTime ?? new Date();
  if (
    !(evaluationTime instanceof Date) ||
    !Number.isFinite(evaluationTime.getTime())
  ) {
    throw new Error('evaluationTime must be a valid Date');
  }

  const tier: DeploymentRiskTier = input.tier ?? 'STANDARD';
  if (!VALID_TIERS.has(tier)) {
    throw new Error(
      `tier must be one of STANDARD, HIGH_RISK, EMERGENCY_HOTFIX (received "${String(tier)}")`
    );
  }

  const emergencyHotfixOverride = input.emergencyHotfixOverride ?? false;
  if (typeof emergencyHotfixOverride !== 'boolean') {
    throw new Error('emergencyHotfixOverride must be a boolean');
  }
  if (emergencyHotfixOverride && tier !== 'EMERGENCY_HOTFIX') {
    throw new Error(
      'emergencyHotfixOverride is only allowed when tier is EMERGENCY_HOTFIX'
    );
  }

  const policy = resolveReleaseFreezePolicy(input.policy);
  const endpointId = input.endpointId?.trim() || null;

  const remainingBudgetPct =
    input.remainingBudgetPct !== undefined
      ? assertPercentage(input.remainingBudgetPct, 'remainingBudgetPct')
      : input.sloReport !== undefined
        ? assertPercentage(
            input.sloReport.remainingBudgetPercentage,
            'sloReport.remainingBudgetPercentage'
          )
        : 100;

  const circuitState: CircuitBreakerState = input.circuitState ?? 'CLOSED';
  if (!VALID_CIRCUIT_STATES.has(circuitState)) {
    throw new Error(
      `circuitState must be CLOSED, OPEN, or HALF_OPEN (received "${String(circuitState)}")`
    );
  }

  const circuitCooldownRemainingSeconds =
    input.circuitCooldownRemainingSeconds !== undefined
      ? assertNonNegativeFinite(
          input.circuitCooldownRemainingSeconds,
          'circuitCooldownRemainingSeconds'
        )
      : null;

  const openIncidents = resolveOpenIncidentCounts(input, endpointId);
  const effectiveThresholds = resolveEffectiveThresholds(tier, policy);

  const burnProjection = projectMultiWindowBurnExhaustion({
    remainingBudgetPct,
    sloWindowDays: policy.sloWindowDays,
    sloReport: input.sloReport,
    burnReport: input.burnReport,
    burnInput: input.burnInput,
    fastBurnFreezeThreshold: policy.fastBurnFreezeThreshold,
    slowBurnFreezeThreshold: policy.slowBurnFreezeThreshold,
  });

  const maintContext = evaluateMaintenanceContext({
    input,
    endpointId,
    evaluationTime,
    policy,
  });

  const signals: ReleaseFreezeDecisionSignal[] = [];
  const suppressedSignalCodes = new Set<ReleaseFreezeRationaleCode>();

  const recordSignal: SignalRecorder = (
    code,
    impact,
    message,
    suppressibleDuringMaintenance
  ) => {
    const suppressed =
      suppressibleDuringMaintenance &&
      maintContext.inMaintenanceWindow &&
      policy.suppressFreezeDuringMaintenance;

    signals.push({
      code,
      postureImpact: impact,
      suppressed,
      message,
    });

    if (suppressed) {
      suppressedSignalCodes.add(code);
    }
  };

  evaluateErrorBudgetSignals(remainingBudgetPct, effectiveThresholds, recordSignal);
  evaluateBurnRateSignals(burnProjection, tier, policy, recordSignal);
  evaluateIncidentAndCircuitSignals(
    openIncidents,
    circuitState,
    tier,
    policy,
    recordSignal
  );

  // Active maintenance suppression or hold
  if (maintContext.inMaintenanceWindow) {
    if (policy.suppressFreezeDuringMaintenance) {
      signals.push({
        code: 'ACTIVE_MAINTENANCE_SUPPRESSION',
        postureImpact: 'ALLOW',
        suppressed: false,
        message:
          suppressedSignalCodes.size > 0
            ? `Active maintenance window suppressed ${suppressedSignalCodes.size} operational freeze signal(s).`
            : 'Active maintenance window verified; planned maintenance telemetry excluded from freeze triggers.',
      });
    } else if (policy.blockDeployDuringMaintenanceWhenUnsuppressed) {
      recordSignal(
        'MAINTENANCE_CHANGE_HOLD',
        tier === 'HIGH_RISK' ? 'FREEZE' : 'CANARY_ONLY',
        'Active maintenance window restricts unsuppressed deployments.',
        false
      );
    }
  }

  const preOverridePosture: ReleaseDeploymentPosture = signals.reduce<ReleaseDeploymentPosture>(
    (acc, signal) => (signal.suppressed ? acc : maxPosture(acc, signal.postureImpact)),
    'ALLOW'
  );

  // Track if HIGH_RISK tier tightened thresholds or posture
  if (tier === 'HIGH_RISK') {
    const standardThresholds = resolveEffectiveThresholds('STANDARD', policy);
    const tightenedBudget =
      effectiveThresholds.freezeBelowBudgetPct >
        standardThresholds.freezeBelowBudgetPct &&
      remainingBudgetPct < effectiveThresholds.freezeBelowBudgetPct;
    const tightenedSignals =
      (openIncidents.major > 0 && !suppressedSignalCodes.has('OPEN_MAJOR_INCIDENT')) ||
      (circuitState === 'HALF_OPEN' &&
        !suppressedSignalCodes.has('CIRCUIT_BREAKER_HALF_OPEN')) ||
      (openIncidents.minor >= policy.highRiskMinorIncidentThreshold &&
        openIncidents.minor < policy.standardMinorIncidentCanaryThreshold &&
        !suppressedSignalCodes.has('OPEN_MINOR_INCIDENTS_ELEVATED'));

    if (tightenedBudget || tightenedSignals || preOverridePosture !== 'ALLOW') {
      signals.push({
        code: 'HIGH_RISK_TIER_TIGHTENING',
        postureImpact: preOverridePosture,
        suppressed: false,
        message: `HIGH_RISK tier enforced stricter budget floor (${effectiveThresholds.freezeBelowBudgetPct}%) and incident/circuit guards.`,
      });
    }
  }

  const activeSignalCodes = new Set<ReleaseFreezeRationaleCode>(
    signals.filter((s) => !s.suppressed).map((s) => s.code)
  );

  const overridePolicy = determineRequiredOverrideApprovals({
    tier,
    emergencyHotfixOverride,
    preOverridePosture,
    activeSignalCodes,
    maintenanceSuppressedSignals: suppressedSignalCodes,
    openIncidents,
    circuitState,
  });

  if (overridePolicy.overrideApplied) {
    signals.push({
      code: 'EMERGENCY_HOTFIX_OVERRIDE_APPLIED',
      postureImpact: 'CANARY_ONLY',
      suppressed: false,
      message: overridePolicy.advisoryNote,
    });
  } else if (
    tier === 'EMERGENCY_HOTFIX' &&
    preOverridePosture === 'FREEZE' &&
    !emergencyHotfixOverride
  ) {
    signals.push({
      code: 'EMERGENCY_HOTFIX_APPROVAL_REQUIRED',
      postureImpact: 'FREEZE',
      suppressed: false,
      message: overridePolicy.advisoryNote,
    });
  }

  if (signals.length === 0) {
    signals.push({
      code: 'ALL_GATES_HEALTHY',
      postureImpact: 'ALLOW',
      suppressed: false,
      message: `Error budget (${round2(remainingBudgetPct)}%), burn rate (${burnProjection.peakBurnRate}x), incidents, and circuit breaker are healthy.`,
    });
  }

  const regenerationProjection = estimateBudgetUnfreezeEtaMinutes({
    remainingBudgetPct,
    thresholds: effectiveThresholds,
    sloWindowDays: policy.sloWindowDays,
    burnProjection,
    openIncidents,
    circuitState,
    circuitCooldownRemainingSeconds,
    maintenanceSuppressedSignals: suppressedSignalCodes,
    preOverridePosture,
  });

  const finalPosture = overridePolicy.finalPosture;
  const rationaleCodes = Array.from(new Set(signals.map((s) => s.code)));

  const maintenanceStatus: MaintenanceSuppressionStatus = {
    inActiveMaintenanceWindow: maintContext.inMaintenanceWindow,
    suppressionEnabled: policy.suppressFreezeDuringMaintenance,
    suppressionApplied:
      maintContext.inMaintenanceWindow &&
      policy.suppressFreezeDuringMaintenance &&
      suppressedSignalCodes.size > 0,
    activeWindowIds: maintContext.activeWindowIds,
    activeWindowTitles: maintContext.activeWindowTitles,
    maintenanceEndsAt: maintContext.maintenanceEndsAt,
    excludedMaintenanceProbesCount: maintContext.excludedMaintenanceProbesCount,
    suppressedSignals: Object.freeze(Array.from(suppressedSignalCodes)),
  };

  const recommendedActions = buildRecommendedActions({
    finalPosture,
    overridePolicy,
    regenerationProjection,
    openIncidents,
    circuitState,
    burnProjection,
    maintenanceStatus,
  });

  const summary = buildEvaluationSummary({
    finalPosture,
    tier,
    remainingBudgetPct,
    burnProjection,
    openIncidents,
    regenerationProjection,
    overridePolicy,
    maintenanceStatus,
  });

  return {
    endpointId,
    evaluatedAt: evaluationTime.toISOString(),
    tier,
    posture: finalPosture,
    deploymentAllowed: finalPosture !== 'FREEZE',
    canaryRequired: finalPosture === 'CANARY_ONLY',
    freezeActive: finalPosture === 'FREEZE',
    remainingBudgetPct: round2(remainingBudgetPct),
    effectiveThresholds: {
      freezeBelowBudgetPct: effectiveThresholds.freezeBelowBudgetPct,
      canaryBelowBudgetPct: effectiveThresholds.canaryBelowBudgetPct,
      resumeAboveBudgetPct: effectiveThresholds.resumeAboveBudgetPct,
      fastBurnFreezeThreshold: policy.fastBurnFreezeThreshold,
      slowBurnCanaryThreshold: policy.slowBurnCanaryThreshold,
      slowBurnFreezeThreshold: policy.slowBurnFreezeThreshold,
      imminentExhaustionFreezeHours: policy.imminentExhaustionFreezeHours,
      imminentExhaustionCanaryHours: policy.imminentExhaustionCanaryHours,
    },
    burnProjection,
    regenerationProjection,
    estimatedUnfreezeEtaMinutes:
      regenerationProjection.estimatedUnfreezeEtaMinutes,
    openIncidents,
    circuitBreaker: {
      state: circuitState,
      cooldownRemainingSeconds: circuitCooldownRemainingSeconds,
    },
    maintenanceStatus,
    overridePolicy,
    rationaleCodes: Object.freeze(rationaleCodes),
    signals: Object.freeze(signals),
    summary,
    recommendedActions: Object.freeze(recommendedActions),
  };
}

function buildRecommendedActions(params: {
  readonly finalPosture: ReleaseDeploymentPosture;
  readonly overridePolicy: ReleaseOverridePolicySummary;
  readonly regenerationProjection: BudgetRegenerationProjection;
  readonly openIncidents: OpenIncidentBreakdown;
  readonly circuitState: CircuitBreakerState;
  readonly burnProjection: MultiWindowBurnProjection;
  readonly maintenanceStatus: MaintenanceSuppressionStatus;
}): string[] {
  const {
    finalPosture,
    overridePolicy,
    regenerationProjection,
    openIncidents,
    circuitState,
    burnProjection,
    maintenanceStatus,
  } = params;

  const actions: string[] = [];

  if (finalPosture === 'ALLOW') {
    if (maintenanceStatus.suppressionApplied) {
      actions.push(
        `Maintenance suppression active (${maintenanceStatus.suppressedSignals.join(', ')} suppressed); re-evaluate after maintenance completes.`
      );
    } else {
      actions.push('Proceed with standard rollout and monitor post-deploy SLI burn.');
    }
    return actions;
  }

  if (openIncidents.critical > 0) {
    actions.push(
      `Resolve ${openIncidents.critical} open CRITICAL incident(s) before resuming standard releases.`
    );
  } else if (openIncidents.major > 0) {
    actions.push(
      `Monitor or resolve ${openIncidents.major} open MAJOR incident(s) while gating changes through canary verification.`
    );
  }

  if (circuitState === 'OPEN') {
    actions.push(
      'Wait for endpoint circuit breaker cooldown and HALF_OPEN canary recovery before unfreezing.'
    );
  } else if (circuitState === 'HALF_OPEN') {
    actions.push(
      'Complete HALF_OPEN canary probes until circuit breaker recovers to CLOSED.'
    );
  }

  if (burnProjection.isBurnFiring || burnProjection.peakBurnRate >= 3) {
    actions.push(
      `Halt non-mitigating changes until burn rate (${burnProjection.peakBurnRate}x) stabilizes below 1.0x.`
    );
  }

  if (regenerationProjection.budgetDeficitToResumePct > 0) {
    if (regenerationProjection.estimatedUnfreezeEtaMinutes !== null) {
      actions.push(
        `Allow ~${regenerationProjection.estimatedUnfreezeEtaMinutes} min for error budget (+${regenerationProjection.budgetDeficitToResumePct}%) to regenerate above ${regenerationProjection.resumeThresholdPct}%.`
      );
    } else {
      actions.push(
        `Stabilize active burn (${regenerationProjection.ongoingBurnRate}x); once errors cease, ${regenerationProjection.zeroBurnRecoveryMinutes} min is needed to regenerate above ${regenerationProjection.resumeThresholdPct}%.`
      );
    }
  }

  if (overridePolicy.requiredApprovalCount > 0) {
    const roles = overridePolicy.requiredApprovals
      .map((a) => `${a.role} x${a.minApprovers}`)
      .join(', ');
    actions.push(
      overridePolicy.overrideApplied
        ? `Verify emergency canary approvals (${roles}) and monitor canary error rate closely.`
        : `To ship an emergency mitigation hotfix, obtain [${roles}] approval(s) with EMERGENCY_HOTFIX override.`
    );
  }

  if (actions.length === 0 && finalPosture === 'CANARY_ONLY') {
    actions.push(
      'Gate deployment behind progressive canary rollout and verify error-budget burn stays <= 1.0x.'
    );
  }

  return actions;
}

function buildEvaluationSummary(params: {
  readonly finalPosture: ReleaseDeploymentPosture;
  readonly tier: DeploymentRiskTier;
  readonly remainingBudgetPct: number;
  readonly burnProjection: MultiWindowBurnProjection;
  readonly openIncidents: OpenIncidentBreakdown;
  readonly regenerationProjection: BudgetRegenerationProjection;
  readonly overridePolicy: ReleaseOverridePolicySummary;
  readonly maintenanceStatus: MaintenanceSuppressionStatus;
}): string {
  const {
    finalPosture,
    tier,
    remainingBudgetPct,
    burnProjection,
    openIncidents,
    regenerationProjection,
    overridePolicy,
    maintenanceStatus,
  } = params;

  const etaLabel =
    regenerationProjection.estimatedUnfreezeEtaMinutes === null
      ? 'ETA=indefinite (active burn/incident)'
      : `unfreezeETA=${regenerationProjection.estimatedUnfreezeEtaMinutes}m`;

  const maintSuffix = maintenanceStatus.suppressionApplied
    ? ' [maintenance suppression active]'
    : '';
  const overrideSuffix = overridePolicy.overrideApplied
    ? ' [EMERGENCY_HOTFIX override -> CANARY_ONLY]'
    : '';

  return `Release posture ${finalPosture} (tier=${tier}): remainingBudget=${round2(remainingBudgetPct)}%, peakBurn=${burnProjection.peakBurnRate}x, openIncidents(C=${openIncidents.critical}/M=${openIncidents.major}/m=${openIncidents.minor}), ${etaLabel}${maintSuffix}${overrideSuffix}.`;
}

/**
 * Pure SRE Domain Service implementing the SLO Error-Budget Deployment Freeze Policy Engine.
 *
 * Evaluates deployment posture (`ALLOW | CANARY_ONLY | FREEZE`) across remaining error-budget %,
 * multi-window burn-rate exhaustion projection, open incident severity counts, circuit-breaker state,
 * active maintenance suppression, and deployment risk tiers (`STANDARD | HIGH_RISK | EMERGENCY_HOTFIX`),
 * computing rolling-window unfreeze ETAs, required override approvals, and deterministic rationale codes.
 */
export class ReleaseFreezePolicyService {
  private readonly defaultPolicy?: ReleaseFreezePolicyOptions;

  constructor(defaultPolicy?: ReleaseFreezePolicyOptions) {
    if (defaultPolicy !== undefined) {
      resolveReleaseFreezePolicy(defaultPolicy);
    }
    this.defaultPolicy = defaultPolicy;
  }

  public static countOpenIncidents(
    incidents: readonly (Incident | ReleaseIncidentSignal)[],
    endpointId?: string | null
  ): OpenIncidentBreakdown {
    return countOpenIncidentsBySeverity(incidents, endpointId);
  }

  public static evaluate(
    input: ReleaseFreezeEvaluationInput
  ): ReleaseFreezeEvaluationReport {
    return evaluateReleaseFreezePolicy(input);
  }

  public evaluate(
    input: ReleaseFreezeEvaluationInput
  ): ReleaseFreezeEvaluationReport {
    const mergedPolicy: ReleaseFreezePolicyOptions | undefined =
      this.defaultPolicy || input.policy
        ? {
            ...this.defaultPolicy,
            ...input.policy,
          }
        : undefined;

    return evaluateReleaseFreezePolicy({
      ...input,
      policy: mergedPolicy,
    });
  }
}
