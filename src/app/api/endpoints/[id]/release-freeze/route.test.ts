import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EvaluateReleaseFreezeUseCase } from '@/core/application/use-cases/evaluate-release-freeze.use-case';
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
import { IMaintenanceWindowRepository } from '@/core/domain/ports/maintenance-window.repository';
import { HealthStatusVo } from '@/core/domain/value-objects/health-status.vo';
import { HttpMethodVo } from '@/core/domain/value-objects/http-method.vo';
import { LatencyBreakdownVo } from '@/core/domain/value-objects/latency-breakdown.vo';
import { UrlVo } from '@/core/domain/value-objects/url.vo';

const mockState = vi.hoisted(() => ({
  useCase: null as unknown as EvaluateReleaseFreezeUseCase,
}));

vi.mock('@/infrastructure/db/migrate-local', () => ({
  initDatabase: vi.fn(async () => {}),
}));

vi.mock('@/infrastructure/container', () => ({
  get evaluateReleaseFreezeUseCase() {
    return mockState.useCase;
  },
}));

import { GET } from './route';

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
      tcpConnectMs: 3,
      tlsHandshakeMs: 6,
      ttfbMs: 35,
      contentTransferMs: 2,
      totalMs: 48,
    }),
    failedAssertions: [],
  });
}

describe('API GET /api/endpoints/[id]/release-freeze', () => {
  const fixedNowIso = '2026-12-24T12:00:00.000Z';
  const fixedNow = new Date(fixedNowIso);
  let endpoint: Endpoint;
  let checks: HealthCheckResult[];
  let incidents: Incident[];
  let maintenanceWindows: MaintenanceWindow[];
  let endpointRepo: IEndpointRepository;
  let healthCheckRepo: IHealthCheckRepository;
  let incidentRepo: IIncidentRepository;
  let maintenanceWindowRepo: IMaintenanceWindowRepository;

  beforeEach(() => {
    endpoint = new Endpoint({
      id: 'ep-edge',
      name: 'Edge API',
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
        avgLatencyMs: 48,
        p50LatencyMs: 48,
        p95LatencyMs: 48,
        p99LatencyMs: 48,
      }),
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

    mockState.useCase = new EvaluateReleaseFreezeUseCase(
      endpointRepo,
      healthCheckRepo,
      incidentRepo,
      maintenanceWindowRepo
    );
  });

  it('returns HTTP 200 with ALLOW posture, telemetry context, and no-store cache header', async () => {
    for (let i = 0; i < 20; i += 1) {
      checks.push(
        makeCheck(
          `chk-${i}`,
          endpoint.id,
          new Date(fixedNow.getTime() - (20 - i) * 60_000),
          'HEALTHY'
        )
      );
    }

    const res = await GET(
      new NextRequest(
        `http://localhost:3000/api/endpoints/ep-edge/release-freeze?windowHours=24&nowIso=${encodeURIComponent(fixedNowIso)}`
      ),
      { params: Promise.resolve({ id: 'ep-edge' }) }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.endpoint.id).toBe('ep-edge');
    expect(body.data.evaluatedAt).toBe(fixedNowIso);
    expect(body.data.queryWindow.windowHours).toBe(24);
    expect(body.data.report.posture).toBe('ALLOW');
    expect(body.data.report.rationaleCodes).toEqual(['ALL_GATES_HEALTHY']);
  });

  it('applies tier, minRemainingBudgetPct, and emergencyHotfixOverride query params accurately', async () => {
    // 1 DOWN + 19 HEALTHY in 24h (1.44m allowed): 0.5m consumed -> ~65.3% budget left
    for (let i = 0; i < 19; i += 1) {
      checks.push(
        makeCheck(
          `chk-ok-${i}`,
          endpoint.id,
          new Date(fixedNow.getTime() - (30 - i) * 60_000),
          'HEALTHY'
        )
      );
    }
    checks.push(
      makeCheck(
        'chk-down-1',
        endpoint.id,
        new Date(fixedNow.getTime() - 2 * 60_000),
        'DOWN'
      )
    );

    // minRemainingBudgetPct=70 triggers FREEZE since ~65.3% < 70%
    const freezeRes = await GET(
      new NextRequest(
        `http://localhost:3000/api/endpoints/ep-edge/release-freeze?windowHours=24&tier=HIGH_RISK&minRemainingBudgetPct=50&nowIso=${encodeURIComponent(fixedNowIso)}`
      ),
      { params: Promise.resolve({ id: 'ep-edge' }) }
    );
    expect(freezeRes.status).toBe(200);
    const freezeBody = await freezeRes.json();
    // HIGH_RISK multiplies minRemainingBudgetPct=50 * 1.5 = 75% > 65.3% -> FREEZE
    expect(freezeBody.data.report.posture).toBe('FREEZE');
    expect(freezeBody.data.report.rationaleCodes).toContain(
      'ERROR_BUDGET_BELOW_THRESHOLD'
    );
    expect(freezeBody.data.report.rationaleCodes).toContain(
      'HIGH_RISK_TIER_TIGHTENING'
    );

    // EMERGENCY_HOTFIX override downgrades FREEZE -> CANARY_ONLY
    const hotfixRes = await GET(
      new NextRequest(
        `http://localhost:3000/api/endpoints/ep-edge/release-freeze?windowHours=24&tier=EMERGENCY_HOTFIX&minRemainingBudgetPct=80&emergencyHotfixOverride=true&nowIso=${encodeURIComponent(fixedNowIso)}`
      ),
      { params: Promise.resolve({ id: 'ep-edge' }) }
    );
    expect(hotfixRes.status).toBe(200);
    const hotfixBody = await hotfixRes.json();
    expect(hotfixBody.data.report.posture).toBe('CANARY_ONLY');
    expect(hotfixBody.data.report.overridePolicy.overrideApplied).toBe(true);
    expect(hotfixBody.data.report.rationaleCodes).toContain(
      'EMERGENCY_HOTFIX_OVERRIDE_APPLIED'
    );
  });

  it('returns HTTP 404 for unknown endpoints and HTTP 400 for invalid Zod query parameters', async () => {
    const nfRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-missing/release-freeze'
      ),
      { params: Promise.resolve({ id: 'ep-missing' }) }
    );
    expect(nfRes.status).toBe(404);
    const nfBody = await nfRes.json();
    expect(nfBody.success).toBe(false);
    expect(nfBody.code).toBe('NOT_FOUND');

    const badQueries = [
      'windowHours=0',
      'windowHours=5000',
      'windowHours=abc',
      'tier=INVALID_TIER',
      'minRemainingBudgetPct=-5',
      'minRemainingBudgetPct=101',
      'minRemainingBudgetPct=nope',
      'emergencyHotfixOverride=maybe',
      'emergencyHotfixOverride=true',
      'tier=STANDARD&emergencyHotfixOverride=true',
      'tier=HIGH_RISK&emergencyHotfixOverride=true',
      'nowIso=not-an-iso-date',
      'nowIso=12345',
    ];

    for (const q of badQueries) {
      const badRes = await GET(
        new NextRequest(
          `http://localhost:3000/api/endpoints/ep-edge/release-freeze?${q}`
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
    mockState.useCase = new EvaluateReleaseFreezeUseCase(
      {
        ...endpointRepo,
        findById: async () => {
          throw new Error('SQLite read timeout');
        },
      },
      healthCheckRepo,
      incidentRepo,
      maintenanceWindowRepo
    );

    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-edge/release-freeze'
      ),
      { params: Promise.resolve({ id: 'ep-edge' }) }
    );

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toContain('SQLite read timeout');
  });
});
