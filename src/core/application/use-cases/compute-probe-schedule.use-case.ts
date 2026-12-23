import { IncidentSeverity } from '../../domain/entities/incident.entity';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import { IHealthCheckRepository } from '../../domain/ports/health-check.repository';
import { IIncidentRepository } from '../../domain/ports/incident.repository';
import { IMaintenanceWindowRepository } from '../../domain/ports/maintenance-window.repository';
import {
  CircuitBreakerDecision,
  CircuitBreakerState,
  EndpointCircuitBreakerService,
} from '../../domain/services/endpoint-circuit-breaker.service';
import {
  MultiWindowBurnRateEvaluator,
  MultiWindowBurnReport,
} from '../../domain/services/multi-window-burn-rate.service';
import {
  BurstReductionMetrics,
  EndpointProbeSchedule,
  HostRateBudgetSummary,
  ProbeBudgetSchedulerConfig,
  ProbeBudgetSchedulerService,
  ProbeScheduleTargetInput,
} from '../../domain/services/probe-budget-scheduler.service';

export type ProbeScheduleErrorCode = 'NOT_FOUND' | 'VALIDATION_ERROR';

export class ProbeScheduleError extends Error {
  public readonly code: ProbeScheduleErrorCode;

  constructor(code: ProbeScheduleErrorCode, message: string) {
    super(message);
    this.name = 'ProbeScheduleError';
    this.code = code;
  }
}

export interface ComputeProbeScheduleCommand {
  readonly endpointId: string;
  readonly regions?: readonly string[];
  readonly shardCount?: number;
  readonly maxHostRps?: number;
  readonly maxHostProbesPerHour?: number;
  readonly minIntervalSeconds?: number;
  readonly maxIntervalSeconds?: number;
  readonly jitterRatio?: number;
  readonly burstWindowSeconds?: number;
  readonly evaluationWindowSeconds?: number;
  readonly burnRate?: number;
  readonly isBurnFiring?: boolean;
  readonly circuitState?: CircuitBreakerState;
  readonly includePeers?: boolean;
  readonly referenceTime?: Date;
}

export interface ComputeProbeScheduleResult {
  readonly endpoint: {
    readonly id: string;
    readonly name: string;
    readonly targetUrl: string;
    readonly host: string;
    readonly isActive: boolean;
    readonly intervalSeconds: number;
    readonly timeoutMs: number;
    readonly tags: readonly string[];
  };
  readonly context: {
    readonly evaluatedAt: string;
    readonly includePeers: boolean;
    readonly sameHostPeersCount: number;
    readonly sameHostPeerIds: readonly string[];
    readonly openIncidentsCount: number;
    readonly highestIncidentSeverity: IncidentSeverity | null;
    readonly activeMaintenanceWindowIds: readonly string[];
    readonly inMaintenanceWindow: boolean;
    readonly derivedBurnRate: number;
    readonly isBurnFiring: boolean;
    readonly circuitState: CircuitBreakerState;
    readonly telemetrySamplesInspected: number;
  };
  readonly schedule: EndpointProbeSchedule;
  readonly hostBudget: HostRateBudgetSummary;
  readonly fleetBurstMetrics: BurstReductionMetrics;
}

const TELEMETRY_LOOKBACK_HOURS = 6;
const TELEMETRY_MAX_SAMPLES = 500;
const INCIDENT_QUERY_LIMIT = 100;
const MS_PER_HOUR = 3_600_000;

/**
 * Application use case that composes endpoint, incident, maintenance-window, and
 * optional health-check repositories with `ProbeBudgetSchedulerService` to produce a
 * deterministic, rate-budgeted, jitter-dispersed probe schedule for a target endpoint
 * alongside its co-hosted peer cohort.
 */
export class ComputeProbeScheduleUseCase {
  private readonly burnEvaluator = new MultiWindowBurnRateEvaluator();

