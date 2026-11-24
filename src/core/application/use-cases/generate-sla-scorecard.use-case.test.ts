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
import { HealthStatusVo } from '../../domain/value-objects/health-status.vo';
import { HttpMethodVo } from '../../domain/value-objects/http-method.vo';
import { LatencyBreakdownVo } from '../../domain/value-objects/latency-breakdown.vo';
import { UrlVo } from '../../domain/value-objects/url.vo';
import {
  GenerateSlaScorecardUseCase,
  SlaScorecardError,
} from './generate-sla-scorecard.use-case';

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

class InMemoryIncidentRepo implements IIncidentRepository {
  private readonly items: Incident[] = [];

  public async findById(id: string): Promise<Incident | null> {
    return this.items.find((i) => i.id === id) ?? null;
  }

  public async findAll(): Promise<Incident[]> {
    return [...this.items];
  }

  public async findActiveByEndpointId(): Promise<Incident | null> {
    return null;
  }

  public async findByEndpointId(endpointId: string, limit?: number): Promise<Incident[]> {
    const filtered = this.items.filter((i) => i.endpointId === endpointId);
    return limit ? filtered.slice(0, limit) : filtered;
  }

  public async findRecent(): Promise<Incident[]> {
    return [...this.items];
  }

  public async countActive(): Promise<number> {
    return this.items.filter((i) => i.isOpen()).length;
  }

  public async save(incident: Incident): Promise<void> {
    this.items.push(incident);
  }

  public async update(): Promise<void> {}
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

  public async findActiveAt(): Promise<MaintenanceWindow[]> {
    return [];
  }

  public async save(window: MaintenanceWindow): Promise<void> {
    this.windows.push(window);
  }

  public async update(): Promise<void> {}
}

class InMemoryHealthCheckRepo implements IHealthCheckRepository {
  private readonly checks: HealthCheckResult[] = [];

  public async save(result: HealthCheckResult): Promise<void> {
    this.checks.push(result);
  }

  public async findLatestByEndpointId(): Promise<HealthCheckResult | null> {
    return null;
  }

  public async findRecentByEndpointId(): Promise<HealthCheckResult[]> {
    return [...this.checks];
  }

