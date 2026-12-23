import { Endpoint } from '../entities/endpoint.entity';
import { Incident, IncidentSeverity } from '../entities/incident.entity';
import { MaintenanceWindow } from '../entities/maintenance-window.entity';
import {
  CircuitBreakerDecision,
  CircuitBreakerState,
} from './endpoint-circuit-breaker.service';
import { MultiWindowBurnReport } from './multi-window-burn-rate.service';

export type ProbeCadenceMode =
  | 'PAUSED'
  | 'MAINTENANCE_BACKOFF'
  | 'CIRCUIT_OPEN_BACKOFF'
  | 'CIRCUIT_HALF_OPEN_CANARY'
  | 'INCIDENT_TIGHTENED'
  | 'BURN_RATE_TIGHTENED'
  | 'RATE_BUDGET_CLAMPED'
  | 'NOMINAL';

export type ProbeScheduleStrategy =
  | 'ACTIVE_HIGH_FREQUENCY'
  | 'STANDARD_DISPERSED'
  | 'THROTTLED_BY_BUDGET'
  | 'BACKOFF_RELAXED'
  | 'SUSPENDED';

export type ProbePriorityTier = 'critical' | 'high' | 'normal' | 'low';

export interface ProbeScheduleTargetInput {
  readonly endpointId: string;
  readonly name?: string;
  readonly targetUrl: string;
  readonly host?: string;
  readonly baseIntervalSeconds: number;
  readonly timeoutMs?: number;
  readonly isActive?: boolean;
  readonly regions?: readonly string[];
  readonly shardCount?: number;
  readonly openIncidents?: number;
  readonly highestIncidentSeverity?: IncidentSeverity | null;
  readonly burnRate?: number;
  readonly isBurnFiring?: boolean;
  readonly circuitState?: CircuitBreakerState;
  readonly inMaintenanceWindow?: boolean;
  readonly maintenanceEndsAt?: Date | null;
  readonly tags?: readonly string[];
  readonly priorityWeight?: number;
}

export interface ProbeBudgetSchedulerConfig {
  readonly regions?: readonly string[];
  readonly shardCount?: number;
  readonly maxHostRps?: number;
  readonly maxHostProbesPerHour?: number;
  readonly minIntervalSeconds?: number;
  readonly maxIntervalSeconds?: number;
  readonly incidentTightenMultiplier?: number;
  readonly criticalIncidentTightenMultiplier?: number;
  readonly burnRateTightenThreshold?: number;
  readonly burnRateCriticalThreshold?: number;
  readonly burnRateTightenMultiplier?: number;
  readonly burnRateCriticalMultiplier?: number;
  readonly circuitOpenBackoffMultiplier?: number;
  readonly circuitHalfOpenCanaryMultiplier?: number;
  readonly maintenanceBackoffMultiplier?: number;
  readonly jitterRatio?: number;
  readonly burstWindowSeconds?: number;
  readonly evaluationWindowSeconds?: number;
  readonly now?: Date;
}

export interface ScheduledProbeSlot {
  readonly slotIndex: number;
  readonly region: string;
  readonly shardIndex: number;
  readonly shardId: string;
  readonly phaseOffsetSeconds: number;
  readonly nextRunAt: string;
  readonly delayFromNowMs: number;
}

export interface EndpointRateBudgetAllocation {
  readonly host: string;
  readonly hostPeerCount: number;
  readonly hostMaxRpsCap: number;
  readonly hostMaxHourlyCap: number;
  readonly desiredRps: number;
  readonly allocatedRps: number;
  readonly desiredProbesPerHour: number;
  readonly allocatedProbesPerHour: number;
  readonly hostTotalAllocatedRps: number;
  readonly hostUtilizationRatio: number;
  readonly wasBudgetClamped: boolean;
  readonly budgetClampFactor: number;
}

export interface CadenceAdjustmentDetails {
  readonly mode: ProbeCadenceMode;
  readonly strategy: ProbeScheduleStrategy;
  readonly priorityTier: ProbePriorityTier;
  readonly baseIntervalSeconds: number;
  readonly desiredIntervalSeconds: number | null;
  readonly effectiveIntervalSeconds: number | null;
  readonly cadenceMultiplier: number;
  readonly reasons: readonly string[];
}

export interface BurstReductionMetrics {
  readonly burstWindowSeconds: number;
  readonly evaluationWindowSeconds: number;
  readonly unjitteredPeakProbesPerSecond: number;
  readonly scheduledPeakProbesPerSecond: number;
  readonly burstReductionCount: number;
  readonly burstReductionRatio: number;
  readonly burstReductionPercent: number;
  readonly peakToMeanRatioBefore: number;
  readonly peakToMeanRatioAfter: number;
  readonly minInterProbeGapSeconds: number | null;
  readonly meanInterProbeGapSeconds: number | null;
}

export interface EndpointProbeSchedule {
  readonly endpointId: string;
  readonly name: string;
  readonly targetUrl: string;
  readonly host: string;
  readonly isActive: boolean;
  readonly regions: readonly string[];
  readonly shardCount: number;
  readonly totalSlots: number;
  readonly cadence: CadenceAdjustmentDetails;
  readonly rateBudget: EndpointRateBudgetAllocation;
  readonly burstMetrics: BurstReductionMetrics;
  readonly nextProbeAt: string | null;
  readonly slots: readonly ScheduledProbeSlot[];
  readonly summary: string;
}

export interface HostRateBudgetSummary {
  readonly host: string;
  readonly endpointCount: number;
  readonly activeEndpointCount: number;
  readonly maxRpsCap: number;
  readonly maxProbesPerHourCap: number;
  readonly totalDesiredRps: number;
  readonly totalAllocatedRps: number;
  readonly totalDesiredProbesPerHour: number;
  readonly totalAllocatedProbesPerHour: number;
  readonly utilizationRatio: number;
  readonly isSaturated: boolean;
  readonly burstMetrics: BurstReductionMetrics;
}

export interface FleetProbeScheduleReport {
  readonly evaluatedAt: string;
  readonly totalEndpoints: number;
  readonly activeEndpoints: number;
  readonly saturatedHostsCount: number;
  readonly endpoints: readonly EndpointProbeSchedule[];
  readonly hostBudgets: readonly HostRateBudgetSummary[];
  readonly fleetBurstMetrics: BurstReductionMetrics;
  readonly summary: string;
}

interface ResolvedSchedulerConfig {
  readonly regions: readonly string[];
  readonly shardCount: number;
  readonly maxHostRps: number;
  readonly maxHostProbesPerHour: number;
  readonly effectiveHostRpsCap: number;
  readonly effectiveHostHourlyCap: number;
  readonly minIntervalSeconds: number;
  readonly maxIntervalSeconds: number;
  readonly incidentTightenMultiplier: number;
  readonly criticalIncidentTightenMultiplier: number;
  readonly burnRateTightenThreshold: number;
  readonly burnRateCriticalThreshold: number;
  readonly burnRateTightenMultiplier: number;
  readonly burnRateCriticalMultiplier: number;
  readonly circuitOpenBackoffMultiplier: number;
  readonly circuitHalfOpenCanaryMultiplier: number;
  readonly maintenanceBackoffMultiplier: number;
  readonly jitterRatio: number;
  readonly burstWindowSeconds: number;
  readonly evaluationWindowSeconds?: number;
  readonly evaluatedAt: Date;
}

interface NormalizedTarget {
  readonly inputIndex: number;
  readonly endpointId: string;
  readonly name: string;
  readonly targetUrl: string;
  readonly host: string;
  readonly baseIntervalSeconds: number;
  readonly isActive: boolean;
  readonly regions: readonly string[];
  readonly shardCount: number;
  readonly totalSlots: number;
  readonly openIncidents: number;
  readonly highestIncidentSeverity: IncidentSeverity | null;
  readonly burnRate: number;
  readonly isBurnFiring: boolean;
  readonly circuitState: CircuitBreakerState;
  readonly inMaintenanceWindow: boolean;
  readonly maintenanceEndsAt: Date | null;
  readonly explicitPriorityWeight?: number;
}

