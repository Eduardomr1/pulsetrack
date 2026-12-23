import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputeProbeScheduleUseCase } from '@/core/application/use-cases/compute-probe-schedule.use-case';
import { Endpoint } from '@/core/domain/entities/endpoint.entity';
import { Incident } from '@/core/domain/entities/incident.entity';
import { MaintenanceWindow } from '@/core/domain/entities/maintenance-window.entity';
import { IEndpointRepository } from '@/core/domain/ports/endpoint.repository';
import {
  EndpointAggregates,
  IHealthCheckRepository,
} from '@/core/domain/ports/health-check.repository';
import { IIncidentRepository } from '@/core/domain/ports/incident.repository';
import { IMaintenanceWindowRepository } from '@/core/domain/ports/maintenance-window.repository';
import { HttpMethodVo } from '@/core/domain/value-objects/http-method.vo';
import { UrlVo } from '@/core/domain/value-objects/url.vo';

const mockState = vi.hoisted(() => ({
  useCase: null as unknown as ComputeProbeScheduleUseCase,
}));

vi.mock('@/infrastructure/db/migrate-local', () => ({
  initDatabase: vi.fn(async () => {}),
}));

vi.mock('@/infrastructure/container', () => ({
  get computeProbeScheduleUseCase() {
    return mockState.useCase;
  },
}));

import { GET } from './route';

