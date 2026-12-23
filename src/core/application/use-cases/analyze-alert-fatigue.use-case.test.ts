import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AlertFatigueError,
  AnalyzeAlertFatigueUseCase,
} from './analyze-alert-fatigue.use-case';
import { Endpoint } from '../../domain/entities/endpoint.entity';
import { HealthCheckResult } from '../../domain/entities/health-check.entity';
import { Incident } from '../../domain/entities/incident.entity';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import {
  EndpointAggregates,
  IHealthCheckRepository,
  TimeSeriesFilter,
} from '../../domain/ports/health-check.repository';
import { IIncidentRepository } from '../../domain/ports/incident.repository';
import { HealthStatusVo } from '../../domain/value-objects/health-status.vo';
import { HttpMethodVo } from '../../domain/value-objects/http-method.vo';
import { LatencyBreakdownVo } from '../../domain/value-objects/latency-breakdown.vo';
import { UrlVo } from '../../domain/value-objects/url.vo';

function makeCheck(
  id: string,
  endpointId: string,
  timestamp: Date,
  status: 'HEALTHY' | 'DEGRADED' | 'DOWN' = 'HEALTHY'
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
      ttfbMs: 40,
      contentTransferMs: 0,
      totalMs: 54,
    }),
    failedAssertions: [],
  });
}

function makeIncident(params: {
  id: string;
  endpointId: string;
  startedAt: string;
  durationSeconds?: number | null;
  severity?: 'CRITICAL' | 'WARNING' | 'INFO';
}): Incident {
  const startedAt = new Date(params.startedAt);
  const resolvedAt =
    params.durationSeconds === null || params.durationSeconds === undefined
      ? null
      : new Date(startedAt.getTime() + params.durationSeconds * 1_000);
  return new Incident({
    id: params.id,
    endpointId: params.endpointId,
    status: resolvedAt ? 'RESOLVED' : 'OPEN',
    severity: params.severity ?? 'CRITICAL',
    startedAt,
    resolvedAt,
    summary: `Incident ${params.id}`,
    consecutiveFailures: 2,
  });
}