interface DesiredCadencePlan {
  readonly target: NormalizedTarget;
  readonly mode: ProbeCadenceMode;
  readonly strategy: ProbeScheduleStrategy;
  readonly priorityTier: ProbePriorityTier;
  readonly priorityWeight: number;
  readonly desiredIntervalSeconds: number | null;
  readonly desiredRps: number;
  readonly desiredProbesPerHour: number;
  readonly reasons: string[];
}

interface AllocatedEndpointPlan {
  readonly desired: DesiredCadencePlan;
  readonly mode: ProbeCadenceMode;
  readonly strategy: ProbeScheduleStrategy;
  readonly effectiveIntervalSeconds: number | null;
  readonly allocatedRps: number;
  readonly allocatedProbesPerHour: number;
  readonly wasBudgetClamped: boolean;
  readonly budgetClampFactor: number;
  readonly reasons: string[];
}

export const DEFAULT_PROBE_REGIONS: readonly string[] = Object.freeze([
  'us-east-1',
  'eu-central-1',
  'ap-southeast-1',
  'sa-east-1',
]);

const DEFAULT_SHARD_COUNT = 1;
const DEFAULT_MAX_HOST_RPS = 2;
const DEFAULT_MAX_HOST_PROBES_PER_HOUR = 7200;
const DEFAULT_MIN_INTERVAL_SECONDS = 5;
const DEFAULT_MAX_INTERVAL_SECONDS = 900;
const DEFAULT_INCIDENT_TIGHTEN_MULTIPLIER = 0.5;
const DEFAULT_CRITICAL_INCIDENT_TIGHTEN_MULTIPLIER = 0.25;
const DEFAULT_BURN_RATE_TIGHTEN_THRESHOLD = 6.0;
const DEFAULT_BURN_RATE_CRITICAL_THRESHOLD = 14.4;
const DEFAULT_BURN_RATE_TIGHTEN_MULTIPLIER = 0.5;
const DEFAULT_BURN_RATE_CRITICAL_MULTIPLIER = 0.33;
const DEFAULT_CIRCUIT_OPEN_BACKOFF_MULTIPLIER = 3;
const DEFAULT_CIRCUIT_HALF_OPEN_CANARY_MULTIPLIER = 1.5;
const DEFAULT_MAINTENANCE_BACKOFF_MULTIPLIER = 4;
const DEFAULT_JITTER_RATIO = 0.8;
const DEFAULT_BURST_WINDOW_SECONDS = 1;
const MIN_EVALUATION_WINDOW_SECONDS = 300;
const MAX_EVALUATION_WINDOW_SECONDS = 3600;
const SECONDS_PER_HOUR = 3600;
const EPSILON = 1e-9;

const SEVERITY_PRIORITY: Readonly<Record<IncidentSeverity, number>> = {
  INFO: 1,
  WARNING: 2,
  CRITICAL: 3,
};

/**
 * Pure SRE Domain Service implementing the Dynamic Probe Jitter & Rate-Budget Optimizer:
 * - Deterministic stratified multi-region / multi-shard jitter dispersion eliminating thundering-herd spikes
 * - Co-hosted endpoint phase staggering to prevent synchronized target saturation
 * - Hard per-host RPS and hourly probe rate-budget caps with priority-weighted water-filling clamping
 * - Dynamic cadence tightening during active incidents and accelerated SLO burn-rate alerts
 * - Backoff relaxation under `OPEN` circuit breakers and active maintenance suppression windows
 * - Quantitative burst-reduction and inter-probe gap metrics over simulated time horizons
 */
export class ProbeBudgetSchedulerService {
  public static fromEndpointEntity(params: {
    endpoint: Endpoint;
    incidents?: readonly Incident[];
    maintenanceWindows?: readonly MaintenanceWindow[];
    burnReport?: MultiWindowBurnReport;
    circuitDecision?: CircuitBreakerDecision;
    circuitState?: CircuitBreakerState;
    burnRate?: number;
    isBurnFiring?: boolean;
    regions?: readonly string[];
    shardCount?: number;
    now?: Date;
  }): ProbeScheduleTargetInput {
    const { endpoint } = params;
    const now = params.now ?? new Date();

    const openIncidentsList = (params.incidents ?? []).filter(
      (incident) => incident.endpointId === endpoint.id && incident.isOpen()
    );
    let highestIncidentSeverity: IncidentSeverity | null = null;
    for (const incident of openIncidentsList) {
      if (
        highestIncidentSeverity === null ||
        SEVERITY_PRIORITY[incident.severity] >
          SEVERITY_PRIORITY[highestIncidentSeverity]
      ) {
        highestIncidentSeverity = incident.severity;
      }
    }

    const activeWindows = (params.maintenanceWindows ?? []).filter((win) =>
      win.containsTimestamp(now, endpoint.id)
    );
    const inMaintenanceWindow = activeWindows.length > 0;
    let maintenanceEndsAt: Date | null = null;
    for (const win of activeWindows) {
      if (
        maintenanceEndsAt === null ||
        win.endTime.getTime() > maintenanceEndsAt.getTime()
      ) {
        maintenanceEndsAt = win.endTime;
      }
    }

    let burnRate = params.burnRate ?? 0;
    let isBurnFiring = Boolean(params.isBurnFiring);
    if (params.burnReport) {
      if (params.isBurnFiring === undefined) {
        isBurnFiring = params.burnReport.isFiring;
      }
      if (params.burnRate === undefined) {
        const firingTier = params.burnReport.tiers.find(
          (t) => t.tier === params.burnReport?.highestFiringTier
        );
        if (firingTier) {
          burnRate = Math.max(
            firingTier.shortWindow.burnRate,
            firingTier.longWindow.burnRate
          );
        } else if (params.burnReport.tiers.length > 0) {
          burnRate = Math.max(
            ...params.burnReport.tiers.map((t) =>
              Math.max(t.shortWindow.burnRate, t.longWindow.burnRate)
            )
          );
        }
      }
    }

    const circuitState: CircuitBreakerState =
      params.circuitState ?? params.circuitDecision?.state ?? 'CLOSED';

    return {
      endpointId: endpoint.id,
      name: endpoint.name,
      targetUrl: endpoint.url.value,
      host: endpoint.url.host,
      baseIntervalSeconds: endpoint.intervalSeconds,
      timeoutMs: endpoint.timeoutMs,
      isActive: endpoint.isActive,
      regions: params.regions,
      shardCount: params.shardCount,
      openIncidents: openIncidentsList.length,
      highestIncidentSeverity,
      burnRate,
      isBurnFiring,
      circuitState,
      inMaintenanceWindow,
      maintenanceEndsAt,
      tags: [...endpoint.tags],
    };
  }

  public scheduleEndpoint(
    target: ProbeScheduleTargetInput,
    config: ProbeBudgetSchedulerConfig = {},
    peers: readonly ProbeScheduleTargetInput[] = []
  ): EndpointProbeSchedule {
    return ProbeBudgetSchedulerService.scheduleEndpoint(target, config, peers);
  }

  public static scheduleEndpoint(
    target: ProbeScheduleTargetInput,
    config: ProbeBudgetSchedulerConfig = {},
    peers: readonly ProbeScheduleTargetInput[] = []
  ): EndpointProbeSchedule {
    const filteredPeers = peers.filter(
      (peer) => peer.endpointId.trim() !== target.endpointId.trim()
    );
    const report = this.scheduleFleet([target, ...filteredPeers], config);
    const scheduled = report.endpoints.find(
      (ep) => ep.endpointId === target.endpointId.trim()
    );
    if (!scheduled) {
      throw new Error(`Failed to schedule endpoint: ${target.endpointId}`);
    }
    return scheduled;
  }

