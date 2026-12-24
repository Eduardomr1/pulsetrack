import { describe, expect, it } from 'vitest';
import { Incident } from '../entities/incident.entity';
import { MaintenanceWindow } from '../entities/maintenance-window.entity';
import { MultiWindowBurnReport } from './multi-window-burn-rate.service';
import {
  countOpenIncidentsBySeverity,
  determineRequiredOverrideApprovals,
  estimateBudgetUnfreezeEtaMinutes,
  projectMultiWindowBurnExhaustion,
  ReleaseFreezePolicyService,
} from './release-freeze-policy.service';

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

describe('ReleaseFreezePolicyService', () => {
  const fixedNow = new Date('2026-12-24T12:00:00.000Z');
  const service = new ReleaseFreezePolicyService();

  it('returns ALLOW with ALL_GATES_HEALTHY and zero approvals when all reliability gates pass', () => {
    const report = service.evaluate({
      endpointId: 'ep-checkout',
      evaluationTime: fixedNow,
      remainingBudgetPct: 92.5,
      burnInput: {
        fastBurnRate: 0.4,
        slowBurnRate: 0.3,
        sustainedBurnRate: 0.25,
      },
      openIncidents: { critical: 0, major: 0, minor: 0 },
      circuitState: 'CLOSED',
    });

    expect(report.posture).toBe('ALLOW');
    expect(report.deploymentAllowed).toBe(true);
    expect(report.canaryRequired).toBe(false);
    expect(report.freezeActive).toBe(false);
    expect(report.estimatedUnfreezeEtaMinutes).toBe(0);
    expect(report.overridePolicy.requiredApprovalCount).toBe(0);
    expect(report.overridePolicy.requiredApprovals).toEqual([]);
    expect(report.rationaleCodes).toEqual(['ALL_GATES_HEALTHY']);
    assertZeroNonFiniteNumbers(report);
  });

  it('evaluates remaining error-budget bands across ALLOW, CANARY_ONLY, and FREEZE boundaries', () => {
    const cautionReport = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 18,
    });
    expect(cautionReport.posture).toBe('CANARY_ONLY');
    expect(cautionReport.canaryRequired).toBe(true);
    expect(cautionReport.estimatedUnfreezeEtaMinutes).toBe(0);
    expect(cautionReport.rationaleCodes).toContain('ERROR_BUDGET_CAUTION_BUFFER');

    const frozenReport = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 8,
    });
    expect(frozenReport.posture).toBe('FREEZE');
    expect(frozenReport.freezeActive).toBe(true);
    expect(frozenReport.deploymentAllowed).toBe(false);
    expect(frozenReport.rationaleCodes).toContain('ERROR_BUDGET_BELOW_THRESHOLD');

    const exhaustedReport = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 0,
    });
    expect(exhaustedReport.posture).toBe('FREEZE');
    expect(exhaustedReport.rationaleCodes).toContain('ERROR_BUDGET_EXHAUSTED');

    // Explicit minRemainingBudgetPct boundary: exact equality allows, strictly below freezes
    const exactBoundary = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 30,
      policy: { minRemainingBudgetPct: 30 },
    });
    expect(exactBoundary.posture).toBe('ALLOW');

    const belowCustomBoundary = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 29.5,
      policy: { minRemainingBudgetPct: 30 },
    });
    expect(belowCustomBoundary.posture).toBe('FREEZE');
  });

  it('projects multi-window burn-rate exhaustion and avoids reset-lag false freezes when short windows recover', () => {
    const fastFreeze = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 80,
      burnInput: {
        fastBurnRate: 18,
        slowBurnRate: 7.5,
        isFastBurnFiring: true,
      },
    });
    expect(fastFreeze.posture).toBe('FREEZE');
    expect(fastFreeze.burnProjection.isFastBurnFiring).toBe(true);
    expect(fastFreeze.burnProjection.projectedExhaustionHours).toBe(32); // 0.8 * 720 / 18
    expect(fastFreeze.rationaleCodes).toContain('MULTI_WINDOW_BURN_FAST_FIRING');

    const imminentFreeze = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 50,
      burnInput: {
        fastBurnRate: 10,
        slowBurnRate: 10,
        estimatedExhaustionHours: 4.5,
      },
    });
    expect(imminentFreeze.posture).toBe('FREEZE');
    expect(imminentFreeze.rationaleCodes).toContain('IMMINENT_BUDGET_EXHAUSTION');

    // MultiWindowBurnReport where long window still shows elevated historical errors,
    // but short confirmation windows have already recovered to 0 (isFiring = false)
    const recoveredBurnReport: MultiWindowBurnReport = {
      evaluatedAt: fixedNow.toISOString(),
      targetSloPercentage: 99.9,
      allowedErrorRate: 0.001,
      isFiring: false,
      highestFiringTier: null,
      highestSeverity: null,
      estimatedExhaustionHours: 48,
      summary: 'Recovered',
      tiers: [
        {
          tier: 'PAGE_FAST',
          severity: 'CRITICAL',
          thresholdMultiplier: 14.4,
          longWindow: {
            windowMinutes: 60,
            totalSamples: 60,
            healthySamples: 59,
            degradedSamples: 0,
            downSamples: 1,
            weightedFailures: 1,
            observedErrorRate: 0.0167,
            burnRate: 16.67,
            budgetConsumedPercent: 2.31,
          },
          shortWindow: {
            windowMinutes: 5,
            totalSamples: 5,
            healthySamples: 5,
            degradedSamples: 0,
            downSamples: 0,
            weightedFailures: 0,
            observedErrorRate: 0,
            burnRate: 0,
            budgetConsumedPercent: 0,
          },
          hasSufficientQuorum: true,
          isLongWindowBreached: true,
          isShortWindowBreached: false,
          isFiring: false,
          description: 'Fast burn',
        },
      ],
    };

    const projection = projectMultiWindowBurnExhaustion({
      remainingBudgetPct: 75,
      sloWindowDays: 30,
      burnReport: recoveredBurnReport,
      fastBurnFreezeThreshold: 14.4,
      slowBurnFreezeThreshold: 6,
    });
    expect(projection.isFastBurnFiring).toBe(false);
    expect(projection.projectedExhaustionHours).toBeNull();
  });

  it('normalizes open incidents (CRITICAL/MAJOR/MINOR & CRITICAL/WARNING/INFO) and ignores resolved/other endpoints', () => {
    const incidents: Incident[] = [
      new Incident({
        id: 'inc-crit',
        endpointId: 'ep-api',
        status: 'INVESTIGATING',
        severity: 'CRITICAL',
        startedAt: new Date('2026-12-24T11:30:00Z'),
        summary: '503 outage',
        consecutiveFailures: 4,
      }),
      new Incident({
        id: 'inc-warn',
        endpointId: 'ep-api',
        status: 'OPEN',
        severity: 'WARNING',
        startedAt: new Date('2026-12-24T11:40:00Z'),
        summary: 'Elevated p95',
        consecutiveFailures: 2,
      }),
      new Incident({
        id: 'inc-resolved',
        endpointId: 'ep-api',
        status: 'RESOLVED',
        severity: 'CRITICAL',
        startedAt: new Date('2026-12-24T09:00:00Z'),
        resolvedAt: new Date('2026-12-24T09:10:00Z'),
        summary: 'Old incident',
        consecutiveFailures: 3,
      }),
      new Incident({
        id: 'inc-other-ep',
        endpointId: 'ep-other',
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: new Date('2026-12-24T11:00:00Z'),
        summary: 'Unrelated endpoint',
        consecutiveFailures: 3,
      }),
    ];

    const counts = countOpenIncidentsBySeverity(incidents, 'ep-api');
    expect(counts.critical).toBe(1);
    expect(counts.major).toBe(1);
    expect(counts.minor).toBe(0);
    expect(counts.total).toBe(2);
    expect(counts.blockingIncidentIds).toEqual(['inc-crit', 'inc-warn']);

    const majorOnly = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 90,
      openIncidents: { critical: 0, major: 1, minor: 0 },
    });
    expect(majorOnly.posture).toBe('CANARY_ONLY');
    expect(majorOnly.rationaleCodes).toContain('OPEN_MAJOR_INCIDENT');
    expect(majorOnly.overridePolicy.requiredApprovalCount).toBe(1);

    const minorBurst = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 90,
      openIncidents: { critical: 0, major: 0, minor: 3 },
    });
    expect(minorBurst.posture).toBe('CANARY_ONLY');
    expect(minorBurst.rationaleCodes).toContain('OPEN_MINOR_INCIDENTS_ELEVATED');
  });

  it('enforces circuit-breaker OPEN freeze with cooldown ETA and HALF_OPEN canary gating', () => {
    const openReport = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 85,
      circuitState: 'OPEN',
      circuitCooldownRemainingSeconds: 150,
    });
    expect(openReport.posture).toBe('FREEZE');
    expect(openReport.rationaleCodes).toContain('CIRCUIT_BREAKER_OPEN');
    expect(openReport.estimatedUnfreezeEtaMinutes).toBe(3);
    expect(
      openReport.overridePolicy.requiredApprovals.some(
        (a) => a.role === 'INCIDENT_COMMANDER'
      )
    ).toBe(true);

    const halfOpenReport = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 85,
      circuitState: 'HALF_OPEN',
    });
    expect(halfOpenReport.posture).toBe('CANARY_ONLY');
    expect(halfOpenReport.rationaleCodes).toContain('CIRCUIT_BREAKER_HALF_OPEN');
  });

  it('applies active maintenance suppression to operational trips while preserving unsuppressed hold option', () => {
    const mw = new MaintenanceWindow({
      id: 'mw-db-upgrade',
      title: 'Primary DB minor patch',
      startTime: new Date('2026-12-24T11:30:00Z'),
      endTime: new Date('2026-12-24T13:00:00Z'),
      affectedEndpoints: ['ep-api'],
    });

    const suppressed = service.evaluate({
      endpointId: 'ep-api',
      evaluationTime: fixedNow,
      remainingBudgetPct: 88,
      burnInput: { fastBurnRate: 25, isFastBurnFiring: true },
      openIncidents: { critical: 0, major: 1, minor: 2 },
      circuitState: 'OPEN',
      maintenanceWindows: [mw],
    });

    expect(suppressed.posture).toBe('ALLOW');
    expect(suppressed.maintenanceStatus.inActiveMaintenanceWindow).toBe(true);
    expect(suppressed.maintenanceStatus.suppressionApplied).toBe(true);
    expect(suppressed.maintenanceStatus.activeWindowIds).toEqual(['mw-db-upgrade']);
    expect(suppressed.maintenanceStatus.maintenanceEndsAt).toBe(
      '2026-12-24T13:00:00.000Z'
    );
    expect(suppressed.maintenanceStatus.suppressedSignals).toEqual([
      'MULTI_WINDOW_BURN_FAST_FIRING',
      'OPEN_MAJOR_INCIDENT',
      'CIRCUIT_BREAKER_OPEN',
    ]);
    expect(suppressed.rationaleCodes).toContain('ACTIVE_MAINTENANCE_SUPPRESSION');

    const unsuppressedHold = service.evaluate({
      endpointId: 'ep-api',
      evaluationTime: fixedNow,
      remainingBudgetPct: 88,
      maintenanceWindows: [mw],
      policy: { suppressFreezeDuringMaintenance: false },
    });
    expect(unsuppressedHold.posture).toBe('CANARY_ONLY');
    expect(unsuppressedHold.rationaleCodes).toContain('MAINTENANCE_CHANGE_HOLD');
  });

  it('tightens thresholds and required approvals for HIGH_RISK tier deployments', () => {
    // 13% budget passes STANDARD (floor 10%) as CANARY_ONLY, but freezes HIGH_RISK (floor 15%)
    const standard = service.evaluate({
      evaluationTime: fixedNow,
      tier: 'STANDARD',
      remainingBudgetPct: 13,
    });
    expect(standard.posture).toBe('CANARY_ONLY');

    const highRisk = service.evaluate({
      evaluationTime: fixedNow,
      tier: 'HIGH_RISK',
      remainingBudgetPct: 13,
    });
    expect(highRisk.posture).toBe('FREEZE');
    expect(highRisk.effectiveThresholds.freezeBelowBudgetPct).toBe(15);
    expect(highRisk.rationaleCodes).toContain('HIGH_RISK_TIER_TIGHTENING');
    expect(
      highRisk.overridePolicy.requiredApprovals.some(
        (a) => a.role === 'ENGINEERING_DIRECTOR'
      )
    ).toBe(true);

    // MAJOR incident or HALF_OPEN circuit also freezes HIGH_RISK
    const highRiskMajor = service.evaluate({
      evaluationTime: fixedNow,
      tier: 'HIGH_RISK',
      remainingBudgetPct: 85,
      openIncidents: { major: 1 },
    });
    expect(highRiskMajor.posture).toBe('FREEZE');
    expect(highRiskMajor.rationaleCodes).toContain('HIGH_RISK_TIER_TIGHTENING');
  });

  it('gates EMERGENCY_HOTFIX overrides to CANARY_ONLY with explicit approval roles', () => {
    const blockedHotfix = service.evaluate({
      evaluationTime: fixedNow,
      tier: 'EMERGENCY_HOTFIX',
      emergencyHotfixOverride: false,
      remainingBudgetPct: 3,
      openIncidents: { critical: 1 },
    });
    expect(blockedHotfix.posture).toBe('FREEZE');
    expect(blockedHotfix.overridePolicy.overrideEligible).toBe(true);
    expect(blockedHotfix.overridePolicy.overrideApplied).toBe(false);
    expect(blockedHotfix.rationaleCodes).toContain(
      'EMERGENCY_HOTFIX_APPROVAL_REQUIRED'
    );

    const overriddenHotfix = service.evaluate({
      evaluationTime: fixedNow,
      tier: 'EMERGENCY_HOTFIX',
      emergencyHotfixOverride: true,
      remainingBudgetPct: 3,
      openIncidents: { critical: 1 },
    });
    expect(overriddenHotfix.posture).toBe('CANARY_ONLY');
    expect(overriddenHotfix.deploymentAllowed).toBe(true);
    expect(overriddenHotfix.canaryRequired).toBe(true);
    expect(overriddenHotfix.freezeActive).toBe(false);
    expect(overriddenHotfix.overridePolicy.overrideApplied).toBe(true);
    expect(overriddenHotfix.overridePolicy.preOverridePosture).toBe('FREEZE');
    expect(overriddenHotfix.overridePolicy.requiredApprovalCount).toBe(3);
    expect(
      overriddenHotfix.overridePolicy.requiredApprovals.map((r) => r.role)
    ).toEqual(['SRE_ON_CALL', 'SERVICE_OWNER', 'INCIDENT_COMMANDER']);
    expect(overriddenHotfix.rationaleCodes).toContain(
      'EMERGENCY_HOTFIX_OVERRIDE_APPLIED'
    );
  });

  it('computes accurate rolling-window unfreeze ETA across zero-burn, partial-burn, and active-burn states', () => {
    // 5% remaining vs 10% floor -> 5% deficit over 30d (43,200m) = 2,160m at 0 burn
    const zeroBurnRecovering = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 5,
      burnInput: { fastBurnRate: 0, slowBurnRate: 0, sustainedBurnRate: 0 },
    });
    expect(zeroBurnRecovering.posture).toBe('FREEZE');
    expect(zeroBurnRecovering.regenerationProjection.budgetDeficitToResumePct).toBe(5);
    expect(zeroBurnRecovering.regenerationProjection.zeroBurnRecoveryMinutes).toBe(2160);
    expect(zeroBurnRecovering.estimatedUnfreezeEtaMinutes).toBe(2160);

    // At 0.5x ongoing burn rate, net regeneration halves -> ETA doubles to 4,320m
    const partialBurnRecovering = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 5,
      burnInput: { fastBurnRate: 0.5, slowBurnRate: 0.5 },
    });
    expect(partialBurnRecovering.estimatedUnfreezeEtaMinutes).toBe(4320);

    // At >= 1x ongoing burn rate, budget cannot regenerate -> ETA is null
    const activeBurn = service.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 5,
      burnInput: { fastBurnRate: 2, isBurnFiring: false },
    });
    expect(activeBurn.estimatedUnfreezeEtaMinutes).toBeNull();
    expect(activeBurn.regenerationProjection.zeroBurnRecoveryMinutes).toBe(2160);

    // Direct helper check for ALLOW posture
    const directEta = estimateBudgetUnfreezeEtaMinutes({
      remainingBudgetPct: 80,
      thresholds: {
        freezeBelowBudgetPct: 10,
        canaryBelowBudgetPct: 25,
        resumeAboveBudgetPct: 10,
      },
      sloWindowDays: 30,
      burnProjection: zeroBurnRecovering.burnProjection,
      openIncidents: { critical: 0, major: 0, minor: 0, total: 0, blockingIncidentIds: [] },
      circuitState: 'CLOSED',
      circuitCooldownRemainingSeconds: null,
      maintenanceSuppressedSignals: new Set(),
      preOverridePosture: 'ALLOW',
    });
    expect(directEta.estimatedUnfreezeEtaMinutes).toBe(0);

    const directApprovals = determineRequiredOverrideApprovals({
      tier: 'STANDARD',
      emergencyHotfixOverride: false,
      preOverridePosture: 'ALLOW',
      activeSignalCodes: new Set(['ALL_GATES_HEALTHY']),
      openIncidents: { critical: 0, major: 0, minor: 0, total: 0, blockingIncidentIds: [] },
      circuitState: 'CLOSED',
    });
    expect(directApprovals.requiredApprovalCount).toBe(0);
  });

  it('merges instance default policy cleanly and rejects invalid inputs with descriptive errors', () => {
    const strictService = new ReleaseFreezePolicyService({
      minRemainingBudgetPct: 25,
      sloWindowDays: 14,
    });
    const report = strictService.evaluate({
      evaluationTime: fixedNow,
      remainingBudgetPct: 20,
    });
    expect(report.posture).toBe('FREEZE');
    expect(report.regenerationProjection.sloWindowDays).toBe(14);
    expect(report.regenerationProjection.zeroBurnRecoveryMinutes).toBe(1008); // 5% of 14*1440

    expect(() =>
      service.evaluate({
        tier: 'STANDARD',
        emergencyHotfixOverride: true,
      })
    ).toThrow(/EMERGENCY_HOTFIX/i);

    expect(() =>
      service.evaluate({ evaluationTime: new Date('invalid-date') })
    ).toThrow(/evaluationTime/i);

    expect(() => service.evaluate({ remainingBudgetPct: 105 })).toThrow(
      /remainingBudgetPct/i
    );

    expect(() => service.evaluate({ remainingBudgetPct: -1 })).toThrow(
      /remainingBudgetPct/i
    );

    expect(() =>
      service.evaluate({ openIncidents: { critical: -1 } })
    ).toThrow(/openIncidents\.critical/i);

    expect(() =>
      service.evaluate({ openIncidents: { major: 1.5 } })
    ).toThrow(/openIncidents\.major/i);

    expect(() =>
      service.evaluate({ burnInput: { fastBurnRate: -2 } })
    ).toThrow(/fastBurnRate/i);

    expect(() =>
      service.evaluate({
        policy: { minRemainingBudgetPct: 50, canaryRemainingBudgetPct: 20 },
      })
    ).toThrow(/canaryRemainingBudgetPct/i);

    expect(() =>
      new ReleaseFreezePolicyService({ sloWindowDays: 0 })
    ).toThrow(/sloWindowDays/i);
  });
});
