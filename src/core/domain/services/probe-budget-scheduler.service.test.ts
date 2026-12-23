import { describe, expect, it } from 'vitest';
import { Endpoint } from '../entities/endpoint.entity';
import { Incident } from '../entities/incident.entity';
import { MaintenanceWindow } from '../entities/maintenance-window.entity';
import { HttpMethodVo } from '../value-objects/http-method.vo';
import { UrlVo } from '../value-objects/url.vo';
import { CircuitBreakerDecision } from './endpoint-circuit-breaker.service';
import { MultiWindowBurnReport } from './multi-window-burn-rate.service';
import {
  DEFAULT_PROBE_REGIONS,
  ProbeBudgetSchedulerService,
  ProbeScheduleTargetInput,
} from './probe-budget-scheduler.service';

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

function makeTarget(
  overrides: Partial<ProbeScheduleTargetInput> = {}
): ProbeScheduleTargetInput {
  return {
    endpointId: 'ep-orders',
    name: 'Orders API',
    targetUrl: 'https://orders.pulsetrack.internal/health',
    baseIntervalSeconds: 30,
    isActive: true,
    ...overrides,
  };
}

describe('ProbeBudgetSchedulerService', () => {
  const service = new ProbeBudgetSchedulerService();
  const fixedNow = new Date('2026-12-23T14:00:00.000Z');

  it('handles an empty fleet cleanly with zero non-finite values', () => {
    const report = service.scheduleFleet([], { now: fixedNow });

    expect(report.evaluatedAt).toBe('2026-12-23T14:00:00.000Z');
    expect(report.totalEndpoints).toBe(0);
    expect(report.activeEndpoints).toBe(0);
    expect(report.saturatedHostsCount).toBe(0);
    expect(report.endpoints).toEqual([]);
    expect(report.hostBudgets).toEqual([]);
    expect(report.fleetBurstMetrics.unjitteredPeakProbesPerSecond).toBe(0);
    expect(report.fleetBurstMetrics.scheduledPeakProbesPerSecond).toBe(0);
    expect(report.fleetBurstMetrics.minInterProbeGapSeconds).toBeNull();
    assertZeroNonFiniteNumbers(report);
  });

  it('suspends paused/inactive endpoints and excludes them from host budget consumption', () => {
    const active = makeTarget({
      endpointId: 'ep-active',
      targetUrl: 'https://edge.pulsetrack.internal/health',
      baseIntervalSeconds: 20,
      regions: ['us-east-1', 'eu-central-1'],
    });
    const paused = makeTarget({
      endpointId: 'ep-paused',
      targetUrl: 'https://edge.pulsetrack.internal/legacy',
      baseIntervalSeconds: 10,
      isActive: false,
    });

    const report = service.scheduleFleet([active, paused], { now: fixedNow });
    const pausedSchedule = report.endpoints.find(
      (e) => e.endpointId === 'ep-paused'
    )!;
    const hostSummary = report.hostBudgets[0]!;

    expect(pausedSchedule.cadence.mode).toBe('PAUSED');
    expect(pausedSchedule.cadence.strategy).toBe('SUSPENDED');
    expect(pausedSchedule.cadence.desiredIntervalSeconds).toBeNull();
    expect(pausedSchedule.cadence.effectiveIntervalSeconds).toBeNull();
    expect(pausedSchedule.cadence.cadenceMultiplier).toBe(0);
    expect(pausedSchedule.rateBudget.allocatedRps).toBe(0);
    expect(pausedSchedule.rateBudget.allocatedProbesPerHour).toBe(0);
    expect(pausedSchedule.totalSlots).toBe(0);
    expect(pausedSchedule.slots).toEqual([]);
    expect(pausedSchedule.nextProbeAt).toBeNull();
    expect(hostSummary.endpointCount).toBe(2);
    expect(hostSummary.activeEndpointCount).toBe(1);
    expect(hostSummary.totalAllocatedRps).toBeCloseTo(2 / 20, 4);
    assertZeroNonFiniteNumbers(report);
  });

  it('disperses multi-region and multi-shard slots deterministically and eliminates thundering-herd spikes', () => {
    const target = makeTarget({
      endpointId: 'ep-core-gw',
      baseIntervalSeconds: 40,
      regions: DEFAULT_PROBE_REGIONS,
      shardCount: 2, // 4 regions x 2 shards = 8 slots
    });

    const first = service.scheduleEndpoint(target, { now: fixedNow });
    const second = service.scheduleEndpoint(target, { now: fixedNow });

    // Deterministic across repeated invocations
    expect(first).toEqual(second);
    expect(first.totalSlots).toBe(8);
    expect(first.slots).toHaveLength(8);
    expect(first.cadence.mode).toBe('NOMINAL');
    expect(first.cadence.strategy).toBe('STANDARD_DISPERSED');
    expect(first.nextProbeAt).toBe(first.slots[0]!.nextRunAt);

    // Every slot must stay within [0, effectiveIntervalSeconds) and have delay >= 0
    for (const slot of first.slots) {
      expect(slot.phaseOffsetSeconds).toBeGreaterThanOrEqual(0);
      expect(slot.phaseOffsetSeconds).toBeLessThan(40);
      expect(slot.delayFromNowMs).toBeGreaterThanOrEqual(0);
      expect(slot.delayFromNowMs).toBeLessThanOrEqual(40_000);
    }

    // Slots must be monotonically ordered by delayFromNowMs
    for (let i = 1; i < first.slots.length; i += 1) {
      expect(first.slots[i]!.delayFromNowMs).toBeGreaterThanOrEqual(
        first.slots[i - 1]!.delayFromNowMs
      );
    }

    // Unjittered baseline fires all 8 probes at t=0; dispersed schedule fires 1 probe per ~5s
    expect(first.burstMetrics.unjitteredPeakProbesPerSecond).toBe(8);
    expect(first.burstMetrics.scheduledPeakProbesPerSecond).toBe(1);
    expect(first.burstMetrics.burstReductionCount).toBe(7);
    expect(first.burstMetrics.burstReductionRatio).toBe(0.875);
    expect(first.burstMetrics.burstReductionPercent).toBe(87.5);
    expect(first.burstMetrics.minInterProbeGapSeconds).toBeGreaterThan(1);
    expect(first.burstMetrics.meanInterProbeGapSeconds).toBe(5);
    assertZeroNonFiniteNumbers(first);
  });

  it('produces exact uniform spacing when jitterRatio is 0 and preserves permutation invariance across peers', () => {
    const epA = makeTarget({
      endpointId: 'ep-alpha',
      targetUrl: 'https://shared.pulsetrack.internal/a',
      baseIntervalSeconds: 24,
      regions: ['us-east-1', 'eu-central-1', 'ap-southeast-1'],
    });
    const epB = makeTarget({
      endpointId: 'ep-beta',
      targetUrl: 'https://shared.pulsetrack.internal/b',
      baseIntervalSeconds: 24,
      regions: ['us-east-1', 'eu-central-1', 'ap-southeast-1'],
    });
    const epC = makeTarget({
      endpointId: 'ep-gamma',
      targetUrl: 'https://shared.pulsetrack.internal/c',
      baseIntervalSeconds: 24,
      regions: ['us-east-1', 'eu-central-1', 'ap-southeast-1'],
    });

    const reportOrder1 = service.scheduleFleet([epA, epB, epC], {
      jitterRatio: 0,
      now: fixedNow,
    });
    const reportOrder2 = service.scheduleFleet([epC, epA, epB], {
      jitterRatio: 0,
      now: fixedNow,
    });

    const a1 = reportOrder1.endpoints.find((e) => e.endpointId === 'ep-alpha')!;
    const a2 = reportOrder2.endpoints.find((e) => e.endpointId === 'ep-alpha')!;
    const b1 = reportOrder1.endpoints.find((e) => e.endpointId === 'ep-beta')!;
    const b2 = reportOrder2.endpoints.find((e) => e.endpointId === 'ep-beta')!;

    expect(a1.slots).toEqual(a2.slots);
    expect(b1.slots).toEqual(b2.slots);

    // 3 endpoints x 3 regions = 9 probes/cycle; unjittered peak is 9, staggered peak <= 2
    expect(reportOrder1.fleetBurstMetrics.unjitteredPeakProbesPerSecond).toBe(9);
    expect(
      reportOrder1.fleetBurstMetrics.scheduledPeakProbesPerSecond
    ).toBeLessThanOrEqual(2);
    expect(
      reportOrder1.fleetBurstMetrics.burstReductionPercent
    ).toBeGreaterThanOrEqual(75);
    expect(a1.burstMetrics.minInterProbeGapSeconds).toBeCloseTo(8, 2);
  });

  it('enforces strict per-host RPS and hourly rate-budget caps without overshoot', () => {
    const target = makeTarget({
      endpointId: 'ep-rate-capped',
      baseIntervalSeconds: 10,
      regions: ['us-east-1', 'eu-central-1', 'ap-southeast-1', 'sa-east-1'], // 4 slots -> desired 0.4 RPS (1440/hr)
    });

    // Hourly cap 720 probes/hr (= 0.2 RPS) is tighter than maxHostRps = 1
    const scheduled = service.scheduleEndpoint(target, {
      maxHostRps: 1,
      maxHostProbesPerHour: 720,
      now: fixedNow,
    });

    expect(scheduled.cadence.mode).toBe('RATE_BUDGET_CLAMPED');
    expect(scheduled.cadence.strategy).toBe('THROTTLED_BY_BUDGET');
    expect(scheduled.rateBudget.wasBudgetClamped).toBe(true);
    expect(scheduled.rateBudget.hostMaxRpsCap).toBe(0.2);
    expect(scheduled.rateBudget.hostMaxHourlyCap).toBe(720);
    expect(scheduled.rateBudget.desiredRps).toBe(0.4);
    expect(scheduled.cadence.effectiveIntervalSeconds).toBeGreaterThanOrEqual(
      20
    );
    expect(scheduled.rateBudget.allocatedRps).toBeLessThanOrEqual(0.2);
    expect(scheduled.rateBudget.allocatedProbesPerHour).toBeLessThanOrEqual(
      720
    );
    expect(scheduled.rateBudget.budgetClampFactor).toBeCloseTo(0.5, 2);
  });

  it('uses priority-weighted water-filling under multi-endpoint host saturation while isolating distinct hosts', () => {
    const criticalEp = makeTarget({
      endpointId: 'ep-critical',
      targetUrl: 'https://payments.pulsetrack.internal/charge',
      baseIntervalSeconds: 20, // desired under CRITICAL (0.25x): 5s -> 2 slots / 5s = 0.4 RPS
      regions: ['us-east-1', 'eu-central-1'],
      openIncidents: 1,
      highestIncidentSeverity: 'CRITICAL',
    });
    const nominalEp = makeTarget({
      endpointId: 'ep-nominal',
      targetUrl: 'https://payments.pulsetrack.internal/catalog',
      baseIntervalSeconds: 10, // desired nominal: 10s -> 2 slots / 10s = 0.2 RPS
      regions: ['us-east-1', 'eu-central-1'],
    });
    const isolatedHostEp = makeTarget({
      endpointId: 'ep-isolated',
      targetUrl: 'https://auth.pulsetrack.internal/verify',
      baseIntervalSeconds: 10, // 2 slots / 10s = 0.2 RPS on separate host
      regions: ['us-east-1', 'eu-central-1'],
    });

    // Total desired on payments host = 0.4 + 0.2 = 0.6 RPS; cap = 0.35 RPS
    const report = service.scheduleFleet(
      [criticalEp, nominalEp, isolatedHostEp],
      {
        maxHostRps: 0.35,
        maxHostProbesPerHour: 10_000,
        now: fixedNow,
      }
    );

    const criticalSched = report.endpoints.find(
      (e) => e.endpointId === 'ep-critical'
    )!;
    const nominalSched = report.endpoints.find(
      (e) => e.endpointId === 'ep-nominal'
    )!;
    const isolatedSched = report.endpoints.find(
      (e) => e.endpointId === 'ep-isolated'
    )!;

    const paymentsHostBudget = report.hostBudgets.find(
      (h) => h.host === 'payments.pulsetrack.internal'
    )!;
    const authHostBudget = report.hostBudgets.find(
      (h) => h.host === 'auth.pulsetrack.internal'
    )!;

    expect(paymentsHostBudget.isSaturated).toBe(true);
    expect(paymentsHostBudget.totalAllocatedRps).toBeLessThanOrEqual(0.35);
    expect(criticalSched.cadence.mode).toBe('INCIDENT_TIGHTENED');
    expect(criticalSched.cadence.strategy).toBe('THROTTLED_BY_BUDGET');
    expect(criticalSched.rateBudget.wasBudgetClamped).toBe(true);
    expect(nominalSched.rateBudget.wasBudgetClamped).toBe(true);

    // Critical endpoint preserves a strictly higher retention ratio than nominal peer
    expect(criticalSched.rateBudget.budgetClampFactor).toBeGreaterThan(
      nominalSched.rateBudget.budgetClampFactor
    );

    // Separate host is completely unaffected by payments host saturation
    expect(authHostBudget.isSaturated).toBe(false);
    expect(isolatedSched.rateBudget.wasBudgetClamped).toBe(false);
    expect(isolatedSched.cadence.effectiveIntervalSeconds).toBe(10);
    expect(report.saturatedHostsCount).toBe(1);
    assertZeroNonFiniteNumbers(report);
  });

  it('tightens probe cadence under open incidents and accelerated burn-rate alerts with minIntervalSeconds safety floor', () => {
    const warningIncidentEp = makeTarget({
      endpointId: 'ep-warn-inc',
      baseIntervalSeconds: 60,
      openIncidents: 1,
      highestIncidentSeverity: 'WARNING',
    });
    const criticalIncidentEp = makeTarget({
      endpointId: 'ep-crit-inc',
      baseIntervalSeconds: 12,
      openIncidents: 2,
      highestIncidentSeverity: 'CRITICAL',
    });
    const burnRateEp = makeTarget({
      endpointId: 'ep-burn',
      baseIntervalSeconds: 60,
      burnRate: 15.2,
      isBurnFiring: true,
    });

    const warnSched = service.scheduleEndpoint(warningIncidentEp, {
      now: fixedNow,
    });
    const critSched = service.scheduleEndpoint(criticalIncidentEp, {
      minIntervalSeconds: 5,
      now: fixedNow,
    });
    const burnSched = service.scheduleEndpoint(burnRateEp, { now: fixedNow });

    expect(warnSched.cadence.mode).toBe('INCIDENT_TIGHTENED');
    expect(warnSched.cadence.strategy).toBe('ACTIVE_HIGH_FREQUENCY');
    expect(warnSched.cadence.priorityTier).toBe('high');
    expect(warnSched.cadence.effectiveIntervalSeconds).toBe(30); // 60 * 0.5

    // 12 * 0.25 = 3s -> clamped up to safe floor 5s
    expect(critSched.cadence.mode).toBe('INCIDENT_TIGHTENED');
    expect(critSched.cadence.priorityTier).toBe('critical');
    expect(critSched.cadence.effectiveIntervalSeconds).toBe(5);
    expect(
      critSched.cadence.reasons.some((r) => r.includes('minimum safe floor'))
    ).toBe(true);

    // 60 * 0.33 = 19.8s
    expect(burnSched.cadence.mode).toBe('BURN_RATE_TIGHTENED');
    expect(burnSched.cadence.priorityTier).toBe('critical');
    expect(burnSched.cadence.effectiveIntervalSeconds).toBe(19.8);

    // When burn-rate tightening (0.33x) is stricter than WARNING incident (0.5x), burn-rate wins and notes concurrent incident
    const comboSched = service.scheduleEndpoint(
      makeTarget({
        endpointId: 'ep-combo',
        baseIntervalSeconds: 60,
        openIncidents: 1,
        highestIncidentSeverity: 'WARNING',
        burnRate: 20,
        isBurnFiring: true,
        regions: ['us-east-1'],
        shardCount: 1,
      }),
      { now: fixedNow }
    );
    expect(comboSched.cadence.mode).toBe('BURN_RATE_TIGHTENED');
    expect(comboSched.cadence.effectiveIntervalSeconds).toBe(19.8);
    expect(
      comboSched.cadence.reasons.some((r) =>
        r.includes('Concurrent open incident')
      )
    ).toBe(true);
    expect(comboSched.burstMetrics.minInterProbeGapSeconds).toBe(19.8);
    expect(comboSched.burstMetrics.burstReductionCount).toBe(0);
  });

  it('applies backoff relaxation for OPEN circuit breakers, canary pacing for HALF_OPEN, and maintenance precedence over incidents', () => {
    const openCircuitEp = makeTarget({
      endpointId: 'ep-open-cb',
      baseIntervalSeconds: 30,
      circuitState: 'OPEN',
      openIncidents: 1, // OPEN breaker suppresses aggressive hammering
      highestIncidentSeverity: 'CRITICAL',
    });
    const halfOpenEp = makeTarget({
      endpointId: 'ep-half-open-cb',
      baseIntervalSeconds: 30,
      circuitState: 'HALF_OPEN',
    });
    const maintenanceEp = makeTarget({
      endpointId: 'ep-maint',
      baseIntervalSeconds: 300,
      inMaintenanceWindow: true,
      maintenanceEndsAt: new Date('2026-12-23T16:00:00.000Z'),
      openIncidents: 2,
      highestIncidentSeverity: 'CRITICAL',
      burnRate: 20,
      isBurnFiring: true,
      circuitState: 'OPEN',
    });

    const openSched = service.scheduleEndpoint(openCircuitEp, { now: fixedNow });
    const halfOpenSched = service.scheduleEndpoint(halfOpenEp, {
      now: fixedNow,
    });
    const maintSched = service.scheduleEndpoint(maintenanceEp, {
      maxIntervalSeconds: 900,
      now: fixedNow,
    });

    expect(openSched.cadence.mode).toBe('CIRCUIT_OPEN_BACKOFF');
    expect(openSched.cadence.strategy).toBe('BACKOFF_RELAXED');
    expect(openSched.cadence.effectiveIntervalSeconds).toBe(90); // 30 * 3

    expect(halfOpenSched.cadence.mode).toBe('CIRCUIT_HALF_OPEN_CANARY');
    expect(halfOpenSched.cadence.effectiveIntervalSeconds).toBe(45); // 30 * 1.5

    // Maintenance overrides open incidents, burn-rate alerts, and circuit breaker, capped at 900s
    expect(maintSched.cadence.mode).toBe('MAINTENANCE_BACKOFF');
    expect(maintSched.cadence.strategy).toBe('BACKOFF_RELAXED');
    expect(maintSched.cadence.effectiveIntervalSeconds).toBe(900); // 300 * 4 = 1200 -> capped at 900
    expect(
      maintSched.cadence.reasons.some((r) =>
        r.includes('2026-12-23T16:00:00.000Z')
      )
    ).toBe(true);
    expect(
      maintSched.cadence.reasons.some((r) => r.includes('maximum ceiling'))
    ).toBe(true);
  });

  it('adapts domain entities via ProbeBudgetSchedulerService.fromEndpointEntity', () => {
    const endpoint = new Endpoint({
      id: 'ep-domain-1',
      name: 'Auth Service',
      url: new UrlVo('https://auth.pulsetrack.internal/health'),
      method: new HttpMethodVo('GET'),
      intervalSeconds: 30,
      timeoutMs: 3000,
      expectedStatusCodes: [200],
      assertions: [],
      isActive: true,
      tags: ['tier-0'],
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-01T00:00:00Z'),
    });

    const openIncident = new Incident({
      id: 'inc-open-1',
      endpointId: endpoint.id,
      status: 'OPEN',
      severity: 'CRITICAL',
      startedAt: new Date('2026-12-23T13:50:00Z'),
      summary: '503 upstream failure',
      consecutiveFailures: 4,
    });
    const resolvedIncident = new Incident({
      id: 'inc-closed-1',
      endpointId: endpoint.id,
      status: 'RESOLVED',
      severity: 'CRITICAL',
      startedAt: new Date('2026-12-23T10:00:00Z'),
      resolvedAt: new Date('2026-12-23T10:05:00Z'),
      summary: 'Earlier glitch',
      consecutiveFailures: 2,
    });

    const maintWindow = new MaintenanceWindow({
      id: 'mw-1',
      title: 'DB Migration',
      startTime: new Date('2026-12-23T15:00:00Z'),
      endTime: new Date('2026-12-23T16:00:00Z'),
      affectedEndpoints: [endpoint.id],
    });

    const burnReport = {
      evaluatedAt: fixedNow.toISOString(),
      targetSloPercentage: 99.9,
      allowedErrorRate: 0.001,
      isFiring: true,
      highestFiringTier: 'PAGE_FAST',
      highestSeverity: 'CRITICAL',
      estimatedExhaustionHours: 2.0,
      summary: 'Fast burn firing',
      tiers: [
        {
          tier: 'PAGE_FAST',
          severity: 'CRITICAL',
          thresholdMultiplier: 14.4,
          longWindow: {
            windowMinutes: 60,
            totalSamples: 20,
            healthySamples: 19,
            degradedSamples: 0,
            downSamples: 1,
            weightedFailures: 1,
            observedErrorRate: 0.05,
            burnRate: 50,
            budgetConsumedPercent: 2,
          },
          shortWindow: {
            windowMinutes: 5,
            totalSamples: 5,
            healthySamples: 4,
            degradedSamples: 0,
            downSamples: 1,
            weightedFailures: 1,
            observedErrorRate: 0.2,
            burnRate: 200,
            budgetConsumedPercent: 1,
          },
          hasSufficientQuorum: true,
          isLongWindowBreached: true,
          isShortWindowBreached: true,
          isFiring: true,
          description: 'Fast burn',
        },
      ],
    } as unknown as MultiWindowBurnReport;

    const circuitDecision = {
      state: 'HALF_OPEN',
    } as unknown as CircuitBreakerDecision;

    // At 14:00Z maintenance is NOT active; open incident + burn are active
    const targetInput = ProbeBudgetSchedulerService.fromEndpointEntity({
      endpoint,
      incidents: [openIncident, resolvedIncident],
      maintenanceWindows: [maintWindow],
      burnReport,
      now: fixedNow,
    });
    expect(targetInput.openIncidents).toBe(1);
    expect(targetInput.highestIncidentSeverity).toBe('CRITICAL');
    expect(targetInput.inMaintenanceWindow).toBe(false);
    expect(targetInput.isBurnFiring).toBe(true);
    expect(targetInput.burnRate).toBe(200);

    // At 15:30Z maintenance IS active and circuit decision can be supplied
    const maintTargetInput = ProbeBudgetSchedulerService.fromEndpointEntity({
      endpoint,
      incidents: [openIncident],
      maintenanceWindows: [maintWindow],
      circuitDecision,
      now: new Date('2026-12-23T15:30:00Z'),
    });
    expect(maintTargetInput.inMaintenanceWindow).toBe(true);
    expect(maintTargetInput.maintenanceEndsAt?.toISOString()).toBe(
      '2026-12-23T16:00:00.000Z'
    );
    expect(maintTargetInput.circuitState).toBe('HALF_OPEN');
  });

  it('rejects invalid scheduler configurations and malformed targets with descriptive errors', () => {
    expect(() =>
      service.scheduleFleet([makeTarget({ endpointId: '   ' })])
    ).toThrow(/endpointId/i);

    expect(() =>
      service.scheduleFleet([
        makeTarget({ endpointId: 'dup-1' }),
        makeTarget({ endpointId: 'dup-1' }),
      ])
    ).toThrow(/Duplicate endpointId/i);

    expect(() =>
      service.scheduleFleet([makeTarget({ targetUrl: 'not-a-valid-url' })])
    ).toThrow(/Invalid targetUrl/i);

    expect(() =>
      service.scheduleFleet([makeTarget({ baseIntervalSeconds: 0 })])
    ).toThrow(/baseIntervalSeconds/i);

    expect(() =>
      service.scheduleFleet([makeTarget()], { regions: [] })
    ).toThrow(/regions/i);

    expect(() =>
      service.scheduleFleet([makeTarget()], { shardCount: 0 })
    ).toThrow(/shardCount/i);

    expect(() =>
      service.scheduleFleet([makeTarget()], { maxHostRps: -1 })
    ).toThrow(/maxHostRps/i);

    expect(() =>
      service.scheduleFleet([makeTarget()], { maxHostProbesPerHour: 0 })
    ).toThrow(/maxHostProbesPerHour/i);

    expect(() =>
      service.scheduleFleet([makeTarget()], { jitterRatio: 1.5 })
    ).toThrow(/jitterRatio/i);

    expect(() =>
      service.scheduleFleet([makeTarget()], { now: new Date('invalid') })
    ).toThrow(/now/i);

    expect(() =>
      service.scheduleFleet([makeTarget()], {
        burnRateTightenThreshold: 10,
        burnRateCriticalThreshold: 5,
      })
    ).toThrow(/burnRateCriticalThreshold/i);
  });
});