  public scheduleFleet(
    targets: readonly ProbeScheduleTargetInput[],
    config: ProbeBudgetSchedulerConfig = {}
  ): FleetProbeScheduleReport {
    return ProbeBudgetSchedulerService.scheduleFleet(targets, config);
  }

  public static scheduleFleet(
    targets: readonly ProbeScheduleTargetInput[],
    config: ProbeBudgetSchedulerConfig = {}
  ): FleetProbeScheduleReport {
    const resolvedConfig = this.resolveConfig(config);
    const normalizedTargets = this.normalizeTargets(targets, resolvedConfig);

    if (normalizedTargets.length === 0) {
      return this.buildEmptyFleetReport(resolvedConfig);
    }

    const desiredPlans = normalizedTargets.map((target) =>
      this.computeDesiredCadence(target, resolvedConfig)
    );

    const hostGroups = new Map<string, DesiredCadencePlan[]>();
    for (const plan of desiredPlans) {
      const group = hostGroups.get(plan.target.host);
      if (group) {
        group.push(plan);
      } else {
        hostGroups.set(plan.target.host, [plan]);
      }
    }

    const allocatedByEndpointId = new Map<string, AllocatedEndpointPlan>();
    const hostBudgetSummaries = new Map<string, HostRateBudgetSummary>();

    const sortedHosts = Array.from(hostGroups.keys()).sort();
    for (const host of sortedHosts) {
      const group = hostGroups.get(host)!;
      const allocatedGroup = this.allocateHostBudget(group, resolvedConfig);
      for (const item of allocatedGroup) {
        allocatedByEndpointId.set(item.desired.target.endpointId, item);
      }
    }

    // Assign deterministic stratified jitter phases per host group so co-hosted endpoints disperse
    const endpointSchedulesByIndex = new Array<EndpointProbeSchedule>(
      normalizedTargets.length
    );

    for (const host of sortedHosts) {
      const group = hostGroups.get(host)!;
      const allocatedGroup = group.map(
        (item) => allocatedByEndpointId.get(item.target.endpointId)!
      );

      // Deterministic ordering by endpointId guarantees order-independent phase dispersion
      const activeGroup = allocatedGroup
        .filter(
          (item) =>
            item.desired.target.isActive &&
            item.effectiveIntervalSeconds !== null
        )
        .sort((a, b) =>
          a.desired.target.endpointId.localeCompare(b.desired.target.endpointId)
        );

      const hostSlotContexts = new Map<
        string,
        {
          readonly slots: ScheduledProbeSlot[];
          readonly endpointBurst: BurstReductionMetrics;
        }
      >();

      const activeHostPeerCount = activeGroup.length;
      const totalHostAllocatedRps = activeGroup.reduce(
        (sum, item) => sum + item.allocatedRps,
        0
      );
      const hostUtilizationRatio = this.round4(
        this.clamp(
          totalHostAllocatedRps / resolvedConfig.effectiveHostRpsCap,
          0,
          1
        )
      );

      for (let peerRank = 0; peerRank < activeGroup.length; peerRank += 1) {
        const plan = activeGroup[peerRank]!;
        const slots = this.buildDispersedSlots({
          plan,
          peerRank,
          hostPeerCount: activeHostPeerCount,
          config: resolvedConfig,
        });
        const endpointBurst = this.computeEndpointBurstMetrics({
          plan,
          slots,
          config: resolvedConfig,
        });
        hostSlotContexts.set(plan.desired.target.endpointId, {
          slots,
          endpointBurst,
        });
      }

      const hostBurstMetrics = this.computeGroupBurstMetrics(
        activeGroup.map((plan) => ({
          plan,
          slots: hostSlotContexts.get(plan.desired.target.endpointId)!.slots,
        })),
        resolvedConfig
      );

      const totalDesiredRps = this.round6(
        allocatedGroup.reduce((sum, p) => sum + p.desired.desiredRps, 0)
      );
      const totalAllocatedRps = this.round6(totalHostAllocatedRps);
      const totalDesiredProbesPerHour = this.round2(
        allocatedGroup.reduce(
          (sum, p) => sum + p.desired.desiredProbesPerHour,
          0
        )
      );
      const totalAllocatedProbesPerHour = this.round2(
        allocatedGroup.reduce((sum, p) => sum + p.allocatedProbesPerHour, 0)
      );
      const isSaturated = allocatedGroup.some((p) => p.wasBudgetClamped);

      hostBudgetSummaries.set(host, {
        host,
        endpointCount: allocatedGroup.length,
        activeEndpointCount: activeHostPeerCount,
        maxRpsCap: this.round6(resolvedConfig.effectiveHostRpsCap),
        maxProbesPerHourCap: this.round2(resolvedConfig.effectiveHostHourlyCap),
        totalDesiredRps,
        totalAllocatedRps,
        totalDesiredProbesPerHour,
        totalAllocatedProbesPerHour,
        utilizationRatio: hostUtilizationRatio,
        isSaturated,
        burstMetrics: hostBurstMetrics,
      });

      for (const plan of allocatedGroup) {
        const target = plan.desired.target;
        const slotCtx = hostSlotContexts.get(target.endpointId);
        const slots = slotCtx?.slots ?? [];
        const burstMetrics =
          slotCtx?.endpointBurst ??
          this.buildZeroBurstMetrics(
            resolvedConfig.burstWindowSeconds,
            resolvedConfig.evaluationWindowSeconds ??
              MIN_EVALUATION_WINDOW_SECONDS
          );

        const schedule = this.assembleEndpointSchedule({
          plan,
          hostPeerCount: allocatedGroup.length,
          hostTotalAllocatedRps: totalAllocatedRps,
          hostUtilizationRatio,
          slots,
          burstMetrics,
          config: resolvedConfig,
        });
        endpointSchedulesByIndex[target.inputIndex] = schedule;
      }
    }

    const activeAllPlans = Array.from(allocatedByEndpointId.values())
      .filter(
        (plan) =>
          plan.desired.target.isActive && plan.effectiveIntervalSeconds !== null
      )
      .map((plan) => {
        const schedule = endpointSchedulesByIndex[plan.desired.target.inputIndex]!;
        return { plan, slots: schedule.slots };
      });

    const fleetBurstMetrics = this.computeGroupBurstMetrics(
      activeAllPlans,
      resolvedConfig
    );

    const orderedHostBudgets = sortedHosts.map(
      (h) => hostBudgetSummaries.get(h)!
    );
    const saturatedHostsCount = orderedHostBudgets.filter(
      (h) => h.isSaturated
    ).length;

    const summary = `Scheduled ${endpointSchedulesByIndex.length} endpoint${endpointSchedulesByIndex.length === 1 ? '' : 's'} (${activeAllPlans.length} active) across ${orderedHostBudgets.length} host${orderedHostBudgets.length === 1 ? '' : 's'}: ${saturatedHostsCount} saturated host${saturatedHostsCount === 1 ? '' : 's'}, peak burst reduced from ${fleetBurstMetrics.unjitteredPeakProbesPerSecond} to ${fleetBurstMetrics.scheduledPeakProbesPerSecond} probes/${fleetBurstMetrics.burstWindowSeconds}s (-${fleetBurstMetrics.burstReductionPercent}%).`;

    return {
      evaluatedAt: resolvedConfig.evaluatedAt.toISOString(),
      totalEndpoints: endpointSchedulesByIndex.length,
      activeEndpoints: activeAllPlans.length,
      saturatedHostsCount,
      endpoints: Object.freeze(endpointSchedulesByIndex),
      hostBudgets: Object.freeze(orderedHostBudgets),
      fleetBurstMetrics,
      summary,
    };
  }

