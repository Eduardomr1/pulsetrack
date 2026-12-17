import { MaintenanceWindow } from '../../domain/entities/maintenance-window.entity';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import {
  EndpointAggregates,
  IHealthCheckRepository,
} from '../../domain/ports/health-check.repository';
import { IIncidentRepository } from '../../domain/ports/incident.repository';
import { IMaintenanceWindowRepository } from '../../domain/ports/maintenance-window.repository';
import {
  CanaryGatePolicyOptions,
  CanaryProbeSample,
  CanaryReleaseGateReport,
  CanaryReleaseGateService,
} from '../../domain/services/canary-release-gate.service';

export type CanaryReleaseGateErrorCode = 'NOT_FOUND' | 'VALIDATION_ERROR';

export class CanaryReleaseGateError extends Error {
  public readonly code: CanaryReleaseGateErrorCode;

  constructor(code: CanaryReleaseGateErrorCode, message: string) {
    super(message);
    this.name = 'CanaryReleaseGateError';
    this.code = code;
  }
}

export interface EvaluateCanaryReleaseCommand {
  readonly endpointId: string;
  readonly releaseVersion?: string;
  readonly canaryId?: string;
  readonly evaluationTime?: Date;
  readonly baselineFrom?: Date;
  readonly baselineTo?: Date;
  readonly candidateFrom?: Date;
  readonly candidateTo?: Date;
  readonly baselineWindowMinutes?: number;
  readonly candidateWindowMinutes?: number;
  readonly sloWindowDays?: number;
  readonly maxSamples?: number;
  readonly baselineSamples?: readonly CanaryProbeSample[];
  readonly candidateSamples?: readonly CanaryProbeSample[];
  readonly policy?: CanaryGatePolicyOptions;
}

export interface EvaluateCanaryReleaseResult {
  readonly endpoint: {
    readonly id: string;
    readonly name: string;
    readonly targetUrl: string;
    readonly isActive: boolean;
    readonly intervalSeconds: number;
    readonly timeoutMs: number;
    readonly tags: readonly string[];
  };
  readonly windows: {
    readonly baselineFrom: string;
    readonly baselineTo: string;
    readonly candidateFrom: string;
    readonly candidateTo: string;
    readonly sloFrom: string;
    readonly sloWindowDays: number;
    readonly baselineSource: 'repository' | 'inline';
    readonly candidateSource: 'repository' | 'inline';
    readonly maxSamples: number;
  };
  readonly evaluatedAt: string;
  readonly gate: CanaryReleaseGateReport;
}

const DEFAULT_BASELINE_WINDOW_MINUTES = 120;
const DEFAULT_CANDIDATE_WINDOW_MINUTES = 30;
const DEFAULT_SLO_WINDOW_DAYS = 30;
const DEFAULT_MAX_SAMPLES = 1000;
const MIN_MAX_SAMPLES = 10;
const MAX_MAX_SAMPLES = 5000;
const MAX_WINDOW_DAYS = 90;

/**
 * Application use case that orchestrates endpoint, probe history, incident, and
 * maintenance repositories with `CanaryReleaseGateService` to issue a weighted
 * `PROMOTE | HOLD | ROLLBACK` canary rollout decision.
 */
export class EvaluateCanaryReleaseUseCase {
  constructor(
    private readonly endpointRepo: IEndpointRepository,
    private readonly healthCheckRepo: IHealthCheckRepository,
    private readonly incidentRepo: IIncidentRepository,
    private readonly maintenanceWindowRepo?: IMaintenanceWindowRepository,
    private readonly gateService: CanaryReleaseGateService = new CanaryReleaseGateService()
  ) {}

