import { describe, expect, it } from 'vitest';
import { Endpoint } from '../../domain/entities/endpoint.entity';
import { HealthCheckResult } from '../../domain/entities/health-check.entity';
import { ServiceDependency } from '../../domain/entities/service-dependency.entity';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import {
  EndpointAggregates,
  IHealthCheckRepository,
  TimeSeriesFilter,
} from '../../domain/ports/health-check.repository';
import { IServiceDependencyRepository } from '../../domain/ports/service-dependency.repository';
import { HealthStatusVo } from '../../domain/value-objects/health-status.vo';
import { HttpMethodVo } from '../../domain/value-objects/http-method.vo';
import { LatencyBreakdownVo } from '../../domain/value-objects/latency-breakdown.vo';
import { UrlVo } from '../../domain/value-objects/url.vo';
import {
  ManageServiceTopologyUseCase,
  TopologyOperationError,
} from './manage-service-topology.use-case';

class InMemoryEndpointRepo implements IEndpointRepository {
  public readonly items: Endpoint[];

  constructor(endpoints: Endpoint[]) {
    this.items = [...endpoints];
  }

  public async findById(id: string): Promise<Endpoint | null> {
    return this.items.find((ep) => ep.id === id) ?? null;
  }

  public async findAll(): Promise<Endpoint[]> {
    return [...this.items];
  }

  public async findAllActive(): Promise<Endpoint[]> {
    return this.items.filter((ep) => ep.isActive);
  }

  public async save(endpoint: Endpoint): Promise<void> {
    this.items.push(endpoint);
  }

  public async update(endpoint: Endpoint): Promise<void> {
    const idx = this.items.findIndex((ep) => ep.id === endpoint.id);
    if (idx >= 0) this.items[idx] = endpoint;
  }

  public async delete(id: string): Promise<void> {
    const idx = this.items.findIndex((ep) => ep.id === id);
    if (idx >= 0) this.items.splice(idx, 1);
  }
}

class InMemoryDependencyRepo implements IServiceDependencyRepository {
  public readonly items: ServiceDependency[] = [];

  public async findById(id: string): Promise<ServiceDependency | null> {
    return this.items.find((d) => d.id === id) ?? null;
  }

  public async findAll(): Promise<ServiceDependency[]> {
    return [...this.items];
  }

  public async findBySourceServiceId(sourceServiceId: string): Promise<ServiceDependency[]> {
    return this.items.filter((d) => d.sourceServiceId === sourceServiceId);
  }

  public async findByTargetServiceId(targetServiceId: string): Promise<ServiceDependency[]> {
    return this.items.filter((d) => d.targetServiceId === targetServiceId);
  }

  public async findEdge(
    sourceServiceId: string,
    targetServiceId: string
  ): Promise<ServiceDependency | null> {
    return (
      this.items.find(
        (d) =>
          d.sourceServiceId === sourceServiceId && d.targetServiceId === targetServiceId
      ) ?? null
    );
  }

  public async save(dependency: ServiceDependency): Promise<void> {
    this.items.push(dependency);
  }

  public async delete(id: string): Promise<void> {
    const idx = this.items.findIndex((d) => d.id === id);
    if (idx >= 0) this.items.splice(idx, 1);
  }
}

class StubHealthCheckRepo implements IHealthCheckRepository {
  constructor(
    private readonly latestByEndpoint: Record<string, HealthCheckResult | null>,
    private readonly uptimeByEndpoint: Record<string, number>
  ) {}

  public async save(): Promise<void> {}

  public async findLatestByEndpointId(endpointId: string): Promise<HealthCheckResult | null> {
    return this.latestByEndpoint[endpointId] ?? null;
  }

  public async findRecentByEndpointId(): Promise<HealthCheckResult[]> {
    return [];
  }

  public async findHistory(_filter: TimeSeriesFilter): Promise<HealthCheckResult[]> {
    return [];
  }

