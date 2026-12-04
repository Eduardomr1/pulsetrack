import { describe, it, expect } from 'vitest';
import {
  EscalationIncidentInput,
  EscalationPolicyConfig,
  EscalationPolicyService,
  EscalationTarget,
} from './escalation-policy.service';

function makeTarget(
  id: string,
  overrides: Partial<EscalationTarget> = {}
): EscalationTarget {
  return {
    targetId: id,
    displayName: `Target ${id}`,
    channelType: 'PAGER',
    destination: `@${id}`,
    ...overrides,
  };
}

function makeIncident(
  overrides: Partial<EscalationIncidentInput> = {}
): EscalationIncidentInput {
  return {
    incidentId: 'inc-100',
    endpointId: 'ep-checkout',
    endpointName: 'Checkout API',
    severity: 'WARNING',
    status: 'OPEN',
    startedAt: new Date('2026-12-04T15:00:00.000Z'),
    acknowledgedAt: null,
    resolvedAt: null,
    inMaintenanceWindow: false,
    ...overrides,
  };
}

function makeBasePolicy(
  overrides: Partial<EscalationPolicyConfig> = {}
): EscalationPolicyConfig {
  return {
    policyId: 'pol-sre-core',
    name: 'Core Payments Escalation',
    defaultTimezone: 'UTC',
    cooldownMinutes: 15,
    tiers: [
      {
        tierLevel: 1,
        name: 'L1 Primary On-Call',
        ackTimeoutMinutes: 5,
        targets: [makeTarget('oncall-l1')],
      },
      {
        tierLevel: 2,
        name: 'L2 Secondary SRE',
        ackTimeoutMinutes: 10,
        targets: [makeTarget('oncall-l2', { channelType: 'SLACK' })],
      },
      {
        tierLevel: 3,
        name: 'L3 Incident Commander',
        ackTimeoutMinutes: 0,
        minSeverity: 'WARNING',
        targets: [makeTarget('ic-l3', { channelType: 'SMS' })],
      },
    ],
    ...overrides,
  };
}

