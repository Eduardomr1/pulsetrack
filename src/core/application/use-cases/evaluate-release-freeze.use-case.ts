import { HealthCheckResult } from '../../domain/entities/health-check.entity';
import { MaintenanceWindow } from '../../domain/entities/maintenance-window.entity';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import { IHealthCheckRepository } from '../../domain/ports/health-check.repository';
import { IIncidentRepository } from '../../domain/ports/incident.repository';
import { IMaintenanceWindowRepository } from '../../domain/ports/maintenance-window.repository';
import {
  CircuitBreakerState,
  EndpointCircuitBreakerService,
} from '../../domain/services/endpoint-circuit-breaker.service';
import {
  MultiWindowBurnRateEvaluator,
  MultiWindowBurnReport,
} from '../../domain/services/multi-window-burn-rate.service';
import {
  DeploymentRiskTier,
  ReleaseFreezeEvaluationReport,
  ReleaseFreezePolicyOptions,
  ReleaseFreezePolicyService,
} from '../../domain/services/release-freeze-policy.service';
import {
  SloCalculatorService,
  SloReport,
} from '../../domain/services/slo-calculator.service';
import { BurnRatePolicyVo } from '../../domain/value-objects/burn-rate-window.vo';

export type ReleaseFreezeErrorCode = 'NOT_FOUND' | 'VALIDATION_ERROR';

export class ReleaseFreezeError extends Error {
  public readonly code: ReleaseFreezeErrorCode;

  constructor(code: ReleaseFreezeErrorCode, message: string) {
    super(message);
    this.name = 'ReleaseFreezeError';
    this.code = code;
  }
}

export interface EvaluateReleaseFreezeCommand {
  readonly endpointId: string;
  readonly windowHours?: number;
  readonly tier?: DeploymentRiskTier;
  readonly minRemainingBudgetPct?: number;
  readonly emergencyHotfixOverride?: boolean;
  readonly nowIso?: string;
  readonly referenceTime?: Date;
  readonly targetSloPercentage?: number;
  readonly maxSamples?: number;
  readonly circuitState?: CircuitBreakerState;
  readonly policy?: ReleaseFreezePolicyOptions;
}

export interface EvaluateReleaseFreezeResult {
  readonly endpoint: {
    readonly id: string;
    readonly name: string;
    readonly targetUrl: string;
    readonly isActive: boolean;
    readonly intervalSeconds: number;
    readonly timeoutMs: number;
    readonly tags: readonly string[];
  };
  readonly queryWindow: {
    readonly windowHours: number;
    readonly from: string;
    readonly to: string;
    readonly maxSamples: number;
    readonly targetSloPercentage: number;
  };
  readonly telemetryContext: {
    readonly totalChecksInWindow: number;
    readonly excludedMaintenanceChecks: number;
    readonly evaluatedChecks: number;
    readonly openIncidentsCount: number;
    readonly activeMaintenanceWindowIds: readonly string[];
    readonly circuitState: CircuitBreakerState;
    readonly sloReport: SloReport;
    readonly burnReport: MultiWindowBurnReport;
  };
  readonly evaluatedAt: string;
  readonly report: ReleaseFreezeEvaluationReport;
}

const DEFAULT_WINDOW_HOURS = 720; // 30 days
const MIN_WINDOW_HOURS = 1;
const MAX_WINDOW_HOURS = 2160; // 90 days
const DEFAULT_MAX_SAMPLES = 5000;
const MIN_MAX_SAMPLES = 10;
const MAX_MAX_SAMPLES = 20_000;
const DEFAULT_TARGET_SLO_PERCENTAGE = 99.9;
const INCIDENT_QUERY_LIMIT = 500;
const MS_PER_HOUR = 3_600_000;
const ISO_8601_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;

/**
 * Application use case that orchestrates endpoint, probe telemetry, open incident,
 * and maintenance-window repositories with `SloCalculatorService`,
 * `MultiWindowBurnRateEvaluator`, `EndpointCircuitBreakerService`, and
 * `ReleaseFreezePolicyService` to compute deployment freeze posture.
 */
export class EvaluateReleaseFreezeUseCase {
  constructor(
    private readonly endpointRepo: IEndpointRepository,
    private readonly healthCheckRepo: IHealthCheckRepository,
    private readonly incidentRepo: IIncidentRepository,
    private readonly maintenanceWindowRepo?: IMaintenanceWindowRepository,
    private readonly policyService: ReleaseFreezePolicyService = new ReleaseFreezePolicyService(),
    private readonly burnEvaluator: MultiWindowBurnRateEvaluator = new MultiWindowBurnRateEvaluator()
  ) {}

