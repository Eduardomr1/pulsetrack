import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Endpoint } from '@/core/domain/entities/endpoint.entity';
import { Incident } from '@/core/domain/entities/incident.entity';
import { ServiceDependency } from '@/core/domain/entities/service-dependency.entity';
import { IEndpointRepository } from '@/core/domain/ports/endpoint.repository';
import { IIncidentRepository } from '@/core/domain/ports/incident.repository';
import { IServiceDependencyRepository } from '@/core/domain/ports/service-dependency.repository';
import { HttpMethodVo } from '@/core/domain/value-objects/http-method.vo';
import { UrlVo } from '@/core/domain/value-objects/url.vo';
import { CorrelateActiveIncidentsUseCase } from '@/core/application/use-cases/correlate-active-incidents.use-case';

const mockState = vi.hoisted(() => ({
  useCase: null as unknown as CorrelateActiveIncidentsUseCase,
}));

vi.mock('@/infrastructure/db/migrate-local', () => ({
  initDatabase: vi.fn(async () => {}),
}));

vi.mock('@/infrastructure/container', () => ({
  get correlateActiveIncidentsUseCase() {
    return mockState.useCase;
  },
}));

import { GET } from './route';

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

describe('API /api/incidents/correlate', () => {
  beforeEach(() => {
    const endpoints = [
      makeEndpoint('ep-gw', 'API Gateway', ['tier-0']),
      makeEndpoint('ep-auth', 'Auth Core', ['auth', 'tier-0']),
      makeEndpoint('ep-db', 'Primary DB', ['database']),
    ];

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
        startedAt: new Date('2026-11-22T14:00:00Z'),
        summary: 'ECONNREFUSED database',
        consecutiveFailures: 3,
      }),
      new Incident({
        id: 'inc-auth',
        endpointId: 'ep-auth',
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: new Date('2026-11-22T14:00:25Z'),
        summary: 'HTTP 503 upstream timeout',
        consecutiveFailures: 3,
      }),
      new Incident({
        id: 'inc-gw-resolved',
        endpointId: 'ep-gw',
        status: 'RESOLVED',
        severity: 'CRITICAL',
        startedAt: new Date('2026-11-22T14:00:40Z'),
        resolvedAt: new Date('2026-11-22T14:05:00Z'),
        summary: 'HTTP 502 Bad Gateway',
        consecutiveFailures: 3,
      }),
    ];

    const endpointRepo: IEndpointRepository = {
      findById: async (id) => endpoints.find((e) => e.id === id) ?? null,
      findAll: async () => [...endpoints],
      findAllActive: async () => [...endpoints],
      save: async () => {},
      update: async () => {},
      delete: async () => {},
    };

    const incidentRepo: IIncidentRepository = {
      findById: async (id) => incidents.find((i) => i.id === id) ?? null,
      findAll: async () => [...incidents],
      findActiveByEndpointId: async () => null,
      findByEndpointId: async () => [],
      findRecent: async () => [...incidents],
      countActive: async () => 2,
      save: async () => {},
      update: async () => {},
    };

    const depRepo: IServiceDependencyRepository = {
      findById: async () => null,
      findAll: async () => [...deps],
      findBySourceServiceId: async () => [],
      findByTargetServiceId: async () => [],
      findEdge: async () => null,
      save: async () => {},
      delete: async () => {},
    };

    mockState.useCase = new CorrelateActiveIncidentsUseCase(
      endpointRepo,
      incidentRepo,
      depRepo
    );
  });

  it('retorna diagnóstico correlacionado de incidentes activos y respeta includeResolved', async () => {
    const activeRes = await GET(
      new NextRequest('http://localhost:3000/api/incidents/correlate')
    );
    expect(activeRes.status).toBe(200);
    const activeBody = await activeRes.json();
    expect(activeBody.success).toBe(true);
    expect(activeBody.data.report.totalAnalyzedIncidents).toBe(2);
    expect(activeBody.data.report.clusters[0].rootCauseIncident.serviceId).toBe('ep-db');
    expect(activeBody.data.report.alertNoiseReductionPercentage).toBe(50);

    const allRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/incidents/correlate?includeResolved=true&temporalWindowMinutes=30'
      )
    );
    expect(allRes.status).toBe(200);
    const allBody = await allRes.json();
    expect(allBody.data.report.totalAnalyzedIncidents).toBe(3);
    expect(allBody.data.report.correlatedSymptomCount).toBe(2);
  });

  it('rechaza parámetros de consulta fuera de rango con HTTP 400', async () => {
    const badRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/incidents/correlate?temporalWindowMinutes=99999'
      )
    );
    expect(badRes.status).toBe(400);
    const body = await badRes.json();
    expect(body.success).toBe(false);
  });
});