describe('EscalationPolicyService', () => {
  describe('Validación de política e invariantes', () => {
    it('rechaza configuraciones inválidas de política, tiers, zonas horarias y horarios silenciosos', () => {
      expect(() =>
        EscalationPolicyService.validatePolicy(
          makeBasePolicy({ policyId: '   ' })
        )
      ).toThrow('policyId');

      expect(() =>
        EscalationPolicyService.validatePolicy(
          makeBasePolicy({ tiers: [] })
        )
      ).toThrow('al menos un tier');

      expect(() =>
        EscalationPolicyService.validatePolicy(
          makeBasePolicy({ cooldownMinutes: -1 })
        )
      ).toThrow('cooldownMinutes');

      expect(() =>
        EscalationPolicyService.validatePolicy(
          makeBasePolicy({ defaultTimezone: 'Mars/Olympus' })
        )
      ).toThrow('Zona horaria IANA inválida');

      expect(() =>
        EscalationPolicyService.validatePolicy(
          makeBasePolicy({
            tiers: [
              {
                tierLevel: 1,
                name: 'L1',
                ackTimeoutMinutes: 5,
                targets: [makeTarget('a')],
              },
              {
                tierLevel: 1,
                name: 'Duplicate L1',
                ackTimeoutMinutes: 5,
                targets: [makeTarget('b')],
              },
            ],
          })
        )
      ).toThrow('tierLevel duplicado');

      expect(() =>
        EscalationPolicyService.validatePolicy(
          makeBasePolicy({
            tiers: [
              {
                tierLevel: 1,
                name: 'Empty Tier',
                ackTimeoutMinutes: 5,
                targets: [],
              },
            ],
          })
        )
      ).toThrow('al menos un target');

      expect(() =>
        EscalationPolicyService.validatePolicy(
          makeBasePolicy({
            globalQuietHours: { startTime: '22:00', endTime: '22:00' },
          })
        )
      ).toThrow('no pueden ser iguales');

      expect(() =>
        EscalationPolicyService.validatePolicy(
          makeBasePolicy({
            globalQuietHours: {
              startTime: '25:00',
              endTime: '07:00',
            },
          })
        )
      ).toThrow('HH:MM');

      expect(() =>
        EscalationPolicyService.validatePolicy(
          makeBasePolicy({
            tiers: [
              {
                tierLevel: 1,
                name: 'Bad Rotation',
                ackTimeoutMinutes: 5,
                rotation: {
                  rotationId: 'rot-1',
                  timezone: 'UTC',
                  cadence: 'CUSTOM_HOURS',
                  epochStartAt: '2026-12-01T00:00:00Z',
                  participants: [makeTarget('alice')],
                },
              },
            ],
          })
        )
      ).toThrow('shiftDurationHours');

      expect(() =>
        EscalationPolicyService.evaluatePolicy(
          makeBasePolicy(),
          makeIncident(),
          { now: new Date('invalid-date') }
        )
      ).toThrow('inválida');
    });

    it('ordena tiers declarados fuera de orden por tierLevel ascendente', () => {
      const policy = EscalationPolicyService.validatePolicy(
        makeBasePolicy({
          tiers: [
            {
              tierLevel: 3,
              name: 'L3',
              ackTimeoutMinutes: 0,
              targets: [makeTarget('l3')],
            },
            {
              tierLevel: 1,
              name: 'L1',
              ackTimeoutMinutes: 5,
              targets: [makeTarget('l1')],
            },
          ],
        })
      );

      expect(policy.tiers.map((t) => t.tierLevel)).toEqual([1, 3]);
    });
  });

  describe('Escalera multi-tier y progresión por ack-timeout', () => {
    it('despacha Tier 1 inicialmente, espera antes del timeout y escala progresivamente a Tier 2 y Tier 3', () => {
      const policy = makeBasePolicy();
      const service = new EscalationPolicyService(policy);
      const t0 = new Date('2026-12-04T15:00:00.000Z');
      const incident = makeIncident({ startedAt: t0 });

      // t0: página inicial Tier 1
      const d1 = service.evaluate(incident, { now: t0 });
      expect(d1.action).toBe('PAGE_TIER');
      expect(d1.shouldNotify).toBe(true);
      expect(d1.isEscalation).toBe(false);
      expect(d1.selectedTierLevel).toBe(1);
      expect(d1.routedTargets.map((t) => t.targetId)).toEqual(['oncall-l1']);
      expect(d1.nextEscalationAt).toBe('2026-12-04T15:05:00.000Z');

      // t0 + 3m (< 5m ackTimeout): espera sin volver a notificar
      const dWait = service.evaluate(incident, {
        now: new Date('2026-12-04T15:03:00.000Z'),
      });
      expect(dWait.action).toBe('NO_OP_WAITING_ACK_TIMEOUT');
      expect(dWait.shouldNotify).toBe(false);
      expect(dWait.suppressed).toBe(false);
      expect(dWait.selectedTierLevel).toBe(1);
      expect(dWait.nextEscalationAt).toBe('2026-12-04T15:05:00.000Z');

      // t0 + 5m (ackTimeout Tier 1 expirado): escala a Tier 2
      const d2 = service.evaluate(incident, {
        now: new Date('2026-12-04T15:05:00.000Z'),
      });
      expect(d2.action).toBe('ESCALATE_TIER');
      expect(d2.shouldNotify).toBe(true);
      expect(d2.isEscalation).toBe(true);
      expect(d2.previousTierLevel).toBe(1);
      expect(d2.selectedTierLevel).toBe(2);
      expect(d2.routedTargets.map((t) => t.targetId)).toEqual(['oncall-l2']);
      expect(d2.nextEscalationAt).toBe('2026-12-04T15:15:00.000Z');

      // t0 + 15m (10m en Tier 2 expirado): escala a Tier 3
      const d3 = service.evaluate(incident, {
        now: new Date('2026-12-04T15:15:00.000Z'),
      });
      expect(d3.action).toBe('ESCALATE_TIER');
      expect(d3.shouldNotify).toBe(true);
      expect(d3.selectedTierLevel).toBe(3);
      expect(d3.routedTargets.map((t) => t.targetId)).toEqual(['ic-l3']);
      expect(d3.nextEscalationAt).toBeNull();
      expect(d3.stateSnapshot.notificationCount).toBe(3);
      expect(d3.stateSnapshot.highestNotifiedTierLevel).toBe(3);
    });

    it('salta directamente al tier correspondiente en evaluación sin estado cuando el incidente lleva minutos sin ACK', () => {
      const policy = makeBasePolicy();
      const t0 = new Date('2026-12-04T15:00:00.000Z');
      const incident = makeIncident({ startedAt: t0 });

      // 16 minutos transcurridos > 5m (Tier 1) + 10m (Tier 2) => salta directo a Tier 3
      const decision = EscalationPolicyService.evaluatePolicy(policy, incident, {
        now: new Date('2026-12-04T15:16:00.000Z'),
      });

      expect(decision.action).toBe('ESCALATE_TIER');
      expect(decision.isEscalation).toBe(true);
      expect(decision.selectedTierLevel).toBe(3);
      expect(decision.skippedTiers.map((s) => s.tierLevel)).toEqual([1, 2]);
      expect(decision.skippedTiers.every((s) => s.reason === 'ACK_TIMEOUT_ELAPSED')).toBe(true);
    });

    it('mantiene anclado currentTierEnteredAt durante repeticiones para no retrasar el escalamiento al siguiente tier', () => {
      const policy = makeBasePolicy({
        cooldownMinutes: 2,
        tiers: [
          {
            tierLevel: 1,
            name: 'L1 Con Repetición',
            ackTimeoutMinutes: 10,
            repeatIntervalMinutes: 3,
            targets: [makeTarget('oncall-l1')],
          },
          {
            tierLevel: 2,
            name: 'L2 Backup',
            ackTimeoutMinutes: 10,
            targets: [makeTarget('oncall-l2')],
          },
        ],
      });
      const service = new EscalationPolicyService(policy);
      const t0 = new Date('2026-12-04T15:00:00.000Z');
      const incident = makeIncident({ startedAt: t0 });

      const d0 = service.evaluate(incident, { now: t0 });
      expect(d0.action).toBe('PAGE_TIER');

      // +3m -> repeatIntervalMinutes (3m) y cooldown (2m) expirados -> REPEAT_NOTIFY
      const dRepeat1 = service.evaluate(incident, {
        now: new Date('2026-12-04T15:03:00.000Z'),
      });
      expect(dRepeat1.action).toBe('REPEAT_NOTIFY');
      expect(dRepeat1.selectedTierLevel).toBe(1);
      expect(dRepeat1.nextEscalationAt).toBe('2026-12-04T15:10:00.000Z');

      // +6m -> segunda repetición en Tier 1
      const dRepeat2 = service.evaluate(incident, {
        now: new Date('2026-12-04T15:06:00.000Z'),
      });
      expect(dRepeat2.action).toBe('REPEAT_NOTIFY');
      expect(dRepeat2.selectedTierLevel).toBe(1);

      // +10m -> aunque hubo repetición a los +6m, ackTimeoutMinutes (10m) desde entrada al Tier 1 vence -> Tier 2!
      const dEscalate = service.evaluate(incident, {
        now: new Date('2026-12-04T15:10:00.000Z'),
      });
      expect(dEscalate.action).toBe('ESCALATE_TIER');
      expect(dEscalate.selectedTierLevel).toBe(2);
    });
  });

  describe('Rotaciones por zona horaria IANA y soporte DST', () => {
    it('evalúa rotación DAILY en zona horaria America/New_York respetando hora exacta de relevo y backup secundario', () => {
      const policy = makeBasePolicy({
        tiers: [
          {
            tierLevel: 1,
            name: 'US Primary Rotation',
            ackTimeoutMinutes: 10,
            rotation: {
              rotationId: 'rot-us-daily',
              timezone: 'America/New_York',
              cadence: 'DAILY',
              handoffHour: 9,
              handoffMinute: 0,
              epochStartAt: '2026-12-01T14:00:00.000Z', // 09:00 EST
              includeSecondaryBackup: true,
              participants: [
                makeTarget('alice'),
                makeTarget('bob'),
                makeTarget('carol'),
              ],
            },
          },
        ],
      });

      // 2026-12-02 13:59Z = 08:59 EST (aún turno #0: Alice, backup Bob)
      const beforeHandoff = EscalationPolicyService.evaluatePolicy(
        policy,
        makeIncident({ startedAt: new Date('2026-12-02T13:59:00.000Z') }),
        { now: new Date('2026-12-02T13:59:00.000Z') }
      );
      expect(beforeHandoff.routedTargets.map((t) => t.targetId)).toEqual([
        'alice',
        'bob',
      ]);
      expect(beforeHandoff.routedTargets[0]?.rotationShiftIndex).toBe(0);
      expect(beforeHandoff.routedTargets[0]?.localTime).toBe('2026-12-02 08:59');

      // 2026-12-02 14:00Z = 09:00 EST (nuevo turno #1: Bob, backup Carol)
      const afterHandoff = EscalationPolicyService.evaluatePolicy(
        policy,
        makeIncident({ startedAt: new Date('2026-12-02T14:00:00.000Z') }),
        { now: new Date('2026-12-02T14:00:00.000Z') }
      );
      expect(afterHandoff.routedTargets.map((t) => t.targetId)).toEqual([
        'bob',
        'carol',
      ]);
      expect(afterHandoff.routedTargets[0]?.rotationShiftIndex).toBe(1);
    });

    it('mantiene el relevo a las 09:00 locales durante transición DST (spring-forward America/New_York)', () => {
      const schedule = {
        rotationId: 'rot-dst',
        timezone: 'America/New_York',
        cadence: 'DAILY' as const,
        handoffHour: 9,
        handoffMinute: 0,
        epochStartAt: '2026-03-07T14:00:00.000Z', // 2026-03-07 09:00 EST
        participants: [makeTarget('alice'), makeTarget('bob')],
      };

      // 2026-03-08 cambia a EDT (UTC-4) a las 02:00 locales:
      // 12:59Z = 08:59 EDT (antes del relevo -> Alice, shift 0)
      const beforeDstHandoff = EscalationPolicyService.resolveRotationTarget(
        schedule,
        new Date('2026-03-08T12:59:00.000Z')
      );
      expect(beforeDstHandoff.localTime.formattedLocalTime).toBe('2026-03-08 08:59');
      expect(beforeDstHandoff.shiftIndex).toBe(0);
      expect(beforeDstHandoff.primary?.targetId).toBe('alice');

      // 13:00Z = 09:00 EDT (relevo exacto a las 09:00 locales -> Bob, shift 1)
      const atDstHandoff = EscalationPolicyService.resolveRotationTarget(
        schedule,
        new Date('2026-03-08T13:00:00.000Z')
      );
      expect(atDstHandoff.localTime.formattedLocalTime).toBe('2026-03-08 09:00');
      expect(atDstHandoff.shiftIndex).toBe(1);
      expect(atDstHandoff.primary?.targetId).toBe('bob');
    });

    it('soporta rotaciones WEEKLY, CUSTOM_HOURS y esquema follow-the-sun con activeWindow', () => {
      const weeklySchedule = {
        rotationId: 'rot-eu-weekly',
        timezone: 'Europe/London',
        cadence: 'WEEKLY' as const,
        handoffDayOfWeek: 1, // Lunes
        handoffHour: 9,
        epochStartAt: '2026-11-30T09:00:00.000Z', // Lunes
        participants: [makeTarget('eu-1'), makeTarget('eu-2')],
      };

      const week0 = EscalationPolicyService.resolveRotationTarget(
        weeklySchedule,
        new Date('2026-12-06T20:00:00.000Z') // Domingo antes de relevo del lunes
      );
      expect(week0.shiftIndex).toBe(0);
      expect(week0.primary?.targetId).toBe('eu-1');

      const week1 = EscalationPolicyService.resolveRotationTarget(
        weeklySchedule,
        new Date('2026-12-07T09:00:00.000Z') // Lunes 09:00 GMT
      );
      expect(week1.shiftIndex).toBe(1);
      expect(week1.primary?.targetId).toBe('eu-2');

      // Follow-the-sun: Tier 1 EU (08:00-17:00 London), Tier 2 US (08:00-17:00 NY)
      const followTheSunPolicy = makeBasePolicy({
        tiers: [
          {
            tierLevel: 1,
            name: 'EU Daytime',
            ackTimeoutMinutes: 5,
            rotation: {
              rotationId: 'rot-eu-sun',
              timezone: 'Europe/London',
              cadence: 'CUSTOM_HOURS',
              shiftDurationHours: 8,
              epochStartAt: '2026-12-01T00:00:00.000Z',
              activeWindow: {
                startTime: '08:00',
                endTime: '17:00',
                daysOfWeek: [1, 2, 3, 4, 5],
              },
              participants: [makeTarget('eu-oncall')],
            },
          },
          {
            tierLevel: 2,
            name: 'US Daytime',
            ackTimeoutMinutes: 5,
            rotation: {
              rotationId: 'rot-us-sun',
              timezone: 'America/New_York',
              cadence: 'CUSTOM_HOURS',
              shiftDurationHours: 8,
              epochStartAt: '2026-12-01T00:00:00.000Z',
              activeWindow: {
                startTime: '08:00',
                endTime: '17:00',
                daysOfWeek: [1, 2, 3, 4, 5],
              },
              participants: [makeTarget('us-oncall')],
            },
          },
        ],
      });

      // Viernes 19:00 UTC = 19:00 London (fuera), 14:00 NY (dentro) -> salta EU y enruta a US
      const eveningUtc = new Date('2026-12-04T19:00:00.000Z');
      const decision = EscalationPolicyService.evaluatePolicy(
        followTheSunPolicy,
        makeIncident({ startedAt: eveningUtc }),
        { now: eveningUtc }
      );
      expect(decision.shouldNotify).toBe(true);
      expect(decision.selectedTierLevel).toBe(2);
      expect(decision.routedTargets[0]?.targetId).toBe('us-oncall');
      expect(decision.skippedTiers[0]).toMatchObject({
        tierLevel: 1,
        reason: 'OUTSIDE_ROTATION_WINDOW',
      });
    });
  });

  describe('Quiet hours y evaluación de severidad', () => {
    it('evalúa quiet hours nocturnas con cruce de medianoche y cola de día siguiente', () => {
      const rule = {
        startTime: '22:00',
        endTime: '07:00',
        timezone: 'America/New_York',
        daysOfWeek: [1, 2, 3, 4, 5], // Lun-Vie noches
      };

      // Viernes 2026-12-04 23:00 EST = 2026-12-05T04:00:00Z -> dentro
      expect(
        EscalationPolicyService.isWithinQuietHours(
          new Date('2026-12-05T04:00:00.000Z'),
          rule
        )
      ).toBe(true);

      // Sábado 2026-12-05 03:00 EST = 2026-12-05T08:00:00Z -> cola de ventana de viernes -> dentro
      expect(
        EscalationPolicyService.isWithinQuietHours(
          new Date('2026-12-05T08:00:00.000Z'),
          rule
        )
      ).toBe(true);

      // Domingo 2026-12-06 03:00 EST = 2026-12-06T08:00:00Z -> cola de sábado (no listado) -> fuera
      expect(
        EscalationPolicyService.isWithinQuietHours(
          new Date('2026-12-06T08:00:00.000Z'),
          rule
        )
      ).toBe(false);
    });

    it('suprime WARNING en quiet hours con SUPPRESS, pero permite break-glass para CRITICAL salvo opt-out', () => {
      const policy = makeBasePolicy({
        tiers: [
          {
            tierLevel: 1,
            name: 'L1 Con Quiet Hours',
            ackTimeoutMinutes: 5,
            quietHoursBehavior: 'SUPPRESS',
            targets: [
              makeTarget('alice-ny', {
                timezone: 'America/New_York',
                quietHours: { startTime: '22:00', endTime: '07:00' },
              }),
            ],
          },
        ],
      });

      // 08:00 UTC = 03:00 EST (en quiet hours)
      const nightTime = new Date('2026-12-04T08:00:00.000Z');

      const warningDecision = EscalationPolicyService.evaluatePolicy(
        policy,
        makeIncident({ severity: 'WARNING', startedAt: nightTime }),
        { now: nightTime }
      );
      expect(warningDecision.action).toBe('SUPPRESS_QUIET_HOURS');
      expect(warningDecision.shouldNotify).toBe(false);
      expect(warningDecision.suppressed).toBe(true);

      const criticalDecision = EscalationPolicyService.evaluatePolicy(
        policy,
        makeIncident({ severity: 'CRITICAL', startedAt: nightTime }),
        { now: nightTime }
      );
      expect(criticalDecision.action).toBe('PAGE_TIER');
      expect(criticalDecision.shouldNotify).toBe(true);
      expect(criticalDecision.routedTargets[0]?.inQuietHours).toBe(true);
      expect(criticalDecision.routedTargets[0]?.bypassedQuietHours).toBe(true);

      // Opt-out explícito de break-glass
      const strictPolicy = makeBasePolicy({
        tiers: [
          {
            tierLevel: 1,
            name: 'L1 Estricto',
            ackTimeoutMinutes: 5,
            quietHoursBehavior: 'SUPPRESS',
            targets: [
              makeTarget('alice-strict', {
                timezone: 'America/New_York',
                bypassQuietHoursOnCritical: false,
                quietHours: { startTime: '22:00', endTime: '07:00' },
              }),
            ],
          },
        ],
      });
      const blockedCritical = EscalationPolicyService.evaluatePolicy(
        strictPolicy,
        makeIncident({ severity: 'CRITICAL', startedAt: nightTime }),
        { now: nightTime }
      );
      expect(blockedCritical.action).toBe('SUPPRESS_QUIET_HOURS');
      expect(blockedCritical.shouldNotify).toBe(false);
    });

    it('soporta DEFER_TO_NEXT_TIER y DOWNGRADE_TO_ASYNC durante quiet hours', () => {
      const deferPolicy = makeBasePolicy({
        tiers: [
          {
            tierLevel: 1,
            name: 'US Night Sleeping',
            ackTimeoutMinutes: 5,
            quietHoursBehavior: 'DEFER_TO_NEXT_TIER',
            targets: [
              makeTarget('us-eng', {
                timezone: 'America/New_York',
                quietHours: { startTime: '22:00', endTime: '07:00' },
              }),
            ],
          },
          {
            tierLevel: 2,
            name: 'EU Daytime Awake',
            ackTimeoutMinutes: 10,
            targets: [
              makeTarget('eu-eng', {
                timezone: 'Europe/London',
                quietHours: { startTime: '22:00', endTime: '07:00' },
              }),
            ],
          },
        ],
      });

      // 09:00 UTC = 04:00 EST (quiet) y 09:00 GMT (despierto)
      const time09Utc = new Date('2026-12-04T09:00:00.000Z');
      const deferred = EscalationPolicyService.evaluatePolicy(
        deferPolicy,
        makeIncident({ severity: 'WARNING', startedAt: time09Utc }),
        { now: time09Utc }
      );
      expect(deferred.action).toBe('ESCALATE_TIER');
      expect(deferred.isEscalation).toBe(true);
      expect(deferred.selectedTierLevel).toBe(2);
      expect(deferred.routedTargets.map((t) => t.targetId)).toEqual(['eu-eng']);
      expect(deferred.skippedTiers[0]?.reason).toBe('QUIET_HOURS');

      // DOWNGRADE_TO_ASYNC convierte PAGER con fallback a SLACK
      const downgradePolicy = makeBasePolicy({
        tiers: [
          {
            tierLevel: 1,
            name: 'L1 Downgrade',
            ackTimeoutMinutes: 5,
            quietHoursBehavior: 'DOWNGRADE_TO_ASYNC',
            targets: [
              makeTarget('pager-oncall', {
                timezone: 'America/New_York',
                channelType: 'PAGER',
                quietHours: { startTime: '22:00', endTime: '07:00' },
                asyncFallbackTarget: {
                  channelType: 'SLACK',
                  channelId: 'slack-ops',
                  destination: '#ops-async',
                },
              }),
            ],
          },
        ],
      });

      const downgraded = EscalationPolicyService.evaluatePolicy(
        downgradePolicy,
        makeIncident({ severity: 'WARNING', startedAt: time09Utc }),
        { now: time09Utc }
      );
      expect(downgraded.shouldNotify).toBe(true);
      expect(downgraded.routedTargets[0]).toMatchObject({
        targetId: 'pager-oncall',
        channelType: 'SLACK',
        channelId: 'slack-ops',
        destination: '#ops-async',
        downgradedToAsync: true,
      });
    });

    it('filtra severidades a nivel política y tier, y escala inmediatamente ante subida de severidad', () => {
      const policy = makeBasePolicy({
        severityMinimum: 'WARNING',
        tiers: [
          {
            tierLevel: 1,
            name: 'L1',
            ackTimeoutMinutes: 5,
            targets: [makeTarget('l1')],
          },
          {
            tierLevel: 2,
            name: 'L2 Critical Only',
            ackTimeoutMinutes: 10,
            minSeverity: 'CRITICAL',
            targets: [makeTarget('l2-crit')],
          },
        ],
      });

      const service = new EscalationPolicyService(policy);
      const t0 = new Date('2026-12-04T15:00:00.000Z');

      const infoSuppressed = service.evaluate(
        makeIncident({ incidentId: 'inc-info', severity: 'INFO', startedAt: t0 }),
        { now: t0 }
      );
      expect(infoSuppressed.action).toBe('SUPPRESS_SEVERITY_FILTER');
      expect(infoSuppressed.shouldNotify).toBe(false);

      // WARNING entra a Tier 1, pero no escala a Tier 2 (que exige CRITICAL)
      const warn1 = service.evaluate(
        makeIncident({ incidentId: 'inc-warn', severity: 'WARNING', startedAt: t0 }),
        { now: t0 }
      );
      expect(warn1.selectedTierLevel).toBe(1);
      expect(warn1.nextEscalationAt).toBeNull();

      const warnWait = service.evaluate(
        makeIncident({ incidentId: 'inc-warn', severity: 'WARNING', startedAt: t0 }),
        { now: new Date('2026-12-04T15:08:00.000Z') }
      );
      expect(warnWait.action).toBe('NO_OP_WAITING_ACK_TIMEOUT');
      expect(warnWait.shouldNotify).toBe(false);

      // Si el mismo incidente sube a CRITICAL, ahora Tier 2 es elegible y escala de inmediato
      const upgradedCrit = service.evaluate(
        makeIncident({ incidentId: 'inc-warn', severity: 'CRITICAL', startedAt: t0 }),
        { now: new Date('2026-12-04T15:09:00.000Z') }
      );
      expect(upgradedCrit.action).toBe('ESCALATE_TIER');
      expect(upgradedCrit.selectedTierLevel).toBe(2);
    });
  });

  describe('Supresión por ACK, resolución, mantenimiento y cooldown', () => {
    it('detiene el escalamiento tras ACK (INVESTIGATING / acknowledgedAt), resolución o mantenimiento activo', () => {
      const service = new EscalationPolicyService(makeBasePolicy());
      const t0 = new Date('2026-12-04T15:00:00.000Z');

      service.evaluate(makeIncident({ incidentId: 'inc-ack', startedAt: t0 }), { now: t0 });

      const ackDecision = service.evaluate(
        makeIncident({
          incidentId: 'inc-ack',
          status: 'INVESTIGATING',
          startedAt: t0,
          acknowledgedAt: new Date('2026-12-04T15:02:00.000Z'),
        }),
        { now: new Date('2026-12-04T15:10:00.000Z') }
      );
      expect(ackDecision.action).toBe('SUPPRESS_ACKNOWLEDGED');
      expect(ackDecision.shouldNotify).toBe(false);
      expect(ackDecision.stateSnapshot.acknowledged).toBe(true);

      const resolvedDecision = service.evaluate(
        makeIncident({
          incidentId: 'inc-res',
          status: 'RESOLVED',
          startedAt: t0,
          resolvedAt: new Date('2026-12-04T15:04:00.000Z'),
        }),
        { now: new Date('2026-12-04T15:04:00.000Z') }
      );
      expect(resolvedDecision.action).toBe('SUPPRESS_RESOLVED');
      expect(resolvedDecision.stateSnapshot.resolved).toBe(true);

      const maintDecision = service.evaluate(
        makeIncident({
          incidentId: 'inc-maint',
          startedAt: t0,
          inMaintenanceWindow: true,
          maintenanceWindowTitle: 'Upgrade DB Cluster',
        }),
        { now: t0 }
      );
      expect(maintDecision.action).toBe('SUPPRESS_MAINTENANCE');
      expect(maintDecision.suppressionReason).toContain('Upgrade DB Cluster');
    });

    it('aplica cooldown entre incidentes del mismo endpoint y en repeticiones intra-incidente', () => {
      const policy = makeBasePolicy({ cooldownMinutes: 15 });
      const service = new EscalationPolicyService(policy);
      const t0 = new Date('2026-12-04T15:00:00.000Z');

      const first = service.evaluate(
        makeIncident({ incidentId: 'inc-a', endpointId: 'ep-auth', startedAt: t0 }),
        { now: t0 }
      );
      expect(first.shouldNotify).toBe(true);
      expect(first.cooldownUntil).toBe('2026-12-04T15:15:00.000Z');

      // Nuevo incidente del mismo endpoint a los 5 min con misma severidad -> SUPPRESS_COOLDOWN
      const secondSuppressed = service.evaluate(
        makeIncident({
          incidentId: 'inc-b',
          endpointId: 'ep-auth',
          severity: 'WARNING',
          startedAt: new Date('2026-12-04T15:05:00.000Z'),
        }),
        { now: new Date('2026-12-04T15:05:00.000Z') }
      );
      expect(secondSuppressed.action).toBe('SUPPRESS_COOLDOWN');
      expect(secondSuppressed.shouldNotify).toBe(false);

      // Si otro incidente sube a CRITICAL durante cooldown -> bypass por escalamiento de severidad
      const secondCriticalBypass = service.evaluate(
        makeIncident({
          incidentId: 'inc-c',
          endpointId: 'ep-auth',
          severity: 'CRITICAL',
          startedAt: new Date('2026-12-04T15:06:00.000Z'),
        }),
        { now: new Date('2026-12-04T15:06:00.000Z') }
      );
      expect(secondCriticalBypass.action).toBe('PAGE_TIER');
      expect(secondCriticalBypass.shouldNotify).toBe(true);

      // Intra-incident repeat dentro de cooldown también se suprime
      const repeatPolicy = makeBasePolicy({
        cooldownMinutes: 10,
        tiers: [
          {
            tierLevel: 1,
            name: 'L1',
            ackTimeoutMinutes: 30,
            repeatIntervalMinutes: 3,
            targets: [makeTarget('l1')],
          },
        ],
      });
      const repeatSvc = new EscalationPolicyService(repeatPolicy);
      repeatSvc.evaluate(makeIncident({ incidentId: 'inc-rep', startedAt: t0 }), { now: t0 });

      const suppressedRepeat = repeatSvc.evaluate(
        makeIncident({ incidentId: 'inc-rep', startedAt: t0 }),
        { now: new Date('2026-12-04T15:04:00.000Z') }
      );
      expect(suppressedRepeat.action).toBe('SUPPRESS_COOLDOWN');
      expect(suppressedRepeat.shouldNotify).toBe(false);

      const allowedRepeatAfterCooldown = repeatSvc.evaluate(
        makeIncident({ incidentId: 'inc-rep', startedAt: t0 }),
        { now: new Date('2026-12-04T15:10:00.000Z') }
      );
      expect(allowedRepeatAfterCooldown.action).toBe('REPEAT_NOTIFY');
      expect(allowedRepeatAfterCooldown.shouldNotify).toBe(true);
    });
  });

  describe('Auditoría determinista y casos borde', () => {
    it('produce exactamente el mismo resultado y bitácora de auditoría para entradas idénticas', () => {
      const policy = makeBasePolicy({
        tiers: [
          {
            tierLevel: 1,
            name: 'L1 Rotación',
            ackTimeoutMinutes: 5,
            rotation: {
              rotationId: 'rot-det',
              timezone: 'America/Mexico_City',
              cadence: 'DAILY',
              handoffHour: 8,
              epochStartAt: '2026-12-01T14:00:00.000Z',
              participants: [makeTarget('mx-1'), makeTarget('mx-2')],
            },
          },
        ],
      });
      const incident = makeIncident({
        startedAt: new Date('2026-12-04T14:00:00.000Z'),
      });
      const evalTime = new Date('2026-12-04T16:20:00.000Z');

      const d1 = EscalationPolicyService.evaluatePolicy(policy, incident, {
        now: evalTime,
      });
      const d2 = EscalationPolicyService.evaluatePolicy(policy, incident, {
        now: evalTime,
      });

      expect(d1).toEqual(d2);
      expect(d1.auditTrail.map((entry) => entry.sequence)).toEqual(
        d1.auditTrail.map((_, idx) => idx + 1)
      );
      expect(d1.auditTrail.some((entry) => entry.stage === 'TIMEZONE_ROTATION')).toBe(true);
      expect(d1.auditTrail[d1.auditTrail.length - 1]?.stage).toBe('ROUTING_DECISION');
    });

    it('filtra destinos cuyo canal está deshabilitado y conserva destinos despiertos en tiers mixtos', () => {
      const policy = makeBasePolicy({
        tiers: [
          {
            tierLevel: 1,
            name: 'Equipo Multi-Región',
            ackTimeoutMinutes: 5,
            quietHoursBehavior: 'SUPPRESS',
            targets: [
              makeTarget('disabled-slack', {
                channelType: 'SLACK',
                channelId: 'ch-disabled',
              }),
              makeTarget('sleeping-us', {
                timezone: 'America/New_York',
                quietHours: { startTime: '22:00', endTime: '07:00' },
              }),
              makeTarget('awake-eu', {
                timezone: 'Europe/London',
                quietHours: { startTime: '22:00', endTime: '07:00' },
              }),
            ],
          },
        ],
      });

      const evalTime = new Date('2026-12-04T09:00:00.000Z'); // 04:00 NY (quiet), 09:00 London (awake)
      const decision = EscalationPolicyService.evaluatePolicy(
        policy,
        makeIncident({ startedAt: evalTime }),
        {
          now: evalTime,
          disabledChannelIds: new Set(['ch-disabled']),
        }
      );

      expect(decision.shouldNotify).toBe(true);
      expect(decision.routedTargets.map((t) => t.targetId)).toEqual(['awake-eu']);
    });

    it('cubre quiet hours intradía, globalQuietHours, ALLOW, enforceCooldownAcrossTiers y ciclo de estado en memoria', () => {
      // Quiet hours intradía 13:00-14:00 UTC
      const intradayRule = { startTime: '13:00', endTime: '14:00', timezone: 'UTC' };
      expect(
        EscalationPolicyService.isWithinQuietHours(
          new Date('2026-12-04T12:59:00.000Z'),
          intradayRule
        )
      ).toBe(false);
      expect(
        EscalationPolicyService.isWithinQuietHours(
          new Date('2026-12-04T13:00:00.000Z'),
          intradayRule
        )
      ).toBe(true);
      expect(
        EscalationPolicyService.isWithinQuietHours(
          new Date('2026-12-04T14:00:00.000Z'),
          intradayRule
        )
      ).toBe(false);

      // globalQuietHours con quietHoursBehavior: ALLOW notifica explícitamente
      const allowPolicy = makeBasePolicy({
        globalQuietHours: { startTime: '00:00', endTime: '23:59', timezone: 'UTC' },
        tiers: [
          {
            tierLevel: 1,
            name: 'L1 Always Allow',
            ackTimeoutMinutes: 5,
            quietHoursBehavior: 'ALLOW',
            targets: [makeTarget('always-on')],
          },
        ],
      });
      const allowDecision = EscalationPolicyService.evaluatePolicy(
        allowPolicy,
        makeIncident({ severity: 'INFO' }),
        { now: new Date('2026-12-04T15:00:00.000Z') }
      );
      expect(allowDecision.shouldNotify).toBe(true);
      expect(allowDecision.routedTargets[0]?.inQuietHours).toBe(true);
      expect(allowDecision.routedTargets[0]?.bypassedQuietHours).toBe(true);

      // enforceCooldownAcrossTiers: true retiene escalamiento a Tier 2 mientras cooldown sigue vigente
      const strictCooldownSvc = new EscalationPolicyService(
        makeBasePolicy({
          cooldownMinutes: 10,
          enforceCooldownAcrossTiers: true,
        })
      );
      const t0 = new Date('2026-12-04T15:00:00.000Z');
      strictCooldownSvc.evaluate(makeIncident({ incidentId: 'inc-strict', startedAt: t0 }), {
        now: t0,
      });
      const heldAt5m = strictCooldownSvc.evaluate(
        makeIncident({ incidentId: 'inc-strict', startedAt: t0 }),
        { now: new Date('2026-12-04T15:05:00.000Z') }
      );
      expect(heldAt5m.action).toBe('SUPPRESS_COOLDOWN');
      expect(heldAt5m.shouldNotify).toBe(false);

      const releasedAt10m = strictCooldownSvc.evaluate(
        makeIncident({ incidentId: 'inc-strict', startedAt: t0 }),
        { now: new Date('2026-12-04T15:10:00.000Z') }
      );
      expect(releasedAt10m.action).toBe('ESCALATE_TIER');
      expect(releasedAt10m.selectedTierLevel).toBe(2);

      // Gestión de estado en instancia (acknowledgeIncident, resolveIncident, resetIncident, clearAll)
      expect(strictCooldownSvc.getIncidentState('inc-strict')?.currentTierLevel).toBe(2);
      expect(strictCooldownSvc.getEndpointCooldown('ep-checkout')).toBeDefined();

      strictCooldownSvc.acknowledgeIncident('inc-strict', new Date('2026-12-04T15:11:00.000Z'));
      expect(strictCooldownSvc.getIncidentState('inc-strict')?.acknowledged).toBe(true);

      strictCooldownSvc.resolveIncident('inc-strict', new Date('2026-12-04T15:12:00.000Z'));
      expect(strictCooldownSvc.getIncidentState('inc-strict')?.resolved).toBe(true);

      strictCooldownSvc.resetIncident('inc-strict');
      expect(strictCooldownSvc.getIncidentState('inc-strict')).toBeUndefined();

      strictCooldownSvc.clearAll();
      expect(strictCooldownSvc.getEndpointCooldown('ep-checkout')).toBeUndefined();
    });
  });
});
