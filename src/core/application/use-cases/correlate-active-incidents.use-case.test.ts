import { describe, expect, it } from 'vitest';
import { Endpoint } from '../../domain/entities/endpoint.entity';
import { HealthCheckResult } from '../../domain/entities/health-check.entity';
import { Incident } from '../../domain/entities/incident.entity';
import { ServiceDependency } from '../../domain/entities/service-dependency.entity';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import {
  EndpointAggregates,
  IHealthCheckRepository,
} from '../../domain/ports/health-check.repository';
import { IIncidentRepository } from '../../domain/ports/incident.repository';
import { IServiceDependencyRepository } from '../../domain/ports/service-dependency.repository';
import { HealthStatusVo } from '../../domain/value-objects/health-status.vo';
import { HttpMethodVo } from '../../domain/value-objects/http-method.vo';
import { LatencyBreakdownVo } from '../../domain/value-objects/latency-breakdown.vo';
import { UrlVo } from '../../domain/value-objects/url.vo';
import { CorrelateActiveIncidentsUseCase } from './correlate-active-incidents.use-case';

class StubEndpointRepo implements IEndpointRepository {
  constructor(private readonly endpoints: Endpoint[]) {}
  public async findById(id: string): Promise<Endpoint | null> {
    return this.endpoints.find((e) => e.id === id) ?? null;
  }
  public async findAll(): Promise<Endpoint[]> {
    return [...this.endpoints];
  }
  public async findAllActive(): Promise<Endpoint[]> {
    return this.endpoints.filter((e) => e.isActive);
  }
  public async save(): Promise<void> {}
  public async update(): Promise<void> {}
  public async delete(): Promise<void> {}
}

class StubIncidentRepo implements IIncidentRepository {
  constructor(private readonly incidents: Incident[]) {}
  public async findById(id: string): Promise<Incident | null> {
    return this.incidents.find((i) => i.id === id) ?? null;
  }
  public async findAll(): Promise<Incident[]> {
    return [...this.incidents];
  }
  public async findActiveByEndpointId(endpointId: string): Promise<Incident | null> {
    return this.incidents.find((i) => i.endpointId === endpointId && i.isOpen()) ?? null;
  }
  public async findByEndpointId(endpointId: string): Promise<Incident[]> {
    return this.incidents.filter((i) => i.endpointId === endpointId);
  }
  public async findRecent(limit = 20): Promise<Incident[]> {
    return this.incidents.slice(0, limit);
  }
  public async countActive(): Promise<number> {
    return this.incidents.filter((i) => i.isOpen()).length;
  }
  public async save(): Promise<void> {}
  public async update(): Promise<void> {}
}

class StubDependencyRepo implements IServiceDependencyRepository {
  constructor(private readonly deps: ServiceDependency[]) {}
  public async findById(id: string): Promise<ServiceDependency | null> {
    return this.deps.find((d) => d.id === id) ?? null;
  }
  public async findAll(): Promise<ServiceDependency[]> {
    return [...this.deps];
  }
  public async findBySourceServiceId(sourceId: string): Promise<ServiceDependency[]> {
    return this.deps.filter((d) => d.sourceServiceId === sourceId);
  }
  public async findByTargetServiceId(targetId: string): Promise<ServiceDependency[]> {
    return this.deps.filter((d) => d.targetServiceId === targetId);
  }
  public async findEdge(sourceId: string, targetId: string): Promise<ServiceDependency | null> {
    return (
      this.deps.find(
        (d) => d.sourceServiceId === sourceId && d.targetServiceId === targetId
      ) ?? null
    );
  }
  public async save(): Promise<void> {}
  public async delete(): Promise<void> {}
}

