import { beforeEach, describe, expect, it } from 'vitest';
import { Endpoint } from '../../domain/entities/endpoint.entity';
import { HealthCheckResult } from '../../domain/entities/health-check.entity';
import { Incident } from '../../domain/entities/incident.entity';
import { MaintenanceWindow } from '../../domain/entities/maintenance-window.entity';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import {
  EndpointAggregates,
  IHealthCheckRepository,
  TimeSeriesFilter,
} from '../../domain/ports/health-check.repository';
import { IIncidentRepository } from '../../domain/ports/incident.repository';
import {
  IMaintenanceWindowRepository,
  MaintenanceWindowRangeQuery,
} from '../../domain/ports/maintenance-window.repository';
import { HealthStatusVo } from '../../domain/value-objects/health-status.vo';
import { HttpMethodVo } from '../../domain/value-objects/http-method.vo';
import { LatencyBreakdownVo } from '../../domain/value-objects/latency-breakdown.vo';
import { UrlVo } from '../../domain/value-objects/url.vo';
import {
  EvaluateReleaseFreezeUseCase,
  ReleaseFreezeError,
} from './evaluate-release-freeze.use-case';

function makeEndpoint(id = 'ep-payments'): Endpoint {
  return new Endpoint({
    id,
    name: 'Payments API',
    url: new UrlVo('https://payments.pulsetrack.internal/health'),
    method: new HttpMethodVo('GET'),
    intervalSeconds: 30,
    timeoutMs: 3000,
    expectedStatusCodes: [200],
    assertions: [],
    isActive: true,
    tags: ['tier-0', 'payments'],
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
  });
}

function makeCheck(
  id: string,
  endpointId: string,
  timestamp: Date,
  status: 'HEALTHY' | 'DEGRADED' | 'DOWN'
): HealthCheckResult {
  return new HealthCheckResult({
    id,
    endpointId,
    timestamp,
    status: HealthStatusVo.fromString(status),
    statusCode: status === 'DOWN' ? 503 : 200,
    statusText: status === 'DOWN' ? 'Service Unavailable' : 'OK',
    latency: new LatencyBreakdownVo({
      dnsLookupMs: 2,
      tcpConnectMs: 4,
      tlsHandshakeMs: 8,
      ttfbMs: status === 'DEGRADED' ? 900 : 40,
      contentTransferMs: 2,
      totalMs: status === 'DEGRADED' ? 916 : 56,
    }),
    failedAssertions: [],
  });
}

