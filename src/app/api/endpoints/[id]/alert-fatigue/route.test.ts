import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AnalyzeAlertFatigueUseCase } from '@/core/application/use-cases/analyze-alert-fatigue.use-case';
import { Endpoint } from '@/core/domain/entities/endpoint.entity';
import { HealthCheckResult } from '@/core/domain/entities/health-check.entity';
import { Incident } from '@/core/domain/entities/incident.entity';
import { IEndpointRepository } from '@/core/domain/ports/endpoint.repository';
import {
  EndpointAggregates,
  IHealthCheckRepository,
  TimeSeriesFilter,
} from '@/core/domain/ports/health-check.repository';
import { IIncidentRepository } from '@/core/domain/ports/incident.repository';
import { HealthStatusVo } from '@/core/domain/value-objects/health-status.vo';
import { HttpMethodVo } from '@/core/domain/value-objects/http-method.vo';
import { LatencyBreakdownVo } from '@/core/domain/value-objects/latency-breakdown.vo';
import { UrlVo } from '@/core/domain/value-objects/url.vo';

const mockState = vi.hoisted(() => ({
  useCase: null as unknown as AnalyzeAlertFatigueUseCase,
}));

vi.mock('@/infrastructure/db/migrate-local', () => ({
  initDatabase: vi.fn(async () => {}),
}));

vi.mock('@/infrastructure/container', () => ({
  get analyzeAlertFatigueUseCase() {
    return mockState.useCase;
  },
}));

import { GET } from './route';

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
      ttfbMs: 36,
      contentTransferMs: 0,
      totalMs: 50,
    }),
    failedAssertions: [],
  });
}

function makeIncident(
  id: string,
  endpointId: string,
  startedAt: Date,
  durationSeconds: number,
  severity: 'CRITICAL' | 'WARNING' | 'INFO' = 'CRITICAL'
): Incident {
  return new Incident({
    id,
    endpointId,
    status: 'RESOLVED',
    severity,
    startedAt,
    resolvedAt: new Date(startedAt.getTime() + durationSeconds * 1_000),
    summary: `Flapping outage ${id}`,
    consecutiveFailures: 2,
  });
}

