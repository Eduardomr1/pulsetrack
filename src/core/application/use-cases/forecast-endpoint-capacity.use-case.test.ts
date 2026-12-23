import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CapacityForecastError,
  ForecastEndpointCapacityUseCase,
} from './forecast-endpoint-capacity.use-case';
import { Endpoint } from '../../domain/entities/endpoint.entity';
import { HealthCheckResult } from '../../domain/entities/health-check.entity';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import {
  EndpointAggregates,
  IHealthCheckRepository,
  TimeSeriesFilter,
} from '../../domain/ports/health-check.repository';
import { HealthStatusVo } from '../../domain/value-objects/health-status.vo';
import { HttpMethodVo } from '../../domain/value-objects/http-method.vo';
import { LatencyBreakdownVo } from '../../domain/value-objects/latency-breakdown.vo';
import { UrlVo } from '../../domain/value-objects/url.vo';

function makeCheck(
  id: string,
  endpointId: string,
  timestamp: Date,
  totalMs: number,
  status: 'HEALTHY' | 'DEGRADED' | 'DOWN' = 'HEALTHY'
): HealthCheckResult {
  const ttfbMs = Math.max(0, totalMs - 14);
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
      ttfbMs,
      contentTransferMs: 0,
      totalMs,
    }),
    failedAssertions: [],
  });
}

describe('ForecastEndpointCapacityUseCase', () => {
  let endpoint: Endpoint;
  let checks: HealthCheckResult[];
  let findHistorySpy: ReturnType<typeof vi.fn>;
  let endpointRepo: IEndpointRepository;
  let healthCheckRepo: IHealthCheckRepository;
  let useCase: ForecastEndpointCapacityUseCase;

  beforeEach(() => {
    endpoint = new Endpoint({
      id: 'ep-payments',
      name: 'Payments API',
      url: new UrlVo('https://payments.pulsetrack.internal/health'),
      method: new HttpMethodVo('GET'),
      intervalSeconds: 60,
      timeoutMs: 3000,
      expectedStatusCodes: [200],
      assertions: [],
      isActive: true,
      tags: ['tier-0', 'payments'],
      createdAt: new Date('2026-11-01T00:00:00Z'),
      updatedAt: new Date('2026-11-01T00:00:00Z'),
    });

    const baseMs = new Date('2026-12-22T00:00:00Z').getTime();
    checks = [];
    // 6 hourly buckets showing steady latency growth from 120ms -> 370ms (+50ms/hour)
    for (let h = 0; h < 6; h += 1) {
      const lat = 120 + h * 50;
      for (let s = 0; s < 3; s += 1) {
        checks.push(
          makeCheck(
            `chk-${h}-${s}`,
            endpoint.id,
            new Date(baseMs + h * 3_600_000 + s * 300_000),
            lat + s * 2,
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

    findHistorySpy = vi.fn(async (filter: TimeSeriesFilter) =>
      checks.filter(
        (c) =>
          c.endpointId === filter.endpointId &&
          c.timestamp.getTime() >= filter.from.getTime() &&
          c.timestamp.getTime() <= filter.to.getTime()
      )
    );

    healthCheckRepo = {
      save: async () => {},
      findLatestByEndpointId: async () => checks[checks.length - 1] ?? null,
      findRecentByEndpointId: async () => [...checks],
      findHistory: findHistorySpy,
      getAggregates: async (): Promise<EndpointAggregates> => ({
        totalChecks: checks.length,
        healthyChecks: checks.length,
        degradedChecks: 0,
        downChecks: 0,
        uptimePercentage: 100,
        avgLatencyMs: 245,
        p50LatencyMs: 245,
        p95LatencyMs: 374,
        p99LatencyMs: 374,
      }),
    };

    useCase = new ForecastEndpointCapacityUseCase(endpointRepo, healthCheckRepo);
  });

  it('queries historical telemetry within windowHours and computes saturation ETA and headroom', async () => {
    const referenceTime = new Date('2026-12-22T06:00:00Z');
    const result = await useCase.execute({
      endpointId: 'ep-payments',
      windowHours: 12,
      latencyBudgetMs: 500,
      horizonHours: 24,
      bucketMinutes: 60,
      referenceTime,
    });

    expect(findHistorySpy).toHaveBeenCalledTimes(1);
    const filterArg = findHistorySpy.mock.calls[0]![0] as TimeSeriesFilter;
    expect(filterArg.endpointId).toBe('ep-payments');
    expect(filterArg.to.toISOString()).toBe('2026-12-22T06:00:00.000Z');
    expect(filterArg.from.toISOString()).toBe('2026-12-21T18:00:00.000Z');
    expect(filterArg.limit).toBe(2000);

    expect(result.endpoint.id).toBe('ep-payments');
    expect(result.endpoint.tags).toEqual(['tier-0', 'payments']);
    expect(result.queryWindow.windowHours).toBe(12);
    expect(result.report.bucketCount).toBe(6);
    expect(result.report.latency.regression.trend).toBe('degrading');
    expect(result.report.latency.hoursToLatencySaturation).not.toBeNull();
    expect(result.report.latency.hoursToLatencySaturation!).toBeGreaterThan(0);
    expect(result.report.latency.hoursToLatencySaturation!).toBeLessThan(10);
    expect(['warning', 'critical']).toContain(result.report.riskLevel);
  });

  it('uses default windowHours=24 and maxSamples=2000 when optional bounds are omitted', async () => {
    const referenceTime = new Date('2026-12-22T06:00:00Z');
    const result = await useCase.execute({
      endpointId: 'ep-payments',
      referenceTime,
    });

    expect(result.queryWindow.windowHours).toBe(24);
    expect(result.queryWindow.maxSamples).toBe(2000);
    expect(result.queryWindow.from).toBe('2026-12-21T06:00:00.000Z');
    expect(result.report.validSamples).toBe(checks.length);
  });

  it('throws NOT_FOUND when the target endpoint does not exist', async () => {
    await expect(
      useCase.execute({ endpointId: 'ep-missing' })
    ).rejects.toMatchObject({
      name: 'CapacityForecastError',
      code: 'NOT_FOUND',
    });
  });

  it('throws VALIDATION_ERROR for empty endpointId, out-of-range window/maxSamples, or invalid domain config', async () => {
    await expect(useCase.execute({ endpointId: '   ' })).rejects.toBeInstanceOf(
      CapacityForecastError
    );
    await expect(
      useCase.execute({ endpointId: 'ep-payments', windowHours: 0 })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      useCase.execute({ endpointId: 'ep-payments', windowHours: 1000 })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      useCase.execute({ endpointId: 'ep-payments', maxSamples: 5 })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      useCase.execute({
        endpointId: 'ep-payments',
        referenceTime: new Date('invalid-date'),
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      useCase.execute({
        endpointId: 'ep-payments',
        sloAvailabilityTarget: 1.5,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