  public static resolveWindows(
    command: Pick<
      EvaluateCanaryReleaseCommand,
      | 'baselineFrom'
      | 'baselineTo'
      | 'candidateFrom'
      | 'candidateTo'
      | 'baselineWindowMinutes'
      | 'candidateWindowMinutes'
      | 'sloWindowDays'
    >,
    evaluationTime: Date = new Date()
  ): {
    baselineFrom: Date;
    baselineTo: Date;
    candidateFrom: Date;
    candidateTo: Date;
    sloFrom: Date;
    sloWindowDays: number;
  } {
    if (!Number.isFinite(evaluationTime.getTime())) {
      throw new CanaryReleaseGateError(
        'VALIDATION_ERROR',
        'evaluationTime must be a valid Date'
      );
    }

    const sloWindowDays = command.sloWindowDays ?? DEFAULT_SLO_WINDOW_DAYS;
    if (!Number.isInteger(sloWindowDays) || sloWindowDays < 1 || sloWindowDays > MAX_WINDOW_DAYS) {
      throw new CanaryReleaseGateError(
        'VALIDATION_ERROR',
        `sloWindowDays must be an integer between 1 and ${MAX_WINDOW_DAYS}`
      );
    }

    const hasExplicitCandidate =
      command.candidateFrom !== undefined || command.candidateTo !== undefined;
    if (
      command.candidateWindowMinutes !== undefined &&
      hasExplicitCandidate
    ) {
      throw new CanaryReleaseGateError(
        'VALIDATION_ERROR',
        'Do not combine "candidateWindowMinutes" with explicit "candidateFrom"/"candidateTo"'
      );
    }

    if (
      (command.candidateFrom !== undefined) !==
      (command.candidateTo !== undefined)
    ) {
      throw new CanaryReleaseGateError(
        'VALIDATION_ERROR',
        'Both "candidateFrom" and "candidateTo" are required when specifying an explicit candidate window'
      );
    }

    let candidateFrom: Date;
    let candidateTo: Date;

    if (command.candidateFrom && command.candidateTo) {
      const cFromMs = command.candidateFrom.getTime();
      const cToMs = command.candidateTo.getTime();
      if (!Number.isFinite(cFromMs) || !Number.isFinite(cToMs) || cToMs <= cFromMs) {
        throw new CanaryReleaseGateError(
          'VALIDATION_ERROR',
          'Candidate window requires "candidateTo" strictly after "candidateFrom"'
        );
      }
      if (cToMs - cFromMs > MAX_WINDOW_DAYS * 86_400_000) {
        throw new CanaryReleaseGateError(
          'VALIDATION_ERROR',
          `Candidate window cannot exceed ${MAX_WINDOW_DAYS} days`
        );
      }
      candidateFrom = new Date(cFromMs);
      candidateTo = new Date(cToMs);
    } else {
      const candidateWindowMinutes =
        command.candidateWindowMinutes ?? DEFAULT_CANDIDATE_WINDOW_MINUTES;
      if (
        !Number.isFinite(candidateWindowMinutes) ||
        candidateWindowMinutes < 1 ||
        candidateWindowMinutes > 10_080
      ) {
        throw new CanaryReleaseGateError(
          'VALIDATION_ERROR',
          'candidateWindowMinutes must be a finite number between 1 and 10080'
        );
      }
      candidateTo = new Date(evaluationTime.getTime());
      candidateFrom = new Date(
        candidateTo.getTime() - candidateWindowMinutes * 60_000
      );
    }

    const hasExplicitBaseline =
      command.baselineFrom !== undefined || command.baselineTo !== undefined;
    if (command.baselineWindowMinutes !== undefined && hasExplicitBaseline) {
      throw new CanaryReleaseGateError(
        'VALIDATION_ERROR',
        'Do not combine "baselineWindowMinutes" with explicit "baselineFrom"/"baselineTo"'
      );
    }

    if (
      (command.baselineFrom !== undefined) !==
      (command.baselineTo !== undefined)
    ) {
      throw new CanaryReleaseGateError(
        'VALIDATION_ERROR',
        'Both "baselineFrom" and "baselineTo" are required when specifying an explicit baseline window'
      );
    }

    let baselineFrom: Date;
    let baselineTo: Date;

    if (command.baselineFrom && command.baselineTo) {
      const bFromMs = command.baselineFrom.getTime();
      const bToMs = command.baselineTo.getTime();
      if (!Number.isFinite(bFromMs) || !Number.isFinite(bToMs) || bToMs <= bFromMs) {
        throw new CanaryReleaseGateError(
          'VALIDATION_ERROR',
          'Baseline window requires "baselineTo" strictly after "baselineFrom"'
        );
      }
      if (bToMs > candidateFrom.getTime()) {
        throw new CanaryReleaseGateError(
          'VALIDATION_ERROR',
          'Baseline window must end at or before "candidateFrom"'
        );
      }
      if (bToMs - bFromMs > MAX_WINDOW_DAYS * 86_400_000) {
        throw new CanaryReleaseGateError(
          'VALIDATION_ERROR',
          `Baseline window cannot exceed ${MAX_WINDOW_DAYS} days`
        );
      }
      baselineFrom = new Date(bFromMs);
      baselineTo = new Date(bToMs);
    } else {
      const baselineWindowMinutes =
        command.baselineWindowMinutes ?? DEFAULT_BASELINE_WINDOW_MINUTES;
      if (
        !Number.isFinite(baselineWindowMinutes) ||
        baselineWindowMinutes < 5 ||
        baselineWindowMinutes > 43_200
      ) {
        throw new CanaryReleaseGateError(
          'VALIDATION_ERROR',
          'baselineWindowMinutes must be a finite number between 5 and 43200'
        );
      }
      baselineTo = new Date(candidateFrom.getTime());
      baselineFrom = new Date(
        baselineTo.getTime() - baselineWindowMinutes * 60_000
      );
    }

    const sloFrom = new Date(
      evaluationTime.getTime() - sloWindowDays * 86_400_000
    );

    return {
      baselineFrom,
      baselineTo,
      candidateFrom,
      candidateTo,
      sloFrom,
      sloWindowDays,
    };
  }

