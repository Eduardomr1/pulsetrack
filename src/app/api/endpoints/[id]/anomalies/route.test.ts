import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DetectLatencyAnomaliesUseCase } from '@/core/application/use-cases/detect-latency-anomalies.use-case';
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
  useCase: null as unknown as DetectLatencyAnomaliesUseCase,
}));

vi.mock('@/infrastructure/db/migrate-local', () => ({
  initDatabase: vi.fn(async () => {}),
}));

vi.mock('@/infrastructure/container', () => ({
  get detectLatencyAnomaliesUseCase() {
    return mockState.useCase;
  },
}));

import { GET } from './route';

function makeCheck(
  id: string,
  endpointId: string,
  timestamp: Date,
  totalMs: number,
  status: 'HEALTHY' | 'DEGRADED' | 'DOWN' = 'HEALTHY',
  tlsMs = 8
): HealthCheckResult {
  const ttfbMs = Math.max(0, totalMs - 6 - tlsMs);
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
      tlsHandshakeMs: tlsMs,
      ttfbMs,
      contentTransferMs: 0,
      totalMs,
    }),
    failedAssertions: [],
  });
}

describe('API GET /api/endpoints/[id]/anomalies', () => {
  let checks: HealthCheckResult[];
  let endpoint: Endpoint;
  let endpointRepo: IEndpointRepository;
  let healthCheckRepo: IHealthCheckRepository;

  beforeEach(() => {
    endpoint = new Endpoint({
      id: 'ep-checkout',
      name: 'Checkout Gateway',
      url: new UrlVo('https://checkout.pulsetrack.internal/health'),
      method: new HttpMethodVo('GET'),
      intervalSeconds: 30,
      timeoutMs: 5000,
      expectedStatusCodes: [200],
      assertions: [],
      isActive: true,
      tags: ['tier-0', 'checkout'],
      createdAt: new Date('2026-11-01T00:00:00Z'),
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    });

    const nowMs = Date.now();
    checks = [];

    // 14 recent baseline probes + 1 TLS spike inside the last 1h window
    for (let i = 0; i < 14; i += 1) {
      checks.push(
        makeCheck(
          `recent-${i}`,
          endpoint.id,
          new Date(nowMs - (45 - i * 2) * 60_000),
          49 + (i % 3),
          'HEALTHY'
        )
      );
    }
    checks.push(
      makeCheck(
        'recent-spike',
        endpoint.id,
        new Date(nowMs - 20 * 60_000),
        460,
        'DEGRADED',
        390
      )
    );

    // Explicit baseline window (2026-12-10T10:00Z..12:00Z) vs degraded window (2026-12-11T10:00Z..12:00Z)
    const baseStart = new Date('2026-12-10T10:00:00Z').getTime();
    for (let i = 0; i < 10; i += 1) {
      checks.push(
        makeCheck(
          `hist-base-${i}`,
          endpoint.id,
          new Date(baseStart + i * 600_000),
          50 + (i % 4),
          'HEALTHY'
        )
      );
    }
    const currStart = new Date('2026-12-11T10:00:00Z').getTime();
    const degraded = [155, 175, 195, 220, 245, 275];
    for (let i = 0; i < degraded.length; i += 1) {
      checks.push(
        makeCheck(
          `hist-curr-${i}`,
          endpoint.id,
          new Date(currStart + i * 600_000),
          degraded[i]!,
          'DEGRADED'
        )
      );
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
      findLatestByEndpointId: async () => checks[0] ?? null,
      findRecentByEndpointId: async () => [...checks],
      findHistory: async (filter: TimeSeriesFilter) =>
        checks
          .filter(
            (c) =>
              c.endpointId === filter.endpointId &&
              c.timestamp.getTime() >= filter.from.getTime() &&
              c.timestamp.getTime() <= filter.to.getTime()
          )
          .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime()),
      getAggregates: async (): Promise<EndpointAggregates> => ({
        totalChecks: checks.length,
        healthyChecks: checks.length,
        degradedChecks: 0,
        downChecks: 0,
        uptimePercentage: 100,
        avgLatencyMs: 60,
        p50LatencyMs: 50,
        p95LatencyMs: 245,
        p99LatencyMs: 460,
      }),
    };

    mockState.useCase = new DetectLatencyAnomaliesUseCase(
      endpointRepo,
      healthCheckRepo
    );
  });

  it('detects latency outliers within a timeframe preset and sets no-store cache headers', async () => {
    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-checkout/anomalies?timeframe=1h&ewmaAlpha=0.3'
      ),
      { params: Promise.resolve({ id: 'ep-checkout' }) }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.endpoint.id).toBe('ep-checkout');
    expect(body.data.queryWindow.timeframe).toBe('1h');
    expect(body.data.report.isAnomalous).toBe(true);
    expect(body.data.report.outliers).toHaveLength(1);
    expect(body.data.report.outliers[0].sampleId).toBe('recent-spike');
    expect(body.data.report.outliers[0].dominantPhase).toBe('TLS_HANDSHAKE');
  });

  it('evaluates explicit baselineFrom/baselineTo vs from/to tail regression and SLO target', async () => {
    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-checkout/anomalies' +
          '?baselineFrom=2026-12-10T10:00:00Z&baselineTo=2026-12-10T12:00:00Z' +
          '&from=2026-12-11T10:00:00Z&to=2026-12-11T12:00:00Z&sloTargetP95Ms=150'
      ),
      { params: Promise.resolve({ id: 'ep-checkout' }) }
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.queryWindow.timeframe).toBe('custom');
    expect(body.data.report.status).toBe('SUSTAINED_DEGRADATION');
    expect(body.data.report.tailRegression.p95Regressed).toBe(true);
    expect(body.data.report.tailRegression.p99Regressed).toBe(true);
    expect(body.data.report.tailRegression.sloBreached).toBe(true);
    expect(body.data.report.ewma.sustainedShiftDetected).toBe(true);
    expect(body.data.report.confidenceScore).toBeGreaterThanOrEqual(80);
  });

  it('returns HTTP 404 for unknown endpoints and HTTP 400 for invalid query parameters', async () => {
    const notFoundRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-unknown/anomalies?timeframe=24h'
      ),
      { params: Promise.resolve({ id: 'ep-unknown' }) }
    );
    expect(notFoundRes.status).toBe(404);
    const nfBody = await notFoundRes.json();
    expect(nfBody.success).toBe(false);
    expect(nfBody.code).toBe('NOT_FOUND');

    const invalidCases = [
      'timeframe=12h',
      'timeframe=24h&from=2026-12-11T10:00:00Z&to=2026-12-11T12:00:00Z',
      'from=2026-12-11T10:00:00Z',
      'baselineFrom=2026-12-10T10:00:00Z',
      'from=not-a-date&to=2026-12-11T12:00:00Z',
      'ewmaAlpha=1.5',
      'baselineRatio=0.95',
      'p95RegressionRatioThreshold=0.9',
      'maxSamples=3',
      'excludeFailedSamples=maybe',
    ];

    for (const query of invalidCases) {
      const badRes = await GET(
        new NextRequest(
          `http://localhost:3000/api/endpoints/ep-checkout/anomalies?${query}`
        ),
        { params: Promise.resolve({ id: 'ep-checkout' }) }
      );
      expect(badRes.status).toBe(400);
      const badBody = await badRes.json();
      expect(badBody.success).toBe(false);
      expect(badBody.code).toBe('VALIDATION_ERROR');
    }
  });

  it('returns HTTP 500 when an unexpected repository error occurs', async () => {
    const failingRepo: IHealthCheckRepository = {
      ...healthCheckRepo,
      findHistory: async () => {
        throw new Error('SQLite connection lost');
      },
    };
    mockState.useCase = new DetectLatencyAnomaliesUseCase(
      endpointRepo,
      failingRepo
    );

    const res = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-checkout/anomalies?timeframe=24h'
      ),
      { params: Promise.resolve({ id: 'ep-checkout' }) }
    );

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toContain('SQLite connection lost');
  });
});
