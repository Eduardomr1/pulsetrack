import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GenerateSlaScorecardUseCase } from '@/core/application/use-cases/generate-sla-scorecard.use-case';
import { Endpoint } from '@/core/domain/entities/endpoint.entity';
import { HealthCheckResult } from '@/core/domain/entities/health-check.entity';
import { Incident } from '@/core/domain/entities/incident.entity';
import { MaintenanceWindow } from '@/core/domain/entities/maintenance-window.entity';
import { IEndpointRepository } from '@/core/domain/ports/endpoint.repository';
import {
  EndpointAggregates,
  IHealthCheckRepository,
  TimeSeriesFilter,
} from '@/core/domain/ports/health-check.repository';
import { IIncidentRepository } from '@/core/domain/ports/incident.repository';
import {
  IMaintenanceWindowRepository,
  MaintenanceWindowRangeQuery,
} from '@/core/domain/ports/maintenance-window.repository';
import { HealthStatusVo } from '@/core/domain/value-objects/health-status.vo';
import { HttpMethodVo } from '@/core/domain/value-objects/http-method.vo';
import { LatencyBreakdownVo } from '@/core/domain/value-objects/latency-breakdown.vo';
import { UrlVo } from '@/core/domain/value-objects/url.vo';

const mockState = vi.hoisted(() => ({
  useCase: null as unknown as GenerateSlaScorecardUseCase,
}));

vi.mock('@/infrastructure/db/migrate-local', () => ({
  initDatabase: vi.fn(async () => {}),
}));

vi.mock('@/infrastructure/container', () => ({
  get generateSlaScorecardUseCase() {
    return mockState.useCase;
  },
}));

import { GET } from './route';