describe('API GET /api/endpoints/[id]/probe-schedule', () => {
  let endpoint: Endpoint;
  let peerEndpoint: Endpoint;
  let incidents: Incident[];
  let maintenanceWindows: MaintenanceWindow[];
  let endpointRepo: IEndpointRepository;
  let incidentRepo: IIncidentRepository;
  let maintenanceWindowRepo: IMaintenanceWindowRepository;
  let healthCheckRepo: IHealthCheckRepository;

  beforeEach(() => {
    endpoint = new Endpoint({
      id: 'ep-edge',
      name: 'Edge Gateway',
      url: new UrlVo('https://edge.pulsetrack.internal/health'),
      method: new HttpMethodVo('GET'),
      intervalSeconds: 30,
      timeoutMs: 4000,
      expectedStatusCodes: [200],
      assertions: [],
      isActive: true,
      tags: ['tier-0', 'edge'],
      createdAt: new Date('2026-11-01T00:00:00Z'),
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    });

    peerEndpoint = new Endpoint({
      id: 'ep-edge-admin',
      name: 'Edge Admin',
      url: new UrlVo('https://edge.pulsetrack.internal/admin/health'),
      method: new HttpMethodVo('GET'),
      intervalSeconds: 30,
      timeoutMs: 4000,
      expectedStatusCodes: [200],
      assertions: [],
      isActive: true,
      tags: ['tier-1'],
      createdAt: new Date('2026-11-01T00:00:00Z'),
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    });

    incidents = [];
    maintenanceWindows = [];

    endpointRepo = {
      findById: async (id) =>
        id === endpoint.id
          ? endpoint
          : id === peerEndpoint.id
            ? peerEndpoint
            : null,
      findAll: async () => [endpoint, peerEndpoint],
      findAllActive: async () => [endpoint, peerEndpoint],
      save: async () => {},
      update: async () => {},
      delete: async () => {},
    };

    incidentRepo = {
      findById: async () => null,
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
      findById: async () => null,
      findAll: async () => [...maintenanceWindows],
      findOverlappingRange: async () => [...maintenanceWindows],
      findActiveAt: async (ts, epId) =>
        maintenanceWindows.filter((mw) => mw.containsTimestamp(ts, epId)),
      save: async () => {},
      update: async () => {},
    };

    healthCheckRepo = {
      save: async () => {},
      findLatestByEndpointId: async () => null,
      findRecentByEndpointId: async () => [],
      findHistory: async () => [],
      getAggregates: async (): Promise<EndpointAggregates> => ({
        totalChecks: 0,
        healthyChecks: 0,
        degradedChecks: 0,
        downChecks: 0,
        uptimePercentage: 100,
        avgLatencyMs: 0,
        p50LatencyMs: 0,
        p95LatencyMs: 0,
        p99LatencyMs: 0,
      }),
    };

    mockState.useCase = new ComputeProbeScheduleUseCase(
      endpointRepo,
      incidentRepo,
      maintenanceWindowRepo,
      healthCheckRepo
    );
  });

  it('returns HTTP 200 with dispersed probe slots, rate-budget allocation, and no-store cache header', async () => {
    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-edge/probe-schedule?regions=us-east-1,eu-central-1,ap-southeast-1&shardCount=2&jitterRatio=0.5'
      ),
      { params: Promise.resolve({ id: 'ep-edge' }) }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.endpoint.id).toBe('ep-edge');
    expect(body.data.context.sameHostPeersCount).toBe(1);
    expect(body.data.schedule.totalSlots).toBe(6);
    expect(body.data.schedule.slots).toHaveLength(6);
    expect(body.data.schedule.burstMetrics.burstReductionPercent).toBeGreaterThan(
      50
    );
    expect(body.data.hostBudget.host).toBe('edge.pulsetrack.internal');
  });

  it('supports burn-rate, circuitState, includePeers, and rate-budget query overrides', async () => {
    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-edge/probe-schedule?includePeers=false&burnRate=16&isBurnFiring=true&maxHostProbesPerHour=720'
      ),
      { params: Promise.resolve({ id: 'ep-edge' }) }
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.context.sameHostPeersCount).toBe(0);
    expect(body.data.context.derivedBurnRate).toBe(16);
    expect(body.data.schedule.cadence.mode).toBe('BURN_RATE_TIGHTENED');
    expect(body.data.schedule.rateBudget.wasBudgetClamped).toBe(true);
    expect(body.data.schedule.rateBudget.allocatedProbesPerHour).toBeLessThanOrEqual(
      720
    );

    const openRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-edge/probe-schedule?circuitState=OPEN'
      ),
      { params: Promise.resolve({ id: 'ep-edge' }) }
    );
    expect(openRes.status).toBe(200);
    const openBody = await openRes.json();
    expect(openBody.data.schedule.cadence.mode).toBe('CIRCUIT_OPEN_BACKOFF');
    expect(openBody.data.schedule.cadence.effectiveIntervalSeconds).toBe(90);
  });

  it('returns HTTP 404 for unknown endpoints and HTTP 400 for invalid Zod query parameters', async () => {
    const nfRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-missing/probe-schedule'
      ),
      { params: Promise.resolve({ id: 'ep-missing' }) }
    );
    expect(nfRes.status).toBe(404);
    const nfBody = await nfRes.json();
    expect(nfBody.success).toBe(false);
    expect(nfBody.code).toBe('NOT_FOUND');

    const badQueries = [
      'regions=us-east-1,,eu-central-1',
      'shardCount=0',
      'shardCount=99',
      'maxHostRps=-1',
      'maxHostProbesPerHour=0',
      'jitterRatio=1.5',
      'circuitState=BROKEN',
      'isBurnFiring=maybe',
      'includePeers=nope',
      'minIntervalSeconds=60&maxIntervalSeconds=30',
      'burstWindowSeconds=0',
    ];

    for (const q of badQueries) {
      const badRes = await GET(
        new NextRequest(
          `http://localhost:3000/api/endpoints/ep-edge/probe-schedule?${q}`
        ),
        { params: Promise.resolve({ id: 'ep-edge' }) }
      );
      expect(badRes.status, `Expected 400 for ?${q}`).toBe(400);
      const badBody = await badRes.json();
      expect(badBody.success).toBe(false);
      expect(badBody.code).toBe('VALIDATION_ERROR');
    }
  });

  it('returns HTTP 500 on unexpected repository failure', async () => {
    mockState.useCase = new ComputeProbeScheduleUseCase(
      {
        ...endpointRepo,
        findById: async () => {
          throw new Error('SQLite connection dropped');
        },
      },
      incidentRepo,
      maintenanceWindowRepo,
      healthCheckRepo
    );

    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-edge/probe-schedule'
      ),
      { params: Promise.resolve({ id: 'ep-edge' }) }
    );

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toContain('SQLite connection dropped');
  });
});
