import { describe, it, expect } from 'vitest';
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
import {
  AnomalyTimeframe,
  DetectLatencyAnomaliesUseCase,
  LatencyAnomalyError,
} from './detect-latency-anomalies.use-case';

class InMemoryEndpointRepo implements IEndpointRepository {
  private readonly store = new Map<string, Endpoint>();

  public async findById(id: string): Promise<Endpoint | null> {
    return this.store.get(id) ?? null;
  }

  public async findAll(): Promise<Endpoint[]> {
    return Array.from(this.store.values());
  }

  public async findAllActive(): Promise<Endpoint[]> {
    return Array.from(this.store.values()).filter((e) => e.isActive);
  }

  public async save(endpoint: Endpoint): Promise<void> {
    this.store.set(endpoint.id, endpoint);
  }

  public async update(endpoint: Endpoint): Promise<void> {
    this.store.set(endpoint.id, endpoint);
  }

  public async delete(id: string): Promise<void> {
    this.store.delete(id);
  }
}

class InMemoryHealthCheckRepo implements IHealthCheckRepository {
  private readonly checks: HealthCheckResult[] = [];
  public readonly recordedQueries: TimeSeriesFilter[] = [];

  public async save(result: HealthCheckResult): Promise<void> {
    this.checks.push(result);
  }

  public async findLatestByEndpointId(
    endpointId: string
  ): Promise<HealthCheckResult | null> {
    return (
      this.checks
        .filter((c) => c.endpointId === endpointId)
        .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())[0] ?? null
    );
  }

  public async findRecentByEndpointId(
    endpointId: string,
    limit = 50
  ): Promise<HealthCheckResult[]> {
    return this.checks
      .filter((c) => c.endpointId === endpointId)
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
      .slice(0, limit);
  }

  public async findHistory(
    filter: TimeSeriesFilter
  ): Promise<HealthCheckResult[]> {
    this.recordedQueries.push(filter);
    const fromMs = filter.from.getTime();
    const toMs = filter.to.getTime();
    // Mirror DrizzleHealthCheckRepository descending order
    const matched = this.checks
      .filter(
        (c) =>
          c.endpointId === filter.endpointId &&
          c.timestamp.getTime() >= fromMs &&
          c.timestamp.getTime() <= toMs
      )
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

    return filter.limit ? matched.slice(0, filter.limit) : matched;
  }

  public async getAggregates(): Promise<EndpointAggregates> {
    return {
      totalChecks: this.checks.length,
      healthyChecks: this.checks.length,
      degradedChecks: 0,
      downChecks: 0,
      uptimePercentage: 100,
      avgLatencyMs: 0,
      p50LatencyMs: 0,
      p95LatencyMs: 0,
      p99LatencyMs: 0,
    };
  }
}

function makeEndpoint(id = 'ep-payments'): Endpoint {
  return new Endpoint({
    id,
    name: 'Payments Authorization API',
    url: new UrlVo('https://payments.pulsetrack.internal/health'),
    method: new HttpMethodVo('GET'),
    intervalSeconds: 30,
    timeoutMs: 5000,
    expectedStatusCodes: [200],
    assertions: [],
    isActive: true,
    tags: ['tier-0', 'payments'],
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
  });
}

function makeCheck(
  id: string,
  endpointId: string,
  timestamp: Date,
  totalMs: number,
  status: 'HEALTHY' | 'DEGRADED' | 'DOWN' = 'HEALTHY',
  ttfbMsOverride?: number
): HealthCheckResult {
  const ttfb = ttfbMsOverride ?? Math.max(0, totalMs - 14);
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
      ttfbMs: ttfb,
      contentTransferMs: Math.max(0, totalMs - 14 - ttfb),
      totalMs,
    }),
    failedAssertions: [],
  });
}

