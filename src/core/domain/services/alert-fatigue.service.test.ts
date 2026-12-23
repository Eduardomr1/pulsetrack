import { describe, expect, it } from 'vitest';
import { HealthCheckResult } from '../entities/health-check.entity';
import { Incident } from '../entities/incident.entity';
import { HealthStatusVo } from '../value-objects/health-status.vo';
import { LatencyBreakdownVo } from '../value-objects/latency-breakdown.vo';
import {
  AlertFatigueIncidentRecord,
  AlertFatigueProbeSample,
  AlertFatigueService,
} from './alert-fatigue.service';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

function assertZeroNonFiniteNumbers(value: unknown, path = 'root'): void {
  if (typeof value === 'number') {
    expect(Number.isFinite(value), `${path} must be finite, got ${value}`).toBe(
      true
    );
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) =>
      assertZeroNonFiniteNumbers(item, `${path}[${idx}]`)
    );
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, val] of Object.entries(value)) {
      assertZeroNonFiniteNumbers(val, `${path}.${key}`);
    }
  }
}

function makeIncidentRecord(params: {
  id: string;
  startedAt: string;
  durationSeconds?: number | null;
  acknowledgedAfterSeconds?: number | null;
  severity?: 'CRITICAL' | 'WARNING' | 'INFO';
  status?: 'OPEN' | 'INVESTIGATING' | 'RESOLVED';
}): AlertFatigueIncidentRecord {
  const start = new Date(params.startedAt);
  const resolvedAt =
    params.durationSeconds === null || params.durationSeconds === undefined
      ? null
      : new Date(start.getTime() + params.durationSeconds * 1_000);
  const acknowledgedAt =
    params.acknowledgedAfterSeconds === null ||
    params.acknowledgedAfterSeconds === undefined
      ? null
      : new Date(start.getTime() + params.acknowledgedAfterSeconds * 1_000);

  return {
    id: params.id,
    startedAt: start,
    resolvedAt,
    acknowledgedAt,
    severity: params.severity ?? 'WARNING',
    status: params.status ?? (resolvedAt ? 'RESOLVED' : 'OPEN'),
  };
}

