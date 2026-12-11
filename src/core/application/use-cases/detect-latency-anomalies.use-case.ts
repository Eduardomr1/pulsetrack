import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import { IHealthCheckRepository } from '../../domain/ports/health-check.repository';
import {
  LatencyAnomalyOptions,
  LatencyAnomalyReport,
  LatencyAnomalyService,
} from '../../domain/services/latency-anomaly.service';

export type LatencyAnomalyErrorCode = 'NOT_FOUND' | 'VALIDATION_ERROR';

export class LatencyAnomalyError extends Error {
  public readonly code: LatencyAnomalyErrorCode;

  constructor(code: LatencyAnomalyErrorCode, message: string) {
    super(message);
    this.name = 'LatencyAnomalyError';
    this.code = code;
  }
}

export type AnomalyTimeframe = '1h' | '6h' | '24h' | '7d' | '30d';

export interface DetectLatencyAnomaliesCommand {
  readonly endpointId: string;
  readonly timeframe?: AnomalyTimeframe;
  readonly from?: Date;
  readonly to?: Date;
  readonly baselineFrom?: Date;
  readonly baselineTo?: Date;
  readonly referenceTime?: Date;
  readonly maxSamples?: number;
  readonly ewmaAlpha?: number;
  readonly baselineRatio?: number;
  readonly modifiedZScoreThreshold?: number;
  readonly iqrMultiplier?: number;
  readonly minOutlierDeltaMs?: number;
  readonly p95RegressionRatioThreshold?: number;
  readonly p99RegressionRatioThreshold?: number;
  readonly ewmaShiftRatioThreshold?: number;
  readonly minTailRegressionDeltaMs?: number;
  readonly minSamplesForDetection?: number;
  readonly excludeFailedSamples?: boolean;
  readonly sloTargetP95Ms?: number;
}

export interface DetectLatencyAnomaliesResult {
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
    readonly timeframe: AnomalyTimeframe | 'custom';
    readonly from: string;
    readonly to: string;
    readonly baselineFrom: string | null;
    readonly baselineTo: string | null;
    readonly maxSamples: number;
  };
  readonly evaluatedAt: string;
  readonly report: LatencyAnomalyReport;
}

const TIMEFRAME_DURATIONS_MS: Readonly<Record<AnomalyTimeframe, number>> = {
  '1h': 3_600_000,
  '6h': 6 * 3_600_000,
  '24h': 24 * 3_600_000,
  '7d': 7 * 24 * 3_600_000,
  '30d': 30 * 24 * 3_600_000,
};

const DEFAULT_TIMEFRAME: AnomalyTimeframe = '24h';
const DEFAULT_MAX_SAMPLES = 1000;
const MIN_MAX_SAMPLES = 10;
const MAX_MAX_SAMPLES = 5000;
const MAX_WINDOW_DAYS = 90;

/**
 * Application use case that composes endpoint and health-check repositories with
 * `LatencyAnomalyService` to evaluate EWMA smoothing, robust MAD/IQR outliers,
 * and p95/p99 tail regressions over historical probe telemetry.
 */
export class DetectLatencyAnomaliesUseCase {
  constructor(
    private readonly endpointRepo: IEndpointRepository,
    private readonly healthCheckRepo: IHealthCheckRepository,
    private readonly anomalyService: LatencyAnomalyService = new LatencyAnomalyService()
  ) {}

  public static resolveWindows(
    command: Pick<
      DetectLatencyAnomaliesCommand,
      'timeframe' | 'from' | 'to' | 'baselineFrom' | 'baselineTo'
    >,
    referenceTime: Date = new Date()
  ): {
    timeframeLabel: AnomalyTimeframe | 'custom';
    from: Date;
    to: Date;
    baselineFrom: Date | null;
    baselineTo: Date | null;
  } {
    if (!Number.isFinite(referenceTime.getTime())) {
      throw new LatencyAnomalyError(
        'VALIDATION_ERROR',
        'referenceTime must be a valid Date'
      );
    }

    const hasCustomWindow =
      command.from !== undefined || command.to !== undefined;

    if (command.timeframe !== undefined && hasCustomWindow) {
      throw new LatencyAnomalyError(
        'VALIDATION_ERROR',
        'Do not combine "timeframe" with custom "from"/"to" bounds'
      );
    }

    let timeframeLabel: AnomalyTimeframe | 'custom';
    let from: Date;
    let to: Date;

    if (command.timeframe !== undefined) {
      const durationMs = TIMEFRAME_DURATIONS_MS[command.timeframe];
      if (!durationMs) {
        throw new LatencyAnomalyError(
          'VALIDATION_ERROR',
          `Invalid timeframe "${String(command.timeframe)}". Allowed: 1h, 6h, 24h, 7d, 30d`
        );
      }
      timeframeLabel = command.timeframe;
      to = new Date(referenceTime.getTime());
      from = new Date(to.getTime() - durationMs);
    } else if (hasCustomWindow) {
      timeframeLabel = 'custom';
      to = command.to ?? new Date(referenceTime.getTime());
      from =
        command.from ??
        new Date(to.getTime() - TIMEFRAME_DURATIONS_MS[DEFAULT_TIMEFRAME]);

      const fromMs = from.getTime();
      const toMs = to.getTime();
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) {
        throw new LatencyAnomalyError(
          'VALIDATION_ERROR',
          'Query window requires "to" strictly after "from"'
        );
      }
      if (toMs - fromMs > MAX_WINDOW_DAYS * 86_400_000) {
        throw new LatencyAnomalyError(
          'VALIDATION_ERROR',
          `Query window cannot exceed ${MAX_WINDOW_DAYS} days`
        );
      }
    } else {
      timeframeLabel = DEFAULT_TIMEFRAME;
      to = new Date(referenceTime.getTime());
      from = new Date(to.getTime() - TIMEFRAME_DURATIONS_MS[DEFAULT_TIMEFRAME]);
    }