class StubHealthCheckRepo implements IHealthCheckRepository {
  constructor(private readonly latest: Record<string, HealthCheckResult | null>) {}
  public async save(): Promise<void> {}
  public async findLatestByEndpointId(endpointId: string): Promise<HealthCheckResult | null> {
    return this.latest[endpointId] ?? null;
  }
  public async findRecentByEndpointId(): Promise<HealthCheckResult[]> {
    return [];
  }
  public async findHistory(): Promise<HealthCheckResult[]> {
    return [];
  }
  public async getAggregates(): Promise<EndpointAggregates> {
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
}

const makeEndpoint = (id: string, name: string, tags: string[]): Endpoint =>
  new Endpoint({
    id,
    name,
    url: new UrlVo(`https://${id}.pulsetrack.internal/health`),
    method: new HttpMethodVo('GET'),
    intervalSeconds: 30,
    timeoutMs: 5000,
    expectedStatusCodes: [200],
    assertions: [],
    isActive: true,
    tags,
    createdAt: new Date('2026-11-22T00:00:00Z'),
    updatedAt: new Date('2026-11-22T00:00:00Z'),
  });

describe('CorrelateActiveIncidentsUseCase', () => {
  const endpoints = [
    makeEndpoint('ep-gw', 'API Gateway', ['tier-0']),
    makeEndpoint('ep-auth', 'Auth Service', ['auth', 'tier-0']),
    makeEndpoint('ep-db', 'Primary DB', ['database']),
    makeEndpoint('ep-replica', 'Read Replica', ['tier-1']),
  ];

  it('correlaciona incidentes activos persistidos contra la topología y redacta resumen ejecutivo SRE', async () => {
    const deps = [
      new ServiceDependency({
        id: 'dep-1',
        sourceServiceId: 'ep-gw',
        targetServiceId: 'ep-auth',
        type: 'HARD',
      }),
      new ServiceDependency({
        id: 'dep-2',
        sourceServiceId: 'ep-auth',
        targetServiceId: 'ep-db',
        type: 'HARD',
      }),
    ];

    const incidents = [
      new Incident({
        id: 'inc-db',
        endpointId: 'ep-db',
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: new Date('2026-11-22T12:00:00Z'),
        summary: 'ECONNREFUSED Primary DB',
        consecutiveFailures: 3,
      }),
      new Incident({
        id: 'inc-auth',
        endpointId: 'ep-auth',
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: new Date('2026-11-22T12:00:20Z'),
        summary: 'HTTP 503 upstream database timeout',
        consecutiveFailures: 3,
      }),
      new Incident({
        id: 'inc-gw',
        endpointId: 'ep-gw',
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: new Date('2026-11-22T12:00:45Z'),
        summary: 'HTTP 502 Bad Gateway',
        consecutiveFailures: 3,
      }),
    ];

    const useCase = new CorrelateActiveIncidentsUseCase(
      new StubEndpointRepo(endpoints),
      new StubIncidentRepo(incidents),
      new StubDependencyRepo(deps)
    );

    const result = await useCase.execute();
    expect(result.topologyCoverage).toEqual({
      totalMonitoredServices: 4,
      totalDependencyEdges: 2,
      hasPersistedTopology: true,
    });
    expect(result.report.correlatedClusterCount).toBe(1);
    expect(result.report.clusters[0]?.rootCauseIncident.serviceId).toBe('ep-db');
    expect(result.report.suppressibleAlertCount).toBe(2);
    expect(result.executiveSummary).toContain('Primary DB');
    expect(result.executiveSummary).toContain('Reducción estimada de ruido');
  });

  it('usa el estado en vivo del fallback desde healthCheckRepo para distinguir DEGRADED_FALLBACK vs HARD_CASCADE', async () => {
    const deps = [
      new ServiceDependency({
        id: 'dep-auth-db',
        sourceServiceId: 'ep-auth',
        targetServiceId: 'ep-db',
        type: 'FALLBACK',
        fallbackServiceId: 'ep-replica',
      }),
    ];

    const incidents = [
      new Incident({
        id: 'inc-db',
        endpointId: 'ep-db',
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: new Date('2026-11-22T12:00:00Z'),
        summary: 'Primary DB unreachable',
        consecutiveFailures: 3,
      }),
      new Incident({
        id: 'inc-auth',
        endpointId: 'ep-auth',
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: new Date('2026-11-22T12:00:30Z'),
        summary: 'HTTP 503 Service Unavailable',
        consecutiveFailures: 3,
      }),
    ];

    const downReplicaCheck = new HealthCheckResult({
      id: 'chk-rep-down',
      endpointId: 'ep-replica',
      timestamp: new Date('2026-11-22T12:00:15Z'),
      status: HealthStatusVo.DOWN,
      statusCode: 503,
      statusText: 'Service Unavailable',
      latency: LatencyBreakdownVo.zero(),
      failedAssertions: ['status 503'],
    });

    const useCase = new CorrelateActiveIncidentsUseCase(
      new StubEndpointRepo(endpoints),
      new StubIncidentRepo(incidents),
      new StubDependencyRepo(deps),
      new StubHealthCheckRepo({ 'ep-replica': downReplicaCheck })
    );

    const result = await useCase.execute();
    const symptom = result.report.clusters[0]?.correlatedSymptoms[0];
    expect(symptom?.propagationType).toBe('HARD_CASCADE');
    expect(symptom?.suppressibleAlert).toBe(true);
  });

  it('maneja flota sin incidentes activos e incidentes independientes correctamente', async () => {
    const emptyUseCase = new CorrelateActiveIncidentsUseCase(
      new StubEndpointRepo(endpoints),
      new StubIncidentRepo([]),
      new StubDependencyRepo([])
    );

    const emptyResult = await emptyUseCase.execute();
    expect(emptyResult.report.totalAnalyzedIncidents).toBe(0);
    expect(emptyResult.executiveSummary).toContain('sin cascadas activas');

    const soloIncident = new Incident({
      id: 'inc-solo',
      endpointId: 'ep-gw',
      status: 'OPEN',
      severity: 'WARNING',
      startedAt: new Date('2026-11-22T12:10:00Z'),
      summary: 'High latency spike',
      consecutiveFailures: 2,
    });

    const soloUseCase = new CorrelateActiveIncidentsUseCase(
      new StubEndpointRepo(endpoints),
      new StubIncidentRepo([soloIncident]),
      new StubDependencyRepo([])
    );

    const soloResult = await soloUseCase.execute();
    expect(soloResult.report.independentIncidents).toHaveLength(1);
    expect(soloResult.executiveSummary).toContain('independiente(s)');
  });
});
