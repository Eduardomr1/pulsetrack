import { describe, it, expect } from 'vitest';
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
import { CanaryProbeSample } from '../../domain/services/canary-release-gate.service';
import { HealthStatusVo } from '../../domain/value-objects/health-status.vo';
import { HttpMethodVo } from '../../domain/value-objects/http-method.vo';
import { LatencyBreakdownVo } from '../../domain/value-objects/latency-breakdown.vo';
import { UrlVo } from '../../domain/value-objects/url.vo';
import {
  CanaryReleaseGateError,
  EvaluateCanaryReleaseUseCase,
} from './evaluate-canary-release.use-case';

class InMemoryEndpointRepo implements IEndpointRepository {
  private readonly store = new Map<string, Endpoint>();

  public async findById(id: string): Promise<Endpoint | null> {
    return this.store.get(id) ?? null;
  }

  public async findAll(): Promise<Endpoint[]> {
    return Array.from(this.store.values());
  }

  public async findAllActive(): Promise<Endpoint[]> {
    return Array.from(this.store.values()).filter((e) => e.isActive);
  }

  public async save(endpoint: Endpoint): Promise<void> {
    this.store.set(endpoint.id, endpoint);
  }

  public async update(endpoint: Endpoint): Promise<void> {
    this.store.set(endpoint.id, endpoint);
  }

  public async delete(id: string): Promise<void> {
    this.store.delete(id);
  }
}

class InMemoryHealthCheckRepo implements IHealthCheckRepository {
  public readonly checks: HealthCheckResult[] = [];
  public readonly recordedQueries: TimeSeriesFilter[] = [];
  public aggregatesOverride: EndpointAggregates | null = null;

  public async save(result: HealthCheckResult): Promise<void> {
    this.checks.push(result);
  }

  public async findLatestByEndpointId(
    endpointId: string
  ): Promise<HealthCheckResult | null> {
    return (
      this.checks
        .filter((c) => c.endpointId === endpointId)
        .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())[0] ?? null
    );
  }

  public async findRecentByEndpointId(
    endpointId: string,
    limit = 50
  ): Promise<HealthCheckResult[]> {
    return this.checks
      .filter((c) => c.endpointId === endpointId)
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
      .slice(0, limit);
  }

  public async findHistory(
    filter: TimeSeriesFilter
  ): Promise<HealthCheckResult[]> {
    this.recordedQueries.push(filter);
    const fromMs = filter.from.getTime();
    const toMs = filter.to.getTime();
    const matched = this.checks
      .filter(
        (c) =>
          c.endpointId === filter.endpointId &&
          c.timestamp.getTime() >= fromMs &&
          c.timestamp.getTime() <= toMs
      )
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

    return filter.limit ? matched.slice(0, filter.limit) : matched;
  }

  public async getAggregates(
    endpointId: string,
    since: Date
  ): Promise<EndpointAggregates> {
    if (this.aggregatesOverride) {
      return this.aggregatesOverride;
    }

    const relevant = this.checks.filter(
      (c) =>
        c.endpointId === endpointId &&
        c.timestamp.getTime() >= since.getTime()
    );
    if (relevant.length === 0) {
      return {
        totalChecks: 0,
        healthyChecks: 0,
        degradedChecks: 0,
        downChecks: 0,
        uptimePercentage: 100,
        avgLatencyMs: 0,
        p50LatencyMs: 0,
        p95LatencyMs: 0,
        p99LatencyMs: 0,
      };
    }

    let healthyChecks = 0;
    let degradedChecks = 0;
    let downChecks = 0;
    for (const c of relevant) {
      if (c.isFailed()) downChecks += 1;
      else if (c.isDegraded()) degradedChecks += 1;
      else healthyChecks += 1;
    }

    return {
      totalChecks: relevant.length,
      healthyChecks,
      degradedChecks,
      downChecks,
      uptimePercentage: Number(
        (((healthyChecks + degradedChecks) / relevant.length) * 100).toFixed(2)
      ),
      avgLatencyMs: 50,
      p50LatencyMs: 50,
      p95LatencyMs: 55,
      p99LatencyMs: 60,
    };
  }
}

class InMemoryIncidentRepo implements IIncidentRepository {
  private readonly store = new Map<string, Incident>();

  public async findById(id: string): Promise<Incident | null> {
    return this.store.get(id) ?? null;
  }

  public async findAll(limit?: number): Promise<Incident[]> {
    const all = Array.from(this.store.values());
    return limit ? all.slice(0, limit) : all;
  }

  public async findActiveByEndpointId(
    endpointId: string
  ): Promise<Incident | null> {
    return (
      Array.from(this.store.values()).find(
        (i) => i.endpointId === endpointId && i.isOpen()
      ) ?? null
    );
  }

