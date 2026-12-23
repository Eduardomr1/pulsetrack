import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import { IHealthCheckRepository } from '../../domain/ports/health-check.repository';
import { IIncidentRepository } from '../../domain/ports/incident.repository';
import {
  AlertFatigueConfig,
  AlertFatigueReport,
  AlertFatigueService,
} from '../../domain/services/alert-fatigue.service';

export type AlertFatigueErrorCode = 'NOT_FOUND' | 'VALIDATION_ERROR';

export class AlertFatigueError extends Error {
  public readonly code: AlertFatigueErrorCode;

  constructor(code: AlertFatigueErrorCode, message: string) {
    super(message);
    this.name = 'AlertFatigueError';
    this.code = code;
  }
}

export interface AnalyzeAlertFatigueCommand {
  readonly endpointId: string;
  readonly windowHours?: number;
  readonly flapWindowMinutes?: number;
  readonly flapTransitionThreshold?: number;
  readonly transientThresholdSeconds?: number;
  readonly burstWindowMinutes?: number;
  readonly minBurstSize?: number;
  readonly quietHoursStartHour?: number;
  readonly quietHoursEndHour?: number;
  readonly timezoneOffsetMinutes?: number;
  readonly currentMinConsecutiveFailures?: number;
  readonly currentCooldownSeconds?: number;
  readonly maxProbes?: number;
  readonly maxIncidents?: number;
  readonly referenceTime?: Date;
}

export interface AnalyzeAlertFatigueResult {
  readonly endpoint: {
    readonly id: string;
    readonly name: string;
    readonly targetUrl: string;
    readonly isActive: boolean;
    readonly intervalSeconds: number;
    readonly consecutiveFailuresThreshold: number;
    readonly tags: readonly string[];
  };
  readonly queryWindow: {
    readonly windowHours: number;
    readonly from: string;
    readonly to: string;
    readonly maxProbes: number;
    readonly maxIncidents: number;
  };
  readonly evaluatedAt: string;
  readonly report: AlertFatigueReport;
}

const DEFAULT_WINDOW_HOURS = 168; // 7 days
const MIN_WINDOW_HOURS = 1;
const MAX_WINDOW_HOURS = 2160; // 90 days
const DEFAULT_MAX_PROBES = 5000;
const MIN_MAX_PROBES = 10;
const MAX_MAX_PROBES = 20_000;
const DEFAULT_MAX_INCIDENTS = 1000;
const MIN_MAX_INCIDENTS = 10;
const MAX_MAX_INCIDENTS = 5000;
const MS_PER_HOUR = 3_600_000;

/**
 * Application use case that composes endpoint, health-check, and incident repositories
 * with `AlertFatigueService` to audit flapping, short-lived transient noise, alert storm
 * bursts, and off-hours paging burden for a monitored endpoint.
 */
export class AnalyzeAlertFatigueUseCase {
  constructor(
    private readonly endpointRepo: IEndpointRepository,
    private readonly healthCheckRepo: IHealthCheckRepository,
    private readonly incidentRepo: IIncidentRepository,
    private readonly alertFatigueService: AlertFatigueService = new AlertFatigueService()
  ) {}