describe('DetectLatencyAnomaliesUseCase', () => {
  const refTime = new Date('2026-12-11T12:00:00.000Z');

  it('throws typed LatencyAnomalyError for missing endpoint and invalid query/domain options', async () => {
    const endpointRepo = new InMemoryEndpointRepo();
    const healthRepo = new InMemoryHealthCheckRepo();
    const useCase = new DetectLatencyAnomaliesUseCase(endpointRepo, healthRepo);

    await expect(
      useCase.execute({ endpointId: '   ' })
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR' satisfies LatencyAnomalyError['code'],
    });

    await expect(
      useCase.execute({ endpointId: 'ep-missing', referenceTime: refTime })
    ).rejects.toMatchObject({
      code: 'NOT_FOUND' satisfies LatencyAnomalyError['code'],
    });

    await endpointRepo.save(makeEndpoint('ep-payments'));

    await expect(
      useCase.execute({
        endpointId: 'ep-payments',
        timeframe: 'invalid' as AnomalyTimeframe,
        referenceTime: refTime,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-payments',
        timeframe: '24h',
        from: new Date('2026-12-10T00:00:00Z'),
        referenceTime: refTime,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-payments',
        from: new Date('2026-12-11T10:00:00Z'),
        to: new Date('2026-12-11T08:00:00Z'),
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-payments',
        timeframe: '1h',
        baselineFrom: new Date('2026-12-11T09:00:00Z'),
        referenceTime: refTime,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-payments',
        from: new Date('2026-12-11T10:00:00Z'),
        to: refTime,
        baselineFrom: new Date('2026-12-11T08:00:00Z'),
        baselineTo: new Date('2026-12-11T11:00:00Z'),
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-payments',
        maxSamples: 5,
        referenceTime: refTime,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({
        endpointId: 'ep-payments',
        ewmaAlpha: 1.5,
        referenceTime: refTime,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('fetches repository history in descending order, excludes DOWN checks, and detects anomalies within timeframe', async () => {
    const endpointRepo = new InMemoryEndpointRepo();
    const healthRepo = new InMemoryHealthCheckRepo();
    const ep = makeEndpoint('ep-payments');
    await endpointRepo.save(ep);

    // 14 clean probes + 1 TTFB spike + 1 DOWN probe inside the last 1h window
    const start1h = refTime.getTime() - 50 * 60_000;
    for (let i = 0; i < 14; i += 1) {
      await healthRepo.save(
        makeCheck(
          `chk-ok-${i}`,
          ep.id,
          new Date(start1h + i * 120_000),
          52 + (i % 3),
          'HEALTHY'
        )
      );
    }
    await healthRepo.save(
      makeCheck(
        'chk-spike',
        ep.id,
        new Date(start1h + 6 * 120_000 + 30_000),
        470,
        'DEGRADED',
        440
      )
    );
    await healthRepo.save(
      makeCheck(
        'chk-down',
        ep.id,
        new Date(start1h + 15 * 120_000),
        0,
        'DOWN'
      )
    );

    // Older probe outside 1h window that must not be included in 1h query
    await healthRepo.save(
      makeCheck(
        'chk-old',
        ep.id,
        new Date(refTime.getTime() - 5 * 3_600_000),
        999,
        'DEGRADED'
      )
    );

    const useCase = new DetectLatencyAnomaliesUseCase(endpointRepo, healthRepo);
    const result = await useCase.execute({
      endpointId: ep.id,
      timeframe: '1h',
      referenceTime: refTime,
    });

    expect(healthRepo.recordedQueries).toHaveLength(1);
    expect(result.endpoint.id).toBe(ep.id);
    expect(result.endpoint.name).toBe('Payments Authorization API');
    expect(result.queryWindow.timeframe).toBe('1h');
    expect(result.queryWindow.baselineFrom).toBeNull();
    expect(result.report.totalInputSamples).toBe(16);
    expect(result.report.excludedFailedSamples).toBe(1);
    expect(result.report.analyzedSamples).toBe(15);
    expect(result.report.isAnomalous).toBe(true);
    expect(result.report.outliers).toHaveLength(1);
    expect(result.report.outliers[0]?.sampleId).toBe('chk-spike');
    expect(result.report.outliers[0]?.dominantPhase).toBe('TTFB');
  });

  it('compares explicit historical baseline window against evaluation window with SLO threshold', async () => {
    const endpointRepo = new InMemoryEndpointRepo();
    const healthRepo = new InMemoryHealthCheckRepo();
    const ep = makeEndpoint('ep-payments');
    await endpointRepo.save(ep);

    const baselineFrom = new Date('2026-12-10T10:00:00Z');
    const baselineTo = new Date('2026-12-10T12:00:00Z');
    const evalFrom = new Date('2026-12-11T10:00:00Z');
    const evalTo = new Date('2026-12-11T12:00:00Z');

    // Baseline day: steady ~48-52ms
    for (let i = 0; i < 10; i += 1) {
      await healthRepo.save(
        makeCheck(
          `base-${i}`,
          ep.id,
          new Date(baselineFrom.getTime() + i * 600_000),
          48 + (i % 5)
        )
      );
    }

    // Current evaluation window: sustained regression 160 -> 240ms
    const degradedLatencies = [160, 175, 190, 210, 225, 240];
    for (let i = 0; i < degradedLatencies.length; i += 1) {
      await healthRepo.save(
        makeCheck(
          `curr-${i}`,
          ep.id,
          new Date(evalFrom.getTime() + i * 600_000),
          degradedLatencies[i]!,
          'DEGRADED'
        )
      );
    }

    const useCase = new DetectLatencyAnomaliesUseCase(endpointRepo, healthRepo);
    const result = await useCase.execute({
      endpointId: ep.id,
      from: evalFrom,
      to: evalTo,
      baselineFrom,
      baselineTo,
      sloTargetP95Ms: 150,
      referenceTime: evalTo,
    });

    expect(healthRepo.recordedQueries).toHaveLength(2);
    expect(result.queryWindow.timeframe).toBe('custom');
    expect(result.queryWindow.baselineFrom).toBe(baselineFrom.toISOString());
    expect(result.queryWindow.baselineTo).toBe(baselineTo.toISOString());
    expect(result.report.status).toBe('SUSTAINED_DEGRADATION');
    expect(result.report.tailRegression.p95Regressed).toBe(true);
    expect(result.report.tailRegression.p99Regressed).toBe(true);
    expect(result.report.tailRegression.sloBreached).toBe(true);
    expect(result.report.ewma.sustainedShiftDetected).toBe(true);
    expect(['HIGH', 'CRITICAL']).toContain(result.report.degradationSeverity);
    expect(result.report.confidenceScore).toBeGreaterThanOrEqual(80);
  });

  it('returns NORMAL for steady endpoints and INSUFFICIENT_DATA when history is empty', async () => {
    const endpointRepo = new InMemoryEndpointRepo();
    const healthRepo = new InMemoryHealthCheckRepo();
    const ep = makeEndpoint('ep-steady');
    await endpointRepo.save(ep);

    const useCase = new DetectLatencyAnomaliesUseCase(endpointRepo, healthRepo);

    const emptyRes = await useCase.execute({
      endpointId: ep.id,
      referenceTime: refTime,
    });
    expect(emptyRes.queryWindow.timeframe).toBe('24h');
    expect(emptyRes.report.status).toBe('INSUFFICIENT_DATA');
    expect(emptyRes.report.analyzedSamples).toBe(0);

    const start = refTime.getTime() - 2 * 3_600_000;
    for (let i = 0; i < 12; i += 1) {
      await healthRepo.save(
        makeCheck(
          `steady-${i}`,
          ep.id,
          new Date(start + i * 300_000),
          60 + (i % 4)
        )
      );
    }

    const steadyRes = await useCase.execute({
      endpointId: ep.id,
      timeframe: '24h',
      referenceTime: refTime,
    });
    expect(steadyRes.report.status).toBe('NORMAL');
    expect(steadyRes.report.isAnomalous).toBe(false);
    expect(steadyRes.report.degradationSeverity).toBe('NONE');
    expect(steadyRes.report.confidenceScore).toBe(0);
  });
});