  private static resolveConfig(
    config: ProbeBudgetSchedulerConfig
  ): ResolvedSchedulerConfig {
    const regions = this.normalizeRegions(
      config.regions ?? DEFAULT_PROBE_REGIONS
    );

    const shardCount = config.shardCount ?? DEFAULT_SHARD_COUNT;
    if (!Number.isInteger(shardCount) || shardCount < 1 || shardCount > 64) {
      throw new Error('shardCount must be an integer between 1 and 64');
    }

    const maxHostRps = config.maxHostRps ?? DEFAULT_MAX_HOST_RPS;
    if (!Number.isFinite(maxHostRps) || maxHostRps <= 0) {
      throw new Error('maxHostRps must be a finite number > 0');
    }

    const maxHostProbesPerHour =
      config.maxHostProbesPerHour ?? DEFAULT_MAX_HOST_PROBES_PER_HOUR;
    if (!Number.isFinite(maxHostProbesPerHour) || maxHostProbesPerHour <= 0) {
      throw new Error('maxHostProbesPerHour must be a finite number > 0');
    }

    const effectiveHostRpsCap = Math.min(
      maxHostRps,
      maxHostProbesPerHour / SECONDS_PER_HOUR
    );
    const effectiveHostHourlyCap = effectiveHostRpsCap * SECONDS_PER_HOUR;

    const minIntervalSeconds =
      config.minIntervalSeconds ?? DEFAULT_MIN_INTERVAL_SECONDS;
    if (!Number.isFinite(minIntervalSeconds) || minIntervalSeconds < 1) {
      throw new Error('minIntervalSeconds must be a finite number >= 1');
    }

    const maxIntervalSeconds =
      config.maxIntervalSeconds ?? DEFAULT_MAX_INTERVAL_SECONDS;
    if (
      !Number.isFinite(maxIntervalSeconds) ||
      maxIntervalSeconds < minIntervalSeconds
    ) {
      throw new Error(
        'maxIntervalSeconds must be a finite number >= minIntervalSeconds'
      );
    }

    const incidentTightenMultiplier =
      config.incidentTightenMultiplier ?? DEFAULT_INCIDENT_TIGHTEN_MULTIPLIER;
    if (
      !Number.isFinite(incidentTightenMultiplier) ||
      incidentTightenMultiplier <= 0 ||
      incidentTightenMultiplier > 1
    ) {
      throw new Error('incidentTightenMultiplier must be in (0, 1]');
    }

    const criticalIncidentTightenMultiplier =
      config.criticalIncidentTightenMultiplier ??
      DEFAULT_CRITICAL_INCIDENT_TIGHTEN_MULTIPLIER;
    if (
      !Number.isFinite(criticalIncidentTightenMultiplier) ||
      criticalIncidentTightenMultiplier <= 0 ||
      criticalIncidentTightenMultiplier > 1
    ) {
      throw new Error('criticalIncidentTightenMultiplier must be in (0, 1]');
    }

    const burnRateTightenThreshold =
      config.burnRateTightenThreshold ?? DEFAULT_BURN_RATE_TIGHTEN_THRESHOLD;
    if (
      !Number.isFinite(burnRateTightenThreshold) ||
      burnRateTightenThreshold <= 0
    ) {
      throw new Error('burnRateTightenThreshold must be a finite number > 0');
    }

    const burnRateCriticalThreshold =
      config.burnRateCriticalThreshold ?? DEFAULT_BURN_RATE_CRITICAL_THRESHOLD;
    if (
      !Number.isFinite(burnRateCriticalThreshold) ||
      burnRateCriticalThreshold < burnRateTightenThreshold
    ) {
      throw new Error(
        'burnRateCriticalThreshold must be >= burnRateTightenThreshold'
      );
    }

    const burnRateTightenMultiplier =
      config.burnRateTightenMultiplier ?? DEFAULT_BURN_RATE_TIGHTEN_MULTIPLIER;
    if (
      !Number.isFinite(burnRateTightenMultiplier) ||
      burnRateTightenMultiplier <= 0 ||
      burnRateTightenMultiplier > 1
    ) {
      throw new Error('burnRateTightenMultiplier must be in (0, 1]');
    }

    const burnRateCriticalMultiplier =
      config.burnRateCriticalMultiplier ??
      DEFAULT_BURN_RATE_CRITICAL_MULTIPLIER;
    if (
      !Number.isFinite(burnRateCriticalMultiplier) ||
      burnRateCriticalMultiplier <= 0 ||
      burnRateCriticalMultiplier > 1
    ) {
      throw new Error('burnRateCriticalMultiplier must be in (0, 1]');
    }

    const circuitOpenBackoffMultiplier =
      config.circuitOpenBackoffMultiplier ??
      DEFAULT_CIRCUIT_OPEN_BACKOFF_MULTIPLIER;
    if (
      !Number.isFinite(circuitOpenBackoffMultiplier) ||
      circuitOpenBackoffMultiplier < 1
    ) {
      throw new Error('circuitOpenBackoffMultiplier must be a finite number >= 1');
    }

    const circuitHalfOpenCanaryMultiplier =
      config.circuitHalfOpenCanaryMultiplier ??
      DEFAULT_CIRCUIT_HALF_OPEN_CANARY_MULTIPLIER;
    if (
      !Number.isFinite(circuitHalfOpenCanaryMultiplier) ||
      circuitHalfOpenCanaryMultiplier < 0.5
    ) {
      throw new Error(
        'circuitHalfOpenCanaryMultiplier must be a finite number >= 0.5'
      );
    }

    const maintenanceBackoffMultiplier =
      config.maintenanceBackoffMultiplier ??
      DEFAULT_MAINTENANCE_BACKOFF_MULTIPLIER;
    if (
      !Number.isFinite(maintenanceBackoffMultiplier) ||
      maintenanceBackoffMultiplier < 1
    ) {
      throw new Error(
        'maintenanceBackoffMultiplier must be a finite number >= 1'
      );
    }

    const jitterRatio = config.jitterRatio ?? DEFAULT_JITTER_RATIO;
    if (!Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 1) {
      throw new Error('jitterRatio must be a finite number in [0, 1]');
    }

    const burstWindowSeconds =
      config.burstWindowSeconds ?? DEFAULT_BURST_WINDOW_SECONDS;
    if (!Number.isInteger(burstWindowSeconds) || burstWindowSeconds < 1) {
      throw new Error('burstWindowSeconds must be an integer >= 1');
    }

    const evaluationWindowSeconds = config.evaluationWindowSeconds;
    if (
      evaluationWindowSeconds !== undefined &&
      (!Number.isInteger(evaluationWindowSeconds) ||
        evaluationWindowSeconds < 60 ||
        evaluationWindowSeconds > 86_400)
    ) {
      throw new Error(
        'evaluationWindowSeconds must be an integer between 60 and 86400'
      );
    }

    const evaluatedAt = config.now ?? new Date();
    if (!Number.isFinite(evaluatedAt.getTime())) {
      throw new Error('now must be a valid Date');
    }

    return {
      regions,
      shardCount,
      maxHostRps,
      maxHostProbesPerHour,
      effectiveHostRpsCap,
      effectiveHostHourlyCap,
      minIntervalSeconds,
      maxIntervalSeconds,
      incidentTightenMultiplier,
      criticalIncidentTightenMultiplier,
      burnRateTightenThreshold,
      burnRateCriticalThreshold,
      burnRateTightenMultiplier,
      burnRateCriticalMultiplier,
      circuitOpenBackoffMultiplier,
      circuitHalfOpenCanaryMultiplier,
      maintenanceBackoffMultiplier,
      jitterRatio,
      burstWindowSeconds,
      evaluationWindowSeconds,
      evaluatedAt,
    };
  }

