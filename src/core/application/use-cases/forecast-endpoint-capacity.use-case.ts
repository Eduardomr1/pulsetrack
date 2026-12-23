import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import { IHealthCheckRepository } from '../../domain/ports/health-check.repository';
import {
  CapacityForecastConfig,
  CapacityForecastReport,
  CapacityForecastService,
} from '../../domain/services/capacity-forecast.service';

export type CapacityForecastErrorCode = 'NOT_FOUND' | 'VALIDATION_ERROR';

export class CapacityForecastError extends Error {
  public readonly code: CapacityForecastErrorCode;

  constructor(code: CapacityForecastErrorCode, message: string) {
    super(message);
    this.name = 'CapacityForecastError';
    this.code = code;
  }
}

export interface ForecastEndpointCapacityCommand {
  readonly endpointId: string;
  readonly windowHours?: number;
  readonly latencyBudgetMs?: number;
  readonly sloAvailabilityTarget?: number;
  readonly horizonHours?: number;
  readonly bucketMinutes?: number;
  readonly sloWindowHours?: number;
  readonly minBucketsForForecast?: number;
  readonly maxSamples?: number;
  readonly referenceTime?: Date;
}

export interface ForecastEndpointCapacityResult {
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
  };
  readonly evaluatedAt: string;
  readonly report: CapacityForecastReport;
}

const DEFAULT_WINDOW_HOURS = 24;
const MIN_WINDOW_HOURS = 1;
const MAX_WINDOW_HOURS = 720; // 30 days
const DEFAULT_MAX_SAMPLES = 2000;
const MIN_MAX_SAMPLES = 10;
const MAX_MAX_SAMPLES = 10_000;
const MS_PER_HOUR = 3_600_000;

/**
 * Application use case that composes endpoint and health-check repositories with
 * `CapacityForecastService` to project latency saturation ETAs, headroom ratios,
 * and SLO error-budget exhaustion timelines for a monitored endpoint.
 */
export class ForecastEndpointCapacityUseCase {
  constructor(
    private readonly endpointRepo: IEndpointRepository,
    private readonly healthCheckRepo: IHealthCheckRepository,
    private readonly forecastService: CapacityForecastService = new CapacityForecastService()
  ) {}

  public async execute(
    command: ForecastEndpointCapacityCommand
  ): Promise<ForecastEndpointCapacityResult> {
    const endpointId = command.endpointId?.trim();
    if (!endpointId) {
      throw new CapacityForecastError(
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
      throw new CapacityForecastError(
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
      throw new CapacityForecastError(
        'VALIDATION_ERROR',
        `maxSamples must be an integer between ${MIN_MAX_SAMPLES} and ${MAX_MAX_SAMPLES}`
      );
    }

    const evaluatedAt = command.referenceTime ?? new Date();
    if (!Number.isFinite(evaluatedAt.getTime())) {
      throw new CapacityForecastError(
        'VALIDATION_ERROR',
        'referenceTime must be a valid Date'
      );
    }

    const endpoint = await this.endpointRepo.findById(endpointId);
    if (!endpoint) {
      throw new CapacityForecastError(
        'NOT_FOUND',
        `Endpoint not found: ${endpointId}`
      );
    }

    const to = new Date(evaluatedAt.getTime());
    const from = new Date(to.getTime() - windowHours * MS_PER_HOUR);

    const checks = await this.healthCheckRepo.findHistory({
      endpointId: endpoint.id,
      from,
      to,
      limit: maxSamples,
    });

    const forecastConfig: CapacityForecastConfig = {
      latencyBudgetMs: command.latencyBudgetMs,
      sloAvailabilityTarget: command.sloAvailabilityTarget,
      horizonHours: command.horizonHours,
      bucketMinutes: command.bucketMinutes,
      sloWindowHours: command.sloWindowHours,
      minBucketsForForecast: command.minBucketsForForecast,
      now: evaluatedAt,
    };

    let report: CapacityForecastReport;
    try {
      const samples = CapacityForecastService.fromHealthChecks(checks);
      report = this.forecastService.forecast(samples, forecastConfig);
    } catch (error) {
      if (error instanceof CapacityForecastError) {
        throw error;
      }
      throw new CapacityForecastError(
        'VALIDATION_ERROR',
        error instanceof Error
          ? error.message
          : 'Invalid capacity forecast parameters'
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
      },
      evaluatedAt: evaluatedAt.toISOString(),
      report,
    };
  }
}