  public async findHistory(filter: TimeSeriesFilter): Promise<HealthCheckResult[]> {
    const fromMs = filter.from.getTime();
    const toMs = filter.to.getTime();
    return this.checks.filter(
      (c) =>
        c.endpointId === filter.endpointId &&
        c.timestamp.getTime() >= fromMs &&
        c.timestamp.getTime() <= toMs
    );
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

function makeEndpoint(id = 'ep-api'): Endpoint {
  return new Endpoint({
    id,
    name: 'Public Checkout Gateway',
    url: new UrlVo('https://gateway.pulsetrack.io/health'),
    method: new HttpMethodVo('GET'),
    intervalSeconds: 30,
    timeoutMs: 5000,
    expectedStatusCodes: [200],
    assertions: [],
    isActive: true,
    tags: ['tier-0'],
    createdAt: new Date('2026-10-01T00:00:00Z'),
    updatedAt: new Date('2026-10-01T00:00:00Z'),
    consecutiveFailuresThreshold: 3,
  });
}

function makeProbe(
  id: string,
  endpointId: string,
  timestamp: Date,
  status: 'HEALTHY' | 'DEGRADED' | 'DOWN',
  totalMs: number
): HealthCheckResult {
  return new HealthCheckResult({
    id,
    endpointId,
    timestamp,
    status: HealthStatusVo.fromString(status),
    statusCode: status === 'DOWN' ? 503 : 200,
    statusText: status === 'DOWN' ? 'Unavailable' : 'OK',
    latency: new LatencyBreakdownVo({
      dnsLookupMs: 3,
      tcpConnectMs: 5,
      tlsHandshakeMs: 8,
      ttfbMs: Math.max(0, totalMs - 16),
      contentTransferMs: 0,
      totalMs,
    }),
    failedAssertions: [],
  });
}

describe('GenerateSlaScorecardUseCase', () => {
  it('lanza SlaScorecardError tipado ante endpoint inexistente, month inválido o rango invertido', async () => {
    const endpointRepo = new InMemoryEndpointRepo();
    const incidentRepo = new InMemoryIncidentRepo();
    const maintenanceRepo = new InMemoryMaintenanceRepo();
    const healthRepo = new InMemoryHealthCheckRepo();
    const useCase = new GenerateSlaScorecardUseCase(
      endpointRepo,
      incidentRepo,
      maintenanceRepo,
      healthRepo
    );

    await expect(
      useCase.execute({ endpointId: 'ep-missing', month: '2026-11' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' satisfies SlaScorecardError['code'] });

    await endpointRepo.save(makeEndpoint('ep-api'));

    await expect(
      useCase.execute({ endpointId: 'ep-api', month: '2026-13' })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-api',
        windowStart: new Date('2026-11-20T00:00:00Z'),
        windowEnd: new Date('2026-11-10T00:00:00Z'),
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('compone repositorios excluyendo sondeos de mantenimiento en Apdex/P95 y preservando cumplimiento SLA', async () => {
    const endpointRepo = new InMemoryEndpointRepo();
    const incidentRepo = new InMemoryIncidentRepo();
    const maintenanceRepo = new InMemoryMaintenanceRepo();
    const healthRepo = new InMemoryHealthCheckRepo();

    const ep = makeEndpoint('ep-api');
    await endpointRepo.save(ep);

    // Mantenimiento pactado el 2026-11-12 de 02:00 a 04:00 UTC (120 min)
    await maintenanceRepo.save(
      new MaintenanceWindow({
        id: 'mw-nov-12',
        title: 'Migración de balanceadores L7',
        startTime: new Date('2026-11-12T02:00:00Z'),
        endTime: new Date('2026-11-12T04:00:00Z'),
        affectedEndpoints: [ep.id],
      })
    );

    // Incidente de 100 min cubierto por mantenimiento (sin exclusión violaría 99.9%)
    await incidentRepo.save(
      new Incident({
        id: 'inc-maint',
        endpointId: ep.id,
        status: 'RESOLVED',
        severity: 'CRITICAL',
        startedAt: new Date('2026-11-12T02:10:00Z'),
        resolvedAt: new Date('2026-11-12T03:50:00Z'),
        summary: 'Corte programado en balanceadores',
        consecutiveFailures: 80,
      })
    );

    // Incidente real breve de 10 min (dentro de presupuesto de ~43 min)
    await incidentRepo.save(
      new Incident({
        id: 'inc-real',
        endpointId: ep.id,
        status: 'RESOLVED',
        severity: 'WARNING',
        startedAt: new Date('2026-11-19T12:00:00Z'),
        acknowledgedAt: new Date('2026-11-19T12:02:00Z'),
        resolvedAt: new Date('2026-11-19T12:10:00Z'),
        summary: 'Spike en gateway secundario',
        consecutiveFailures: 4,
      })
    );

    // 2 sondas lentas/fallidas DENTRO del mantenimiento + 4 rápidas FUERA del mantenimiento
    await healthRepo.save(
      makeProbe('p-m1', ep.id, new Date('2026-11-12T02:30:00Z'), 'DOWN', 4500)
    );
    await healthRepo.save(
      makeProbe('p-m2', ep.id, new Date('2026-11-12T03:15:00Z'), 'DEGRADED', 3200)
    );
    for (let i = 0; i < 4; i += 1) {
      await healthRepo.save(
        makeProbe(
          `p-ok-${i}`,
          ep.id,
          new Date(`2026-11-15T10:0${i}:00Z`),
          'HEALTHY',
          90 + i * 10
        )
      );
    }

    const useCase = new GenerateSlaScorecardUseCase(
      endpointRepo,
      incidentRepo,
      maintenanceRepo,
      healthRepo
    );

    const result = await useCase.execute({
      endpointId: ep.id,
      month: '2026-11',
      targetSlaPercentage: 99.9,
      p95SloTargetMs: 500,
      generatedAt: new Date('2026-11-24T14:00:00Z'),
    });

    expect(result.probeCoverage).toEqual({
      totalProbes: 6,
      excludedMaintenanceProbes: 2,
      evaluatedProbes: 4,
    });
    expect(result.report.periodLabel).toBe('2026-11');
    expect(result.report.compliance.status).toBe('CERTIFIED_COMPLIANT');
    expect(result.report.compliance.wasSavedByMaintenanceExclusion).toBe(true);
    expect(result.report.credit.eligibleCreditPercentage).toBe(0);
    expect(result.report.performance.apdexScore).toBe(1);
    expect(result.report.performance.p95Tier).toBe('ELITE');
    expect(result.report.kpis.mttaMinutes).toBe(2);
    expect(result.report.kpis.mttrMinutes).toBe(10);
  });

  it('usa ventana móvil por defecto de 30 días y refleja crédito contractual cuando se viola SLA', async () => {
    const endpointRepo = new InMemoryEndpointRepo();
    const incidentRepo = new InMemoryIncidentRepo();
    const maintenanceRepo = new InMemoryMaintenanceRepo();
    const healthRepo = new InMemoryHealthCheckRepo();

    const ep = makeEndpoint('ep-core');
    await endpointRepo.save(ep);

    // Caída no planificada de 12 horas en los últimos 30 días => ~98.33% uptime => Tier 2 (25%)
    await incidentRepo.save(
      new Incident({
        id: 'inc-major',
        endpointId: ep.id,
        status: 'RESOLVED',
        severity: 'CRITICAL',
        startedAt: new Date('2026-11-10T00:00:00Z'),
        resolvedAt: new Date('2026-11-10T12:00:00Z'),
        summary: 'Caída regional sin mantenimiento',
        consecutiveFailures: 200,
      })
    );

    const useCase = new GenerateSlaScorecardUseCase(
      endpointRepo,
      incidentRepo,
      maintenanceRepo,
      healthRepo
    );

    const result = await useCase.execute({
      endpointId: ep.id,
      generatedAt: new Date('2026-11-24T12:00:00Z'),
    });

    expect(result.report.compliance.status).toBe('SLA_BREACHED');
    expect(result.report.credit.eligibleCreditPercentage).toBe(25);
    expect(result.report.credit.appliedTierLabel).toBe('TIER_2_SEVERE_BREACH');
    expect(result.report.markdown).toContain('TIER_2_SEVERE_BREACH');
  });
});