  private static normalizeRegions(rawRegions: readonly string[]): readonly string[] {
    if (rawRegions.length === 0) {
      throw new Error('regions must contain at least one region code');
    }
    const seen = new Set<string>();
    const normalized: string[] = [];
    for (const region of rawRegions) {
      const trimmed = region.trim();
      if (!trimmed) {
        throw new Error('regions entries must be non-empty strings');
      }
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        normalized.push(trimmed);
      }
    }
    return Object.freeze(normalized);
  }

  private static normalizeTargets(
    targets: readonly ProbeScheduleTargetInput[],
    config: ResolvedSchedulerConfig
  ): NormalizedTarget[] {
    const seenIds = new Set<string>();
    const normalized: NormalizedTarget[] = [];

    for (let idx = 0; idx < targets.length; idx += 1) {
      const raw = targets[idx]!;
      const endpointId = raw.endpointId?.trim();
      if (!endpointId) {
        throw new Error('endpointId is required for every schedule target');
      }
      if (seenIds.has(endpointId)) {
        throw new Error(
          `Duplicate endpointId in fleet schedule input: ${endpointId}`
        );
      }
      seenIds.add(endpointId);

      if (
        !Number.isFinite(raw.baseIntervalSeconds) ||
        raw.baseIntervalSeconds <= 0
      ) {
        throw new Error(
          `baseIntervalSeconds for ${endpointId} must be a finite number > 0`
        );
      }

      const host = this.resolveHost(raw.targetUrl, raw.host, endpointId);
      const regions =
        raw.regions !== undefined
          ? this.normalizeRegions(raw.regions)
          : config.regions;

      const shardCount = raw.shardCount ?? config.shardCount;
      if (!Number.isInteger(shardCount) || shardCount < 1 || shardCount > 64) {
        throw new Error(
          `shardCount for ${endpointId} must be an integer between 1 and 64`
        );
      }

      const openIncidents =
        raw.openIncidents !== undefined
          ? Math.max(0, Math.floor(raw.openIncidents))
          : 0;
      const burnRate =
        raw.burnRate !== undefined && Number.isFinite(raw.burnRate)
          ? Math.max(0, raw.burnRate)
          : 0;

      if (
        raw.priorityWeight !== undefined &&
        (!Number.isFinite(raw.priorityWeight) || raw.priorityWeight <= 0)
      ) {
        throw new Error(
          `priorityWeight for ${endpointId} must be a finite number > 0`
        );
      }

      const maintenanceEndsAt =
        raw.maintenanceEndsAt instanceof Date &&
        Number.isFinite(raw.maintenanceEndsAt.getTime())
          ? raw.maintenanceEndsAt
          : null;

      normalized.push({
        inputIndex: idx,
        endpointId,
        name: raw.name?.trim() || endpointId,
        targetUrl: raw.targetUrl.trim(),
        host,
        baseIntervalSeconds: raw.baseIntervalSeconds,
        isActive: raw.isActive ?? true,
        regions,
        shardCount,
        totalSlots: regions.length * shardCount,
        openIncidents,
        highestIncidentSeverity: raw.highestIncidentSeverity ?? null,
        burnRate,
        isBurnFiring: Boolean(raw.isBurnFiring),
        circuitState: raw.circuitState ?? 'CLOSED',
        inMaintenanceWindow: Boolean(raw.inMaintenanceWindow),
        maintenanceEndsAt,
        explicitPriorityWeight: raw.priorityWeight,
      });
    }

    return normalized;
  }

  private static resolveHost(
    targetUrl: string,
    explicitHost: string | undefined,
    endpointId: string
  ): string {
    const trimmedHost = explicitHost?.trim().toLowerCase();
    if (trimmedHost) {
      return trimmedHost;
    }
    try {
      const parsed = new URL(targetUrl);
      if (!parsed.host) {
        throw new Error('empty host');
      }
      return parsed.host.toLowerCase();
    } catch {
      throw new Error(
        `Invalid targetUrl for endpoint ${endpointId}: "${targetUrl}"`
      );
    }
  }

  private static computeDesiredCadence(
    target: NormalizedTarget,
    config: ResolvedSchedulerConfig
  ): DesiredCadencePlan {
    const reasons: string[] = [];

    if (!target.isActive) {
      reasons.push('Endpoint is inactive/paused; no probes will be dispatched.');
      return {
        target,
        mode: 'PAUSED',
        strategy: 'SUSPENDED',
        priorityTier: 'low',
        priorityWeight: target.explicitPriorityWeight ?? 0.25,
        desiredIntervalSeconds: null,
        desiredRps: 0,
        desiredProbesPerHour: 0,
        reasons,
      };
    }

    const base = target.baseIntervalSeconds;
    let mode: ProbeCadenceMode = 'NOMINAL';
    let strategy: ProbeScheduleStrategy = 'STANDARD_DISPERSED';
    let priorityTier: ProbePriorityTier = 'normal';
    let defaultWeight = 1.0;
    let rawMultiplier = 1.0;

    if (target.inMaintenanceWindow) {
      mode = 'MAINTENANCE_BACKOFF';
      strategy = 'BACKOFF_RELAXED';
      priorityTier = 'low';
      defaultWeight = 0.5;
      rawMultiplier = config.maintenanceBackoffMultiplier;
      const untilSuffix = target.maintenanceEndsAt
        ? ` (active until ${target.maintenanceEndsAt.toISOString()})`
        : '';
      reasons.push(
        `Maintenance suppression active${untilSuffix}: applying ${rawMultiplier}x backoff relaxation.`
      );
    } else if (target.circuitState === 'OPEN') {
      mode = 'CIRCUIT_OPEN_BACKOFF';
      strategy = 'BACKOFF_RELAXED';
      priorityTier = 'low';
      defaultWeight = 0.5;
      rawMultiplier = config.circuitOpenBackoffMultiplier;
      reasons.push(
        `Circuit breaker is OPEN: relaxing probe cadence by ${rawMultiplier}x to protect upstream.`
      );
    } else if (target.circuitState === 'HALF_OPEN') {
      mode = 'CIRCUIT_HALF_OPEN_CANARY';
      strategy =
        config.circuitHalfOpenCanaryMultiplier > 1.2
          ? 'BACKOFF_RELAXED'
          : 'STANDARD_DISPERSED';
      priorityTier = 'normal';
      defaultWeight = 1.0;
      rawMultiplier = config.circuitHalfOpenCanaryMultiplier;
      reasons.push(
        `Circuit breaker is HALF_OPEN: scheduling canary verification probes at ${rawMultiplier}x interval.`
      );
    } else {
      const hasOpenIncident = target.openIncidents > 0;
      const isCriticalIncident =
        hasOpenIncident && target.highestIncidentSeverity === 'CRITICAL';
      const incidentMultiplier = hasOpenIncident
        ? isCriticalIncident
          ? config.criticalIncidentTightenMultiplier
          : config.incidentTightenMultiplier
        : 1.0;

      const isCriticalBurn =
        target.burnRate >= config.burnRateCriticalThreshold;
      const isBurnTriggered =
        target.isBurnFiring ||
        target.burnRate >= config.burnRateTightenThreshold;
      const burnMultiplier = isCriticalBurn
        ? config.burnRateCriticalMultiplier
        : isBurnTriggered
          ? config.burnRateTightenMultiplier
          : 1.0;

      if (hasOpenIncident || isBurnTriggered) {
        strategy = 'ACTIVE_HIGH_FREQUENCY';
        if (hasOpenIncident && incidentMultiplier <= burnMultiplier) {
          mode = 'INCIDENT_TIGHTENED';
          rawMultiplier = incidentMultiplier;
          priorityTier = isCriticalIncident ? 'critical' : 'high';
          defaultWeight = isCriticalIncident ? 3.0 : 2.0;
          reasons.push(
            `${target.openIncidents} active incident${target.openIncidents === 1 ? '' : 's'} (highest severity: ${target.highestIncidentSeverity ?? 'WARNING'}): tightening probe interval by ${rawMultiplier}x.`
          );
          if (isBurnTriggered) {
            reasons.push(
              `Concurrent SLO burn-rate signal (${this.round2(target.burnRate)}x) corroborates high-frequency monitoring.`
            );
          }
        } else {
          mode = 'BURN_RATE_TIGHTENED';
          rawMultiplier = burnMultiplier;
          priorityTier = isCriticalBurn ? 'critical' : 'high';
          defaultWeight = isCriticalBurn ? 2.5 : 2.0;
          reasons.push(
            `Accelerated error-budget burn detected (burnRate=${this.round2(target.burnRate)}x${target.isBurnFiring ? ', firing' : ''}): tightening probe interval by ${rawMultiplier}x.`
          );
          if (hasOpenIncident) {
            reasons.push(
              `Concurrent open incident${target.openIncidents === 1 ? '' : 's'} (${target.openIncidents}) tracked at higher cadence.`
            );
          }
        }
      } else {
        reasons.push(
          `Nominal operation: retaining base ${base}s interval dispersed across ${target.totalSlots} shard slot${target.totalSlots === 1 ? '' : 's'}.`
        );
      }
    }

    const unclampedInterval = base * rawMultiplier;
    const minBound = Math.min(base, config.minIntervalSeconds);
    const maxBound = Math.max(base, config.maxIntervalSeconds);
    let desiredIntervalSeconds = this.round2(
      this.clamp(unclampedInterval, minBound, maxBound)
    );

    if (unclampedInterval < minBound) {
      desiredIntervalSeconds = this.round2(minBound);
      reasons.push(
        `Desired interval ${this.round2(unclampedInterval)}s clamped to minimum safe floor ${desiredIntervalSeconds}s.`
      );
    } else if (unclampedInterval > maxBound) {
      desiredIntervalSeconds = this.round2(maxBound);
      reasons.push(
        `Desired backoff interval ${this.round2(unclampedInterval)}s capped at maximum ceiling ${desiredIntervalSeconds}s.`
      );
    }

    const desiredRps = target.totalSlots / desiredIntervalSeconds;
    const desiredProbesPerHour = desiredRps * SECONDS_PER_HOUR;

    return {
      target,
      mode,
      strategy,
      priorityTier,
      priorityWeight: target.explicitPriorityWeight ?? defaultWeight,
      desiredIntervalSeconds,
      desiredRps,
      desiredProbesPerHour,
      reasons,
    };
  }

  private static allocateHostBudget(
    group: readonly DesiredCadencePlan[],
    config: ResolvedSchedulerConfig
  ): AllocatedEndpointPlan[] {
    const activePlans = group
      .filter(
        (plan) => plan.target.isActive && plan.desiredIntervalSeconds !== null
      )
      .sort((a, b) =>
        a.target.endpointId.localeCompare(b.target.endpointId)
      );

    const totalDesiredRps = activePlans.reduce(
      (sum, plan) => sum + plan.desiredRps,
      0
    );

    const allocatedRpsById = new Map<string, number>();

    if (
      activePlans.length > 0 &&
      totalDesiredRps <= config.effectiveHostRpsCap + EPSILON
    ) {
      for (const plan of activePlans) {
        allocatedRpsById.set(plan.target.endpointId, plan.desiredRps);
      }
    } else if (activePlans.length > 0) {
      // Priority-weighted water-filling allocation strictly capped at each endpoint's desiredRps
      let remainingBudget = config.effectiveHostRpsCap;
      let remaining = [...activePlans];

      for (const plan of activePlans) {
        allocatedRpsById.set(plan.target.endpointId, 0);
      }

      while (remaining.length > 0 && remainingBudget > EPSILON) {
        const totalWeightedDemand = remaining.reduce(
          (sum, p) => sum + p.priorityWeight * p.desiredRps,
          0
        );
        if (totalWeightedDemand <= EPSILON) {
          break;
        }

        const nextRemaining: DesiredCadencePlan[] = [];
        let saturatedAny = false;
        let consumedThisRound = 0;

        for (const plan of remaining) {
          const id = plan.target.endpointId;
          const already = allocatedRpsById.get(id) ?? 0;
          const share =
            remainingBudget *
            ((plan.priorityWeight * plan.desiredRps) / totalWeightedDemand);

          if (already + share >= plan.desiredRps - EPSILON) {
            const delta = Math.max(0, plan.desiredRps - already);
            allocatedRpsById.set(id, plan.desiredRps);
            consumedThisRound += delta;
            saturatedAny = true;
          } else {
            nextRemaining.push(plan);
          }
        }

        if (!saturatedAny) {
          for (const plan of remaining) {
            const id = plan.target.endpointId;
            const already = allocatedRpsById.get(id) ?? 0;
            const share =
              remainingBudget *
              ((plan.priorityWeight * plan.desiredRps) / totalWeightedDemand);
            allocatedRpsById.set(
              id,
              Math.min(plan.desiredRps, already + share)
            );
          }
          remainingBudget = 0;
          break;
        }

        remainingBudget = Math.max(0, remainingBudget - consumedThisRound);
        remaining = nextRemaining;
      }
    }

    return group.map((plan) => {
      if (!plan.target.isActive || plan.desiredIntervalSeconds === null) {
        return {
          desired: plan,
          mode: 'PAUSED',
          strategy: 'SUSPENDED',
          effectiveIntervalSeconds: null,
          allocatedRps: 0,
          allocatedProbesPerHour: 0,
          wasBudgetClamped: false,
          budgetClampFactor: 0,
          reasons: [...plan.reasons],
        };
      }

      const targetRps =
        allocatedRpsById.get(plan.target.endpointId) ?? plan.desiredRps;
      const wasBudgetClamped = targetRps < plan.desiredRps - 1e-6;
      const reasons = [...plan.reasons];

      let effectiveIntervalSeconds = plan.desiredIntervalSeconds;
      let mode = plan.mode;
      let strategy = plan.strategy;

      if (wasBudgetClamped) {
        // Round UP to 2 decimals so actual probe RPS never exceeds the hard host rate budget
        const rawClampedInterval = plan.target.totalSlots / Math.max(targetRps, EPSILON);
        effectiveIntervalSeconds = Math.max(
          plan.desiredIntervalSeconds,
          this.ceil2(rawClampedInterval)
        );
        strategy = 'THROTTLED_BY_BUDGET';
        if (mode === 'NOMINAL') {
          mode = 'RATE_BUDGET_CLAMPED';
        }
        reasons.push(
          `Host "${plan.target.host}" rate budget (${this.round4(config.effectiveHostRpsCap)} RPS / ${this.round2(config.effectiveHostHourlyCap)} probes/hr) clamped interval from ${plan.desiredIntervalSeconds}s to ${effectiveIntervalSeconds}s.`
        );
      }

      const allocatedRps = plan.target.totalSlots / effectiveIntervalSeconds;
      const allocatedProbesPerHour = allocatedRps * SECONDS_PER_HOUR;
      const budgetClampFactor =
        plan.desiredRps > EPSILON
          ? this.round4(this.clamp(allocatedRps / plan.desiredRps, 0, 1))
          : 1;

      return {
        desired: plan,
        mode,
        strategy,
        effectiveIntervalSeconds,
        allocatedRps,
        allocatedProbesPerHour,
        wasBudgetClamped,
        budgetClampFactor,
        reasons,
      };
    });
  }

  private static buildDispersedSlots(params: {
    plan: AllocatedEndpointPlan;
    peerRank: number;
    hostPeerCount: number;
    config: ResolvedSchedulerConfig;
  }): ScheduledProbeSlot[] {
    const { plan, peerRank, hostPeerCount, config } = params;
    const target = plan.desired.target;
    const intervalSec = plan.effectiveIntervalSeconds;
    if (!target.isActive || intervalSec === null) {
      return [];
    }

    const totalSlots = target.totalSlots;
    const stratumWidth = intervalSec / totalSlots;
    const margin = ((1 - config.jitterRatio) / 2) * stratumWidth;
    const jitterSpan = config.jitterRatio * stratumWidth;

    // Stagger co-hosted endpoints evenly around the interval wheel + deterministic endpoint hash jitter
    const hostStaggerStep = intervalSec / Math.max(1, hostPeerCount);
    const endpointHashUnit = this.hashToUnit(
      `${target.host}|${target.endpointId}|base`
    );
    const endpointBasePhase =
      (peerRank * hostStaggerStep +
        endpointHashUnit * hostStaggerStep * (0.25 + 0.5 * config.jitterRatio)) %
      intervalSec;

    const nowMs = config.evaluatedAt.getTime();
    const intervalMs = intervalSec * 1000;
    const cycleOriginMs = Math.floor(nowMs / intervalMs) * intervalMs;

    const rawSlots: Array<{
      region: string;
      shardIndex: number;
      shardId: string;
      phaseOffsetSeconds: number;
      nextRunMs: number;
      delayFromNowMs: number;
    }> = [];

    let linearIndex = 0;
    for (const region of target.regions) {
      for (let shardIndex = 0; shardIndex < target.shardCount; shardIndex += 1) {
        const slotHashUnit = this.hashToUnit(
          `${target.host}|${target.endpointId}|${region}|${shardIndex}`
        );
        const intraStratumOffset =
          linearIndex * stratumWidth + margin + slotHashUnit * jitterSpan;
        const wrappedPhase =
          (endpointBasePhase + intraStratumOffset) % intervalSec;
        const phaseOffsetSeconds = Math.min(
          Math.max(0, this.round3(wrappedPhase)),
          Math.max(0, intervalSec - 0.001)
        );
        const offsetMs = Math.round(phaseOffsetSeconds * 1000);
        let nextRunMs = cycleOriginMs + offsetMs;
        while (nextRunMs < nowMs) {
          nextRunMs += intervalMs;
        }
        nextRunMs = Math.round(nextRunMs);
        const delayFromNowMs = Math.max(0, nextRunMs - nowMs);

        rawSlots.push({
          region,
          shardIndex,
          shardId: `${region}#shard-${shardIndex}`,
          phaseOffsetSeconds,
          nextRunMs,
          delayFromNowMs,
        });
        linearIndex += 1;
      }
    }

    rawSlots.sort(
      (a, b) =>
        a.delayFromNowMs - b.delayFromNowMs ||
        a.phaseOffsetSeconds - b.phaseOffsetSeconds ||
        a.region.localeCompare(b.region) ||
        a.shardIndex - b.shardIndex
    );

    return rawSlots.map((slot, idx) => ({
      slotIndex: idx,
      region: slot.region,
      shardIndex: slot.shardIndex,
      shardId: slot.shardId,
      phaseOffsetSeconds: slot.phaseOffsetSeconds,
      nextRunAt: new Date(slot.nextRunMs).toISOString(),
      delayFromNowMs: slot.delayFromNowMs,
    }));
  }

  private static computeEndpointBurstMetrics(params: {
    plan: AllocatedEndpointPlan;
    slots: readonly ScheduledProbeSlot[];
    config: ResolvedSchedulerConfig;
  }): BurstReductionMetrics {
    const { plan, slots, config } = params;
    const intervalSec = plan.effectiveIntervalSeconds;
    const target = plan.desired.target;

    if (!target.isActive || intervalSec === null || slots.length === 0) {
      return this.buildZeroBurstMetrics(
        config.burstWindowSeconds,
        config.evaluationWindowSeconds ?? MIN_EVALUATION_WINDOW_SECONDS
      );
    }

    const baseGroup = this.computeGroupBurstMetrics(
      [{ plan, slots }],
      config
    );

    // Exact circular inter-probe gaps across one full interval period [0, T)
    const sortedPhases = slots
      .map((s) => s.phaseOffsetSeconds)
      .sort((a, b) => a - b);

    let minGapSec: number;
    const meanGapSec = this.round3(intervalSec / sortedPhases.length);

    if (sortedPhases.length === 1) {
      minGapSec = this.round3(intervalSec);
    } else {
      minGapSec = Infinity;
      for (let i = 0; i < sortedPhases.length; i += 1) {
        const curr = sortedPhases[i]!;
        const next = sortedPhases[(i + 1) % sortedPhases.length]!;
        const gap =
          i === sortedPhases.length - 1
            ? intervalSec - curr + next
            : next - curr;
        if (gap < minGapSec) {
          minGapSec = gap;
        }
      }
      minGapSec = this.round3(Math.max(0, minGapSec));
    }

    return {
      ...baseGroup,
      minInterProbeGapSeconds: minGapSec,
      meanInterProbeGapSeconds: meanGapSec,
    };
  }

  private static computeGroupBurstMetrics(
    entries: ReadonlyArray<{
      readonly plan: AllocatedEndpointPlan;
      readonly slots: readonly ScheduledProbeSlot[];
    }>,
    config: ResolvedSchedulerConfig
  ): BurstReductionMetrics {
    if (entries.length === 0) {
      return this.buildZeroBurstMetrics(
        config.burstWindowSeconds,
        config.evaluationWindowSeconds ?? MIN_EVALUATION_WINDOW_SECONDS
      );
    }

    const maxEffectiveInterval = Math.max(
      ...entries.map((e) => e.plan.effectiveIntervalSeconds ?? 0),
      ...entries.map((e) => e.plan.desired.target.baseIntervalSeconds)
    );
    const evaluationWindowSeconds =
      config.evaluationWindowSeconds ??
      Math.max(
        MIN_EVALUATION_WINDOW_SECONDS,
        Math.min(MAX_EVALUATION_WINDOW_SECONDS, Math.ceil(maxEffectiveInterval))
      );

    const bucketSec = config.burstWindowSeconds;
    const numBuckets = Math.max(
      1,
      Math.ceil(evaluationWindowSeconds / bucketSec)
    );

    const baselineBuckets = new Map<number, number>();
    let baselineTotal = 0;

    const scheduledBuckets = new Map<number, number>();
    const scheduledTimestamps: number[] = [];
    let scheduledTotal = 0;

    for (const entry of entries) {
      const target = entry.plan.desired.target;
      const baseInterval = target.baseIntervalSeconds;
      const effectiveInterval = entry.plan.effectiveIntervalSeconds;
      if (!target.isActive || effectiveInterval === null) {
        continue;
      }

      // Unjittered baseline: all (region x shard) probes fire synchronously at t = 0, baseInterval, 2*baseInterval...
      for (let t = 0; t < evaluationWindowSeconds - EPSILON; t += baseInterval) {
        const bucket = Math.floor(t / bucketSec);
        baselineBuckets.set(
          bucket,
          (baselineBuckets.get(bucket) ?? 0) + target.totalSlots
        );
        baselineTotal += target.totalSlots;
      }

      // Dispersed & rate-budgeted schedule
      for (const slot of entry.slots) {
        for (
          let t = slot.phaseOffsetSeconds;
          t < evaluationWindowSeconds - EPSILON;
          t += effectiveInterval
        ) {
          const bucket = Math.floor(t / bucketSec);
          scheduledBuckets.set(
            bucket,
            (scheduledBuckets.get(bucket) ?? 0) + 1
          );
          scheduledTimestamps.push(t);
          scheduledTotal += 1;
        }
      }
    }

    let unjitteredPeak = 0;
    for (const count of baselineBuckets.values()) {
      if (count > unjitteredPeak) {
        unjitteredPeak = count;
      }
    }

    let scheduledPeak = 0;
    for (const count of scheduledBuckets.values()) {
      if (count > scheduledPeak) {
        scheduledPeak = count;
      }
    }

    const baselineMean = baselineTotal / numBuckets;
    const scheduledMean = scheduledTotal / numBuckets;

    const burstReductionCount = Math.max(0, unjitteredPeak - scheduledPeak);
    const burstReductionRatio =
      unjitteredPeak > 0
        ? this.round4(this.clamp(burstReductionCount / unjitteredPeak, 0, 1))
        : 0;
    const burstReductionPercent = this.round2(burstReductionRatio * 100);

    const peakToMeanRatioBefore =
      baselineMean > EPSILON ? this.round2(unjitteredPeak / baselineMean) : 0;
    const peakToMeanRatioAfter =
      scheduledMean > EPSILON ? this.round2(scheduledPeak / scheduledMean) : 0;

    let minInterProbeGapSeconds: number | null = null;
    let meanInterProbeGapSeconds: number | null = null;

    if (scheduledTimestamps.length >= 2) {
      scheduledTimestamps.sort((a, b) => a - b);
      let minGap = Infinity;
      let sumGap = 0;
      for (let i = 1; i < scheduledTimestamps.length; i += 1) {
        const gap = scheduledTimestamps[i]! - scheduledTimestamps[i - 1]!;
        sumGap += gap;
        if (gap < minGap) {
          minGap = gap;
        }
      }
      minInterProbeGapSeconds = this.round3(Math.max(0, minGap));
      meanInterProbeGapSeconds = this.round3(
        sumGap / (scheduledTimestamps.length - 1)
      );
    } else if (scheduledTimestamps.length === 1) {
      const singleInterval =
        entries[0]?.plan.effectiveIntervalSeconds ?? evaluationWindowSeconds;
      minInterProbeGapSeconds = this.round3(singleInterval);
      meanInterProbeGapSeconds = this.round3(singleInterval);
    }

    return {
      burstWindowSeconds: bucketSec,
      evaluationWindowSeconds,
      unjitteredPeakProbesPerSecond: unjitteredPeak,
      scheduledPeakProbesPerSecond: scheduledPeak,
      burstReductionCount,
      burstReductionRatio,
      burstReductionPercent,
      peakToMeanRatioBefore,
      peakToMeanRatioAfter,
      minInterProbeGapSeconds,
      meanInterProbeGapSeconds,
    };
  }

  private static assembleEndpointSchedule(params: {
    plan: AllocatedEndpointPlan;
    hostPeerCount: number;
    hostTotalAllocatedRps: number;
    hostUtilizationRatio: number;
    slots: readonly ScheduledProbeSlot[];
    burstMetrics: BurstReductionMetrics;
    config: ResolvedSchedulerConfig;
  }): EndpointProbeSchedule {
    const {
      plan,
      hostPeerCount,
      hostTotalAllocatedRps,
      hostUtilizationRatio,
      slots,
      burstMetrics,
      config,
    } = params;
    const target = plan.desired.target;

    const cadenceMultiplier =
      plan.effectiveIntervalSeconds !== null
        ? this.round4(plan.effectiveIntervalSeconds / target.baseIntervalSeconds)
        : 0;

    const nextProbeAt = slots[0]?.nextRunAt ?? null;

    const summary = !target.isActive
      ? `Endpoint "${target.name}" (${target.host}) is paused; 0 probes scheduled.`
      : `Schedule for "${target.name}" (${target.host}): mode=${plan.mode}, interval=${plan.effectiveIntervalSeconds}s (base ${target.baseIntervalSeconds}s, ${cadenceMultiplier}x) across ${slots.length} slot${slots.length === 1 ? '' : 's'}, allocated=${this.round4(plan.allocatedRps)} RPS (${this.round2(plan.allocatedProbesPerHour)}/hr), burst reduction -${burstMetrics.burstReductionPercent}% (${burstMetrics.unjitteredPeakProbesPerSecond} -> ${burstMetrics.scheduledPeakProbesPerSecond} probes/${burstMetrics.burstWindowSeconds}s).`;

    return {
      endpointId: target.endpointId,
      name: target.name,
      targetUrl: target.targetUrl,
      host: target.host,
      isActive: target.isActive,
      regions: target.regions,
      shardCount: target.shardCount,
      totalSlots: target.isActive ? target.totalSlots : 0,
      cadence: {
        mode: plan.mode,
        strategy: plan.strategy,
        priorityTier: plan.desired.priorityTier,
        baseIntervalSeconds: target.baseIntervalSeconds,
        desiredIntervalSeconds: plan.desired.desiredIntervalSeconds,
        effectiveIntervalSeconds: plan.effectiveIntervalSeconds,
        cadenceMultiplier,
        reasons: Object.freeze([...plan.reasons]),
      },
      rateBudget: {
        host: target.host,
        hostPeerCount,
        hostMaxRpsCap: this.round6(config.effectiveHostRpsCap),
        hostMaxHourlyCap: this.round2(config.effectiveHostHourlyCap),
        desiredRps: this.round6(plan.desired.desiredRps),
        allocatedRps: this.round6(plan.allocatedRps),
        desiredProbesPerHour: this.round2(plan.desired.desiredProbesPerHour),
        allocatedProbesPerHour: this.round2(plan.allocatedProbesPerHour),
        hostTotalAllocatedRps: this.round6(hostTotalAllocatedRps),
        hostUtilizationRatio,
        wasBudgetClamped: plan.wasBudgetClamped,
        budgetClampFactor: plan.budgetClampFactor,
      },
      burstMetrics,
      nextProbeAt,
      slots: Object.freeze(slots),
      summary,
    };
  }

  private static buildEmptyFleetReport(
    config: ResolvedSchedulerConfig
  ): FleetProbeScheduleReport {
    return {
      evaluatedAt: config.evaluatedAt.toISOString(),
      totalEndpoints: 0,
      activeEndpoints: 0,
      saturatedHostsCount: 0,
      endpoints: Object.freeze([]),
      hostBudgets: Object.freeze([]),
      fleetBurstMetrics: this.buildZeroBurstMetrics(
        config.burstWindowSeconds,
        config.evaluationWindowSeconds ?? MIN_EVALUATION_WINDOW_SECONDS
      ),
      summary: 'No endpoints provided for probe budget scheduling.',
    };
  }

  private static buildZeroBurstMetrics(
    burstWindowSeconds: number,
    evaluationWindowSeconds: number
  ): BurstReductionMetrics {
    return {
      burstWindowSeconds,
      evaluationWindowSeconds,
      unjitteredPeakProbesPerSecond: 0,
      scheduledPeakProbesPerSecond: 0,
      burstReductionCount: 0,
      burstReductionRatio: 0,
      burstReductionPercent: 0,
      peakToMeanRatioBefore: 0,
      peakToMeanRatioAfter: 0,
      minInterProbeGapSeconds: null,
      meanInterProbeGapSeconds: null,
    };
  }

  /**
   * Deterministic FNV-1a 32-bit hash + Murmur avalanche finalizer mapped to [0, 1).
   */
  private static hashToUnit(seed: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < seed.length; i += 1) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x85ebca6b);
    hash ^= hash >>> 13;
    hash = Math.imul(hash, 0xc2b2ae35);
    hash ^= hash >>> 16;
    return (hash >>> 0) / 4_294_967_296;
  }

  private static clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    return Math.max(min, Math.min(max, value));
  }

  private static ceil2(value: number): number {
    if (!Number.isFinite(value)) return 0;
    const rounded = Math.ceil(value * 100 - 1e-9) / 100;
    return Object.is(rounded, -0) ? 0 : rounded;
  }

  private static round2(value: number): number {
    return this.roundTo(value, 2);
  }

  private static round3(value: number): number {
    return this.roundTo(value, 3);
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