  public async execute(
    command: AnalyzeAlertFatigueCommand
  ): Promise<AnalyzeAlertFatigueResult> {
    const endpointId = command.endpointId?.trim();
    if (!endpointId) {
      throw new AlertFatigueError('VALIDATION_ERROR', 'endpointId is required');
    }

    const windowHours = command.windowHours ?? DEFAULT_WINDOW_HOURS;
    if (
      !Number.isFinite(windowHours) ||
      windowHours < MIN_WINDOW_HOURS ||
      windowHours > MAX_WINDOW_HOURS
    ) {
      throw new AlertFatigueError(
        'VALIDATION_ERROR',
        `windowHours must be between ${MIN_WINDOW_HOURS} and ${MAX_WINDOW_HOURS}`
      );
    }

    const maxProbes = command.maxProbes ?? DEFAULT_MAX_PROBES;
    if (
      !Number.isInteger(maxProbes) ||
      maxProbes < MIN_MAX_PROBES ||
      maxProbes > MAX_MAX_PROBES
    ) {
      throw new AlertFatigueError(
        'VALIDATION_ERROR',
        `maxProbes must be an integer between ${MIN_MAX_PROBES} and ${MAX_MAX_PROBES}`
      );
    }

    const maxIncidents = command.maxIncidents ?? DEFAULT_MAX_INCIDENTS;
    if (
      !Number.isInteger(maxIncidents) ||
      maxIncidents < MIN_MAX_INCIDENTS ||
      maxIncidents > MAX_MAX_INCIDENTS
    ) {
      throw new AlertFatigueError(
        'VALIDATION_ERROR',
        `maxIncidents must be an integer between ${MIN_MAX_INCIDENTS} and ${MAX_MAX_INCIDENTS}`
      );
    }

    const evaluatedAt = command.referenceTime ?? new Date();
    if (!Number.isFinite(evaluatedAt.getTime())) {
      throw new AlertFatigueError(
        'VALIDATION_ERROR',
        'referenceTime must be a valid Date'
      );
    }

    const endpoint = await this.endpointRepo.findById(endpointId);
    if (!endpoint) {
      throw new AlertFatigueError(
        'NOT_FOUND',
        `Endpoint not found: ${endpointId}`
      );
    }

    const to = new Date(evaluatedAt.getTime());
    const from = new Date(to.getTime() - windowHours * MS_PER_HOUR);
    const fromMs = from.getTime();
    const toMs = to.getTime();

    const [checks, allIncidents] = await Promise.all([
      this.healthCheckRepo.findHistory({
        endpointId: endpoint.id,
        from,
        to,
        limit: maxProbes,
      }),
      this.incidentRepo.findByEndpointId(endpoint.id, maxIncidents),
    ]);

    const windowedIncidents = allIncidents.filter((incident) => {
      const startedMs = incident.startedAt.getTime();
      return (
        Number.isFinite(startedMs) && startedMs >= fromMs && startedMs <= toMs
      );
    });

    const serviceConfig: AlertFatigueConfig = {
      flapWindowMinutes: command.flapWindowMinutes,
      flapTransitionThreshold: command.flapTransitionThreshold,
      transientThresholdSeconds: command.transientThresholdSeconds,
      burstWindowMinutes: command.burstWindowMinutes,
      minBurstSize: command.minBurstSize,
      quietHoursStartHour: command.quietHoursStartHour,
      quietHoursEndHour: command.quietHoursEndHour,
      timezoneOffsetMinutes: command.timezoneOffsetMinutes,
      currentMinConsecutiveFailures:
        command.currentMinConsecutiveFailures ??
        endpoint.consecutiveFailuresThreshold,
      currentCooldownSeconds: command.currentCooldownSeconds,
      now: evaluatedAt,
    };

    let report: AlertFatigueReport;
    try {
      const probeSamples = AlertFatigueService.fromHealthChecks(checks);
      const incidentRecords =
        AlertFatigueService.fromIncidents(windowedIncidents);
      report = this.alertFatigueService.analyze(
        probeSamples,
        incidentRecords,
        serviceConfig
      );
    } catch (error) {
      if (error instanceof AlertFatigueError) {
        throw error;
      }
      throw new AlertFatigueError(
        'VALIDATION_ERROR',
        error instanceof Error
          ? error.message
          : 'Invalid alert fatigue parameters'
      );
    }

    return {
      endpoint: {
        id: endpoint.id,
        name: endpoint.name,
        targetUrl: endpoint.url.value,
        isActive: endpoint.isActive,
        intervalSeconds: endpoint.intervalSeconds,
        consecutiveFailuresThreshold: endpoint.consecutiveFailuresThreshold,
        tags: Object.freeze([...endpoint.tags]),
      },
      queryWindow: {
        windowHours,
        from: from.toISOString(),
        to: to.toISOString(),
        maxProbes,
        maxIncidents,
      },
      evaluatedAt: evaluatedAt.toISOString(),
      report,
    };
  }
}