  constructor(
    private readonly endpointRepo: IEndpointRepository,
    private readonly incidentRepo: IIncidentRepository,
    private readonly maintenanceWindowRepo: IMaintenanceWindowRepository,
    private readonly healthCheckRepo?: IHealthCheckRepository,
    private readonly schedulerService: ProbeBudgetSchedulerService = new ProbeBudgetSchedulerService()
  ) {}

  public async execute(
    command: ComputeProbeScheduleCommand
  ): Promise<ComputeProbeScheduleResult> {
    const endpointId = command.endpointId?.trim();
    if (!endpointId) {
      throw new ProbeScheduleError(
        'VALIDATION_ERROR',
        'endpointId is required'
      );
    }

    const evaluatedAt = command.referenceTime ?? new Date();
    if (!Number.isFinite(evaluatedAt.getTime())) {
      throw new ProbeScheduleError(
        'VALIDATION_ERROR',
        'referenceTime must be a valid Date'
      );
    }

    const includePeers = command.includePeers ?? true;

    const endpoint = await this.endpointRepo.findById(endpointId);
    if (!endpoint) {
      throw new ProbeScheduleError(
        'NOT_FOUND',
        `Endpoint not found: ${endpointId}`
      );
    }

    const targetHost = endpoint.url.host.toLowerCase();
    const shouldQueryTelemetry =
      this.healthCheckRepo !== undefined &&
      (command.burnRate === undefined ||
        command.isBurnFiring === undefined ||
        command.circuitState === undefined);

    const telemetryFrom = new Date(
      evaluatedAt.getTime() - TELEMETRY_LOOKBACK_HOURS * MS_PER_HOUR
    );

    const [
      activeFleetEndpoints,
      targetIncidents,
      targetMaintWindows,
      recentChecks,
    ] = await Promise.all([
      includePeers ? this.endpointRepo.findAllActive() : Promise.resolve([]),
      this.incidentRepo.findByEndpointId(endpoint.id, INCIDENT_QUERY_LIMIT),
      this.maintenanceWindowRepo.findActiveAt(evaluatedAt, endpoint.id),
      shouldQueryTelemetry && this.healthCheckRepo
        ? this.healthCheckRepo.findHistory({
            endpointId: endpoint.id,
            from: telemetryFrom,
            to: evaluatedAt,
            limit: TELEMETRY_MAX_SAMPLES,
          })
        : Promise.resolve([]),
    ]);

    const sameHostPeers = activeFleetEndpoints
      .filter(
        (peer) =>
          peer.id !== endpoint.id &&
          peer.url.host.toLowerCase() === targetHost
      )
      .sort((a, b) => a.id.localeCompare(b.id));

    const [peerActiveIncidents, peerMaintWindows] =
      sameHostPeers.length > 0
        ? await Promise.all([
            Promise.all(
              sameHostPeers.map((peer) =>
                this.incidentRepo.findActiveByEndpointId(peer.id)
              )
            ),
            Promise.all(
              sameHostPeers.map((peer) =>
                this.maintenanceWindowRepo.findActiveAt(evaluatedAt, peer.id)
              )
            ),
          ])
        : [[], []];

    let burnReport: MultiWindowBurnReport | undefined;
    let circuitDecision: CircuitBreakerDecision | undefined;

    if (recentChecks.length > 0) {
      const burnSamples =
        MultiWindowBurnRateEvaluator.fromHealthChecks(recentChecks);
      burnReport = this.burnEvaluator.evaluate(burnSamples, {
        evaluationTime: evaluatedAt,
      });

      if (command.circuitState === undefined) {
        const inMaint = targetMaintWindows.some((win) =>
          win.containsTimestamp(evaluatedAt, endpoint.id)
        );
        circuitDecision = EndpointCircuitBreakerService.evaluateTransition(
          EndpointCircuitBreakerService.createInitialState(endpoint.id),
          {
            endpointId: endpoint.id,
            now: evaluatedAt,
            recentChecks,
            burnReport,
            inMaintenanceWindow: inMaint,
          }
        );
      }
    }

    const targetInput = ProbeBudgetSchedulerService.fromEndpointEntity({
      endpoint,
      incidents: targetIncidents,
      maintenanceWindows: targetMaintWindows,
      burnReport,
      circuitDecision,
      circuitState: command.circuitState,
      burnRate: command.burnRate,
      isBurnFiring: command.isBurnFiring,
      regions: command.regions,
      shardCount: command.shardCount,
      now: evaluatedAt,
    });

    const peerInputs: ProbeScheduleTargetInput[] = sameHostPeers.map(
      (peer, idx) => {
        const activeInc = peerActiveIncidents[idx];
        const maintWindows = peerMaintWindows[idx] ?? [];
        return ProbeBudgetSchedulerService.fromEndpointEntity({
          endpoint: peer,
          incidents: activeInc ? [activeInc] : [],
          maintenanceWindows: maintWindows,
          regions: command.regions,
          shardCount: command.shardCount,
          now: evaluatedAt,
        });
      }
    );

    const schedulerConfig: ProbeBudgetSchedulerConfig = {
      regions: command.regions,
      shardCount: command.shardCount,
      maxHostRps: command.maxHostRps,
      maxHostProbesPerHour: command.maxHostProbesPerHour,
      minIntervalSeconds: command.minIntervalSeconds,
      maxIntervalSeconds: command.maxIntervalSeconds,
      jitterRatio: command.jitterRatio,
      burstWindowSeconds: command.burstWindowSeconds,
      evaluationWindowSeconds: command.evaluationWindowSeconds,
      now: evaluatedAt,
    };

    try {
      const fleetReport = this.schedulerService.scheduleFleet(
        [targetInput, ...peerInputs],
        schedulerConfig
      );
      const schedule = fleetReport.endpoints.find(
        (item) => item.endpointId === endpoint.id
      );
      const hostBudget = fleetReport.hostBudgets.find(
        (item) => item.host === targetHost
      );

      if (!schedule || !hostBudget) {
        throw new Error(
          `Scheduler did not emit schedule for endpoint ${endpoint.id}`
        );
      }

      const effectiveMaintWindows = targetMaintWindows.filter((win) =>
        win.containsTimestamp(evaluatedAt, endpoint.id)
      );

      return {
        endpoint: {
          id: endpoint.id,
          name: endpoint.name,
          targetUrl: endpoint.url.value,
          host: targetHost,
          isActive: endpoint.isActive,
          intervalSeconds: endpoint.intervalSeconds,
          timeoutMs: endpoint.timeoutMs,
          tags: Object.freeze([...endpoint.tags]),
        },
        context: {
          evaluatedAt: evaluatedAt.toISOString(),
          includePeers,
          sameHostPeersCount: sameHostPeers.length,
          sameHostPeerIds: Object.freeze(sameHostPeers.map((p) => p.id)),
          openIncidentsCount: targetInput.openIncidents ?? 0,
          highestIncidentSeverity: targetInput.highestIncidentSeverity ?? null,
          activeMaintenanceWindowIds: Object.freeze(
            effectiveMaintWindows.map((win) => win.id)
          ),
          inMaintenanceWindow: Boolean(targetInput.inMaintenanceWindow),
          derivedBurnRate: Number((targetInput.burnRate ?? 0).toFixed(2)),
          isBurnFiring: Boolean(targetInput.isBurnFiring),
          circuitState: targetInput.circuitState ?? 'CLOSED',
          telemetrySamplesInspected: recentChecks.length,
        },
        schedule,
        hostBudget,
        fleetBurstMetrics: fleetReport.fleetBurstMetrics,
      };
    } catch (error) {
      if (error instanceof ProbeScheduleError) {
        throw error;
      }
      throw new ProbeScheduleError(
        'VALIDATION_ERROR',
        error instanceof Error
          ? error.message
          : 'Invalid probe schedule parameters'
      );
    }
  }
}