describe('AnalyzeAlertFatigueUseCase', () => {
  let endpoint: Endpoint;
  let checks: HealthCheckResult[];
  let incidents: Incident[];
  let findHistorySpy: ReturnType<typeof vi.fn>;
  let findByEndpointIdSpy: ReturnType<typeof vi.fn>;
  let endpointRepo: IEndpointRepository;
  let healthCheckRepo: IHealthCheckRepository;
  let incidentRepo: IIncidentRepository;
  let useCase: AnalyzeAlertFatigueUseCase;

  beforeEach(() => {
    endpoint = new Endpoint({
      id: 'ep-checkout',
      name: 'Checkout Gateway',
      url: new UrlVo('https://checkout.pulsetrack.internal/health'),
      method: new HttpMethodVo('GET'),
      intervalSeconds: 30,
      timeoutMs: 3000,
      expectedStatusCodes: [200],
      assertions: [],
      isActive: true,
      tags: ['tier-0', 'checkout'],
      consecutiveFailuresThreshold: 2,
      createdAt: new Date('2026-10-01T00:00:00Z'),
      updatedAt: new Date('2026-10-01T00:00:00Z'),
    });

    // Flapping probes inside 2026-12-23 02:00 - 02:40 UTC (8 rapid transitions)
    const flapBaseMs = new Date('2026-12-23T02:00:00Z').getTime();
    checks = Array.from({ length: 9 }, (_, i) =>
      makeCheck(
        `chk-${i}`,
        endpoint.id,
        new Date(flapBaseMs + i * 5 * 60_000),
        i % 2 === 0 ? 'HEALTHY' : 'DOWN'
      )
    );

    incidents = [
      // Stale incident from 10 days earlier — must be filtered out of 7d (168h) window
      makeIncident({
        id: 'inc-stale',
        endpointId: endpoint.id,
        startedAt: '2026-12-10T02:00:00Z',
        durationSeconds: 30,
      }),
      // 4 transient night-time incidents forming a storm cluster inside 2026-12-23 02:05-02:35 UTC
      makeIncident({
        id: 'inc-1',
        endpointId: endpoint.id,
        startedAt: '2026-12-23T02:05:00Z',
        durationSeconds: 45,
      }),
      makeIncident({
        id: 'inc-2',
        endpointId: endpoint.id,
        startedAt: '2026-12-23T02:15:00Z',
        durationSeconds: 60,
      }),
      makeIncident({
        id: 'inc-3',
        endpointId: endpoint.id,
        startedAt: '2026-12-23T02:25:00Z',
        durationSeconds: 90,
      }),
      makeIncident({
        id: 'inc-4',
        endpointId: endpoint.id,
        startedAt: '2026-12-23T02:35:00Z',
        durationSeconds: 75,
      }),
    ];

    endpointRepo = {
      findById: async (id) => (id === endpoint.id ? endpoint : null),
      findAll: async () => [endpoint],
      findAllActive: async () => [endpoint],
      save: async () => {},
      update: async () => {},
      delete: async () => {},
    };

    findHistorySpy = vi.fn(async (filter: TimeSeriesFilter) =>
      checks.filter(
        (c) =>
          c.endpointId === filter.endpointId &&
          c.timestamp.getTime() >= filter.from.getTime() &&
          c.timestamp.getTime() <= filter.to.getTime()
      )
    );

    healthCheckRepo = {
      save: async () => {},
      findLatestByEndpointId: async () => checks[checks.length - 1] ?? null,
      findRecentByEndpointId: async () => [...checks],
      findHistory: findHistorySpy,
      getAggregates: async (): Promise<EndpointAggregates> => ({
        totalChecks: checks.length,
        healthyChecks: 5,
        degradedChecks: 0,
        downChecks: 4,
        uptimePercentage: 55.56,
        avgLatencyMs: 54,
        p50LatencyMs: 54,
        p95LatencyMs: 54,
        p99LatencyMs: 54,
      }),
    };

    findByEndpointIdSpy = vi.fn(async (id: string) =>
      id === endpoint.id ? [...incidents] : []
    );

    incidentRepo = {
      findById: async (id) => incidents.find((i) => i.id === id) ?? null,
      findAll: async () => [...incidents],
      findActiveByEndpointId: async () => null,
      findByEndpointId: findByEndpointIdSpy,
      findRecent: async () => [...incidents],
      countActive: async () => 0,
      save: async () => {},
      update: async () => {},
    };

    useCase = new AnalyzeAlertFatigueUseCase(
      endpointRepo,
      healthCheckRepo,
      incidentRepo
    );
  });

  it('queries probes and incidents within windowHours, filters stale incidents, and computes fatigue report', async () => {
    const referenceTime = new Date('2026-12-23T06:00:00.000Z');
    const result = await useCase.execute({
      endpointId: 'ep-checkout',
      windowHours: 24,
      referenceTime,
    });

    expect(findHistorySpy).toHaveBeenCalledTimes(1);
    const filterArg = findHistorySpy.mock.calls[0]![0] as TimeSeriesFilter;
    expect(filterArg.endpointId).toBe('ep-checkout');
    expect(filterArg.to.toISOString()).toBe('2026-12-23T06:00:00.000Z');
    expect(filterArg.from.toISOString()).toBe('2026-12-22T06:00:00.000Z');
    expect(filterArg.limit).toBe(5000);

    expect(findByEndpointIdSpy).toHaveBeenCalledWith('ep-checkout', 1000);

    expect(result.endpoint).toEqual({
      id: 'ep-checkout',
      name: 'Checkout Gateway',
      targetUrl: 'https://checkout.pulsetrack.internal/health',
      isActive: true,
      intervalSeconds: 30,
      consecutiveFailuresThreshold: 2,
      tags: ['tier-0', 'checkout'],
    });
    expect(result.queryWindow.windowHours).toBe(24);
    expect(result.report.flapping.isFlapping).toBe(true);
    expect(result.report.flapping.maxTransitionsInWindow).toBe(8);
    // Stale incident from Dec 10 must be excluded
    expect(result.report.transientNoise.totalIncidents).toBe(4);
    expect(result.report.transientNoise.transientCount).toBe(4);
    expect(result.report.alertStorms.stormClusterCount).toBe(1);
    expect(result.report.alertStorms.maxBurstSize).toBe(4);
    expect(result.report.offHours.offHoursIncidentCount).toBe(4);
    expect(result.report.status).toBe('burnout_risk');

    // Uses endpoint.consecutiveFailuresThreshold (2) -> suggests 4
    const thresholdRec = result.report.recommendations.find(
      (r) => r.code === 'INCREASE_CONSECUTIVE_FAILURES'
    );
    expect(thresholdRec?.suggestedSetting).toEqual({
      parameter: 'minConsecutiveFailures',
      value: 4,
    });
  });

  it('defaults windowHours=168, maxProbes=5000, maxIncidents=1000 and forwards custom audit overrides', async () => {
    const referenceTime = new Date('2026-12-23T06:00:00.000Z');
    const result = await useCase.execute({
      endpointId: 'ep-checkout',
      transientThresholdSeconds: 50,
      flapWindowMinutes: 15,
      burstWindowMinutes: 5,
      timezoneOffsetMinutes: -420, // 02:05-02:35 UTC -> 19:05-19:35 local (daytime!)
      referenceTime,
    });

    expect(result.queryWindow.windowHours).toBe(168);
    expect(result.queryWindow.from).toBe('2026-12-16T06:00:00.000Z');
    expect(result.queryWindow.maxProbes).toBe(5000);
    expect(result.queryWindow.maxIncidents).toBe(1000);

    // Only inc-1 (45s) <= 50s threshold
    expect(result.report.transientNoise.transientCount).toBe(1);
    // 10m gaps between incidents exceed burstWindowMinutes=5 -> no storms
    expect(result.report.alertStorms.stormClusterCount).toBe(0);
    // In UTC-07:00 all 4 incidents happened around 19:xx local -> 0 off-hours!
    expect(result.report.offHours.offHoursIncidentCount).toBe(0);
    expect(result.report.flapping.flapWindowMinutes).toBe(15);
  });

  it('throws NOT_FOUND when the target endpoint does not exist', async () => {
    await expect(
      useCase.execute({ endpointId: 'ep-nonexistent' })
    ).rejects.toMatchObject({
      name: 'AlertFatigueError',
      code: 'NOT_FOUND',
    });
  });

  it('throws VALIDATION_ERROR for invalid endpointId, bounds, referenceTime, or domain thresholds', async () => {
    await expect(useCase.execute({ endpointId: '  ' })).rejects.toBeInstanceOf(
      AlertFatigueError
    );
    await expect(
      useCase.execute({ endpointId: 'ep-checkout', windowHours: 0 })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      useCase.execute({ endpointId: 'ep-checkout', windowHours: 5000 })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      useCase.execute({ endpointId: 'ep-checkout', maxProbes: 5 })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      useCase.execute({ endpointId: 'ep-checkout', maxIncidents: 5 })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      useCase.execute({
        endpointId: 'ep-checkout',
        referenceTime: new Date('invalid-date'),
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      useCase.execute({
        endpointId: 'ep-checkout',
        quietHoursStartHour: 25,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
