import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EvaluateCanaryReleaseUseCase } from '@/core/application/use-cases/evaluate-canary-release.use-case';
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
  useCase: null as unknown as EvaluateCanaryReleaseUseCase,
}));

vi.mock('@/infrastructure/db/migrate-local', () => ({
  initDatabase: vi.fn(async () => {}),
}));

vi.mock('@/infrastructure/container', () => ({
  get evaluateCanaryReleaseUseCase() {
    return mockState.useCase;
  },
}));

import { POST } from './route';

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
      ttfbMs: Math.max(0, totalMs - 16),
      contentTransferMs: 2,
      totalMs,
    }),
    failedAssertions: status === 'DOWN' ? ['statusCode'] : [],
  });
}

describe('API POST /api/endpoints/[id]/canary-gate', () => {
  let endpoint: Endpoint;
  let checks: HealthCheckResult[];
  let incidents: Incident[];
  let maintenance: MaintenanceWindow[];
  let endpointRepo: IEndpointRepository;
  let healthCheckRepo: IHealthCheckRepository;
  let incidentRepo: IIncidentRepository;
  let maintenanceRepo: IMaintenanceWindowRepository;

  beforeEach(() => {
    endpoint = new Endpoint({
      id: 'ep-billing',
      name: 'Billing Engine API',
      url: new UrlVo('https://billing.pulsetrack.internal/health'),
      method: new HttpMethodVo('GET'),
      intervalSeconds: 30,
      timeoutMs: 5000,
      expectedStatusCodes: [200],
      assertions: [],
      isActive: true,
      tags: ['tier-0', 'billing'],
      createdAt: new Date('2026-11-01T00:00:00Z'),
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    });

    const nowMs = Date.now();
    checks = [];
    incidents = [];
    maintenance = [];

    // 10 baseline checks in [-140m, -40m]
    for (let i = 0; i < 10; i += 1) {
      checks.push(
        makeCheck(
          `base-${i}`,
          endpoint.id,
          new Date(nowMs - (130 - i * 8) * 60_000),
          48 + (i % 4),
          'HEALTHY'
        )
      );
    }

    // 6 clean candidate checks in last 25 minutes
    for (let i = 0; i < 6; i += 1) {
      checks.push(
        makeCheck(
          `cand-${i}`,
          endpoint.id,
          new Date(nowMs - (24 - i * 4) * 60_000),
          49 + (i % 3),
          'HEALTHY'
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
      getAggregates: async (epId, since): Promise<EndpointAggregates> => {
        const matched = checks.filter(
          (c) =>
            c.endpointId === epId &&
            c.timestamp.getTime() >= since.getTime()
        );
        const down = matched.filter((c) => c.isFailed()).length;
        const degraded = matched.filter((c) => c.isDegraded()).length;
        const healthy = matched.length - down - degraded;
        return {
          totalChecks: matched.length,
          healthyChecks: healthy,
          degradedChecks: degraded,
          downChecks: down,
          uptimePercentage: 100,
          avgLatencyMs: 50,
          p50LatencyMs: 50,
          p95LatencyMs: 52,
          p99LatencyMs: 54,
        };
      },
    };

    incidentRepo = {
      findById: async () => null,
      findAll: async () => [...incidents],
      findActiveByEndpointId: async () =>
        incidents.find((i) => i.isOpen()) ?? null,
      findByEndpointId: async (epId) =>
        incidents.filter((i) => i.endpointId === epId),
      findRecent: async () => [...incidents],
      countActive: async () => incidents.filter((i) => i.isOpen()).length,
      save: async () => {},
      update: async () => {},
    };

    maintenanceRepo = {
      findById: async () => null,
      findAll: async () => [...maintenance],
      findOverlappingRange: async (q: MaintenanceWindowRangeQuery) =>
        maintenance.filter(
          (w) => w.computeOverlapMs(q.from, q.to, q.endpointId) > 0
        ),
      findActiveAt: async () => [],
      save: async () => {},
      update: async () => {},
    };

    mockState.useCase = new EvaluateCanaryReleaseUseCase(
      endpointRepo,
      healthCheckRepo,
      incidentRepo,
      maintenanceRepo
    );
  });

  it('promotes a healthy canary release from repository telemetry with empty body defaults and no-store header', async () => {
    const res = await POST(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-billing/canary-gate',
        { method: 'POST' }
      ),
      { params: Promise.resolve({ id: 'ep-billing' }) }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.endpoint.id).toBe('ep-billing');
    expect(body.data.windows.baselineSource).toBe('repository');
    expect(body.data.windows.candidateSource).toBe('repository');
    expect(body.data.gate.verdict).toBe('PROMOTE');
    expect(body.data.gate.canPromote).toBe(true);
    expect(body.data.gate.weightedScore).toBe(100);
  });

  it('evaluates inline candidateSamples against persisted baseline and returns ROLLBACK on regression', async () => {
    const nowIso = new Date().toISOString();
    const res = await POST(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-billing/canary-gate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            releaseVersion: 'v4.8.0-rc2',
            canaryId: 'ci-build-991',
            evaluationTime: nowIso,
            candidateSamples: [
              { timestamp: nowIso, totalMs: 130, status: 'HEALTHY' },
              { timestamp: nowIso, totalMs: 150, status: 'HEALTHY' },
              { timestamp: nowIso, totalMs: 165, status: 'DEGRADED' },
              { timestamp: nowIso, totalMs: 190, status: 'DOWN', isFailed: true },
              { timestamp: nowIso, totalMs: 175, status: 'HEALTHY' },
            ],
          }),
        }
      ),
      { params: Promise.resolve({ id: 'ep-billing' }) }
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.windows.candidateSource).toBe('inline');
    expect(body.data.gate.releaseVersion).toBe('v4.8.0-rc2');
    expect(body.data.gate.verdict).toBe('ROLLBACK');
    expect(body.data.gate.shouldRollback).toBe(true);
    const codes = body.data.gate.auditReasons.map(
      (r: { code: string }) => r.code
    );
    expect(codes).toContain('ERROR_RATE_REGRESSION_ROLLBACK');
    expect(codes).toContain('LATENCY_P95_REGRESSION_ROLLBACK');
  });

  it('enforces HOLD deployment freeze when a pre-existing CRITICAL incident is active', async () => {
    incidents.push(
      new Incident({
        id: 'inc-billing-freeze',
        endpointId: endpoint.id,
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: new Date(Date.now() - 90 * 60_000),
        summary: 'Payment processor connection saturation',
        consecutiveFailures: 6,
      })
    );

    const res = await POST(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-billing/canary-gate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            releaseVersion: 'v4.8.0-rc3',
          }),
        }
      ),
      { params: Promise.resolve({ id: 'ep-billing' }) }
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.gate.verdict).toBe('HOLD');
    expect(body.data.gate.freezeActive).toBe(true);
    expect(body.data.gate.incidentFreeze.blockingIncidentIds).toEqual([
      'inc-billing-freeze',
    ]);
  });

  it('returns HTTP 404 for unknown endpoints, 400 for invalid payloads, and 500 on unexpected errors', async () => {
    const notFoundRes = await POST(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-unknown/canary-gate',
        { method: 'POST', body: '{}' }
      ),
      { params: Promise.resolve({ id: 'ep-unknown' }) }
    );
    expect(notFoundRes.status).toBe(404);
    const nfBody = await notFoundRes.json();
    expect(nfBody.success).toBe(false);
    expect(nfBody.code).toBe('NOT_FOUND');

    const invalidPayloads = [
      '{not-json',
      '[]',
      JSON.stringify({ evaluationTime: 'not-a-date' }),
      JSON.stringify({ maxSamples: 2 }),
      JSON.stringify({
        policy: { p95RegressionHoldRatio: 1.5, p95RegressionRollbackRatio: 1.2 },
      }),
      JSON.stringify({
        candidateWindowMinutes: 30,
        candidateFrom: '2026-12-17T10:00:00Z',
        candidateTo: '2026-12-17T10:30:00Z',
      }),
    ];

    for (const payload of invalidPayloads) {
      const badRes = await POST(
        new NextRequest(
          'http://localhost:3000/api/endpoints/ep-billing/canary-gate',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload,
          }
        ),
        { params: Promise.resolve({ id: 'ep-billing' }) }
      );
      expect(badRes.status).toBe(400);
      const badBody = await badRes.json();
      expect(badBody.success).toBe(false);
      expect(badBody.code).toBe('VALIDATION_ERROR');
    }

    mockState.useCase = new EvaluateCanaryReleaseUseCase(
      endpointRepo,
      {
        ...healthCheckRepo,
        findHistory: async () => {
          throw new Error('LibSQL read failure');
        },
      },
      incidentRepo,
      maintenanceRepo
    );

    const errRes = await POST(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-billing/canary-gate',
        { method: 'POST', body: '{}' }
      ),
      { params: Promise.resolve({ id: 'ep-billing' }) }
    );
    expect(errRes.status).toBe(500);
    const errBody = await errRes.json();
    expect(errBody.success).toBe(false);
    expect(errBody.error).toContain('LibSQL read failure');
  });
});
