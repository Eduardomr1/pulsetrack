import { beforeEach, describe, expect, it, vi } from 'vitest';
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
  ComputeProbeScheduleUseCase,
  ProbeScheduleError,
} from './compute-probe-schedule.use-case';

function makeEndpoint(params: {
  id: string;
  name: string;
  url: string;
  intervalSeconds?: number;
  isActive?: boolean;
}): Endpoint {
  return new Endpoint({
    id: params.id,
    name: params.name,
    url: new UrlVo(params.url),
    method: new HttpMethodVo('GET'),
    intervalSeconds: params.intervalSeconds ?? 20,
    timeoutMs: 3000,
    expectedStatusCodes: [200],
    assertions: [],
    isActive: params.isActive ?? true,
    tags: ['tier-0'],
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
      ttfbMs: 40,
      contentTransferMs: 0,
      totalMs: 54,
    }),
    failedAssertions: [],
  });
}

describe('ComputeProbeScheduleUseCase', () => {
  const fixedNow = new Date('2026-12-23T14:00:00.000Z');
  let targetEndpoint: Endpoint;
  let sameHostPeer: Endpoint;
  let otherHostEndpoint: Endpoint;
  let allEndpoints: Endpoint[];
  let incidents: Incident[];
  let maintenanceWindows: MaintenanceWindow[];
  let checks: HealthCheckResult[];
  let findAllActiveSpy: ReturnType<typeof vi.fn>;
  let endpointRepo: IEndpointRepository;
  let incidentRepo: IIncidentRepository;
  let maintenanceWindowRepo: IMaintenanceWindowRepository;
  let healthCheckRepo: IHealthCheckRepository;
  let useCase: ComputeProbeScheduleUseCase;

  beforeEach(() => {
    targetEndpoint = makeEndpoint({
      id: 'ep-checkout',
      name: 'Checkout API',
      url: 'https://api.pulsetrack.internal/checkout',
      intervalSeconds: 20,
    });
    sameHostPeer = makeEndpoint({
      id: 'ep-cart',
      name: 'Cart API',
      url: 'https://api.pulsetrack.internal/cart',
      intervalSeconds: 20,
    });
    otherHostEndpoint = makeEndpoint({
      id: 'ep-auth',
      name: 'Auth API',
      url: 'https://auth.pulsetrack.internal/health',
      intervalSeconds: 10,
    });

    allEndpoints = [targetEndpoint, sameHostPeer, otherHostEndpoint];
    incidents = [];
    maintenanceWindows = [];
    checks = [];

    findAllActiveSpy = vi.fn(async () =>
      allEndpoints.filter((ep) => ep.isActive)
    );

    endpointRepo = {
      findById: async (id) => allEndpoints.find((ep) => ep.id === id) ?? null,
      findAll: async () => [...allEndpoints],
      findAllActive: findAllActiveSpy,
      save: async () => {},
      update: async () => {},
      delete: async () => {},
    };

    incidentRepo = {
      findById: async (id) => incidents.find((inc) => inc.id === id) ?? null,
      findAll: async () => [...incidents],
      findActiveByEndpointId: async (epId) =>
        incidents.find((inc) => inc.endpointId === epId && inc.isOpen()) ??
        null,
      findByEndpointId: async (epId) =>
        incidents.filter((inc) => inc.endpointId === epId),
      findRecent: async () => [...incidents],
      countActive: async () => incidents.filter((inc) => inc.isOpen()).length,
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
      findActiveAt: async (timestamp: Date, endpointId?: string) =>
        maintenanceWindows.filter((mw) =>
          mw.containsTimestamp(timestamp, endpointId)
        ),
      save: async () => {},
      update: async () => {},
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
        avgLatencyMs: 54,
        p50LatencyMs: 54,
        p95LatencyMs: 54,
        p99LatencyMs: 54,
      }),
    };

    useCase = new ComputeProbeScheduleUseCase(
      endpointRepo,
      incidentRepo,
      maintenanceWindowRepo,
      healthCheckRepo
    );
  });

  it('composes same-host peers for shared rate-budget enforcement and disables peer lookup when includePeers=false', async () => {
    // Target + sameHostPeer each have 4 regions / 20s = 0.2 RPS (total 0.4 RPS); cap at 0.25 RPS
    const sharedResult = await useCase.execute({
      endpointId: 'ep-checkout',
      maxHostRps: 0.25,
      referenceTime: fixedNow,
    });

    expect(findAllActiveSpy).toHaveBeenCalledTimes(1);
    expect(sharedResult.endpoint.host).toBe('api.pulsetrack.internal');
    expect(sharedResult.context.sameHostPeersCount).toBe(1);
    expect(sharedResult.context.sameHostPeerIds).toEqual(['ep-cart']);
    expect(sharedResult.hostBudget.endpointCount).toBe(2);
    expect(sharedResult.hostBudget.isSaturated).toBe(true);
    expect(sharedResult.hostBudget.totalAllocatedRps).toBeLessThanOrEqual(0.25);
    expect(sharedResult.schedule.rateBudget.wasBudgetClamped).toBe(true);
    expect(sharedResult.schedule.cadence.mode).toBe('RATE_BUDGET_CLAMPED');

    // When includePeers=false, target uses only 0.2 RPS <= 0.25 RPS and stays NOMINAL
    const isolatedResult = await useCase.execute({
      endpointId: 'ep-checkout',
      maxHostRps: 0.25,
      includePeers: false,
      referenceTime: fixedNow,
    });

    expect(findAllActiveSpy).toHaveBeenCalledTimes(1);
    expect(isolatedResult.context.sameHostPeersCount).toBe(0);
    expect(isolatedResult.hostBudget.isSaturated).toBe(false);
    expect(isolatedResult.schedule.cadence.mode).toBe('NOMINAL');
    expect(isolatedResult.schedule.cadence.effectiveIntervalSeconds).toBe(20);
  });

  it('tightens cadence on open CRITICAL incidents and derives OPEN circuit-breaker backoff from recent failing probes', async () => {
    incidents.push(
      new Incident({
        id: 'inc-crit-1',
        endpointId: targetEndpoint.id,
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: new Date(fixedNow.getTime() - 120_000),
        summary: 'Checkout HTTP 503 outage',
        consecutiveFailures: 3,
      })
    );

    const incidentResult = await useCase.execute({
      endpointId: 'ep-checkout',
      referenceTime: fixedNow,
    });

    expect(incidentResult.context.openIncidentsCount).toBe(1);
    expect(incidentResult.context.highestIncidentSeverity).toBe('CRITICAL');
    expect(incidentResult.schedule.cadence.mode).toBe('INCIDENT_TIGHTENED');
    expect(incidentResult.schedule.cadence.effectiveIntervalSeconds).toBe(5); // 20s * 0.25 = 5s

    // Now simulate 5 consecutive DOWN probes in the last 5 minutes -> CircuitBreaker trips OPEN
    checks.push(
      ...Array.from({ length: 5 }, (_, idx) =>
        makeCheck(
          `chk-fail-${idx}`,
          targetEndpoint.id,
          new Date(fixedNow.getTime() - (5 - idx) * 30_000),
          'DOWN'
        )
      )
    );

    const circuitOpenResult = await useCase.execute({
      endpointId: 'ep-checkout',
      referenceTime: fixedNow,
    });

    expect(circuitOpenResult.context.telemetrySamplesInspected).toBe(5);
    expect(circuitOpenResult.context.circuitState).toBe('OPEN');
    expect(circuitOpenResult.schedule.cadence.mode).toBe(
      'CIRCUIT_OPEN_BACKOFF'
    );
    expect(circuitOpenResult.schedule.cadence.effectiveIntervalSeconds).toBe(
      60
    ); // 20s * 3
  });

  it('applies maintenance backoff suppression even when incidents and failing probes are present', async () => {
    incidents.push(
      new Incident({
        id: 'inc-during-mw',
        endpointId: targetEndpoint.id,
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: new Date(fixedNow.getTime() - 60_000),
        summary: 'Planned deploy blip',
        consecutiveFailures: 5,
      })
    );
    maintenanceWindows.push(
      new MaintenanceWindow({
        id: 'mw-checkout',
        title: 'Zero-downtime blue/green cutover',
        startTime: new Date(fixedNow.getTime() - 10 * 60_000),
        endTime: new Date(fixedNow.getTime() + 20 * 60_000),
        affectedEndpoints: [targetEndpoint.id],
      })
    );

    const useCaseWithoutHealthRepo = new ComputeProbeScheduleUseCase(
      endpointRepo,
      incidentRepo,
      maintenanceWindowRepo
    );

    const result = await useCaseWithoutHealthRepo.execute({
      endpointId: 'ep-checkout',
      referenceTime: fixedNow,
    });

    expect(result.context.inMaintenanceWindow).toBe(true);
    expect(result.context.activeMaintenanceWindowIds).toEqual(['mw-checkout']);
    expect(result.context.telemetrySamplesInspected).toBe(0);
    expect(result.schedule.cadence.mode).toBe('MAINTENANCE_BACKOFF');
    expect(result.schedule.cadence.effectiveIntervalSeconds).toBe(80); // 20s * 4
  });

  it('throws NOT_FOUND for unknown endpoints and VALIDATION_ERROR for invalid arguments', async () => {
    await expect(
      useCase.execute({ endpointId: 'ep-missing' })
    ).rejects.toMatchObject({
      name: 'ProbeScheduleError',
      code: 'NOT_FOUND',
    });

    await expect(useCase.execute({ endpointId: '   ' })).rejects.toBeInstanceOf(
      ProbeScheduleError
    );
    await expect(
      useCase.execute({
        endpointId: 'ep-checkout',
        referenceTime: new Date('bad-date'),
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      useCase.execute({
        endpointId: 'ep-checkout',
        maxHostRps: 0,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