  public static resolveEvaluationTime(
    command: Pick<EvaluateReleaseFreezeCommand, 'referenceTime' | 'nowIso'>
  ): Date {
    if (command.referenceTime !== undefined) {
      if (
        !(command.referenceTime instanceof Date) ||
        !Number.isFinite(command.referenceTime.getTime())
      ) {
        throw new ReleaseFreezeError(
          'VALIDATION_ERROR',
          'referenceTime must be a valid Date'
        );
      }
      return new Date(command.referenceTime.getTime());
    }

    if (command.nowIso !== undefined) {
      const trimmed = command.nowIso.trim();
      if (!trimmed || !ISO_8601_PATTERN.test(trimmed)) {
        throw new ReleaseFreezeError(
          'VALIDATION_ERROR',
          'nowIso must be a valid ISO-8601 timestamp'
        );
      }
      const parsedMs = Date.parse(trimmed);
      if (!Number.isFinite(parsedMs)) {
        throw new ReleaseFreezeError(
          'VALIDATION_ERROR',
          'nowIso must be a valid ISO-8601 timestamp'
        );
      }
      return new Date(parsedMs);
    }

    return new Date();
  }

  public async execute(
    command: EvaluateReleaseFreezeCommand
  ): Promise<EvaluateReleaseFreezeResult> {
    const endpointId = command.endpointId?.trim();
    if (!endpointId) {
      throw new ReleaseFreezeError(
        'VALIDATION_ERROR',
        'endpointId is required'
      );
    }

    const windowHours = command.windowHours ?? DEFAULT_WINDOW_HOURS;
    if (
      !Number.isFinite(windowHours) ||
      windowHours < MIN_WINDOW_HOURS ||
      windowHours > MAX_WINDOW_HOURS
    ) {
      throw new ReleaseFreezeError(
        'VALIDATION_ERROR',
        `windowHours must be between ${MIN_WINDOW_HOURS} and ${MAX_WINDOW_HOURS}`
      );
    }

    const maxSamples = command.maxSamples ?? DEFAULT_MAX_SAMPLES;
    if (
      !Number.isInteger(maxSamples) ||
      maxSamples < MIN_MAX_SAMPLES ||
      maxSamples > MAX_MAX_SAMPLES
    ) {
      throw new ReleaseFreezeError(
        'VALIDATION_ERROR',
        `maxSamples must be an integer between ${MIN_MAX_SAMPLES} and ${MAX_MAX_SAMPLES}`
      );
    }

    const targetSloPercentage =
      command.targetSloPercentage ?? DEFAULT_TARGET_SLO_PERCENTAGE;
    if (
      !Number.isFinite(targetSloPercentage) ||
      targetSloPercentage <= 0 ||
      targetSloPercentage >= 100
    ) {
      throw new ReleaseFreezeError(
        'VALIDATION_ERROR',
        'targetSloPercentage must be strictly between 0 and 100'
      );
    }

    if (
      command.minRemainingBudgetPct !== undefined &&
      (!Number.isFinite(command.minRemainingBudgetPct) ||
        command.minRemainingBudgetPct < 0 ||
        command.minRemainingBudgetPct > 100)
    ) {
      throw new ReleaseFreezeError(
        'VALIDATION_ERROR',
        'minRemainingBudgetPct must be a finite percentage in [0, 100]'
      );
    }

    const tier: DeploymentRiskTier = command.tier ?? 'STANDARD';
    const emergencyHotfixOverride = command.emergencyHotfixOverride ?? false;
    if (emergencyHotfixOverride && tier !== 'EMERGENCY_HOTFIX') {
      throw new ReleaseFreezeError(
        'VALIDATION_ERROR',
        'emergencyHotfixOverride is only allowed when tier is EMERGENCY_HOTFIX'
      );
    }

    const evaluatedAt = EvaluateReleaseFreezeUseCase.resolveEvaluationTime(command);

    const endpoint = await this.endpointRepo.findById(endpointId);
    if (!endpoint) {
      throw new ReleaseFreezeError(
        'NOT_FOUND',
        `Endpoint not found: ${endpointId}`
      );
    }

    const to = new Date(evaluatedAt.getTime());
    const from = new Date(to.getTime() - windowHours * MS_PER_HOUR);

    const [
      recentChecks,
      endpointIncidents,
      overlappingWindows,
      activeAtWindows,
    ] = await Promise.all([
      this.healthCheckRepo.findHistory({
        endpointId: endpoint.id,
        from,
        to,
        limit: maxSamples,
      }),
      this.incidentRepo.findByEndpointId(endpoint.id, INCIDENT_QUERY_LIMIT),
      this.maintenanceWindowRepo
        ? this.maintenanceWindowRepo.findOverlappingRange({
            from,
            to,
            endpointId: endpoint.id,
          })
        : Promise.resolve([]),
      this.maintenanceWindowRepo
        ? this.maintenanceWindowRepo.findActiveAt(evaluatedAt, endpoint.id)
        : Promise.resolve([]),
    ]);

    const maintenanceWindows = this.mergeMaintenanceWindows(
      overlappingWindows,
      activeAtWindows
    );
    const activeMaintenanceWindows = maintenanceWindows.filter((win) =>
      win.containsTimestamp(evaluatedAt, endpoint.id)
    );
    const inMaintenanceWindow = activeMaintenanceWindows.length > 0;

    const eligibleChecks = this.excludeMaintenanceChecks(
      recentChecks,
      maintenanceWindows,
      endpoint.id
    );
    const excludedMaintenanceChecks =
      recentChecks.length - eligibleChecks.length;

    let healthyChecks = 0;
    let degradedChecks = 0;
    let downChecks = 0;
    for (const check of eligibleChecks) {
      if (check.isFailed()) {
        downChecks += 1;
      } else if (check.isDegraded()) {
        degradedChecks += 1;
      } else {
        healthyChecks += 1;
      }
    }

    const sloWindowDays = windowHours / 24;
    const complianceDays = Math.max(1, sloWindowDays);

    const sloReport = SloCalculatorService.calculate({
      totalChecks: eligibleChecks.length,
      healthyChecks,
      degradedChecks,
      downChecks,
      targetSloPercentage,
      windowDays: sloWindowDays,
      checkIntervalSeconds: endpoint.intervalSeconds,
    });

    const burnPolicy = BurnRatePolicyVo.googleSreDefaults(
      targetSloPercentage,
      complianceDays
    );
    const burnSamples =
      MultiWindowBurnRateEvaluator.fromHealthChecks(eligibleChecks);
    const burnReport = this.burnEvaluator.evaluate(burnSamples, {
      policy: burnPolicy,
      evaluationTime: evaluatedAt,
    });

    let circuitState: CircuitBreakerState = command.circuitState ?? 'CLOSED';
    let circuitCooldownRemainingSeconds: number | undefined;

    if (command.circuitState === undefined && eligibleChecks.length > 0) {
      const circuitDecision = EndpointCircuitBreakerService.evaluateTransition(
        EndpointCircuitBreakerService.createInitialState(endpoint.id),
        {
          endpointId: endpoint.id,
          now: evaluatedAt,
          recentChecks: eligibleChecks,
          burnReport,
          inMaintenanceWindow,
        }
      );
      circuitState = circuitDecision.state;
      if (circuitDecision.state === 'OPEN') {
        circuitCooldownRemainingSeconds =
          circuitDecision.remainingCooldownSeconds;
      }
    }

    const openIncidents = endpointIncidents.filter(
      (inc) => inc.endpointId === endpoint.id && inc.isOpen()
    );

    const effectivePolicy: ReleaseFreezePolicyOptions = {
      ...command.policy,
      minRemainingBudgetPct:
        command.minRemainingBudgetPct ?? command.policy?.minRemainingBudgetPct,
      sloWindowDays: command.policy?.sloWindowDays ?? complianceDays,
    };

    let report: ReleaseFreezeEvaluationReport;
    try {
      report = this.policyService.evaluate({
        endpointId: endpoint.id,
        evaluationTime: evaluatedAt,
        tier,
        emergencyHotfixOverride,
        sloReport,
        burnReport,
        incidents: openIncidents,
        circuitState,
        circuitCooldownRemainingSeconds,
        maintenance: {
          inMaintenanceWindow,
          excludedMaintenanceProbesCount: excludedMaintenanceChecks,
        },
        maintenanceWindows: activeMaintenanceWindows,
        policy: effectivePolicy,
      });
    } catch (error) {
      if (error instanceof ReleaseFreezeError) {
        throw error;
      }
      throw new ReleaseFreezeError(
        'VALIDATION_ERROR',
        error instanceof Error
          ? error.message
          : 'Invalid release freeze policy parameters'
      );
    }

    return {
      endpoint: {
        id: endpoint.id,
        name: endpoint.name,
        targetUrl: endpoint.url.value,
        isActive: endpoint.isActive,
        intervalSeconds: endpoint.intervalSeconds,
        timeoutMs: endpoint.timeoutMs,
        tags: Object.freeze([...endpoint.tags]),
      },
      queryWindow: {
        windowHours,
        from: from.toISOString(),
        to: to.toISOString(),
        maxSamples,
        targetSloPercentage,
      },
      telemetryContext: {
        totalChecksInWindow: recentChecks.length,
        excludedMaintenanceChecks,
        evaluatedChecks: eligibleChecks.length,
        openIncidentsCount: openIncidents.length,
        activeMaintenanceWindowIds: Object.freeze(
          activeMaintenanceWindows.map((win) => win.id)
        ),
        circuitState,
        sloReport,
        burnReport,
      },
      evaluatedAt: evaluatedAt.toISOString(),
      report,
    };
  }

  private mergeMaintenanceWindows(
    overlapping: readonly MaintenanceWindow[],
    activeAt: readonly MaintenanceWindow[]
  ): MaintenanceWindow[] {
    const byId = new Map<string, MaintenanceWindow>();
    for (const win of overlapping) {
      byId.set(win.id, win);
    }
    for (const win of activeAt) {
      byId.set(win.id, win);
    }
    return Array.from(byId.values());
  }

  private excludeMaintenanceChecks(
    checks: readonly HealthCheckResult[],
    maintenanceWindows: readonly MaintenanceWindow[],
    endpointId: string
  ): HealthCheckResult[] {
    if (maintenanceWindows.length === 0) {
      return [...checks];
    }
    return checks.filter(
      (check) =>
        !maintenanceWindows.some((win) =>
          win.containsTimestamp(check.timestamp, endpointId)
        )
    );
  }
}