describe('EvaluateReleaseFreezeUseCase', () => {
  const fixedNow = new Date('2026-12-24T12:00:00.000Z');
  let endpoint: Endpoint;
  let checks: HealthCheckResult[];
  let incidents: Incident[];
  let maintenanceWindows: MaintenanceWindow[];
  let endpointRepo: IEndpointRepository;
  let healthCheckRepo: IHealthCheckRepository;
  let incidentRepo: IIncidentRepository;
  let maintenanceWindowRepo: IMaintenanceWindowRepository;
  let useCase: EvaluateReleaseFreezeUseCase;

  beforeEach(() => {
    endpoint = makeEndpoint('ep-payments');
    checks = [];
    incidents = [];
    maintenanceWindows = [];

    endpointRepo = {
      findById: async (id) => (id === endpoint.id ? endpoint : null),
      findAll: async () => [endpoint],
      findAllActive: async () => [endpoint],
      save: async () => {},
      update: async () => {},
      delete: async () => {},
    };

    healthCheckRepo = {
      save: async () => {},
      findLatestByEndpointId: async () => checks[checks.length - 1] ?? null,
      findRecentByEndpointId: async () => [...checks],
      findHistory: async (filter: TimeSeriesFilter) =>
        checks.filter(
          (c) =>
            c.endpointId === filter.endpointId &&
            c.timestamp.getTime() >= filter.from.getTime() &&
            c.timestamp.getTime() <= filter.to.getTime()
        ),
      getAggregates: async (): Promise<EndpointAggregates> => ({
        totalChecks: checks.length,
        healthyChecks: checks.filter((c) => c.status.isHealthy()).length,
        degradedChecks: checks.filter((c) => c.isDegraded()).length,
        downChecks: checks.filter((c) => c.isFailed()).length,
        uptimePercentage: 100,
        avgLatencyMs: 56,
        p50LatencyMs: 56,
        p95LatencyMs: 56,
        p99LatencyMs: 56,
      }),
    };

    incidentRepo = {
      findById: async (id) => incidents.find((i) => i.id === id) ?? null,
      findAll: async () => [...incidents],
      findActiveByEndpointId: async (epId) =>
        incidents.find((i) => i.endpointId === epId && i.isOpen()) ?? null,
      findByEndpointId: async (epId) =>
        incidents.filter((i) => i.endpointId === epId),
      findRecent: async () => [...incidents],
      countActive: async () => incidents.filter((i) => i.isOpen()).length,
      save: async () => {},
      update: async () => {},
    };

    maintenanceWindowRepo = {
      findById: async (id) =>
        maintenanceWindows.find((mw) => mw.id === id) ?? null,
      findAll: async () => [...maintenanceWindows],
      findOverlappingRange: async (query: MaintenanceWindowRangeQuery) =>
        maintenanceWindows.filter(
          (mw) =>
            mw.isEffective() &&
            mw.startTime.getTime() < query.to.getTime() &&
            mw.endTime.getTime() > query.from.getTime() &&
            (!query.endpointId || mw.appliesToEndpoint(query.endpointId))
        ),
      findActiveAt: async (ts, epId) =>
        maintenanceWindows.filter((mw) => mw.containsTimestamp(ts, epId)),
      save: async () => {},
      update: async () => {},
    };

    useCase = new EvaluateReleaseFreezeUseCase(
      endpointRepo,
      healthCheckRepo,
      incidentRepo,
      maintenanceWindowRepo
    );
  });

  it('evaluates healthy repository telemetry and returns ALLOW posture via domain SLO and burn-rate services', async () => {
    for (let i = 0; i < 60; i += 1) {
      checks.push(
        makeCheck(
          `chk-ok-${i}`,
          endpoint.id,
          new Date(fixedNow.getTime() - (60 - i) * 60_000),
          'HEALTHY'
        )
      );
    }

    const result = await useCase.execute({
      endpointId: endpoint.id,
      windowHours: 24,
      nowIso: fixedNow.toISOString(),
    });

    expect(result.endpoint.id).toBe('ep-payments');
    expect(result.evaluatedAt).toBe(fixedNow.toISOString());
    expect(result.telemetryContext.totalChecksInWindow).toBe(60);
    expect(result.telemetryContext.excludedMaintenanceChecks).toBe(0);
    expect(result.telemetryContext.circuitState).toBe('CLOSED');
    expect(result.telemetryContext.sloReport.remainingBudgetPercentage).toBe(100);
    expect(result.report.posture).toBe('ALLOW');
    expect(result.report.rationaleCodes).toEqual(['ALL_GATES_HEALTHY']);
  });

  it('derives error-budget exhaustion, firing multi-window burn, and OPEN circuit breaker from recent outages', async () => {
    // In a 24h window (1.44m allowed downtime at 99.9%), 4 DOWN probes at 30s = 2m consumed -> 0% budget left,
    // and 5 consecutive recent DOWN probes in last 5m fire PAGE_FAST burn + trip circuit breaker OPEN.
    for (let i = 0; i < 20; i += 1) {
      checks.push(
        makeCheck(
          `chk-base-${i}`,
          endpoint.id,
          new Date(fixedNow.getTime() - (26 - i) * 60_000),
          'HEALTHY'
        )
      );
    }
    for (let i = 0; i < 5; i += 1) {
      checks.push(
        makeCheck(
          `chk-down-${i}`,
          endpoint.id,
          new Date(fixedNow.getTime() - (5 - i) * 60_000),
          'DOWN'
        )
      );
    }

    const result = await useCase.execute({
      endpointId: endpoint.id,
      windowHours: 24,
      referenceTime: fixedNow,
    });

    expect(result.telemetryContext.sloReport.remainingBudgetPercentage).toBe(0);
    expect(result.telemetryContext.burnReport.isFiring).toBe(true);
    expect(result.telemetryContext.burnReport.highestFiringTier).toBe('PAGE_FAST');
    expect(result.telemetryContext.circuitState).toBe('OPEN');
    expect(result.report.posture).toBe('FREEZE');
    expect(result.report.rationaleCodes).toContain('ERROR_BUDGET_EXHAUSTED');
    expect(result.report.rationaleCodes).toContain('MULTI_WINDOW_BURN_FAST_FIRING');
    expect(result.report.rationaleCodes).toContain('CIRCUIT_BREAKER_OPEN');
  });

  it('excludes maintenance-window checks from SLO/burn calculations and activates maintenance suppression', async () => {
    maintenanceWindows.push(
      new MaintenanceWindow({
        id: 'mw-active',
        title: 'Planned TLS cert rotation',
        startTime: new Date(fixedNow.getTime() - 15 * 60_000),
        endTime: new Date(fixedNow.getTime() + 15 * 60_000),
        affectedEndpoints: [endpoint.id],
      })
    );

    // 10 healthy probes before maintenance, 5 DOWN probes inside maintenance
    for (let i = 0; i < 10; i += 1) {
      checks.push(
        makeCheck(
          `chk-pre-${i}`,
          endpoint.id,
          new Date(fixedNow.getTime() - (40 - i) * 60_000),
          'HEALTHY'
        )
      );
    }
    for (let i = 0; i < 5; i += 1) {
      checks.push(
        makeCheck(
          `chk-mw-${i}`,
          endpoint.id,
          new Date(fixedNow.getTime() - (5 - i) * 60_000),
          'DOWN'
        )
      );
    }

    const result = await useCase.execute({
      endpointId: endpoint.id,
      windowHours: 24,
      referenceTime: fixedNow,
    });

    expect(result.telemetryContext.totalChecksInWindow).toBe(15);
    expect(result.telemetryContext.excludedMaintenanceChecks).toBe(5);
    expect(result.telemetryContext.evaluatedChecks).toBe(10);
    expect(result.telemetryContext.sloReport.remainingBudgetPercentage).toBe(100);
    expect(result.telemetryContext.activeMaintenanceWindowIds).toEqual([
      'mw-active',
    ]);
    expect(result.report.posture).toBe('ALLOW');
    expect(result.report.maintenanceStatus.inActiveMaintenanceWindow).toBe(true);
    expect(result.report.maintenanceStatus.excludedMaintenanceProbesCount).toBe(5);
    expect(result.report.rationaleCodes).toContain(
      'ACTIVE_MAINTENANCE_SUPPRESSION'
    );
  });

  it('aggregates open incidents and supports EMERGENCY_HOTFIX override and custom minRemainingBudgetPct', async () => {
    incidents.push(
      new Incident({
        id: 'inc-open-crit',
        endpointId: endpoint.id,
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: new Date(fixedNow.getTime() - 10 * 60_000),
        summary: 'Gateway timeout spike',
        consecutiveFailures: 3,
      }),
      new Incident({
        id: 'inc-open-warn',
        endpointId: endpoint.id,
        status: 'INVESTIGATING',
        severity: 'WARNING',
        startedAt: new Date(fixedNow.getTime() - 8 * 60_000),
        summary: 'Elevated latency',
        consecutiveFailures: 2,
      }),
      new Incident({
        id: 'inc-closed',
        endpointId: endpoint.id,
        status: 'RESOLVED',
        severity: 'CRITICAL',
        startedAt: new Date(fixedNow.getTime() - 120 * 60_000),
        resolvedAt: new Date(fixedNow.getTime() - 100 * 60_000),
        summary: 'Resolved issue',
        consecutiveFailures: 3,
      })
    );

    const frozen = await useCase.execute({
      endpointId: endpoint.id,
      tier: 'STANDARD',
      minRemainingBudgetPct: 25,
      referenceTime: fixedNow,
    });
    expect(frozen.telemetryContext.openIncidentsCount).toBe(2);
    expect(frozen.report.openIncidents.critical).toBe(1);
    expect(frozen.report.openIncidents.major).toBe(1);
    expect(frozen.report.posture).toBe('FREEZE');

    const overridden = await useCase.execute({
      endpointId: endpoint.id,
      tier: 'EMERGENCY_HOTFIX',
      emergencyHotfixOverride: true,
      minRemainingBudgetPct: 25,
      referenceTime: fixedNow,
    });
    expect(overridden.report.posture).toBe('CANARY_ONLY');
    expect(overridden.report.overridePolicy.overrideApplied).toBe(true);
    expect(overridden.report.overridePolicy.requiredApprovalCount).toBe(3);
    expect(overridden.report.rationaleCodes).toContain(
      'EMERGENCY_HOTFIX_OVERRIDE_APPLIED'
    );
  });

  it('throws NOT_FOUND and VALIDATION_ERROR for invalid use-case arguments', async () => {
    await expect(
      useCase.execute({ endpointId: 'ep-missing' })
    ).rejects.toMatchObject({
      name: 'ReleaseFreezeError',
      code: 'NOT_FOUND',
    });

    await expect(useCase.execute({ endpointId: '   ' })).rejects.toBeInstanceOf(
      ReleaseFreezeError
    );

    await expect(
      useCase.execute({
        endpointId: endpoint.id,
        windowHours: 0,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: endpoint.id,
        minRemainingBudgetPct: 120,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: endpoint.id,
        nowIso: 'not-a-timestamp',
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: endpoint.id,
        tier: 'HIGH_RISK',
        emergencyHotfixOverride: true,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