    const hasBaselineFrom = command.baselineFrom !== undefined;
    const hasBaselineTo = command.baselineTo !== undefined;
    if (hasBaselineFrom !== hasBaselineTo) {
      throw new LatencyAnomalyError(
        'VALIDATION_ERROR',
        'Both "baselineFrom" and "baselineTo" are required when specifying an explicit baseline window'
      );
    }

    let baselineFrom: Date | null = null;
    let baselineTo: Date | null = null;
    if (command.baselineFrom && command.baselineTo) {
      const bFromMs = command.baselineFrom.getTime();
      const bToMs = command.baselineTo.getTime();
      if (
        !Number.isFinite(bFromMs) ||
        !Number.isFinite(bToMs) ||
        bToMs <= bFromMs
      ) {
        throw new LatencyAnomalyError(
          'VALIDATION_ERROR',
          'Baseline window requires "baselineTo" strictly after "baselineFrom"'
        );
      }
      if (bToMs > from.getTime()) {
        throw new LatencyAnomalyError(
          'VALIDATION_ERROR',
          'Baseline window must end at or before the evaluation window "from" timestamp'
        );
      }
      if (bToMs - bFromMs > MAX_WINDOW_DAYS * 86_400_000) {
        throw new LatencyAnomalyError(
          'VALIDATION_ERROR',
          `Baseline window cannot exceed ${MAX_WINDOW_DAYS} days`
        );
      }
      baselineFrom = command.baselineFrom;
      baselineTo = command.baselineTo;
    }

    return {
      timeframeLabel,
      from,
      to,
      baselineFrom,
      baselineTo,
    };
  }

  public async execute(
    command: DetectLatencyAnomaliesCommand
  ): Promise<DetectLatencyAnomaliesResult> {
    const endpointId = command.endpointId?.trim();
    if (!endpointId) {
      throw new LatencyAnomalyError(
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
      throw new LatencyAnomalyError(
        'VALIDATION_ERROR',
        `maxSamples must be an integer between ${MIN_MAX_SAMPLES} and ${MAX_MAX_SAMPLES}`
      );
    }

    const evaluatedAt = command.referenceTime ?? new Date();
    const windows = DetectLatencyAnomaliesUseCase.resolveWindows(
      command,
      evaluatedAt
    );

    const endpoint = await this.endpointRepo.findById(endpointId);
    if (!endpoint) {
      throw new LatencyAnomalyError(
        'NOT_FOUND',
        `Endpoint not found: ${endpointId}`
      );
    }

    const detectionOptions: Omit<LatencyAnomalyOptions, 'baselineSamples'> = {
      ewmaAlpha: command.ewmaAlpha,
      baselineRatio: command.baselineRatio,
      modifiedZScoreThreshold: command.modifiedZScoreThreshold,
      iqrMultiplier: command.iqrMultiplier,
      minOutlierDeltaMs: command.minOutlierDeltaMs,
      p95RegressionRatioThreshold: command.p95RegressionRatioThreshold,
      p99RegressionRatioThreshold: command.p99RegressionRatioThreshold,
      ewmaShiftRatioThreshold: command.ewmaShiftRatioThreshold,
      minTailRegressionDeltaMs: command.minTailRegressionDeltaMs,
      minSamplesForDetection: command.minSamplesForDetection,
      excludeFailedSamples: command.excludeFailedSamples,
      sloTargetP95Ms: command.sloTargetP95Ms,
    };

    const [baselineChecks, currentChecks] =
      windows.baselineFrom && windows.baselineTo
        ? await Promise.all([
            this.healthCheckRepo.findHistory({
              endpointId: endpoint.id,
              from: windows.baselineFrom,
              to: windows.baselineTo,
              limit: maxSamples,
            }),
            this.healthCheckRepo.findHistory({
              endpointId: endpoint.id,
              from: windows.from,
              to: windows.to,
              limit: maxSamples,
            }),
          ])
        : [
            null,
            await this.healthCheckRepo.findHistory({
              endpointId: endpoint.id,
              from: windows.from,
              to: windows.to,
              limit: maxSamples,
            }),
          ];

    let report: LatencyAnomalyReport;
    try {
      report = baselineChecks
        ? this.anomalyService.detectAgainstBaseline(
            LatencyAnomalyService.fromHealthChecks(baselineChecks),
            LatencyAnomalyService.fromHealthChecks(currentChecks),
            detectionOptions
          )
        : this.anomalyService.detect(
            LatencyAnomalyService.fromHealthChecks(currentChecks),
            detectionOptions
          );
    } catch (error) {
      if (error instanceof LatencyAnomalyError) {
        throw error;
      }
      throw new LatencyAnomalyError(
        'VALIDATION_ERROR',
        error instanceof Error
          ? error.message
          : 'Invalid latency anomaly detection parameters'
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
        timeframe: windows.timeframeLabel,
        from: windows.from.toISOString(),
        to: windows.to.toISOString(),
        baselineFrom: windows.baselineFrom
          ? windows.baselineFrom.toISOString()
          : null,
        baselineTo: windows.baselineTo
          ? windows.baselineTo.toISOString()
          : null,
        maxSamples,
      },
      evaluatedAt: evaluatedAt.toISOString(),
      report,
    };
  }
}