  public async findByEndpointId(
    endpointId: string,
    limit?: number
  ): Promise<Incident[]> {
    const filtered = Array.from(this.store.values()).filter(
      (i) => i.endpointId === endpointId
    );
    return limit ? filtered.slice(0, limit) : filtered;
  }

  public async findRecent(limit?: number): Promise<Incident[]> {
    const all = Array.from(this.store.values());
    return limit ? all.slice(0, limit) : all;
  }

  public async countActive(): Promise<number> {
    return Array.from(this.store.values()).filter((i) => i.isOpen()).length;
  }

  public async save(incident: Incident): Promise<void> {
    this.store.set(incident.id, incident);
  }

  public async update(incident: Incident): Promise<void> {
    this.store.set(incident.id, incident);
  }
}

class InMemoryMaintenanceRepo implements IMaintenanceWindowRepository {
  private readonly windows: MaintenanceWindow[] = [];

  public async findById(id: string): Promise<MaintenanceWindow | null> {
    return this.windows.find((w) => w.id === id) ?? null;
  }

  public async findAll(): Promise<MaintenanceWindow[]> {
    return [...this.windows];
  }

  public async findOverlappingRange(
    query: MaintenanceWindowRangeQuery
  ): Promise<MaintenanceWindow[]> {
    return this.windows.filter(
      (w) => w.computeOverlapMs(query.from, query.to, query.endpointId) > 0
    );
  }

  public async findActiveAt(
    timestamp: Date,
    endpointId?: string
  ): Promise<MaintenanceWindow[]> {
    return this.windows.filter((w) => w.containsTimestamp(timestamp, endpointId));
  }

  public async save(window: MaintenanceWindow): Promise<void> {
    this.windows.push(window);
  }

  public async update(): Promise<void> {}
}

function makeEndpoint(id = 'ep-orders'): Endpoint {
  return new Endpoint({
    id,
    name: 'Orders API',
    url: new UrlVo('https://orders.pulsetrack.internal/health'),
    method: new HttpMethodVo('GET'),
    intervalSeconds: 30,
    timeoutMs: 5000,
    expectedStatusCodes: [200],
    assertions: [],
    isActive: true,
    tags: ['tier-0', 'orders'],
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    updatedAt: new Date('2026-11-01T00:00:00.000Z'),
  });
}

function makeCheck(
  id: string,
  endpointId: string,
  timestamp: Date,
  totalMs: number,
  status: 'HEALTHY' | 'DEGRADED' | 'DOWN' = 'HEALTHY'
): HealthCheckResult {
  return new HealthCheckResult({
    id,
    endpointId,
    timestamp,
    status: HealthStatusVo.fromString(status),
    statusCode: status === 'DOWN' ? 503 : 200,
    statusText: status === 'DOWN' ? 'Unavailable' : 'OK',
    latency: new LatencyBreakdownVo({
      dnsLookupMs: 2,
      tcpConnectMs: 4,
      tlsHandshakeMs: 8,
      ttfbMs: Math.max(0, totalMs - 16),
      contentTransferMs: 2,
      totalMs,
    }),
    failedAssertions: status === 'DOWN' ? ['statusCode'] : [],
  });
}