  public async execute(
    command: EvaluateCanaryReleaseCommand
  ): Promise<EvaluateCanaryReleaseResult> {
    const endpointId = command.endpointId?.trim();
    if (!endpointId) {
      throw new CanaryReleaseGateError(
        'VALIDATION_ERROR',
        'endpointId is required'
      );
    }

    const maxSamples = command.maxSamples ?? DEFAULT_MAX_SAMPLES;
    if (
      !Number.isInteger(maxSamples) ||
      maxSamples < MIN_MAX_SAMPLES ||
      maxSamples > MAX_MAX_SAMPLES
    ) {
      throw new CanaryReleaseGateError(
        'VALIDATION_ERROR',
        `maxSamples must be an integer between ${MIN_MAX_SAMPLES} and ${MAX_MAX_SAMPLES}`
      );
    }

    const evaluatedAt = command.evaluationTime ?? new Date();
    const windows = EvaluateCanaryReleaseUseCase.resolveWindows(
      command,
      evaluatedAt
    );

    const endpoint = await this.endpointRepo.findById(endpointId);
    if (!endpoint) {
      throw new CanaryReleaseGateError(
        'NOT_FOUND',
        `Endpoint not found: ${endpointId}`
      );
    }

    const maintenanceFrom =
      windows.baselineFrom.getTime() < windows.sloFrom.getTime()
        ? windows.baselineFrom
        : windows.sloFrom;
    const maintenanceTo =
      windows.candidateTo.getTime() > evaluatedAt.getTime()
        ? windows.candidateTo
        : evaluatedAt;

    const [
      baselineChecks,
      candidateChecks,
      incidents,
      maintenanceWindows,
      sloAggregates,
    ] = await Promise.all([
      command.baselineSamples !== undefined
        ? Promise.resolve(null)
        : this.healthCheckRepo.findHistory({
            endpointId: endpoint.id,
            from: windows.baselineFrom,
            to: windows.baselineTo,
            limit: maxSamples,
          }),
      command.candidateSamples !== undefined
        ? Promise.resolve(null)
        : this.healthCheckRepo.findHistory({
            endpointId: endpoint.id,
            from: windows.candidateFrom,
            to: windows.candidateTo,
            limit: maxSamples,
          }),
      this.incidentRepo.findByEndpointId(endpoint.id, 500),
      this.maintenanceWindowRepo
        ? this.maintenanceWindowRepo.findOverlappingRange({
            from: maintenanceFrom,
            to: maintenanceTo,
            endpointId: endpoint.id,
          })
        : Promise.resolve([]),
      this.healthCheckRepo.getAggregates(endpoint.id, windows.sloFrom),
    ]);

    const resolvedPolicy: CanaryGatePolicyOptions = {
      ...command.policy,
      sloWindowDays: command.policy?.sloWindowDays ?? windows.sloWindowDays,
      checkIntervalSeconds:
        command.policy?.checkIntervalSeconds ?? endpoint.intervalSeconds,
    };

    const excludeMaint = resolvedPolicy.excludeMaintenanceSamples ?? true;
    const adjustedAggregates =
      excludeMaint &&
      sloAggregates.totalChecks > 0 &&
      maintenanceWindows.length > 0 &&
      (sloAggregates.downChecks > 0 || sloAggregates.degradedChecks > 0)
        ? await this.subtractMaintenanceChecksFromAggregates({
            endpointId: endpoint.id,
            sloFrom: windows.sloFrom,
            evaluatedAt,
            maintenanceWindows,
            aggregates: sloAggregates,
          })
        : sloAggregates;

    const sloWindowParams =
      adjustedAggregates.totalChecks > 0
        ? {
            totalChecks: adjustedAggregates.totalChecks,
            healthyChecks: adjustedAggregates.healthyChecks,
            degradedChecks: adjustedAggregates.degradedChecks,
            downChecks: adjustedAggregates.downChecks,
            targetSloPercentage: resolvedPolicy.targetSloPercentage ?? 99.9,
            windowDays: windows.sloWindowDays,
            checkIntervalSeconds:
              resolvedPolicy.checkIntervalSeconds ?? endpoint.intervalSeconds,
          }
        : undefined;

    let gate: CanaryReleaseGateReport;
    try {
      gate = this.gateService.evaluate({
        endpointId: endpoint.id,
        releaseVersion: command.releaseVersion,
        canaryId: command.canaryId,
        evaluationTime: evaluatedAt,
        baselineSamples: command.baselineSamples,
        candidateSamples: command.candidateSamples,
        baselineChecks: baselineChecks ?? undefined,
        candidateChecks: candidateChecks ?? undefined,
        incidents,
        maintenanceWindows,
        sloWindowParams,
        policy: resolvedPolicy,
      });
    } catch (error) {
      if (error instanceof CanaryReleaseGateError) {
        throw error;
      }
      throw new CanaryReleaseGateError(
        'VALIDATION_ERROR',
        error instanceof Error
          ? error.message
          : 'Invalid canary release gate parameters'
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
      windows: {
        baselineFrom: windows.baselineFrom.toISOString(),
        baselineTo: windows.baselineTo.toISOString(),
        candidateFrom: windows.candidateFrom.toISOString(),
        candidateTo: windows.candidateTo.toISOString(),
        sloFrom: windows.sloFrom.toISOString(),
        sloWindowDays: windows.sloWindowDays,
        baselineSource:
          command.baselineSamples !== undefined ? 'inline' : 'repository',
        candidateSource:
          command.candidateSamples !== undefined ? 'inline' : 'repository',
        maxSamples,
      },
      evaluatedAt: evaluatedAt.toISOString(),
      gate,
    };
  }

  private async subtractMaintenanceChecksFromAggregates(params: {
    endpointId: string;
    sloFrom: Date;
    evaluatedAt: Date;
    maintenanceWindows: readonly MaintenanceWindow[];
    aggregates: EndpointAggregates;
  }): Promise<EndpointAggregates> {
    const intervals = MaintenanceWindow.mergeEffectiveIntervals(
      params.maintenanceWindows,
      params.sloFrom,
      params.evaluatedAt,
      params.endpointId
    );
    if (intervals.length === 0) {
      return params.aggregates;
    }

    const windowHistories = await Promise.all(
      intervals.map((interval) =>
        this.healthCheckRepo.findHistory({
          endpointId: params.endpointId,
          from: new Date(interval.startMs),
          to: new Date(interval.endMs),
        })
      )
    );

    const seenIds = new Set<string>();
    let maintHealthy = 0;
    let maintDegraded = 0;
    let maintDown = 0;

    for (const checks of windowHistories) {
      for (const check of checks) {
        if (seenIds.has(check.id)) {
          continue;
        }
        seenIds.add(check.id);
        if (check.isFailed()) {
          maintDown += 1;
        } else if (check.isDegraded()) {
          maintDegraded += 1;
        } else {
          maintHealthy += 1;
        }
      }
    }

    const healthyChecks = Math.max(
      0,
      params.aggregates.healthyChecks - maintHealthy
    );
    const degradedChecks = Math.max(
      0,
      params.aggregates.degradedChecks - maintDegraded
    );
    const downChecks = Math.max(0, params.aggregates.downChecks - maintDown);
    const totalChecks = healthyChecks + degradedChecks + downChecks;

    return {
      ...params.aggregates,
      totalChecks,
      healthyChecks,
      degradedChecks,
      downChecks,
    };
  }
}
