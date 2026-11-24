import { HealthCheckResult } from '../../domain/entities/health-check.entity';
import { MaintenanceWindow } from '../../domain/entities/maintenance-window.entity';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import { IHealthCheckRepository } from '../../domain/ports/health-check.repository';
import { IIncidentRepository } from '../../domain/ports/incident.repository';
import { IMaintenanceWindowRepository } from '../../domain/ports/maintenance-window.repository';
import { ApdexThresholdVo } from '../../domain/value-objects/apdex-threshold.vo';
import { SlaCreditTier } from '../../domain/services/incident-postmortem.service';
import { IncidentReliabilityService } from '../../domain/services/incident-reliability.service';
import { LatencyAnalyticsService } from '../../domain/services/latency-analytics.service';
import {
  SlaExecutiveReport,
  SlaExecutiveReportService,
} from '../../domain/services/sla-executive-report.service';

export type SlaScorecardErrorCode = 'NOT_FOUND' | 'VALIDATION_ERROR';

export class SlaScorecardError extends Error {
  public readonly code: SlaScorecardErrorCode;

  constructor(code: SlaScorecardErrorCode, message: string) {
    super(message);
    this.name = 'SlaScorecardError';
    this.code = code;
  }
}

export interface GenerateSlaScorecardCommand {
  readonly endpointId: string;
  /** Mes calendario en formato `YYYY-MM` (UTC). Tiene prioridad sobre windowStart/windowEnd. */
  readonly month?: string;
  readonly windowStart?: Date;
  readonly windowEnd?: Date;
  readonly targetSlaPercentage?: number;
  readonly targetApdexScore?: number;
  readonly p95SloTargetMs?: number;
  readonly apdexThresholdMs?: number;
  readonly coalesceGapMinutes?: number;
  readonly flappingThreshold?: number;
  readonly minUnplannedOutageSeconds?: number;
  readonly customCreditTiers?: readonly SlaCreditTier[];
  readonly generatedAt?: Date;
}

export interface SlaScorecardProbeCoverage {
  readonly totalProbes: number;
  readonly excludedMaintenanceProbes: number;
  readonly evaluatedProbes: number;
}

export interface SlaScorecardResult {
  readonly report: SlaExecutiveReport;
  readonly probeCoverage: SlaScorecardProbeCoverage;
}

const DEFAULT_LOOKBACK_DAYS = 30;
const MAX_WINDOW_DAYS = 366;
const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

/**
 * Caso de Uso de Aplicación que compone los repositorios de endpoints, incidentes,
 * ventanas de mantenimiento y sondeos para emitir el scorecard/certificado SLA mensual.
 * Reutiliza `IncidentReliabilityService` (coalescencia, exclusión de mantenimiento,
 * MTTD/MTTA/MTTR) y `LatencyAnalyticsService` (percentiles, Apdex) sin duplicar lógica,
 * delegando la consolidación contractual en `SlaExecutiveReportService`.
 */
export class GenerateSlaScorecardUseCase {
  constructor(
    private readonly endpointRepo: IEndpointRepository,
    private readonly incidentRepo: IIncidentRepository,
    private readonly maintenanceWindowRepo: IMaintenanceWindowRepository,
    private readonly healthCheckRepo: IHealthCheckRepository,
    private readonly reliabilityService: IncidentReliabilityService = new IncidentReliabilityService(),
    private readonly latencyService: LatencyAnalyticsService = new LatencyAnalyticsService()
  ) {}

  public static resolveWindow(
    command: Pick<GenerateSlaScorecardCommand, 'month' | 'windowStart' | 'windowEnd'>,
    referenceTime: Date = new Date()
  ): { windowStart: Date; windowEnd: Date; periodLabel: string | undefined } {
    if (command.month !== undefined) {
      const match = MONTH_PATTERN.exec(command.month.trim());
      if (!match) {
        throw new SlaScorecardError(
          'VALIDATION_ERROR',
          'El parámetro month debe tener formato YYYY-MM (ej. 2026-11)'
        );
      }
      const year = Number(match[1]);
      const monthIndex = Number(match[2]) - 1;
      return {
        windowStart: new Date(Date.UTC(year, monthIndex, 1)),
        windowEnd: new Date(Date.UTC(year, monthIndex + 1, 1)),
        periodLabel: command.month.trim(),
      };
    }

    const windowEnd = command.windowEnd ?? referenceTime;
    const windowStart =
      command.windowStart ??
      new Date(windowEnd.getTime() - DEFAULT_LOOKBACK_DAYS * 86_400_000);

    const startMs = windowStart.getTime();
    const endMs = windowEnd.getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      throw new SlaScorecardError(
        'VALIDATION_ERROR',
        'La ventana del scorecard requiere windowEnd estrictamente posterior a windowStart'
      );
    }
    if (endMs - startMs > MAX_WINDOW_DAYS * 86_400_000) {
      throw new SlaScorecardError(
        'VALIDATION_ERROR',
        `La ventana del scorecard no puede exceder ${MAX_WINDOW_DAYS} días`
      );
    }