describe('EvaluateCanaryReleaseUseCase', () => {
  const evalTime = new Date('2026-12-17T12:30:00.000Z');

  it('throws typed CanaryReleaseGateError for missing endpoint and invalid window/policy inputs', async () => {
    const endpointRepo = new InMemoryEndpointRepo();
    const healthRepo = new InMemoryHealthCheckRepo();
    const incidentRepo = new InMemoryIncidentRepo();
    const maintenanceRepo = new InMemoryMaintenanceRepo();
    const useCase = new EvaluateCanaryReleaseUseCase(
      endpointRepo,
      healthRepo,
      incidentRepo,
      maintenanceRepo
    );

    await expect(
      useCase.execute({ endpointId: '   ' })
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR' satisfies CanaryReleaseGateError['code'],
    });

    await expect(
      useCase.execute({ endpointId: 'ep-missing', evaluationTime: evalTime })
    ).rejects.toMatchObject({
      code: 'NOT_FOUND' satisfies CanaryReleaseGateError['code'],
    });

    await endpointRepo.save(makeEndpoint('ep-orders'));

    await expect(
      useCase.execute({
        endpointId: 'ep-orders',
        evaluationTime: new Date('invalid-date'),
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-orders',
        maxSamples: 5,
        evaluationTime: evalTime,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-orders',
        sloWindowDays: 120,
        evaluationTime: evalTime,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-orders',
        candidateWindowMinutes: 30,
        candidateFrom: new Date('2026-12-17T12:00:00Z'),
        candidateTo: evalTime,
        evaluationTime: evalTime,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-orders',
        candidateFrom: new Date('2026-12-17T12:00:00Z'),
        evaluationTime: evalTime,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-orders',
        candidateFrom: evalTime,
        candidateTo: new Date('2026-12-17T12:00:00Z'),
        evaluationTime: evalTime,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-orders',
        baselineWindowMinutes: 60,
        baselineFrom: new Date('2026-12-17T10:00:00Z'),
        baselineTo: new Date('2026-12-17T12:00:00Z'),
        evaluationTime: evalTime,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-orders',
        baselineFrom: new Date('2026-12-17T10:00:00Z'),
        baselineTo: new Date('2026-12-17T12:10:00Z'),
        candidateFrom: new Date('2026-12-17T12:00:00Z'),
        candidateTo: evalTime,
        evaluationTime: evalTime,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-orders',
        evaluationTime: evalTime,
        policy: { p95RegressionHoldRatio: 0.8 },
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('orchestrates repository history, incidents, maintenance, and SLO aggregates to PROMOTE healthy releases', async () => {
    const endpointRepo = new InMemoryEndpointRepo();
    const healthRepo = new InMemoryHealthCheckRepo();
    const incidentRepo = new InMemoryIncidentRepo();
    const maintenanceRepo = new InMemoryMaintenanceRepo();

    const ep = makeEndpoint('ep-orders');
    await endpointRepo.save(ep);

    // Baseline window: 10:00Z..12:00Z (10 probes ~50ms)
    const baseStart = new Date('2026-12-17T10:05:00.000Z').getTime();
    for (let i = 0; i < 10; i += 1) {
      await healthRepo.save(
        makeCheck(
          `base-${i}`,
          ep.id,
          new Date(baseStart + i * 300_000),
          49 + (i % 3)
        )
      );
    }

    // Candidate window: 12:00Z..12:30Z (6 probes ~50ms)
    const candStart = new Date('2026-12-17T12:02:00.000Z').getTime();
    for (let i = 0; i < 6; i += 1) {
      await healthRepo.save(
        makeCheck(
          `cand-${i}`,
          ep.id,
          new Date(candStart + i * 240_000),
          48 + (i % 3)
        )
      );
    }

    const useCase = new EvaluateCanaryReleaseUseCase(
      endpointRepo,
      healthRepo,
      incidentRepo,
      maintenanceRepo
    );

    const result = await useCase.execute({
      endpointId: ep.id,
      releaseVersion: 'v3.2.0-canary',
      canaryId: 'rollout-42',
      evaluationTime: evalTime,
    });

    expect(healthRepo.recordedQueries).toHaveLength(2);
    expect(result.endpoint.id).toBe(ep.id);
    expect(result.windows.baselineSource).toBe('repository');
    expect(result.windows.candidateSource).toBe('repository');
    expect(result.gate.verdict).toBe('PROMOTE');
    expect(result.gate.canPromote).toBe(true);
    expect(result.gate.weightedScore).toBe(100);
    expect(result.gate.errorBudgetGuard.hasDedicatedSloContext).toBe(true);
    expect(result.gate.errorBudgetGuard.remainingBudgetPercentage).toBe(100);
  });

  it('freezes promotion with HOLD on open CRITICAL incident and excludes maintenance probes', async () => {
    const endpointRepo = new InMemoryEndpointRepo();
    const healthRepo = new InMemoryHealthCheckRepo();
    const incidentRepo = new InMemoryIncidentRepo();
    const maintenanceRepo = new InMemoryMaintenanceRepo();

    const ep = makeEndpoint('ep-orders');
    await endpointRepo.save(ep);

    const baseStart = new Date('2026-12-17T10:10:00.000Z').getTime();
    for (let i = 0; i < 8; i += 1) {
      await healthRepo.save(
        makeCheck(`base-${i}`, ep.id, new Date(baseStart + i * 300_000), 50)
      );
    }

    const candStart = new Date('2026-12-17T12:02:00.000Z').getTime();
    for (let i = 0; i < 6; i += 1) {
      await healthRepo.save(
        makeCheck(`cand-${i}`, ep.id, new Date(candStart + i * 240_000), 51)
      );
    }
    // Probe inside active maintenance window at 12:28Z
    await healthRepo.save(
      makeCheck(
        'cand-maint',
        ep.id,
        new Date('2026-12-17T12:28:00.000Z'),
        800,
        'DOWN'
      )
    );

    await maintenanceRepo.save(
      new MaintenanceWindow({
        id: 'mw-1',
        title: 'Shard failover drill',
        startTime: new Date('2026-12-17T12:25:00.000Z'),
        endTime: new Date('2026-12-17T12:45:00.000Z'),
        affectedEndpoints: [ep.id],
      })
    );

    await incidentRepo.save(
      new Incident({
        id: 'inc-crit-open',
        endpointId: ep.id,
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: new Date('2026-12-17T11:40:00.000Z'),
        summary: 'Upstream cache node unavailable',
        consecutiveFailures: 4,
      })
    );

    const useCase = new EvaluateCanaryReleaseUseCase(
      endpointRepo,
      healthRepo,
      incidentRepo,
      maintenanceRepo
    );

    const result = await useCase.execute({
      endpointId: ep.id,
      evaluationTime: evalTime,
    });

    expect(result.gate.verdict).toBe('HOLD');
    expect(result.gate.freezeActive).toBe(true);
    expect(result.gate.maintenanceStatus.inActiveMaintenanceWindow).toBe(true);
    expect(
      result.gate.maintenanceStatus.excludedMaintenanceSamplesCount
    ).toBe(1);
    expect(result.gate.incidentFreeze.status).toBe('HOLD');
    expect(result.gate.incidentFreeze.blockingIncidentIds).toEqual([
      'inc-crit-open',
    ]);
  });

  it('triggers ROLLBACK when inline CI candidate samples regress or when SLO error budget is exhausted', async () => {
    const endpointRepo = new InMemoryEndpointRepo();
    const healthRepo = new InMemoryHealthCheckRepo();
    const incidentRepo = new InMemoryIncidentRepo();
    const maintenanceRepo = new InMemoryMaintenanceRepo();

    const ep = makeEndpoint('ep-orders');
    await endpointRepo.save(ep);

    const baseStart = new Date('2026-12-17T10:10:00.000Z').getTime();
    for (let i = 0; i < 8; i += 1) {
      await healthRepo.save(
        makeCheck(`base-${i}`, ep.id, new Date(baseStart + i * 300_000), 50)
      );
    }

    const useCase = new EvaluateCanaryReleaseUseCase(
      endpointRepo,
      healthRepo,
      incidentRepo,
      maintenanceRepo
    );

    const regressedInline: CanaryProbeSample[] = [
      { timestamp: new Date('2026-12-17T12:05:00Z'), totalMs: 145, status: 'DEGRADED' },
      { timestamp: new Date('2026-12-17T12:06:00Z'), totalMs: 160, status: 'DEGRADED' },
      { timestamp: new Date('2026-12-17T12:07:00Z'), totalMs: 185, status: 'DOWN', isFailed: true },
      { timestamp: new Date('2026-12-17T12:08:00Z'), totalMs: 155, status: 'HEALTHY' },
      { timestamp: new Date('2026-12-17T12:09:00Z'), totalMs: 175, status: 'HEALTHY' },
    ];

    const regressionRes = await useCase.execute({
      endpointId: ep.id,
      releaseVersion: 'v3.2.1-bad',
      evaluationTime: evalTime,
      candidateSamples: regressedInline,
    });

    expect(healthRepo.recordedQueries).toHaveLength(1);
    expect(regressionRes.windows.baselineSource).toBe('repository');
    expect(regressionRes.windows.candidateSource).toBe('inline');
    expect(regressionRes.gate.verdict).toBe('ROLLBACK');
    expect(regressionRes.gate.shouldRollback).toBe(true);

    // Now pass clean inline probes, but simulate exhausted 30d SLO error budget in repository aggregates
    healthRepo.aggregatesOverride = {
      totalChecks: 86400,
      healthyChecks: 86290,
      degradedChecks: 0,
      downChecks: 110, // 55 min downtime > 43.2 min allowed -> 0% remaining
      uptimePercentage: 99.87,
      avgLatencyMs: 55,
      p50LatencyMs: 50,
      p95LatencyMs: 55,
      p99LatencyMs: 60,
    };

    const cleanInline: CanaryProbeSample[] = Array.from(
      { length: 6 },
      (_, idx) => ({
        timestamp: new Date('2026-12-17T12:05:00Z'.replace('05', `0${idx}`)),
        totalMs: 49,
        status: 'HEALTHY',
      })
    );

    const exhaustedRes = await useCase.execute({
      endpointId: ep.id,
      evaluationTime: evalTime,
      candidateSamples: cleanInline,
    });

    expect(exhaustedRes.gate.verdict).toBe('ROLLBACK');
    expect(exhaustedRes.gate.errorBudgetGuard.remainingBudgetPercentage).toBe(0);
    expect(
      exhaustedRes.gate.auditReasons.some(
        (r) => r.code === 'ERROR_BUDGET_EXHAUSTED'
      )
    ).toBe(true);
  });
});
