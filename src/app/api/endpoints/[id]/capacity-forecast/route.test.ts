import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ForecastEndpointCapacityUseCase } from '@/core/application/use-cases/forecast-endpoint-capacity.use-case';
import { Endpoint } from '@/core/domain/entities/endpoint.entity';
import { HealthCheckResult } from '@/core/domain/entities/health-check.entity';
import { IEndpointRepository } from '@/core/domain/ports/endpoint.repository';
import {
  EndpointAggregates,
  IHealthCheckRepository,
  TimeSeriesFilter,
} from '@/core/domain/ports/health-check.repository';
import { HealthStatusVo } from '@/core/domain/value-objects/health-status.vo';
import { HttpMethodVo } from '@/core/domain/value-objects/http-method.vo';
import { LatencyBreakdownVo } from '@/core/domain/value-objects/latency-breakdown.vo';
import { UrlVo } from '@/core/domain/value-objects/url.vo';

const mockState = vi.hoisted(() => ({
  useCase: null as unknown as ForecastEndpointCapacityUseCase,
}));

vi.mock('@/infrastructure/db/migrate-local', () => ({
  initDatabase: vi.fn(async () => {}),
}));

vi.mock('@/infrastructure/container', () => ({
  get forecastEndpointCapacityUseCase() {
    return mockState.useCase;
  },
}));

import { GET } from './route';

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
    statusText: status === 'DOWN' ? 'Service Unavailable' : 'OK',
    latency: new LatencyBreakdownVo({
      dnsLookupMs: 2,
      tcpConnectMs: 4,
      tlsHandshakeMs: 8,
      ttfbMs: Math.max(0, totalMs - 14),
      contentTransferMs: 0,
      totalMs,
    }),
    failedAssertions: [],
  });
}

describe('API GET /api/endpoints/[id]/capacity-forecast', () => {
  let endpoint: Endpoint;
  let checks: HealthCheckResult[];
  let endpointRepo: IEndpointRepository;
  let healthCheckRepo: IHealthCheckRepository;

  beforeEach(() => {
    endpoint = new Endpoint({
      id: 'ep-search',
      name: 'Search Cluster',
      url: new UrlVo('https://search.pulsetrack.internal/health'),
      method: new HttpMethodVo('GET'),
      intervalSeconds: 30,
      timeoutMs: 4000,
      expectedStatusCodes: [200],
      assertions: [],
      isActive: true,
      tags: ['tier-1', 'search'],
      createdAt: new Date('2026-11-01T00:00:00Z'),
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    });

    const nowMs = Date.now();
    checks = [];
    // 5 hourly buckets trending upward from 100ms to 340ms (+60ms/h)
    for (let h = 4; h >= 0; h -= 1) {
      const idx = 4 - h;
      const lat = 100 + idx * 60;
      for (let s = 0; s < 3; s += 1) {
        checks.push(
          makeCheck(
            `probe-${idx}-${s}`,
            endpoint.id,
            new Date(nowMs - h * 3_600_000 - (2 - s) * 120_000),
            lat + s * 3,
            'HEALTHY'
          )
        );
      }
    }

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
        healthyChecks: checks.length,
        degradedChecks: 0,
        downChecks: 0,
        uptimePercentage: 100,
        avgLatencyMs: 220,
        p50LatencyMs: 220,
        p95LatencyMs: 346,
        p99LatencyMs: 346,
      }),
    };

    mockState.useCase = new ForecastEndpointCapacityUseCase(
      endpointRepo,
      healthCheckRepo
    );
  });

  it('returns HTTP 200 with OLS capacity forecast, headroom ratio, and no-store cache header', async () => {
    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-search/capacity-forecast?windowHours=12&latencyBudgetMs=500&horizonHours=24&bucketMinutes=60'
      ),
      { params: Promise.resolve({ id: 'ep-search' }) }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.endpoint.id).toBe('ep-search');
    expect(body.data.queryWindow.windowHours).toBe(12);
    expect(body.data.report.bucketCount).toBeGreaterThanOrEqual(4);
    expect(body.data.report.latency.regression.trend).toBe('degrading');
    expect(body.data.report.latency.hoursToLatencySaturation).not.toBeNull();
    expect(body.data.report.latency.latencyHeadroomRatio).toBeGreaterThan(0);
    expect(body.data.report.latency.latencyHeadroomRatio).toBeLessThan(1);
  });

  it('supports sloTarget and custom bucketMinutes query overrides', async () => {
    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-search/capacity-forecast?sloTarget=0.995&horizonHours=48&bucketMinutes=30'
      ),
      { params: Promise.resolve({ id: 'ep-search' }) }
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.report.errorBudget.availabilityTarget).toBe(0.995);
    expect(body.data.report.horizonHours).toBe(48);
    expect(body.data.report.bucketMinutes).toBe(30);
  });

  it('returns HTTP 404 for unknown endpoints and HTTP 400 for invalid Zod query parameters', async () => {
    const nfRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-missing/capacity-forecast'
      ),
      { params: Promise.resolve({ id: 'ep-missing' }) }
    );
    expect(nfRes.status).toBe(404);
    const nfBody = await nfRes.json();
    expect(nfBody.success).toBe(false);
    expect(nfBody.code).toBe('NOT_FOUND');

    const badQueries = [
      'windowHours=0',
      'windowHours=900',
      'latencyBudgetMs=-10',
      'sloTarget=1',
      'sloTarget=0',
      'horizonHours=abc',
      'bucketMinutes=0',
      'maxSamples=5',
    ];

    for (const q of badQueries) {
      const badRes = await GET(
        new NextRequest(
          `http://localhost:3000/api/endpoints/ep-search/capacity-forecast?${q}`
        ),
        { params: Promise.resolve({ id: 'ep-search' }) }
      );
      expect(badRes.status, `Expected 400 for ?${q}`).toBe(400);
      const badBody = await badRes.json();
      expect(badBody.success).toBe(false);
      expect(badBody.code).toBe('VALIDATION_ERROR');
    }
  });

  it('returns HTTP 500 on unexpected repository failure', async () => {
    mockState.useCase = new ForecastEndpointCapacityUseCase(endpointRepo, {
      ...healthCheckRepo,
      findHistory: async () => {
        throw new Error('Disk I/O timeout');
      },
    });

    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-search/capacity-forecast'
      ),
      { params: Promise.resolve({ id: 'ep-search' }) }
    );

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toContain('Disk I/O timeout');
  });
});