    return { windowStart, windowEnd, periodLabel: undefined };
  }

  public async execute(command: GenerateSlaScorecardCommand): Promise<SlaScorecardResult> {
    const endpointId = command.endpointId?.trim();
    if (!endpointId) {
      throw new SlaScorecardError('VALIDATION_ERROR', 'endpointId es obligatorio');
    }

    const generatedAt = command.generatedAt ?? new Date();
    const { windowStart, windowEnd, periodLabel } = GenerateSlaScorecardUseCase.resolveWindow(
      command,
      generatedAt
    );

    let apdexThreshold: ApdexThresholdVo;
    try {
      apdexThreshold = ApdexThresholdVo.standardWebApi(command.apdexThresholdMs ?? 250);
    } catch (error) {
      throw new SlaScorecardError(
        'VALIDATION_ERROR',
        error instanceof Error ? error.message : 'Umbral Apdex inválido'
      );
    }

    const endpoint = await this.endpointRepo.findById(endpointId);
    if (!endpoint) {
      throw new SlaScorecardError('NOT_FOUND', `Endpoint no encontrado: ${endpointId}`);
    }

    const [incidents, maintenanceWindows, checks] = await Promise.all([
      this.incidentRepo.findByEndpointId(endpoint.id, 1000),
      this.maintenanceWindowRepo.findOverlappingRange({
        from: windowStart,
        to: windowEnd,
        endpointId: endpoint.id,
      }),
      this.healthCheckRepo.findHistory({
        endpointId: endpoint.id,
        from: windowStart,
        to: windowEnd,
      }),
    ]);

    const reliability = this.reliabilityService.evaluate(incidents, maintenanceWindows, {
      endpointId: endpoint.id,
      windowStart,
      windowEnd,
      coalesceGapMinutes: command.coalesceGapMinutes,
      flappingThreshold: command.flappingThreshold,
      minUnplannedOutageSeconds: command.minUnplannedOutageSeconds,
      probeIntervalSeconds: endpoint.intervalSeconds,
      consecutiveFailuresThreshold: endpoint.consecutiveFailuresThreshold,
    });

    const eligibleChecks = this.excludeMaintenanceProbes(
      checks,
      maintenanceWindows,
      endpoint.id
    );
    const latency = this.latencyService.analyze(
      LatencyAnalyticsService.fromHealthChecks(eligibleChecks),
      { apdexThreshold }
    );

    let report: SlaExecutiveReport;
    try {
      report = SlaExecutiveReportService.generate(endpoint, reliability, latency, {
        periodLabel,
        targetSlaPercentage: command.targetSlaPercentage,
        targetApdexScore: command.targetApdexScore,
        p95SloTargetMs: command.p95SloTargetMs,
        customCreditTiers: command.customCreditTiers,
        generatedAt,
      });
    } catch (error) {
      throw new SlaScorecardError(
        'VALIDATION_ERROR',
        error instanceof Error ? error.message : 'Parámetros de scorecard SLA inválidos'
      );
    }

    return {
      report,
      probeCoverage: {
        totalProbes: checks.length,
        excludedMaintenanceProbes: checks.length - eligibleChecks.length,
        evaluatedProbes: eligibleChecks.length,
      },
    };
  }

  private excludeMaintenanceProbes(
    checks: readonly HealthCheckResult[],
    maintenanceWindows: readonly MaintenanceWindow[],
    endpointId: string
  ): HealthCheckResult[] {
    if (maintenanceWindows.length === 0) {
      return [...checks];
    }
    return checks.filter(
      (check) =>
        !maintenanceWindows.some((win) => win.containsTimestamp(check.timestamp, endpointId))
    );
  }
}