describe('API GET /api/endpoints/[id]/alert-fatigue', () => {
  let endpoint: Endpoint;
  let checks: HealthCheckResult[];
  let incidents: Incident[];
  let endpointRepo: IEndpointRepository;
  let healthCheckRepo: IHealthCheckRepository;
  let incidentRepo: IIncidentRepository;

  beforeEach(() => {
    endpoint = new Endpoint({
      id: 'ep-billing',
      name: 'Billing API',
      url: new UrlVo('https://billing.pulsetrack.internal/health'),
      method: new HttpMethodVo('GET'),
      intervalSeconds: 30,
      timeoutMs: 4000,
      expectedStatusCodes: [200],
      assertions: [],
      isActive: true,
      tags: ['tier-0', 'billing'],
      consecutiveFailuresThreshold: 2,
      createdAt: new Date('2026-11-01T00:00:00Z'),
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    });

    // Anchor at the most recent 02:00 UTC that is at least 1 hour before now
    const now = new Date();
    const recentNightUtc = new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
        2,
        0,
        0
      )
    );
    if (recentNightUtc.getTime() > now.getTime() - 3_600_000) {
      recentNightUtc.setUTCDate(recentNightUtc.getUTCDate() - 1);
    }
    const baseMs = recentNightUtc.getTime();

    // 9 alternating probes -> 8 UP/DOWN transitions inside 40 minutes
    checks = Array.from({ length: 9 }, (_, i) =>
      makeCheck(
        `probe-${i}`,
        endpoint.id,
        new Date(baseMs + i * 5 * 60_000),
        i % 2 === 0 ? 'HEALTHY' : 'DOWN'
      )
    );

    // 4 short-lived CRITICAL night incidents inside 30 minutes
    incidents = [
      makeIncident('inc-1', endpoint.id, new Date(baseMs + 5 * 60_000), 40),
      makeIncident('inc-2', endpoint.id, new Date(baseMs + 15 * 60_000), 65),
      makeIncident('inc-3', endpoint.id, new Date(baseMs + 25 * 60_000), 80),
      makeIncident('inc-4', endpoint.id, new Date(baseMs + 35 * 60_000), 110),
    ];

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
        healthyChecks: 5,
        degradedChecks: 0,
        downChecks: 4,
        uptimePercentage: 55.56,
        avgLatencyMs: 50,
        p50LatencyMs: 50,
        p95LatencyMs: 50,
        p99LatencyMs: 50,
      }),
    };

    incidentRepo = {
      findById: async (id) => incidents.find((i) => i.id === id) ?? null,
      findAll: async () => [...incidents],
      findActiveByEndpointId: async () => null,
      findByEndpointId: async (id) => (id === endpoint.id ? [...incidents] : []),
      findRecent: async () => [...incidents],
      countActive: async () => 0,
      save: async () => {},
      update: async () => {},
    };

    mockState.useCase = new AnalyzeAlertFatigueUseCase(
      endpointRepo,
      healthCheckRepo,
      incidentRepo
    );
  });

  it('returns HTTP 200 with composite alert fatigue report, recommendations, and no-store cache header', async () => {
    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-billing/alert-fatigue?windowHours=168&transientThresholdSeconds=120&flapWindowMinutes=60'
      ),
      { params: Promise.resolve({ id: 'ep-billing' }) }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.endpoint.id).toBe('ep-billing');
    expect(body.data.queryWindow.windowHours).toBe(168);
    expect(body.data.report.flapping.isFlapping).toBe(true);
    expect(body.data.report.flapping.maxTransitionsInWindow).toBe(8);
    expect(body.data.report.transientNoise.transientCount).toBe(4);
    expect(body.data.report.transientNoise.transientRatio).toBe(1);
    expect(body.data.report.alertStorms.stormClusterCount).toBe(1);
    expect(body.data.report.alertStorms.maxBurstSize).toBe(4);
    expect(body.data.report.offHours.offHoursIncidentCount).toBe(4);
    expect(body.data.report.status).toBe('burnout_risk');
    expect(body.data.report.fatigueScore).toBeGreaterThanOrEqual(70);
    expect(body.data.report.recommendations.length).toBeGreaterThanOrEqual(4);
  });

  it('applies custom transientThresholdSeconds, burstWindowMinutes, flapWindowMinutes, and timezoneOffsetMinutes overrides', async () => {
    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-billing/alert-fatigue?windowHours=72&transientThresholdSeconds=50&flapWindowMinutes=15&burstWindowMinutes=5&timezoneOffsetMinutes=-420'
      ),
      { params: Promise.resolve({ id: 'ep-billing' }) }
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.queryWindow.windowHours).toBe(72);
    expect(body.data.report.transientNoise.transientThresholdSeconds).toBe(50);
    expect(body.data.report.transientNoise.transientCount).toBe(1);
    expect(body.data.report.alertStorms.stormClusterCount).toBe(0);
    expect(body.data.report.offHours.offHoursIncidentCount).toBe(0);
    expect(body.data.report.flapping.flapWindowMinutes).toBe(15);
  });

  it('returns HTTP 404 for unknown endpoints and HTTP 400 for invalid Zod query parameters', async () => {
    const nfRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-unknown/alert-fatigue'
      ),
      { params: Promise.resolve({ id: 'ep-unknown' }) }
    );
    expect(nfRes.status).toBe(404);
    const nfBody = await nfRes.json();
    expect(nfBody.success).toBe(false);
    expect(nfBody.code).toBe('NOT_FOUND');

    const badQueries = [
      'windowHours=0',
      'windowHours=5000',
      'transientThresholdSeconds=-10',
      'flapWindowMinutes=0',
      'flapTransitionThreshold=1',
      'burstWindowMinutes=abc',
      'minBurstSize=1',
      'quietHoursStartHour=24',
      'quietHoursEndHour=-1',
      'timezoneOffsetMinutes=900',
      'maxProbes=5',
      'maxIncidents=5',
    ];

    for (const q of badQueries) {
      const badRes = await GET(
        new NextRequest(
          `http://localhost:3000/api/endpoints/ep-billing/alert-fatigue?${q}`
        ),
        { params: Promise.resolve({ id: 'ep-billing' }) }
      );
      expect(badRes.status, `Expected 400 for ?${q}`).toBe(400);
      const badBody = await badRes.json();
      expect(badBody.success).toBe(false);
      expect(badBody.code).toBe('VALIDATION_ERROR');
    }
  });

  it('returns HTTP 500 on unexpected repository failure', async () => {
    mockState.useCase = new AnalyzeAlertFatigueUseCase(
      endpointRepo,
      healthCheckRepo,
      {
        ...incidentRepo,
        findByEndpointId: async () => {
          throw new Error('SQLite lock timeout');
        },
      }
    );

    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-billing/alert-fatigue'
      ),
      { params: Promise.resolve({ id: 'ep-billing' }) }
    );

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toContain('SQLite lock timeout');
  });
});
