import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Endpoint } from '@/core/domain/entities/endpoint.entity';
import { HttpMethodVo } from '@/core/domain/value-objects/http-method.vo';
import { UrlVo } from '@/core/domain/value-objects/url.vo';
import { RegionProbeResult } from '@/infrastructure/prober/multi-region-simulator';

const mockState = vi.hoisted(() => ({
  endpoint: null as Endpoint | null,
  probeResults: [] as RegionProbeResult[],
}));

vi.mock('@/infrastructure/container', () => ({
  endpointRepository: {
    findById: vi.fn(async (id: string) =>
      mockState.endpoint && mockState.endpoint.id === id ? mockState.endpoint : null
    ),
  },
  multiRegionSimulatorService: {
    probeAllRegions: vi.fn(async () => mockState.probeResults),
  },
}));

import { GET, POST } from './route';

const makeRegionResult = (
  regionCode: string,
  regionName: string,
  status: 'HEALTHY' | 'DEGRADED' | 'DOWN',
  totalMs: number,
  statusCode: number | null = 200
): RegionProbeResult => ({
  regionCode,
  regionName,
  location: `${regionCode} Edge`,
  flag: '🌐',
  statusCode,
  status,
  latency: {
    dnsLookupMs: 5,
    tcpConnectMs: 10,
    tlsHandshakeMs: 15,
    ttfbMs: Math.max(0, totalMs - 30),
    contentTransferMs: 0,
    totalMs,
  },
  deltaFromBaselineMs: 0,
  errorMessage: status === 'HEALTHY' ? null : `Falló verificación en ${regionCode}`,
});

describe('API /api/endpoints/[id]/multi-region', () => {
  beforeEach(() => {
    mockState.endpoint = new Endpoint({
      id: 'ep-checkout',
      name: 'Checkout API',
      url: new UrlVo('https://checkout.pulsetrack.internal/health'),
      method: new HttpMethodVo('GET'),
      intervalSeconds: 30,
      timeoutMs: 5000,
      expectedStatusCodes: [200],
      assertions: [],
      isActive: true,
      tags: ['critical'],
      createdAt: new Date('2026-11-22T00:00:00Z'),
      updatedAt: new Date('2026-11-22T00:00:00Z'),
    });

    mockState.probeResults = [
      makeRegionResult('us-east-1', 'US East (N. Virginia)', 'HEALTHY', 38),
      makeRegionResult('eu-central-1', 'Europe (Frankfurt)', 'HEALTHY', 120),
      makeRegionResult('sa-east-1', 'South America (São Paulo)', 'HEALTHY', 165),
      makeRegionResult('ap-southeast-1', 'Asia Pacific (Singapore)', 'HEALTHY', 230),
    ];
  });

  it('preserva campos retrocompatibles y enriquece respuesta con quorumAnalysis en GET y POST', async () => {
    const getRes = await GET(
      new NextRequest('http://localhost:3000/api/endpoints/ep-checkout/multi-region'),
      { params: Promise.resolve({ id: 'ep-checkout' }) }
    );

    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getBody.success).toBe(true);
    expect(getBody.data.endpointId).toBe('ep-checkout');
    expect(getBody.data.endpointName).toBe('Checkout API');
    expect(getBody.data.targetUrl).toBe('https://checkout.pulsetrack.internal/health');
    expect(typeof getBody.data.timestamp).toBe('string');
    expect(getBody.data.regions).toHaveLength(4);

    expect(getBody.data.quorumAnalysis.verdict).toBe('HEALTHY');
    expect(getBody.data.quorumAnalysis.shouldPageGlobalOnCall).toBe(false);
    expect(getBody.data.quorumAnalysis.healthiestEdgePop.region).toBe('us-east-1');
    expect(getBody.data.quorumAnalysis.latencySpreadRatio).toBe(6.05);

    // POST reutiliza el mismo flujo de evaluación
    mockState.probeResults = [
      makeRegionResult('us-east-1', 'US East (N. Virginia)', 'HEALTHY', 42),
      makeRegionResult('eu-central-1', 'Europe (Frankfurt)', 'HEALTHY', 118),
      makeRegionResult('ap-southeast-1', 'Asia Pacific (Singapore)', 'HEALTHY', 220),
      makeRegionResult('sa-east-1', 'South America (São Paulo)', 'DOWN', 0, null),
    ];

    const postRes = await POST(
      new NextRequest('http://localhost:3000/api/endpoints/ep-checkout/multi-region', {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: 'ep-checkout' }) }
    );

    expect(postRes.status).toBe(200);
    const postBody = await postRes.json();
    expect(postBody.data.quorumAnalysis.verdict).toBe('REGIONAL_PARTIAL_OUTAGE');
    expect(postBody.data.quorumAnalysis.shouldPageGlobalOnCall).toBe(false);
    expect(postBody.data.quorumAnalysis.suppressedSingleRegionFalseAlarm).toBe(true);
    expect(postBody.data.quorumAnalysis.downRegions).toEqual(['sa-east-1']);
  });

  it('soporta quorumRatio configurable por query y rechaza valores fuera de rango con HTTP 400', async () => {
    mockState.probeResults = [
      makeRegionResult('us-east-1', 'US East (N. Virginia)', 'DOWN', 0, 503),
      makeRegionResult('eu-central-1', 'Europe (Frankfurt)', 'DOWN', 0, 503),
      makeRegionResult('sa-east-1', 'South America (São Paulo)', 'HEALTHY', 140),
      makeRegionResult('ap-southeast-1', 'Asia Pacific (Singapore)', 'HEALTHY', 210),
    ];

    const defaultRes = await GET(
      new NextRequest('http://localhost:3000/api/endpoints/ep-checkout/multi-region'),
      { params: Promise.resolve({ id: 'ep-checkout' }) }
    );
    const defaultBody = await defaultRes.json();
    expect(defaultBody.data.quorumAnalysis.verdict).toBe('REGIONAL_PARTIAL_OUTAGE');

    const customRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-checkout/multi-region?quorumRatio=0.5'
      ),
      { params: Promise.resolve({ id: 'ep-checkout' }) }
    );
    expect(customRes.status).toBe(200);
    const customBody = await customRes.json();
    expect(customBody.data.quorumAnalysis.verdict).toBe('GLOBAL_OUTAGE');
    expect(customBody.data.quorumAnalysis.shouldPageGlobalOnCall).toBe(true);

    const badRes = await GET(
      new NextRequest(
        'http://localhost:3000/api/endpoints/ep-checkout/multi-region?quorumRatio=1.5'
      ),
      { params: Promise.resolve({ id: 'ep-checkout' }) }
    );
    expect(badRes.status).toBe(400);
    const badBody = await badRes.json();
    expect(badBody.success).toBe(false);
  });

  it('retorna HTTP 404 cuando el endpoint no existe', async () => {
    const res = await GET(
      new NextRequest('http://localhost:3000/api/endpoints/unknown-id/multi-region'),
      { params: Promise.resolve({ id: 'unknown-id' }) }
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.success).toBe(false);
  });
});