  public async getAggregates(endpointId: string): Promise<EndpointAggregates> {
    const uptime = this.uptimeByEndpoint[endpointId] ?? 99.9;
    return {
      totalChecks: 100,
      healthyChecks: Math.round(uptime),
      degradedChecks: 0,
      downChecks: Math.max(0, 100 - Math.round(uptime)),
      uptimePercentage: uptime,
      avgLatencyMs: 50,
      p50LatencyMs: 45,
      p95LatencyMs: 90,
      p99LatencyMs: 120,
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

describe('ManageServiceTopologyUseCase', () => {
  const endpoints = [
    makeEndpoint('ep-gateway', 'API Gateway', ['tier-0', 'edge']),
    makeEndpoint('ep-auth', 'Auth Core', ['auth', 'tier-0']),
    makeEndpoint('ep-billing', 'Billing API', ['tier-1']),
    makeEndpoint('ep-db', 'Primary DB', ['database']),
  ];

  it('registra dependencias válidas, detecta SPOFs y rechaza duplicados', async () => {
    const endpointRepo = new InMemoryEndpointRepo(endpoints);
    const depRepo = new InMemoryDependencyRepo();
    const useCase = new ManageServiceTopologyUseCase(endpointRepo, depRepo);

    const res1 = await useCase.registerDependency({
      sourceServiceId: 'ep-gateway',
      targetServiceId: 'ep-auth',
      type: 'HARD',
      timeoutMs: 1200,
    });
    expect(res1.validation.isValid).toBe(true);
    expect(res1.systemSpofs.some((s) => s.serviceId === 'ep-auth')).toBe(true);
    expect(depRepo.items).toHaveLength(1);

    await expect(
      useCase.registerDependency({
        sourceServiceId: 'ep-gateway',
        targetServiceId: 'ep-auth',
        type: 'SOFT',
      })
    ).rejects.toMatchObject({ code: 'DUPLICATE_EDGE' });
  });

  it('bloquea ciclos indirectos antes de persistir la nueva arista', async () => {
    const endpointRepo = new InMemoryEndpointRepo(endpoints);
    const depRepo = new InMemoryDependencyRepo();
    const useCase = new ManageServiceTopologyUseCase(endpointRepo, depRepo);

    await useCase.registerDependency({
      sourceServiceId: 'ep-gateway',
      targetServiceId: 'ep-auth',
      type: 'HARD',
    });
    await useCase.registerDependency({
      sourceServiceId: 'ep-auth',
      targetServiceId: 'ep-billing',
      type: 'HARD',
    });

    await expect(
      useCase.registerDependency({
        sourceServiceId: 'ep-billing',
        targetServiceId: 'ep-gateway',
        type: 'HARD',
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof TopologyOperationError && err.code === 'CYCLE_DETECTED'
    );

    expect(depRepo.items).toHaveLength(2);
  });

  it('rechaza endpoints desconocidos al registrar y permite eliminar dependencias existentes', async () => {
    const endpointRepo = new InMemoryEndpointRepo(endpoints);
    const depRepo = new InMemoryDependencyRepo();
    const useCase = new ManageServiceTopologyUseCase(endpointRepo, depRepo);

    await expect(
      useCase.registerDependency({
        sourceServiceId: 'ep-gateway',
        targetServiceId: 'ep-nonexistent',
        type: 'HARD',
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const created = await useCase.registerDependency({
      id: 'dep-removable',
      sourceServiceId: 'ep-gateway',
      targetServiceId: 'ep-auth',
      type: 'HARD',
    });

    const removed = await useCase.removeDependency(created.dependency.id);
    expect(removed.deletedId).toBe('dep-removable');
    expect(depRepo.items).toHaveLength(0);

    await expect(useCase.removeDependency('dep-missing')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('genera snapshot en vivo enriquecido con salud real, disponibilidad compuesta y simulación de Blast Radius', async () => {
    const endpointRepo = new InMemoryEndpointRepo(endpoints);
    const depRepo = new InMemoryDependencyRepo();
    const downCheck = new HealthCheckResult({
      id: 'chk-db-down',
      endpointId: 'ep-db',
      timestamp: new Date('2026-11-22T10:00:00Z'),
      status: HealthStatusVo.DOWN,
      statusCode: 503,
      statusText: 'Service Unavailable',
      latency: LatencyBreakdownVo.zero(),
      failedAssertions: ['HTTP 503'],
    });

    const healthRepo = new StubHealthCheckRepo(
      { 'ep-db': downCheck },
      {
        'ep-gateway': 99.95,
        'ep-auth': 99.9,
        'ep-billing': 99.8,
        'ep-db': 95.0,
      }
    );

    const useCase = new ManageServiceTopologyUseCase(endpointRepo, depRepo, healthRepo);
    await useCase.registerDependency({
      sourceServiceId: 'ep-gateway',
      targetServiceId: 'ep-auth',
      type: 'HARD',
    });
    await useCase.registerDependency({
      sourceServiceId: 'ep-auth',
      targetServiceId: 'ep-db',
      type: 'HARD',
    });

    const snapshot = await useCase.getTopologySnapshot({
      simulateFailureEndpointId: 'ep-db',
    });

    expect(snapshot.isTopologyValid).toBe(true);
    expect(snapshot.dependencies).toHaveLength(2);

    const dbNode = snapshot.nodes.find((n) => n.id === 'ep-db');
    expect(dbNode?.isHealthy).toBe(false);
    expect(dbNode?.baseAvailabilityPercentage).toBe(95.0);
    expect(dbNode?.incomingDependencyCount).toBe(1);

    const gwNode = snapshot.nodes.find((n) => n.id === 'ep-gateway');
    expect(gwNode?.compositeAvailabilityPercentage).toBeLessThan(95.0);
    expect(gwNode?.outgoingDependencyCount).toBe(1);

    expect(snapshot.blastRadiusSimulation).not.toBeNull();
    expect(snapshot.blastRadiusSimulation?.blastRadius.unreachableServiceIds).toEqual(
      expect.arrayContaining(['ep-auth', 'ep-gateway'])
    );
  });
});