describe('API GET /api/endpoints/[id]/sla-report', () => {
  beforeEach(() => {
    const endpoint = new Endpoint({
      id: 'ep-ledger',
      name: 'Ledger Core API',
      url: new UrlVo('https://ledger.pulsetrack.internal/health'),
      method: new HttpMethodVo('GET'),
      intervalSeconds: 30,
      timeoutMs: 5000,
      expectedStatusCodes: [200],
      assertions: [],
      isActive: true,
      tags: ['tier-0', 'finance'],
      createdAt: new Date('2026-10-01T00:00:00Z'),
      updatedAt: new Date('2026-10-01T00:00:00Z'),
    });

    const maintenance = [
      new MaintenanceWindow({
        id: 'mw-1',
        title: 'Indexación de ledger',
        startTime: new Date('2026-11-08T01:00:00Z'),
        endTime: new Date('2026-11-08T03:00:00Z'),
        affectedEndpoints: [endpoint.id],
      }),
    ];

    const incidents = [
      new Incident({
        id: 'inc-maint',
        endpointId: endpoint.id,
        status: 'RESOLVED',
        severity: 'CRITICAL',
        startedAt: new Date('2026-11-08T01:15:00Z'),
        resolvedAt: new Date('2026-11-08T02:45:00Z'),
        summary: 'Caída controlada en ventana de mantenimiento',
        consecutiveFailures: 90,
      }),
      new Incident({
        id: 'inc-minor',
        endpointId: endpoint.id,
        status: 'RESOLVED',
        severity: 'WARNING',
        startedAt: new Date('2026-11-16T09:00:00Z'),
        acknowledgedAt: new Date('2026-11-16T09:02:00Z'),
        resolvedAt: new Date('2026-11-16T09:08:00Z'),
        summary: 'Latencia elevada en réplica',
        consecutiveFailures: 3,
      }),
    ];

    const checks = [
      new HealthCheckResult({
        id: 'chk-1',
        endpointId: endpoint.id,
        timestamp: new Date('2026-11-15T12:00:00Z'),
        status: HealthStatusVo.HEALTHY,
        statusCode: 200,
        statusText: 'OK',
        latency: new LatencyBreakdownVo({
          dnsLookupMs: 3,
          tcpConnectMs: 6,
          tlsHandshakeMs: 9,
          ttfbMs: 82,
          contentTransferMs: 5,
          totalMs: 105,
        }),
        failedAssertions: [],
      }),
    ];

    const endpointRepo: IEndpointRepository = {
      findById: async (id) => (id === endpoint.id ? endpoint : null),
      findAll: async () => [endpoint],
      findAllActive: async () => [endpoint],
      save: async () => {},
      update: async () => {},
      delete: async () => {},
    };

    const incidentRepo: IIncidentRepository = {
      findById: async () => null,
      findAll: async () => [...incidents],
      findActiveByEndpointId: async () => null,
      findByEndpointId: async (epId) => incidents.filter((i) => i.endpointId === epId),
      findRecent: async () => [...incidents],
      countActive: async () => 0,
      save: async () => {},
      update: async () => {},
    };

    const maintenanceRepo: IMaintenanceWindowRepository = {
      findById: async () => null,
      findAll: async () => [...maintenance],
      findOverlappingRange: async (q: MaintenanceWindowRangeQuery) =>
        maintenance.filter((w) => w.computeOverlapMs(q.from, q.to, q.endpointId) > 0),
      findActiveAt: async () => [],
      save: async () => {},
      update: async () => {},
    };

    const healthCheckRepo: IHealthCheckRepository = {
      save: async () => {},
      findLatestByEndpointId: async () => checks[0] ?? null,
      findRecentByEndpointId: async () => [...checks],
      findHistory: async (filter: TimeSeriesFilter) =>
        checks.filter(
          (c) =>
            c.endpointId === filter.endpointId &&
            c.timestamp.getTime() >= filter.from.getTime() &&
            c.timestamp.getTime() <= filter.to.getTime()
        ),
      getAggregates: async (): Promise<EndpointAggregates> => ({
        totalChecks: 1,
        healthyChecks: 1,
        degradedChecks: 0,
        downChecks: 0,
        uptimePercentage: 100,
        avgLatencyMs: 105,
        p50LatencyMs: 105,
        p95LatencyMs: 105,
        p99LatencyMs: 105,
      }),
    };

    mockState.useCase = new GenerateSlaScorecardUseCase(
      endpointRepo,
      incidentRepo,
      maintenanceRepo,
      healthCheckRepo
    );
  });

  it('retorna scorecard SLA completo en formato JSON con parámetros de mes y SLO', async () => {
    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-ledger/sla-report?month=2026-11&targetSlo=99.9&p95TargetMs=500'
      ),
      { params: Promise.resolve({ id: 'ep-ledger' }) }
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.report.periodLabel).toBe('2026-11');
    expect(body.data.report.compliance.status).toBe('CERTIFIED_COMPLIANT');
    expect(body.data.report.compliance.wasSavedByMaintenanceExclusion).toBe(true);
    expect(body.data.report.credit.eligibleCreditPercentage).toBe(0);
    expect(body.data.report.performance.p95Tier).toBe('ELITE');
    expect(body.data.probeCoverage.evaluatedProbes).toBe(1);
  });

  it('exporta certificado SLA en formato Markdown cuando format=markdown', async () => {
    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-ledger/sla-report?month=2026-11&format=markdown'
      ),
      { params: Promise.resolve({ id: 'ep-ledger' }) }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/markdown');
    expect(res.headers.get('Content-Disposition')).toContain(
      'sla-report-ep-ledger-2026-11.md'
    );
    const md = await res.text();
    expect(md).toContain('# Certificado Ejecutivo SLA — Ledger Core API');
    expect(md).toContain('CERTIFIED_COMPLIANT');
  });

  it('retorna HTTP 404 cuando el endpoint no existe y HTTP 400 ante parámetros inválidos', async () => {
    const notFoundRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-unknown/sla-report?month=2026-11'
      ),
      { params: Promise.resolve({ id: 'ep-unknown' }) }
    );
    expect(notFoundRes.status).toBe(404);
    const nfBody = await notFoundRes.json();
    expect(nfBody.success).toBe(false);
    expect(nfBody.code).toBe('NOT_FOUND');

    const badFormatRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-ledger/sla-report?format=xml'
      ),
      { params: Promise.resolve({ id: 'ep-ledger' }) }
    );
    expect(badFormatRes.status).toBe(400);

    const badRangeRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-ledger/sla-report?month=2026-11&from=2026-11-01T00:00:00Z'
      ),
      { params: Promise.resolve({ id: 'ep-ledger' }) }
    );
    expect(badRangeRes.status).toBe(400);

    const badSloRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-ledger/sla-report?targetSlo=100'
      ),
      { params: Promise.resolve({ id: 'ep-ledger' }) }
    );
    expect(badSloRes.status).toBe(400);
  });
});