describe('AlertFatigueService', () => {
  const service = new AlertFatigueService();

  it('returns healthy score 0 and MAINTAIN_CURRENT_POLICY for zero probes and zero incidents', () => {
    const now = new Date('2026-12-23T12:00:00.000Z');
    const report = service.analyze([], [], { now });

    expect(report.evaluatedAt).toBe('2026-12-23T12:00:00.000Z');
    expect(report.fatigueScore).toBe(0);
    expect(report.status).toBe('healthy');
    expect(report.scoreBreakdown).toEqual({
      flappingScore: 0,
      transientNoiseScore: 0,
      alertStormScore: 0,
      offHoursScore: 0,
    });
    expect(report.flapping.totalProbes).toBe(0);
    expect(report.flapping.maxTransitionsInWindow).toBe(0);
    expect(report.flapping.flappingIndex).toBe(0);
    expect(report.flapping.peakWindowStart).toBeNull();
    expect(report.flapping.peakWindowEnd).toBeNull();
    expect(report.transientNoise.totalIncidents).toBe(0);
    expect(report.transientNoise.meanDurationSeconds).toBeNull();
    expect(report.transientNoise.medianDurationSeconds).toBeNull();
    expect(report.alertStorms.totalClusters).toBe(0);
    expect(report.alertStorms.maxBurstSize).toBe(0);
    expect(report.offHours.offHoursIncidentCount).toBe(0);
    expect(report.recommendations).toHaveLength(1);
    expect(report.recommendations[0]!.code).toBe('MAINTAIN_CURRENT_POLICY');
    assertZeroNonFiniteNumbers(report);
  });

  it('treats a healthy endpoint or a single actionable daytime outage as healthy with zero fatigue penalty', () => {
    const baseMs = new Date('2026-12-23T13:00:00.000Z').getTime();
    const probes: AlertFatigueProbeSample[] = [
      { timestamp: new Date(baseMs), isUp: true },
      { timestamp: new Date(baseMs + 5 * MINUTE_MS), isUp: true },
      { timestamp: new Date(baseMs + 10 * MINUTE_MS), isUp: false },
      { timestamp: new Date(baseMs + 20 * MINUTE_MS), isUp: false },
      { timestamp: new Date(baseMs + 30 * MINUTE_MS), isUp: true },
      { timestamp: new Date(baseMs + 40 * MINUTE_MS), isUp: true },
    ];
    const incidents = [
      makeIncidentRecord({
        id: 'inc-real-outage',
        startedAt: '2026-12-23T13:10:00.000Z',
        durationSeconds: 1200, // 20 min real outage
        acknowledgedAfterSeconds: 60,
        severity: 'CRITICAL',
      }),
    ];

    const report = service.analyze(probes, incidents);

    expect(report.flapping.totalStateTransitions).toBe(2);
    expect(report.flapping.maxTransitionsInWindow).toBe(2);
    expect(report.flapping.flappingIndex).toBe(0);
    expect(report.flapping.isFlapping).toBe(false);
    expect(report.transientNoise.transientCount).toBe(0);
    expect(report.transientNoise.meanDurationSeconds).toBe(1200);
    expect(report.transientNoise.medianDurationSeconds).toBe(1200);
    expect(report.alertStorms.stormClusterCount).toBe(0);
    expect(report.alertStorms.maxBurstSize).toBe(1);
    expect(report.offHours.offHoursIncidentCount).toBe(0);
    expect(report.fatigueScore).toBe(0);
    expect(report.status).toBe('healthy');
    expect(report.recommendations[0]!.code).toBe('MAINTAIN_CURRENT_POLICY');
  });

  it('detects rapid UP<->DOWN flapping storms inside sliding windows and tracks multiple disjoint episodes', () => {
    const baseMs = new Date('2026-12-23T10:00:00.000Z').getTime();
    const probes: AlertFatigueProbeSample[] = [];

    // Episode 1 (10:00 - 10:50): 11 probes alternating UP/DOWN -> 10 transitions inside 60m
    for (let i = 0; i <= 10; i += 1) {
      probes.push({
        timestamp: new Date(baseMs + i * 5 * MINUTE_MS),
        isUp: i % 2 === 0,
      });
    }

    // Quiet gap of 3 hours (steady UP)
    probes.push({ timestamp: new Date(baseMs + 2 * HOUR_MS), isUp: true });
    probes.push({ timestamp: new Date(baseMs + 3 * HOUR_MS), isUp: true });

    // Episode 2 (14:00 - 14:25): 6 probes alternating -> 5 transitions inside 60m
    const ep2Start = baseMs + 4 * HOUR_MS;
    for (let i = 0; i <= 5; i += 1) {
      probes.push({
        timestamp: new Date(ep2Start + i * 5 * MINUTE_MS),
        isUp: i % 2 === 1, // starts DOWN from previous UP -> transition at i=0? wait i=0 isUp=false -> transition!
      });
    }

    const report = service.analyze(probes, [], {
      flapWindowMinutes: 60,
      flapTransitionThreshold: 4,
    });

    expect(report.flapping.totalStateTransitions).toBe(16); // 10 in ep1 + 6 in ep2 (UP->DOWN at ep2[0] plus 5 flips)
    expect(report.flapping.maxTransitionsInWindow).toBe(10);
    expect(report.flapping.flapEpisodeCount).toBe(2);
    expect(report.flapping.flappingIndex).toBe(1);
    expect(report.flapping.isFlapping).toBe(true);
    expect(report.flapping.peakWindowStart).toBe('2026-12-23T10:05:00.000Z');
    expect(report.flapping.peakWindowEnd).toBe('2026-12-23T10:50:00.000Z');
    expect(report.scoreBreakdown.flappingScore).toBe(23.5); // 22 + 1.5 bonus for 2nd episode
    expect(report.status).toBe('elevated');
    expect(
      report.recommendations.some(
        (r) => r.code === 'SUPPRESS_FLAPPING' && r.priority === 'critical'
      )
    ).toBe(true);
    assertZeroNonFiniteNumbers(report);
  });

  it('computes transient noise ratio with exact boundary checks and ignores open incidents', () => {
    const incidents: AlertFatigueIncidentRecord[] = [
      // Transient (exact boundary = 120s, unacknowledged)
      makeIncidentRecord({
        id: 'inc-boundary-120',
        startedAt: '2026-12-23T10:00:00.000Z',
        durationSeconds: 120,
      }),
      // Transient (45s, unacknowledged)
      makeIncidentRecord({
        id: 'inc-fast-45',
        startedAt: '2026-12-23T12:00:00.000Z',
        durationSeconds: 45,
      }),
      // Transient (90s, acknowledged after 30s)
      makeIncidentRecord({
        id: 'inc-ack-90',
        startedAt: '2026-12-23T14:00:00.000Z',
        durationSeconds: 90,
        acknowledgedAfterSeconds: 30,
      }),
      // Non-transient (121s — 1s above threshold)
      makeIncidentRecord({
        id: 'inc-over-121',
        startedAt: '2026-12-23T16:00:00.000Z',
        durationSeconds: 121,
      }),
      // Open incident (must NOT count as transient)
      makeIncidentRecord({
        id: 'inc-open',
        startedAt: '2026-12-23T18:00:00.000Z',
        durationSeconds: null,
        status: 'OPEN',
      }),
    ];

    const report = service.analyze([], incidents, {
      transientThresholdSeconds: 120,
      currentMinConsecutiveFailures: 2,
      currentCooldownSeconds: 30,
    });

    expect(report.transientNoise.totalIncidents).toBe(5);
    expect(report.transientNoise.resolvedIncidents).toBe(4);
    expect(report.transientNoise.openIncidents).toBe(1);
    expect(report.transientNoise.transientCount).toBe(3);
    expect(report.transientNoise.transientRatio).toBe(0.6);
    expect(report.transientNoise.unacknowledgedTransientCount).toBe(2);
    expect(report.transientNoise.transientIncidentIds).toEqual([
      'inc-boundary-120',
      'inc-fast-45',
      'inc-ack-90',
    ]);
    // Resolved durations sorted: [45, 90, 120, 121] -> mean = 94, median = 105
    expect(report.transientNoise.meanDurationSeconds).toBe(94);
    expect(report.transientNoise.medianDurationSeconds).toBe(105);

    const incRec = report.recommendations.find(
      (r) => r.code === 'INCREASE_CONSECUTIVE_FAILURES'
    );
    expect(incRec).toBeDefined();
    expect(incRec!.priority).toBe('high');
    expect(incRec!.suggestedSetting).toEqual({
      parameter: 'minConsecutiveFailures',
      value: 4, // 2 + 2 because ratio >= 0.6
    });

    const cooldownRec = report.recommendations.find(
      (r) => r.code === 'ADD_COOLDOWN_SECONDS'
    );
    expect(cooldownRec).toBeDefined();
    expect(cooldownRec!.suggestedSetting!.value).toBe(300);
  });

  it('clusters alert bursts within burstWindowMinutes, respects exact boundary gaps, and tracks maxBurstSize', () => {
    const incidents: AlertFatigueIncidentRecord[] = [
      // Cluster 1 (storm of 4 incidents, consecutive gaps <= 30m including exact 30m boundary)
      makeIncidentRecord({
        id: 's1-1',
        startedAt: '2026-12-23T09:00:00.000Z',
        durationSeconds: 300,
        severity: 'INFO',
      }),
      makeIncidentRecord({
        id: 's1-2',
        startedAt: '2026-12-23T09:10:00.000Z',
        durationSeconds: 300,
        severity: 'WARNING',
      }),
      makeIncidentRecord({
        id: 's1-3',
        startedAt: '2026-12-23T09:40:00.000Z', // exact 30m gap from s1-2
        durationSeconds: 300,
        severity: 'CRITICAL',
      }),
      makeIncidentRecord({
        id: 's1-4',
        startedAt: '2026-12-23T09:55:00.000Z',
        durationSeconds: 300,
        severity: 'WARNING',
      }),
      // Cluster 2 (31m after s1-4 -> separate cluster of size 2, below minBurstSize=3)
      makeIncidentRecord({
        id: 'pair-1',
        startedAt: '2026-12-23T10:26:00.000Z',
        durationSeconds: 300,
      }),
      makeIncidentRecord({
        id: 'pair-2',
        startedAt: '2026-12-23T10:35:00.000Z',
        durationSeconds: 300,
      }),
      // Cluster 3 (storm of 3 incidents)
      makeIncidentRecord({
        id: 's2-1',
        startedAt: '2026-12-23T15:00:00.000Z',
        durationSeconds: 300,
      }),
      makeIncidentRecord({
        id: 's2-2',
        startedAt: '2026-12-23T15:05:00.000Z',
        durationSeconds: 300,
      }),
      makeIncidentRecord({
        id: 's2-3',
        startedAt: '2026-12-23T15:12:00.000Z',
        durationSeconds: 300,
      }),
    ];

    const report = service.analyze([], incidents, {
      burstWindowMinutes: 30,
      minBurstSize: 3,
    });

    expect(report.alertStorms.totalClusters).toBe(3);
    expect(report.alertStorms.stormClusterCount).toBe(2);
    expect(report.alertStorms.maxBurstSize).toBe(4);
    expect(report.alertStorms.incidentsInStorms).toBe(7);
    expect(report.alertStorms.stormIncidentRatio).toBeCloseTo(7 / 9, 4);
    expect(report.alertStorms.hasAlertStorm).toBe(true);
    expect(report.alertStorms.stormClusters).toHaveLength(2);
    expect(report.alertStorms.stormClusters[0]).toMatchObject({
      clusterId: 'storm-1',
      incidentCount: 4,
      spanMinutes: 55,
      peakSeverity: 'CRITICAL',
      incidentIds: ['s1-1', 's1-2', 's1-3', 's1-4'],
    });
    expect(report.alertStorms.stormClusters[1]).toMatchObject({
      clusterId: 'storm-2',
      incidentCount: 3,
      spanMinutes: 12,
      peakSeverity: 'WARNING',
    });
    expect(
      report.recommendations.some(
        (r) => r.code === 'ENABLE_DEDUPLICATION_WINDOW'
      )
    ).toBe(true);
    expect(
      report.recommendations.some((r) => r.code === 'ADD_COOLDOWN_SECONDS')
    ).toBe(true);
  });

  it('measures off-hours / night-page burden across overnight UTC quiet hours, timezone offsets, and same-day windows', () => {
    const boundaryIncidents: AlertFatigueIncidentRecord[] = [
      // 21:59 UTC -> daytime (outside 22:00-07:00)
      makeIncidentRecord({
        id: 'day-2159',
        startedAt: '2026-12-22T21:59:00.000Z',
        durationSeconds: 600,
      }),
      // 22:00 UTC -> quiet (inclusive start)
      makeIncidentRecord({
        id: 'night-2200',
        startedAt: '2026-12-22T22:00:00.000Z',
        durationSeconds: 600,
        severity: 'CRITICAL',
      }),
      // 02:30 UTC -> quiet
      makeIncidentRecord({
        id: 'night-0230',
        startedAt: '2026-12-23T02:30:00.000Z',
        durationSeconds: 600,
        severity: 'CRITICAL',
      }),
      // 06:59 UTC -> quiet
      makeIncidentRecord({
        id: 'night-0659',
        startedAt: '2026-12-23T06:59:00.000Z',
        durationSeconds: 600,
        severity: 'WARNING',
      }),
      // 07:00 UTC -> daytime (exclusive end)
      makeIncidentRecord({
        id: 'day-0700',
        startedAt: '2026-12-23T07:00:00.000Z',
        durationSeconds: 600,
      }),
    ];

    const utcReport = service.analyze([], boundaryIncidents);
    expect(utcReport.offHours.quietHoursLabel).toBe('22:00-07:00 UTC');
    expect(utcReport.offHours.offHoursIncidentCount).toBe(3);
    expect(utcReport.offHours.offHoursRatio).toBe(0.6);
    expect(utcReport.offHours.criticalOffHoursCount).toBe(2);
    expect(utcReport.offHours.offHoursIncidentIds).toEqual([
      'night-2200',
      'night-0230',
      'night-0659',
    ]);
    expect(
      utcReport.recommendations.some(
        (r) =>
          r.code === 'CONFIGURE_QUIET_HOURS_ROUTING' && r.priority === 'high'
      )
    ).toBe(true);

    // Same incidents shifted to UTC-07:00 (-420m):
    // 21:59 UTC -> 14:59 local (day)
    // 22:00 UTC -> 15:00 local (day)
    // 02:30 UTC -> 19:30 local (day)
    // 06:59 UTC -> 23:59 local (night!)
    // 07:00 UTC -> 00:00 local (night!)
    const mstReport = service.analyze([], boundaryIncidents, {
      timezoneOffsetMinutes: -420,
    });
    expect(mstReport.offHours.quietHoursLabel).toBe('22:00-07:00 UTC-07:00');
    expect(mstReport.offHours.offHoursIncidentCount).toBe(2);
    expect(mstReport.offHours.offHoursIncidentIds).toEqual([
      'night-0659',
      'day-0700',
    ]);

    // Same-day quiet hours window (01:00 - 06:00 UTC): only 02:30 qualifies
    const sameDayReport = service.analyze([], boundaryIncidents, {
      quietHoursStartHour: 1,
      quietHoursEndHour: 6,
    });
    expect(sameDayReport.offHours.offHoursIncidentCount).toBe(1);
    expect(sameDayReport.offHours.offHoursIncidentIds).toEqual(['night-0230']);

    // Equal start & end disables quiet hours completely
    const disabledReport = service.analyze([], boundaryIncidents, {
      quietHoursStartHour: 0,
      quietHoursEndHour: 0,
    });
    expect(disabledReport.offHours.offHoursIncidentCount).toBe(0);
    expect(disabledReport.scoreBreakdown.offHoursScore).toBe(0);
  });

  it('classifies severe compounding flapping, transient storms, and nocturnal pages as burnout_risk', () => {
    const baseMs = new Date('2026-12-23T01:00:00.000Z').getTime();
    const probes: AlertFatigueProbeSample[] = [];
    // 14 rapid UP/DOWN flips inside 40 minutes + second episode 2h later
    for (let i = 0; i <= 12; i += 1) {
      probes.push({
        timestamp: new Date(baseMs + i * 3 * MINUTE_MS),
        isUp: i % 2 === 0,
      });
    }
    for (let i = 0; i <= 6; i += 1) {
      probes.push({
        timestamp: new Date(baseMs + 2 * HOUR_MS + i * 4 * MINUTE_MS),
        isUp: i % 2 === 1,
      });
    }

    // 2 storm clusters of transient CRITICAL night incidents
    const incidents: AlertFatigueIncidentRecord[] = [
      makeIncidentRecord({
        id: 'burn-1',
        startedAt: '2026-12-23T01:05:00.000Z',
        durationSeconds: 45,
        severity: 'CRITICAL',
      }),
      makeIncidentRecord({
        id: 'burn-2',
        startedAt: '2026-12-23T01:12:00.000Z',
        durationSeconds: 60,
        severity: 'CRITICAL',
      }),
      makeIncidentRecord({
        id: 'burn-3',
        startedAt: '2026-12-23T01:20:00.000Z',
        durationSeconds: 50,
        severity: 'CRITICAL',
      }),
      makeIncidentRecord({
        id: 'burn-4',
        startedAt: '2026-12-23T01:28:00.000Z',
        durationSeconds: 30,
        severity: 'CRITICAL',
      }),
      makeIncidentRecord({
        id: 'burn-5',
        startedAt: '2026-12-23T01:36:00.000Z',
        durationSeconds: 40,
        severity: 'CRITICAL',
      }),
      makeIncidentRecord({
        id: 'burn-6',
        startedAt: '2026-12-23T01:44:00.000Z',
        durationSeconds: 55,
        severity: 'CRITICAL',
      }),
      makeIncidentRecord({
        id: 'burn-7',
        startedAt: '2026-12-23T03:05:00.000Z',
        durationSeconds: 40,
        severity: 'CRITICAL',
      }),
      makeIncidentRecord({
        id: 'burn-8',
        startedAt: '2026-12-23T03:12:00.000Z',
        durationSeconds: 50,
        severity: 'CRITICAL',
      }),
      makeIncidentRecord({
        id: 'burn-9',
        startedAt: '2026-12-23T03:20:00.000Z',
        durationSeconds: 35,
        severity: 'CRITICAL',
      }),
    ];

    const report = service.analyze(probes, incidents);

    expect(report.status).toBe('burnout_risk');
    expect(report.fatigueScore).toBeGreaterThanOrEqual(70);
    expect(report.fatigueScore).toBeLessThanOrEqual(100);
    expect(report.scoreBreakdown.flappingScore).toBeGreaterThanOrEqual(22);
    expect(report.scoreBreakdown.transientNoiseScore).toBe(25);
    expect(report.scoreBreakdown.alertStormScore).toBe(25);
    expect(report.scoreBreakdown.offHoursScore).toBe(25);

    const codes = report.recommendations.map((r) => r.code);
    expect(codes).toContain('SUPPRESS_FLAPPING');
    expect(codes).toContain('INCREASE_CONSECUTIVE_FAILURES');
    expect(codes).toContain('ENABLE_DEDUPLICATION_WINDOW');
    expect(codes).toContain('ADD_COOLDOWN_SECONDS');
    expect(codes).toContain('CONFIGURE_QUIET_HOURS_ROUTING');

    // Recommendations must be sorted descending by priority
    const rank = { critical: 4, high: 3, medium: 2, low: 1 };
    for (let i = 1; i < report.recommendations.length; i += 1) {
      expect(rank[report.recommendations[i - 1]!.priority]).toBeGreaterThanOrEqual(
        rank[report.recommendations[i]!.priority]
      );
    }
    expect(report.summary).toContain('burnout_risk');
    assertZeroNonFiniteNumbers(report);
  });

  it('classifies two compounding noise drivers into fatigued tier (45 <= score < 70)', () => {
    // 4 daytime transient incidents inside 1 burst (no flapping, no night pages)
    // Transient = 25, Burst (size 4, 1 storm, 100% ratio) = 10 + 6.5 = 16.5 -> 41.5 (elevated)
    // Add moderate flapping (6 flips in 60m -> index 0.5 -> 11) -> 52.5 (fatigued!)
    const baseMs = new Date('2026-12-23T14:00:00.000Z').getTime();
    const probes: AlertFatigueProbeSample[] = Array.from(
      { length: 7 },
      (_, i) => ({
        timestamp: new Date(baseMs + i * 5 * MINUTE_MS),
        isUp: i % 2 === 0,
      })
    );
    const incidents: AlertFatigueIncidentRecord[] = [
      makeIncidentRecord({
        id: 'f-1',
        startedAt: '2026-12-23T14:05:00.000Z',
        durationSeconds: 30,
      }),
      makeIncidentRecord({
        id: 'f-2',
        startedAt: '2026-12-23T14:15:00.000Z',
        durationSeconds: 45,
      }),
      makeIncidentRecord({
        id: 'f-3',
        startedAt: '2026-12-23T14:25:00.000Z',
        durationSeconds: 50,
      }),
      makeIncidentRecord({
        id: 'f-4',
        startedAt: '2026-12-23T14:35:00.000Z',
        durationSeconds: 60,
      }),
    ];

    const report = service.analyze(probes, incidents);
    expect(report.status).toBe('fatigued');
    expect(report.fatigueScore).toBeGreaterThanOrEqual(45);
    expect(report.fatigueScore).toBeLessThan(70);
  });

  it('handles HealthCheckResult and Incident entity adapters, unsorted records, invalid dates, and negative resolved duration', () => {
    const t0 = new Date('2026-12-23T11:00:00.000Z');
    const checks: HealthCheckResult[] = [
      new HealthCheckResult({
        id: 'c-2',
        endpointId: 'ep-1',
        timestamp: new Date(t0.getTime() + 10 * MINUTE_MS),
        status: HealthStatusVo.DOWN,
        statusCode: 503,
        statusText: 'Down',
        latency: new LatencyBreakdownVo({
          dnsLookupMs: 1,
          tcpConnectMs: 2,
          tlsHandshakeMs: 3,
          ttfbMs: 40,
          contentTransferMs: 0,
          totalMs: 46,
        }),
        failedAssertions: [],
      }),
      new HealthCheckResult({
        id: 'c-1',
        endpointId: 'ep-1',
        timestamp: t0,
        status: HealthStatusVo.HEALTHY,
        statusCode: 200,
        statusText: 'OK',
        latency: new LatencyBreakdownVo({
          dnsLookupMs: 1,
          tcpConnectMs: 2,
          tlsHandshakeMs: 3,
          ttfbMs: 20,
          contentTransferMs: 0,
          totalMs: 26,
        }),
        failedAssertions: [],
      }),
    ];

    const domainIncidents: Incident[] = [
      new Incident({
        id: 'inc-clock-skew',
        endpointId: 'ep-1',
        status: 'RESOLVED',
        severity: 'WARNING',
        startedAt: new Date('2026-12-23T11:10:00.000Z'),
        // Clock skew: resolvedAt earlier than startedAt -> clamped to 0s
        resolvedAt: new Date('2026-12-23T11:09:50.000Z'),
        summary: 'Brief probe blip',
        consecutiveFailures: 3,
      }),
    ];

    const probes = [
      ...AlertFatigueService.fromHealthChecks(checks),
      { timestamp: new Date('invalid-date'), isUp: false },
      { timestamp: new Date(t0.getTime() + 20 * MINUTE_MS), statusCode: 200 },
    ];
    const incidents = [
      ...AlertFatigueService.fromIncidents(domainIncidents),
      {
        id: 'inc-invalid',
        startedAt: new Date('invalid-date'),
        resolvedAt: null,
      },
    ];

    const report = AlertFatigueService.analyze(probes, incidents);
    expect(report.flapping.totalProbes).toBe(4);
    expect(report.flapping.validProbes).toBe(3);
    expect(report.flapping.totalStateTransitions).toBe(2); // HEALTHY -> DOWN -> UP(200)
    expect(report.transientNoise.totalIncidents).toBe(1);
    expect(report.transientNoise.transientCount).toBe(1);
    expect(report.transientNoise.meanDurationSeconds).toBe(0);
    assertZeroNonFiniteNumbers(report);
  });

  it('rejects invalid configuration parameters with clear validation errors', () => {
    expect(() => service.analyze([], [], { flapWindowMinutes: 0 })).toThrow(
      /flapWindowMinutes/
    );
    expect(() =>
      service.analyze([], [], { flapTransitionThreshold: 1 })
    ).toThrow(/flapTransitionThreshold/);
    expect(() =>
      service.analyze([], [], { transientThresholdSeconds: -5 })
    ).toThrow(/transientThresholdSeconds/);
    expect(() => service.analyze([], [], { burstWindowMinutes: 0 })).toThrow(
      /burstWindowMinutes/
    );
    expect(() => service.analyze([], [], { minBurstSize: 1 })).toThrow(
      /minBurstSize/
    );
    expect(() => service.analyze([], [], { quietHoursStartHour: 24 })).toThrow(
      /quietHoursStartHour/
    );
    expect(() => service.analyze([], [], { quietHoursEndHour: -1 })).toThrow(
      /quietHoursEndHour/
    );
    expect(() =>
      service.analyze([], [], { timezoneOffsetMinutes: 900 })
    ).toThrow(/timezoneOffsetMinutes/);
    expect(() =>
      service.analyze([], [], { currentMinConsecutiveFailures: 0 })
    ).toThrow(/currentMinConsecutiveFailures/);
    expect(() =>
      service.analyze([], [], { currentCooldownSeconds: -1 })
    ).toThrow(/currentCooldownSeconds/);
    expect(() =>
      service.analyze([], [], { now: new Date('invalid') })
    ).toThrow(/now/);
  });
});
