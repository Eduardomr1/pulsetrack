import { AlertChannelType } from '../entities/alert-channel.entity';
import { IncidentSeverity } from '../entities/incident.entity';

export type EscalationSeverity = IncidentSeverity;

export type EscalationChannelType =
  | AlertChannelType
  | 'PAGER'
  | 'EMAIL'
  | 'SMS';

export type QuietHoursBehavior =
  | 'SUPPRESS'
  | 'DEFER_TO_NEXT_TIER'
  | 'DOWNGRADE_TO_ASYNC'
  | 'ALLOW';

export type RotationCadence = 'DAILY' | 'WEEKLY' | 'CUSTOM_HOURS';

export type EscalationAction =
  | 'PAGE_TIER'
  | 'ESCALATE_TIER'
  | 'REPEAT_NOTIFY'
  | 'SUPPRESS_ACKNOWLEDGED'
  | 'SUPPRESS_RESOLVED'
  | 'SUPPRESS_MAINTENANCE'
  | 'SUPPRESS_COOLDOWN'
  | 'SUPPRESS_QUIET_HOURS'
  | 'SUPPRESS_SEVERITY_FILTER'
  | 'NO_OP_WAITING_ACK_TIMEOUT';

export type EscalationAuditStage =
  | 'VALIDATION'
  | 'MAINTENANCE_CHECK'
  | 'LIFECYCLE_CHECK'
  | 'SEVERITY_CHECK'
  | 'COOLDOWN_CHECK'
  | 'ACK_TIMEOUT_PROGRESSION'
  | 'TIER_EVALUATION'
  | 'TIMEZONE_ROTATION'
  | 'QUIET_HOURS_CHECK'
  | 'ROUTING_DECISION';

export type EscalationAuditOutcome =
  | 'PASSED'
  | 'MATCHED'
  | 'SKIPPED'
  | 'SUPPRESSED'
  | 'ESCALATED'
  | 'ROUTED';

export type TierSkipReason =
  | 'SEVERITY_MISMATCH'
  | 'ACK_TIMEOUT_ELAPSED'
  | 'OUTSIDE_ROTATION_WINDOW'
  | 'NO_AVAILABLE_TARGETS'
  | 'QUIET_HOURS';

export interface QuietHoursRule {
  readonly startTime: string;
  readonly endTime: string;
  readonly timezone?: string;
  readonly daysOfWeek?: readonly number[];
  readonly allowedSeverities?: readonly EscalationSeverity[];
}

export interface AsyncFallbackTarget {
  readonly channelType: AlertChannelType | 'EMAIL';
  readonly destination?: string;
  readonly channelId?: string;
}

export interface EscalationTarget {
  readonly targetId: string;
  readonly displayName: string;
  readonly channelType: EscalationChannelType;
  readonly channelId?: string;
  readonly destination?: string;
  readonly timezone?: string;
  readonly quietHours?: QuietHoursRule;
  readonly bypassQuietHoursOnCritical?: boolean;
  readonly asyncFallbackTarget?: AsyncFallbackTarget;
}

export interface RotationActiveWindow {
  readonly startTime: string;
  readonly endTime: string;
  readonly daysOfWeek?: readonly number[];
}

export interface OnCallRotationSchedule {
  readonly rotationId: string;
  readonly name?: string;
  readonly timezone: string;
  readonly cadence: RotationCadence;
  readonly shiftDurationHours?: number;
  readonly handoffHour?: number;
  readonly handoffMinute?: number;
  readonly handoffDayOfWeek?: number;
  readonly epochStartAt: Date | string;
  readonly participants: readonly EscalationTarget[];
  readonly includeSecondaryBackup?: boolean;
  readonly activeWindow?: RotationActiveWindow;
}

export interface EscalationTierRule {
  readonly tierLevel: number;
  readonly name: string;
  readonly ackTimeoutMinutes: number;
  readonly minSeverity?: EscalationSeverity;
  readonly severities?: readonly EscalationSeverity[];
  readonly targets?: readonly EscalationTarget[];
  readonly rotation?: OnCallRotationSchedule;
  readonly quietHoursBehavior?: QuietHoursBehavior;
  readonly repeatIntervalMinutes?: number;
}

export interface EscalationPolicyConfig {
  readonly policyId: string;
  readonly name: string;
  readonly defaultTimezone?: string;
  readonly cooldownMinutes?: number;
  readonly suppressDuringMaintenance?: boolean;
  readonly bypassCooldownOnSeverityEscalation?: boolean;
  readonly enforceCooldownAcrossTiers?: boolean;
  readonly severityMinimum?: EscalationSeverity;
  readonly globalQuietHours?: QuietHoursRule;
  readonly tiers: readonly EscalationTierRule[];
}

export interface EscalationIncidentInput {
  readonly incidentId: string;
  readonly endpointId: string;
  readonly endpointName?: string;
  readonly severity: EscalationSeverity;
  readonly status: 'OPEN' | 'INVESTIGATING' | 'RESOLVED';
  readonly startedAt: Date;
  readonly acknowledgedAt?: Date | null;
  readonly resolvedAt?: Date | null;
  readonly inMaintenanceWindow?: boolean;
  readonly maintenanceWindowTitle?: string | null;
  readonly tags?: readonly string[];
}

export interface EscalationDispatchState {
  readonly incidentId: string;
  readonly endpointId: string;
  readonly currentTierLevel: number;
  readonly highestNotifiedTierLevel: number;
  readonly lastNotifiedSeverity: EscalationSeverity | null;
  readonly currentTierEnteredAt: Date | null;
  readonly lastNotifiedAt: Date | null;
  readonly lastEvaluatedAt: Date | null;
  readonly cooldownUntil: Date | null;
  readonly notificationCount: number;
  readonly suppressedCount: number;
  readonly acknowledged: boolean;
  readonly resolved: boolean;
  readonly notifiedTargetIds: readonly string[];
}

export interface EndpointCooldownState {
  readonly endpointId: string;
  readonly lastIncidentId: string;
  readonly lastSeverity: EscalationSeverity;
  readonly lastNotifiedAt: Date;
  readonly cooldownUntil: Date;
}

export interface EscalationEvaluationOptions {
  readonly now?: Date;
  readonly priorState?: EscalationDispatchState;
  readonly endpointCooldown?: EndpointCooldownState | null;
  readonly disabledChannelIds?: ReadonlySet<string>;
}

export interface ZonedLocalTime {
  readonly timezone: string;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly dayOfWeek: number;
  readonly minutesSinceMidnight: number;
  readonly localDayIndex: number;
  readonly isoLocalDate: string;
  readonly formattedLocalTime: string;
}

export interface ResolvedRotationResult {
  readonly rotationId: string;
  readonly timezone: string;
  readonly activeInWindow: boolean;
  readonly shiftIndex: number | null;
  readonly localTime: ZonedLocalTime;
  readonly primary: EscalationTarget | null;
  readonly secondary: EscalationTarget | null;
}

export interface ResolvedEscalationTarget {
  readonly targetId: string;
  readonly displayName: string;
  readonly channelType: EscalationChannelType;
  readonly channelId: string | null;
  readonly destination: string | null;
  readonly timezone: string;
  readonly localTime: string;
  readonly source: 'STATIC' | 'ROTATION_PRIMARY' | 'ROTATION_SECONDARY';
  readonly rotationShiftIndex: number | null;
  readonly inQuietHours: boolean;
  readonly bypassedQuietHours: boolean;
  readonly downgradedToAsync: boolean;
}

export interface SkippedTierRecord {
  readonly tierLevel: number;
  readonly tierName: string;
  readonly reason: TierSkipReason;
  readonly detail: string;
}

export interface EscalationAuditEntry {
  readonly sequence: number;
  readonly timestamp: string;
  readonly stage: EscalationAuditStage;
  readonly tierLevel: number | null;
  readonly outcome: EscalationAuditOutcome;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface EscalationEvaluationDecision {
  readonly evaluationFingerprint: string;
  readonly policyId: string;
  readonly policyName: string;
  readonly incidentId: string;
  readonly endpointId: string;
  readonly evaluatedAt: string;
  readonly severity: EscalationSeverity;
  readonly action: EscalationAction;
  readonly shouldNotify: boolean;
  readonly isEscalation: boolean;
  readonly suppressed: boolean;
  readonly suppressionReason: string | null;
  readonly selectedTierLevel: number | null;
  readonly selectedTierName: string | null;
  readonly previousTierLevel: number;
  readonly elapsedSinceIncidentStartMinutes: number;
  readonly elapsedSinceLastNotificationMinutes: number | null;
  readonly nextEscalationAt: string | null;
  readonly cooldownUntil: string | null;
  readonly routedTargets: readonly ResolvedEscalationTarget[];
  readonly skippedTiers: readonly SkippedTierRecord[];
  readonly stateSnapshot: EscalationDispatchState;
  readonly auditTrail: readonly EscalationAuditEntry[];
  readonly summary: string;
}

interface QuietHoursAssessment {
  readonly active: boolean;
  readonly bypassed: boolean;
  readonly timezone: string;
  readonly localTime: ZonedLocalTime;
}

interface CandidateTargetEntry {
  readonly target: EscalationTarget;
  readonly source: 'STATIC' | 'ROTATION_PRIMARY' | 'ROTATION_SECONDARY';
  readonly rotationShiftIndex: number | null;
  readonly rotationTimezone?: string;
}

interface NormalizedPolicy {
  readonly policyId: string;
  readonly name: string;
  readonly defaultTimezone: string;
  readonly cooldownMinutes: number;
  readonly suppressDuringMaintenance: boolean;
  readonly bypassCooldownOnSeverityEscalation: boolean;
  readonly enforceCooldownAcrossTiers: boolean;
  readonly severityMinimum?: EscalationSeverity;
  readonly globalQuietHours?: QuietHoursRule;
  readonly tiers: readonly EscalationTierRule[];
}

const SEVERITY_RANK: Readonly<Record<EscalationSeverity, number>> = {
  INFO: 1,
  WARNING: 2,
  CRITICAL: 3,
};

const VALID_SEVERITIES: ReadonlySet<EscalationSeverity> = new Set([
  'INFO',
  'WARNING',
  'CRITICAL',
]);

const ASYNC_CHANNEL_TYPES: ReadonlySet<EscalationChannelType> = new Set([
  'SLACK',
  'DISCORD',
  'WEBHOOK',
  'EMAIL',
]);

const WEEKDAY_INDEX_MAP: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const TIME_HH_MM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_TIME_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function getTimezoneFormatter(timezone: string): Intl.DateTimeFormat {
  const normalized = timezone.trim();
  if (!normalized) {
    throw new Error('La zona horaria IANA no puede estar vacía');
  }

  const cached = DATE_TIME_FORMATTERS.get(normalized);
  if (cached) {
    return cached;
  }

  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: normalized,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    DATE_TIME_FORMATTERS.set(normalized, formatter);
    return formatter;
  } catch {
    throw new Error(`Zona horaria IANA inválida: "${timezone}"`);
  }
}

function parseHhMmToMinutes(raw: string, fieldName: string): number {
  const trimmed = raw.trim();
  const match = TIME_HH_MM_PATTERN.exec(trimmed);
  if (!match) {
    throw new Error(`${fieldName} debe tener formato HH:MM (24h, ej. "22:00"): "${raw}"`);
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours * 60 + minutes;
}

function validateDaysOfWeek(days: readonly number[] | undefined, context: string): void {
  if (!days) return;
  for (const day of days) {
    if (!Number.isInteger(day) || day < 0 || day > 6) {
      throw new Error(`${context}: daysOfWeek debe contener enteros entre 0 (Dom) y 6 (Sáb)`);
    }
  }
}

function assertValidSeverity(severity: EscalationSeverity, context: string): void {
  if (!VALID_SEVERITIES.has(severity)) {
    throw new Error(`${context}: severidad inválida "${String(severity)}"`);
  }
}

function validateQuietHoursRule(rule: QuietHoursRule, context: string): void {
  const startMin = parseHhMmToMinutes(rule.startTime, `${context}.startTime`);
  const endMin = parseHhMmToMinutes(rule.endTime, `${context}.endTime`);
  if (startMin === endMin) {
    throw new Error(`${context}: startTime y endTime no pueden ser iguales ("${rule.startTime}")`);
  }
  if (rule.timezone !== undefined) {
    getTimezoneFormatter(rule.timezone);
  }
  if (rule.allowedSeverities) {
    rule.allowedSeverities.forEach((sev, idx) =>
      assertValidSeverity(sev, `${context}.allowedSeverities[${idx}]`)
    );
  }
  validateDaysOfWeek(rule.daysOfWeek, context);
}

function validateTarget(target: EscalationTarget, context: string): void {
  if (!target.targetId || target.targetId.trim().length === 0) {
    throw new Error(`${context}: targetId es obligatorio`);
  }
  if (!target.displayName || target.displayName.trim().length === 0) {
    throw new Error(`${context}: displayName es obligatorio`);
  }
  if (target.timezone !== undefined) {
    getTimezoneFormatter(target.timezone);
  }
  if (target.quietHours) {
    validateQuietHoursRule(target.quietHours, `${context}.quietHours`);
  }
}

function validateRotationSchedule(schedule: OnCallRotationSchedule, tierLevel: number): void {
  if (!schedule.rotationId || schedule.rotationId.trim().length === 0) {
    throw new Error(`Tier ${tierLevel}: rotationId es obligatorio`);
  }
  getTimezoneFormatter(schedule.timezone);

  if (!schedule.participants || schedule.participants.length === 0) {
    throw new Error(`Tier ${tierLevel}: la rotación debe incluir al menos un participante`);
  }
  schedule.participants.forEach((participant, index) => {
    validateTarget(participant, `Tier ${tierLevel}.rotation.participants[${index}]`);
  });

  const epoch =
    schedule.epochStartAt instanceof Date
      ? schedule.epochStartAt
      : new Date(schedule.epochStartAt);
  if (!Number.isFinite(epoch.getTime())) {
    throw new Error(`Tier ${tierLevel}: epochStartAt de rotación es inválido`);
  }

  const handoffHour = schedule.handoffHour ?? 9;
  if (!Number.isInteger(handoffHour) || handoffHour < 0 || handoffHour > 23) {
    throw new Error(`Tier ${tierLevel}: handoffHour debe ser un entero entre 0 y 23`);
  }
  const handoffMinute = schedule.handoffMinute ?? 0;
  if (!Number.isInteger(handoffMinute) || handoffMinute < 0 || handoffMinute > 59) {
    throw new Error(`Tier ${tierLevel}: handoffMinute debe ser un entero entre 0 y 59`);
  }
  const handoffDay = schedule.handoffDayOfWeek ?? 1;
  if (!Number.isInteger(handoffDay) || handoffDay < 0 || handoffDay > 6) {
    throw new Error(`Tier ${tierLevel}: handoffDayOfWeek debe ser un entero entre 0 y 6`);
  }

  if (schedule.cadence === 'CUSTOM_HOURS') {
    const duration = schedule.shiftDurationHours;
    if (duration === undefined || !Number.isFinite(duration) || duration <= 0) {
      throw new Error(
        `Tier ${tierLevel}: shiftDurationHours debe ser un número finito > 0 para cadencia CUSTOM_HOURS`
      );
    }
  }

  if (schedule.activeWindow) {
    const startMin = parseHhMmToMinutes(
      schedule.activeWindow.startTime,
      `Tier ${tierLevel}.rotation.activeWindow.startTime`
    );
    const endMin = parseHhMmToMinutes(
      schedule.activeWindow.endTime,
      `Tier ${tierLevel}.rotation.activeWindow.endTime`
    );
    if (startMin === endMin) {
      throw new Error(
        `Tier ${tierLevel}.rotation.activeWindow: startTime y endTime no pueden ser iguales`
      );
    }
    validateDaysOfWeek(
      schedule.activeWindow.daysOfWeek,
      `Tier ${tierLevel}.rotation.activeWindow`
    );
  }
}

function isWithinLocalTimeWindow(
  local: ZonedLocalTime,
  startTime: string,
  endTime: string,
  daysOfWeek?: readonly number[]
): boolean {
  const startMin = parseHhMmToMinutes(startTime, 'window.startTime');
  const endMin = parseHhMmToMinutes(endTime, 'window.endTime');

  const dayMatches = (day: number): boolean =>
    daysOfWeek === undefined || daysOfWeek.length === 0 || daysOfWeek.includes(day);

  if (startMin < endMin) {
    return (
      local.minutesSinceMidnight >= startMin &&
      local.minutesSinceMidnight < endMin &&
      dayMatches(local.dayOfWeek)
    );
  }

  // Ventana nocturna que cruza medianoche (ej. 22:00 -> 07:00):
  // En la mañana (< endMin) pertenece al día calendario anterior.
  if (local.minutesSinceMidnight >= startMin) {
    return dayMatches(local.dayOfWeek);
  }
  if (local.minutesSinceMidnight < endMin) {
    const previousDay = (local.dayOfWeek + 6) % 7;
    return dayMatches(previousDay);
  }
  return false;
}

function getWeeklyAnchorDay(
  local: ZonedLocalTime,
  handoffDayOfWeek: number,
  handoffMinutes: number
): number {
  let daysSinceHandoff = (local.dayOfWeek - handoffDayOfWeek + 7) % 7;
  if (daysSinceHandoff === 0 && local.minutesSinceMidnight < handoffMinutes) {
    daysSinceHandoff = 7;
  }
  return local.localDayIndex - daysSinceHandoff;
}

function tierMatchesSeverity(tier: EscalationTierRule, severity: EscalationSeverity): boolean {
  if (tier.severities && tier.severities.length > 0) {
    return tier.severities.includes(severity);
  }
  if (tier.minSeverity !== undefined) {
    return SEVERITY_RANK[severity] >= SEVERITY_RANK[tier.minSeverity];
  }
  return true;
}

function roundMinutes(ms: number): number {
  return Number((Math.max(0, ms) / 60_000).toFixed(2));
}

function formatTwoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Servicio de Dominio SRE para Evaluación de Políticas de Escalamiento On-Call
 * y Enrutamiento Determinista de Alertas:
 * - Evalúa escaleras multi-tier con progresión por ack-timeout (`ackTimeoutMinutes`).
 * - Resuelve rotaciones de guardia con zonas horarias IANA y soporte seguro para DST.
 * - Aplica horarios silenciosos (quiet hours) con break-glass en `CRITICAL`, diferimiento
 *   al siguiente nivel (`DEFER_TO_NEXT_TIER`) o degradación a canales asíncronos.
 * - Suprime ruido por reconocimiento (`ACK`), resolución, mantenimiento activo o cooldown.
 * - Emite una bitácora de auditoría determinista (`auditTrail`) por cada evaluación.
 */
export class EscalationPolicyService {
  private readonly incidentStates = new Map<string, EscalationDispatchState>();
  private readonly endpointCooldowns = new Map<string, EndpointCooldownState>();

  constructor(private readonly defaultPolicy?: EscalationPolicyConfig) {
    if (defaultPolicy) {
      EscalationPolicyService.validatePolicy(defaultPolicy);
    }
  }

  public static createInitialState(
    incidentId: string,
    endpointId: string
  ): EscalationDispatchState {
    const cleanIncidentId = incidentId.trim();
    const cleanEndpointId = endpointId.trim();
    if (!cleanIncidentId || !cleanEndpointId) {
      throw new Error('incidentId y endpointId son obligatorios para inicializar el estado');
    }

    return {
      incidentId: cleanIncidentId,
      endpointId: cleanEndpointId,
      currentTierLevel: 0,
      highestNotifiedTierLevel: 0,
      lastNotifiedSeverity: null,
      currentTierEnteredAt: null,
      lastNotifiedAt: null,
      lastEvaluatedAt: null,
      cooldownUntil: null,
      notificationCount: 0,
      suppressedCount: 0,
      acknowledged: false,
      resolved: false,
      notifiedTargetIds: Object.freeze([]),
    };
  }

  public static validatePolicy(policy: EscalationPolicyConfig): NormalizedPolicy {
    const policyId = policy.policyId?.trim();
    const name = policy.name?.trim();
    if (!policyId) {
      throw new Error('policyId es obligatorio para la política de escalamiento');
    }
    if (!name) {
      throw new Error('name es obligatorio para la política de escalamiento');
    }

    const defaultTimezone = policy.defaultTimezone?.trim() || 'UTC';
    getTimezoneFormatter(defaultTimezone);

    const cooldownMinutes = policy.cooldownMinutes ?? 15;
    if (!Number.isFinite(cooldownMinutes) || cooldownMinutes < 0) {
      throw new Error('cooldownMinutes debe ser un número finito >= 0');
    }

    if (policy.severityMinimum !== undefined) {
      assertValidSeverity(policy.severityMinimum, 'severityMinimum');
    }
    if (policy.globalQuietHours) {
      validateQuietHoursRule(policy.globalQuietHours, 'globalQuietHours');
    }

    if (!policy.tiers || policy.tiers.length === 0) {
      throw new Error('La política de escalamiento debe definir al menos un tier');
    }

    const seenLevels = new Set<number>();
    const normalizedTiers: EscalationTierRule[] = [];

    for (const tier of policy.tiers) {
      if (!Number.isInteger(tier.tierLevel) || tier.tierLevel < 1) {
        throw new Error(`tierLevel debe ser un entero >= 1 (recibido: ${String(tier.tierLevel)})`);
      }
      if (seenLevels.has(tier.tierLevel)) {
        throw new Error(`tierLevel duplicado en la política: ${tier.tierLevel}`);
      }
      seenLevels.add(tier.tierLevel);

      if (!tier.name || tier.name.trim().length === 0) {
        throw new Error(`Tier ${tier.tierLevel}: name es obligatorio`);
      }
      if (!Number.isFinite(tier.ackTimeoutMinutes) || tier.ackTimeoutMinutes < 0) {
        throw new Error(`Tier ${tier.tierLevel}: ackTimeoutMinutes debe ser >= 0`);
      }
      if (tier.minSeverity !== undefined) {
        assertValidSeverity(tier.minSeverity, `Tier ${tier.tierLevel}.minSeverity`);
      }
      if (tier.severities) {
        tier.severities.forEach((sev, idx) =>
          assertValidSeverity(sev, `Tier ${tier.tierLevel}.severities[${idx}]`)
        );
      }
      if (
        tier.repeatIntervalMinutes !== undefined &&
        (!Number.isFinite(tier.repeatIntervalMinutes) || tier.repeatIntervalMinutes < 1)
      ) {
        throw new Error(`Tier ${tier.tierLevel}: repeatIntervalMinutes debe ser >= 1`);
      }

      const staticTargets = tier.targets ?? [];
      staticTargets.forEach((target, idx) =>
        validateTarget(target, `Tier ${tier.tierLevel}.targets[${idx}]`)
      );

      if (tier.rotation) {
        validateRotationSchedule(tier.rotation, tier.tierLevel);
      }

      if (staticTargets.length === 0 && !tier.rotation) {
        throw new Error(
          `Tier ${tier.tierLevel}: debe configurar al menos un target estático o una rotación on-call`
        );
      }

      normalizedTiers.push({
        ...tier,
        name: tier.name.trim(),
        targets: staticTargets,
      });
    }

    normalizedTiers.sort((a, b) => a.tierLevel - b.tierLevel);

    return {
      policyId,
      name,
      defaultTimezone,
      cooldownMinutes,
      suppressDuringMaintenance: policy.suppressDuringMaintenance ?? true,
      bypassCooldownOnSeverityEscalation: policy.bypassCooldownOnSeverityEscalation ?? true,
      enforceCooldownAcrossTiers: policy.enforceCooldownAcrossTiers ?? false,
      severityMinimum: policy.severityMinimum,
      globalQuietHours: policy.globalQuietHours,
      tiers: Object.freeze(normalizedTiers),
    };
  }

  public static getZonedLocalTime(date: Date, timezone: string = 'UTC'): ZonedLocalTime {
    if (!Number.isFinite(date.getTime())) {
      throw new Error('La fecha proporcionada para conversión de zona horaria es inválida');
    }

    const formatter = getTimezoneFormatter(timezone);
    const parts = formatter.formatToParts(date);

    const lookup = new Map<string, string>();
    for (const part of parts) {
      if (part.type !== 'literal') {
        lookup.set(part.type, part.value);
      }
    }

    const year = Number(lookup.get('year'));
    const month = Number(lookup.get('month'));
    const day = Number(lookup.get('day'));
    const rawHour = Number(lookup.get('hour'));
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = Number(lookup.get('minute'));
    const second = Number(lookup.get('second'));
    const weekdayToken = lookup.get('weekday') ?? 'Sun';
    const dayOfWeek = WEEKDAY_INDEX_MAP[weekdayToken] ?? 0;

    const localDayIndex = Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
    const isoLocalDate = `${year}-${formatTwoDigits(month)}-${formatTwoDigits(day)}`;

    return {
      timezone: timezone.trim(),
      year,
      month,
      day,
      hour,
      minute,
      second,
      dayOfWeek,
      minutesSinceMidnight: hour * 60 + minute,
      localDayIndex,
      isoLocalDate,
      formattedLocalTime: `${isoLocalDate} ${formatTwoDigits(hour)}:${formatTwoDigits(minute)}`,
    };
  }

  public static isWithinQuietHours(
    date: Date,
    rule: QuietHoursRule,
    fallbackTimezone: string = 'UTC'
  ): boolean {
    validateQuietHoursRule(rule, 'quietHours');
    const tz = rule.timezone?.trim() || fallbackTimezone;
    const local = EscalationPolicyService.getZonedLocalTime(date, tz);
    return isWithinLocalTimeWindow(local, rule.startTime, rule.endTime, rule.daysOfWeek);
  }

  public static resolveRotationTarget(
    schedule: OnCallRotationSchedule,
    now: Date = new Date()
  ): ResolvedRotationResult {
    validateRotationSchedule(schedule, 1);
    const local = EscalationPolicyService.getZonedLocalTime(now, schedule.timezone);

    if (schedule.activeWindow) {
      const inWindow = isWithinLocalTimeWindow(
        local,
        schedule.activeWindow.startTime,
        schedule.activeWindow.endTime,
        schedule.activeWindow.daysOfWeek
      );
      if (!inWindow) {
        return {
          rotationId: schedule.rotationId,
          timezone: schedule.timezone,
          activeInWindow: false,
          shiftIndex: null,
          localTime: local,
          primary: null,
          secondary: null,
        };
      }
    }

    const epochDate =
      schedule.epochStartAt instanceof Date
        ? schedule.epochStartAt
        : new Date(schedule.epochStartAt);
    const epochLocal = EscalationPolicyService.getZonedLocalTime(epochDate, schedule.timezone);

    const handoffHour = schedule.handoffHour ?? 9;
    const handoffMinute = schedule.handoffMinute ?? 0;
    const handoffMinutes = handoffHour * 60 + handoffMinute;

    let shiftIndex: number;
    if (schedule.cadence === 'DAILY') {
      const nowShiftDay =
        local.localDayIndex - (local.minutesSinceMidnight < handoffMinutes ? 1 : 0);
      const epochShiftDay =
        epochLocal.localDayIndex - (epochLocal.minutesSinceMidnight < handoffMinutes ? 1 : 0);
      shiftIndex = nowShiftDay - epochShiftDay;
    } else if (schedule.cadence === 'WEEKLY') {
      const handoffDow = schedule.handoffDayOfWeek ?? 1;
      const nowAnchor = getWeeklyAnchorDay(local, handoffDow, handoffMinutes);
      const epochAnchor = getWeeklyAnchorDay(epochLocal, handoffDow, handoffMinutes);
      shiftIndex = Math.floor((nowAnchor - epochAnchor) / 7);
    } else {
      const durationMs = (schedule.shiftDurationHours ?? 12) * 3_600_000;
      shiftIndex = Math.floor((now.getTime() - epochDate.getTime()) / durationMs);
    }

    const total = schedule.participants.length;
    const primaryIdx = ((shiftIndex % total) + total) % total;
    const primary = schedule.participants[primaryIdx] ?? null;

    let secondary: EscalationTarget | null = null;
    if (schedule.includeSecondaryBackup && total > 1) {
      const secondaryIdx = (primaryIdx + 1) % total;
      secondary = schedule.participants[secondaryIdx] ?? null;
    }

    return {
      rotationId: schedule.rotationId,
      timezone: schedule.timezone,
      activeInWindow: true,
      shiftIndex,
      localTime: local,
      primary,
      secondary,
    };
  }

  public getIncidentState(incidentId: string): EscalationDispatchState | undefined {
    return this.incidentStates.get(incidentId.trim());
  }

  public getEndpointCooldown(endpointId: string): EndpointCooldownState | undefined {
    return this.endpointCooldowns.get(endpointId.trim());
  }

  public acknowledgeIncident(incidentId: string, at: Date = new Date()): void {
    const id = incidentId.trim();
    const current = this.incidentStates.get(id);
    if (!current) return;
    this.incidentStates.set(id, {
      ...current,
      acknowledged: true,
      lastEvaluatedAt: at,
    });
  }

  public resolveIncident(incidentId: string, at: Date = new Date()): void {
    const id = incidentId.trim();
    const current = this.incidentStates.get(id);
    if (!current) return;
    this.incidentStates.set(id, {
      ...current,
      resolved: true,
      lastEvaluatedAt: at,
    });
  }

  public resetIncident(incidentId: string): void {
    this.incidentStates.delete(incidentId.trim());
  }

  public clearAll(): void {
    this.incidentStates.clear();
    this.endpointCooldowns.clear();
  }

  public evaluate(
    incident: EscalationIncidentInput,
    options: EscalationEvaluationOptions = {},
    policyOverride?: EscalationPolicyConfig
  ): EscalationEvaluationDecision {
    const policy = policyOverride ?? this.defaultPolicy;
    if (!policy) {
      throw new Error(
        'Se requiere una política de escalamiento explícita o una política por defecto en EscalationPolicyService'
      );
    }

    const cleanIncidentId = incident.incidentId?.trim();
    const cleanEndpointId = incident.endpointId?.trim();
    if (!cleanIncidentId || !cleanEndpointId) {
      throw new Error('incidentId y endpointId son obligatorios para evaluar el escalamiento');
    }

    const priorState =
      options.priorState ??
      this.incidentStates.get(cleanIncidentId) ??
      EscalationPolicyService.createInitialState(cleanIncidentId, cleanEndpointId);
    const endpointCooldown =
      options.endpointCooldown !== undefined
        ? options.endpointCooldown
        : (this.endpointCooldowns.get(cleanEndpointId) ?? null);

    const decision = EscalationPolicyService.evaluatePolicy(policy, incident, {
      ...options,
      priorState,
      endpointCooldown,
    });

    this.incidentStates.set(cleanIncidentId, decision.stateSnapshot);
    if (decision.shouldNotify && decision.cooldownUntil !== null) {
      this.endpointCooldowns.set(cleanEndpointId, {
        endpointId: cleanEndpointId,
        lastIncidentId: cleanIncidentId,
        lastSeverity: incident.severity,
        lastNotifiedAt: new Date(decision.evaluatedAt),
        cooldownUntil: new Date(decision.cooldownUntil),
      });
    }

    return decision;
  }

  public static evaluatePolicy(
    policyInput: EscalationPolicyConfig,
    incident: EscalationIncidentInput,
    options: EscalationEvaluationOptions = {}
  ): EscalationEvaluationDecision {
    const policy = EscalationPolicyService.validatePolicy(policyInput);

    const incidentId = incident.incidentId?.trim();
    const endpointId = incident.endpointId?.trim();
    if (!incidentId || !endpointId) {
      throw new Error('incidentId y endpointId son obligatorios para evaluar el escalamiento');
    }
    assertValidSeverity(incident.severity, 'incident.severity');
    if (!Number.isFinite(incident.startedAt.getTime())) {
      throw new Error('incident.startedAt debe ser una fecha válida');
    }

    const now = options.now ?? new Date();
    const nowMs = now.getTime();
    if (!Number.isFinite(nowMs)) {
      throw new Error('La fecha de evaluación (now) de la política de escalamiento es inválida');
    }

    const priorState =
      options.priorState ?? EscalationPolicyService.createInitialState(incidentId, endpointId);
    const audit: EscalationAuditEntry[] = [];
    const skippedTiers: SkippedTierRecord[] = [];
    const nowIso = now.toISOString();

    const recordAudit = (
      stage: EscalationAuditStage,
      tierLevel: number | null,
      outcome: EscalationAuditOutcome,
      message: string,
      details?: Readonly<Record<string, string | number | boolean | null>>
    ): void => {
      audit.push({
        sequence: audit.length + 1,
        timestamp: nowIso,
        stage,
        tierLevel,
        outcome,
        message,
        ...(details ? { details } : {}),
      });
    };

    const elapsedSinceStartMin = roundMinutes(nowMs - incident.startedAt.getTime());
    const elapsedSinceLastNotifiedMin =
      priorState.lastNotifiedAt !== null
        ? roundMinutes(nowMs - priorState.lastNotifiedAt.getTime())
        : null;

    recordAudit(
      'VALIDATION',
      null,
      'PASSED',
      `Política "${policy.name}" validada con ${policy.tiers.length} tier(s) para incidente ${incidentId} (${incident.severity}).`,
      {
        policyId: policy.policyId,
        severity: incident.severity,
        previousTierLevel: priorState.currentTierLevel,
        elapsedSinceStartMinutes: elapsedSinceStartMin,
      }
    );

    const buildSuppressedResult = (params: {
      action: EscalationAction;
      suppressionReason: string;
      nextState: EscalationDispatchState;
      cooldownUntil?: string | null;
      selectedTierLevel?: number | null;
      selectedTierName?: string | null;
      nextEscalationAt?: string | null;
      suppressed?: boolean;
    }): EscalationEvaluationDecision => {
      const suppressedFlag = params.suppressed ?? true;
      const tierTag = params.selectedTierLevel ?? 0;
      return {
        evaluationFingerprint: `esc:${policy.policyId}:${incidentId}:${params.action}:t${tierTag}:${nowIso}`,
        policyId: policy.policyId,
        policyName: policy.name,
        incidentId,
        endpointId,
        evaluatedAt: nowIso,
        severity: incident.severity,
        action: params.action,
        shouldNotify: false,
        isEscalation: false,
        suppressed: suppressedFlag,
        suppressionReason: suppressedFlag ? params.suppressionReason : null,
        selectedTierLevel: params.selectedTierLevel ?? null,
        selectedTierName: params.selectedTierName ?? null,
        previousTierLevel: priorState.currentTierLevel,
        elapsedSinceIncidentStartMinutes: elapsedSinceStartMin,
        elapsedSinceLastNotificationMinutes: elapsedSinceLastNotifiedMin,
        nextEscalationAt: params.nextEscalationAt ?? null,
        cooldownUntil: params.cooldownUntil ?? priorState.cooldownUntil?.toISOString() ?? null,
        routedTargets: Object.freeze([]),
        skippedTiers: Object.freeze(skippedTiers),
        stateSnapshot: params.nextState,
        auditTrail: Object.freeze(audit),
        summary: params.suppressionReason,
      };
    };

    // 1. Supresión por ventana de mantenimiento activa
    if (policy.suppressDuringMaintenance && incident.inMaintenanceWindow) {
      const reason = incident.maintenanceWindowTitle
        ? `Escalamiento suprimido por ventana de mantenimiento activa ("${incident.maintenanceWindowTitle}").`
        : 'Escalamiento suprimido por ventana de mantenimiento activa.';
      recordAudit('MAINTENANCE_CHECK', null, 'SUPPRESSED', reason, {
        inMaintenanceWindow: true,
      });
      return buildSuppressedResult({
        action: 'SUPPRESS_MAINTENANCE',
        suppressionReason: reason,
        nextState: {
          ...priorState,
          lastEvaluatedAt: now,
          suppressedCount: priorState.suppressedCount + 1,
        },
      });
    }
    recordAudit(
      'MAINTENANCE_CHECK',
      null,
      'PASSED',
      'Sin ventana de mantenimiento activa bloqueante.'
    );

    // 2. Supresión por resolución o reconocimiento previo (ACK)
    if (incident.status === 'RESOLVED' || incident.resolvedAt) {
      const reason = `Incidente ${incidentId} ya resuelto; escalamiento detenido.`;
      recordAudit('LIFECYCLE_CHECK', null, 'SUPPRESSED', reason, {
        status: incident.status,
      });
      return buildSuppressedResult({
        action: 'SUPPRESS_RESOLVED',
        suppressionReason: reason,
        nextState: {
          ...priorState,
          resolved: true,
          lastEvaluatedAt: now,
          suppressedCount: priorState.suppressedCount + 1,
        },
      });
    }

    if (
      incident.status === 'INVESTIGATING' ||
      Boolean(incident.acknowledgedAt) ||
      priorState.acknowledged
    ) {
      const ackIso = incident.acknowledgedAt?.toISOString() ?? null;
      const reason = ackIso
        ? `Incidente reconocido (ACK) en ${ackIso}; progresión de escalamiento detenida.`
        : `Incidente en estado ${incident.status} (ACK confirmado); progresión de escalamiento detenida.`;
      recordAudit('LIFECYCLE_CHECK', null, 'SUPPRESSED', reason, {
        status: incident.status,
        acknowledgedAt: ackIso,
      });
      return buildSuppressedResult({
        action: 'SUPPRESS_ACKNOWLEDGED',
        suppressionReason: reason,
        nextState: {
          ...priorState,
          acknowledged: true,
          lastEvaluatedAt: now,
          suppressedCount: priorState.suppressedCount + 1,
        },
      });
    }
    recordAudit(
      'LIFECYCLE_CHECK',
      null,
      'PASSED',
      'Incidente OPEN sin reconocimiento (ACK) ni resolución.'
    );

    // 3. Filtro de severidad mínima de la política
    if (
      policy.severityMinimum !== undefined &&
      SEVERITY_RANK[incident.severity] < SEVERITY_RANK[policy.severityMinimum]
    ) {
      const reason = `Severidad ${incident.severity} inferior al mínimo de la política (${policy.severityMinimum}).`;
      recordAudit('SEVERITY_CHECK', null, 'SUPPRESSED', reason, {
        incidentSeverity: incident.severity,
        policySeverityMinimum: policy.severityMinimum,
      });
      return buildSuppressedResult({
        action: 'SUPPRESS_SEVERITY_FILTER',
        suppressionReason: reason,
        nextState: {
          ...priorState,
          lastEvaluatedAt: now,
          suppressedCount: priorState.suppressedCount + 1,
        },
      });
    }

    // 4. Cooldown entre incidentes sobre el mismo endpoint
    const endpointCooldown = options.endpointCooldown;
    if (
      endpointCooldown &&
      endpointCooldown.lastIncidentId !== incidentId &&
      nowMs < endpointCooldown.cooldownUntil.getTime()
    ) {
      const severityIncreased =
        SEVERITY_RANK[incident.severity] > SEVERITY_RANK[endpointCooldown.lastSeverity];
      if (policy.bypassCooldownOnSeverityEscalation && severityIncreased) {
        recordAudit(
          'COOLDOWN_CHECK',
          null,
          'PASSED',
          `Bypass de cooldown de endpoint por escalamiento de severidad (${endpointCooldown.lastSeverity} -> ${incident.severity}).`,
          {
            previousIncidentId: endpointCooldown.lastIncidentId,
            cooldownUntil: endpointCooldown.cooldownUntil.toISOString(),
          }
        );
      } else {
        const cooldownIso = endpointCooldown.cooldownUntil.toISOString();
        const reason = `Endpoint ${endpointId} en ventana de cooldown hasta ${cooldownIso} tras alerta previa (${endpointCooldown.lastIncidentId}).`;
        recordAudit('COOLDOWN_CHECK', null, 'SUPPRESSED', reason, {
          previousIncidentId: endpointCooldown.lastIncidentId,
          cooldownUntil: cooldownIso,
        });
        return buildSuppressedResult({
          action: 'SUPPRESS_COOLDOWN',
          suppressionReason: reason,
          cooldownUntil: cooldownIso,
          nextState: {
            ...priorState,
            lastEvaluatedAt: now,
            suppressedCount: priorState.suppressedCount + 1,
          },
        });
      }
    }

    // 5. Filtrar tiers elegibles por severidad
    const eligibleTiers: EscalationTierRule[] = [];
    for (const tier of policy.tiers) {
      if (tierMatchesSeverity(tier, incident.severity)) {
        eligibleTiers.push(tier);
      } else {
        const detail = `Tier ${tier.tierLevel} ("${tier.name}") omitido para severidad ${incident.severity}.`;
        skippedTiers.push({
          tierLevel: tier.tierLevel,
          tierName: tier.name,
          reason: 'SEVERITY_MISMATCH',
          detail,
        });
        recordAudit('TIER_EVALUATION', tier.tierLevel, 'SKIPPED', detail, {
          reason: 'SEVERITY_MISMATCH',
        });
      }
    }

    if (eligibleTiers.length === 0) {
      const reason = `Ningún tier de la política "${policy.name}" coincide con la severidad ${incident.severity}.`;
      recordAudit('SEVERITY_CHECK', null, 'SUPPRESSED', reason);
      return buildSuppressedResult({
        action: 'SUPPRESS_SEVERITY_FILTER',
        suppressionReason: reason,
        nextState: {
          ...priorState,
          lastEvaluatedAt: now,
          suppressedCount: priorState.suppressedCount + 1,
        },
      });
    }

    // 6. Progresión por ack-timeout / evaluación de estado previo
    let startingIdx = 0;
    let isEscalation = false;
    let intendedAction: 'PAGE_TIER' | 'ESCALATE_TIER' | 'REPEAT_NOTIFY' = 'PAGE_TIER';

    if (priorState.currentTierLevel === 0) {
      let remainingElapsedMin = elapsedSinceStartMin;
      while (startingIdx < eligibleTiers.length - 1) {
        const currentCandidate = eligibleTiers[startingIdx]!;
        if (
          currentCandidate.ackTimeoutMinutes > 0 &&
          remainingElapsedMin >= currentCandidate.ackTimeoutMinutes
        ) {
          const detail = `Ack-timeout de ${currentCandidate.ackTimeoutMinutes}m expirado desde el inicio del incidente (${elapsedSinceStartMin}m transcurridos).`;
          skippedTiers.push({
            tierLevel: currentCandidate.tierLevel,
            tierName: currentCandidate.name,
            reason: 'ACK_TIMEOUT_ELAPSED',
            detail,
          });
          recordAudit(
            'ACK_TIMEOUT_PROGRESSION',
            currentCandidate.tierLevel,
            'SKIPPED',
            detail
          );
          remainingElapsedMin -= currentCandidate.ackTimeoutMinutes;
          startingIdx += 1;
          isEscalation = true;
        } else {
          break;
        }
      }
      intendedAction = isEscalation ? 'ESCALATE_TIER' : 'PAGE_TIER';
    } else {
      const currentTier = policy.tiers.find(
        (t) => t.tierLevel === priorState.currentTierLevel
      );
      const currentAckTimeoutMin = currentTier?.ackTimeoutMinutes ?? 0;
      const tierEnteredAnchor = priorState.currentTierEnteredAt ?? priorState.lastNotifiedAt;
      const elapsedSinceTierEnteredMin =
        tierEnteredAnchor !== null ? roundMinutes(nowMs - tierEnteredAnchor.getTime()) : 0;
      const elapsedSinceNotified = elapsedSinceLastNotifiedMin ?? 0;
      const ackTimedOut =
        tierEnteredAnchor !== null && elapsedSinceTierEnteredMin >= currentAckTimeoutMin;

      const severityUpgraded =
        priorState.lastNotifiedSeverity !== null &&
        SEVERITY_RANK[incident.severity] > SEVERITY_RANK[priorState.lastNotifiedSeverity];

      const nextHigherIdx = eligibleTiers.findIndex(
        (t) => t.tierLevel > priorState.currentTierLevel
      );

      if (ackTimedOut && nextHigherIdx !== -1) {
        if (
          policy.enforceCooldownAcrossTiers &&
          priorState.cooldownUntil !== null &&
          nowMs < priorState.cooldownUntil.getTime()
        ) {
          const cooldownIso = priorState.cooldownUntil.toISOString();
          const reason = `Escalamiento a tier superior retenido por cooldown activo hasta ${cooldownIso}.`;
          recordAudit('COOLDOWN_CHECK', priorState.currentTierLevel, 'SUPPRESSED', reason, {
            cooldownUntil: cooldownIso,
          });
          return buildSuppressedResult({
            action: 'SUPPRESS_COOLDOWN',
            suppressionReason: reason,
            cooldownUntil: cooldownIso,
            nextState: {
              ...priorState,
              lastEvaluatedAt: now,
              suppressedCount: priorState.suppressedCount + 1,
            },
          });
        }

        let targetIdx = nextHigherIdx;
        let remMin = elapsedSinceTierEnteredMin - currentAckTimeoutMin;
        while (targetIdx < eligibleTiers.length - 1) {
          const stepTier = eligibleTiers[targetIdx]!;
          if (stepTier.ackTimeoutMinutes > 0 && remMin >= stepTier.ackTimeoutMinutes) {
            const detail = `Ack-timeout de ${stepTier.ackTimeoutMinutes}m expirado durante progresión en cadena.`;
            skippedTiers.push({
              tierLevel: stepTier.tierLevel,
              tierName: stepTier.name,
              reason: 'ACK_TIMEOUT_ELAPSED',
              detail,
            });
            recordAudit('ACK_TIMEOUT_PROGRESSION', stepTier.tierLevel, 'SKIPPED', detail);
            remMin -= stepTier.ackTimeoutMinutes;
            targetIdx += 1;
          } else {
            break;
          }
        }

        startingIdx = targetIdx;
        isEscalation = true;
        intendedAction = 'ESCALATE_TIER';
        recordAudit(
          'ACK_TIMEOUT_PROGRESSION',
          eligibleTiers[startingIdx]!.tierLevel,
          'ESCALATED',
          `Ack-timeout (${currentAckTimeoutMin}m) del Tier ${priorState.currentTierLevel} expirado; escalando al Tier ${eligibleTiers[startingIdx]!.tierLevel}.`
        );
      } else if (severityUpgraded) {
        if (
          !policy.bypassCooldownOnSeverityEscalation &&
          priorState.cooldownUntil !== null &&
          nowMs < priorState.cooldownUntil.getTime()
        ) {
          const cooldownIso = priorState.cooldownUntil.toISOString();
          const reason = `Re-notificación por cambio de severidad suprimida por cooldown hasta ${cooldownIso}.`;
          recordAudit('COOLDOWN_CHECK', priorState.currentTierLevel, 'SUPPRESSED', reason);
          return buildSuppressedResult({
            action: 'SUPPRESS_COOLDOWN',
            suppressionReason: reason,
            cooldownUntil: cooldownIso,
            nextState: {
              ...priorState,
              lastEvaluatedAt: now,
              suppressedCount: priorState.suppressedCount + 1,
            },
          });
        }

        const currentIdxInEligible = eligibleTiers.findIndex(
          (t) => t.tierLevel >= priorState.currentTierLevel
        );
        startingIdx = currentIdxInEligible !== -1 ? currentIdxInEligible : 0;
        isEscalation = true;
        intendedAction = 'ESCALATE_TIER';
        recordAudit(
          'SEVERITY_CHECK',
          eligibleTiers[startingIdx]!.tierLevel,
          'ESCALATED',
          `Severidad incrementada (${priorState.lastNotifiedSeverity} -> ${incident.severity}); re-evaluando despacho inmediato.`
        );
      } else if (currentTier?.repeatIntervalMinutes !== undefined && elapsedSinceNotified >= currentTier.repeatIntervalMinutes) {
        if (
          priorState.cooldownUntil !== null &&
          nowMs < priorState.cooldownUntil.getTime()
        ) {
          const cooldownIso = priorState.cooldownUntil.toISOString();
          const reason = `Re-notificación del Tier ${priorState.currentTierLevel} suprimida por ventana de cooldown hasta ${cooldownIso}.`;
          recordAudit('COOLDOWN_CHECK', priorState.currentTierLevel, 'SUPPRESSED', reason, {
            cooldownUntil: cooldownIso,
            repeatIntervalMinutes: currentTier.repeatIntervalMinutes,
          });
          return buildSuppressedResult({
            action: 'SUPPRESS_COOLDOWN',
            suppressionReason: reason,
            cooldownUntil: cooldownIso,
            nextState: {
              ...priorState,
              lastEvaluatedAt: now,
              suppressedCount: priorState.suppressedCount + 1,
            },
          });
        }

        const currentIdxInEligible = eligibleTiers.findIndex(
          (t) => t.tierLevel === priorState.currentTierLevel
        );
        startingIdx =
          currentIdxInEligible !== -1 ? currentIdxInEligible : eligibleTiers.length - 1;
        isEscalation = false;
        intendedAction = 'REPEAT_NOTIFY';
        recordAudit(
          'ACK_TIMEOUT_PROGRESSION',
          eligibleTiers[startingIdx]!.tierLevel,
          'MATCHED',
          `Intervalo de repetición (${currentTier.repeatIntervalMinutes}m) cumplido en Tier ${priorState.currentTierLevel}.`
        );
      } else {
        const nextEscalationAt =
          nextHigherIdx !== -1 && tierEnteredAnchor !== null
            ? new Date(
                tierEnteredAnchor.getTime() + currentAckTimeoutMin * 60_000
              ).toISOString()
            : currentTier?.repeatIntervalMinutes !== undefined && priorState.lastNotifiedAt !== null
              ? new Date(
                  priorState.lastNotifiedAt.getTime() +
                    currentTier.repeatIntervalMinutes * 60_000
                ).toISOString()
              : null;

        const waitMessage =
          nextHigherIdx !== -1
            ? `Esperando ACK en Tier ${priorState.currentTierLevel} (${elapsedSinceTierEnteredMin}/${currentAckTimeoutMin}m transcurridos antes de escalar a Tier ${eligibleTiers[nextHigherIdx]!.tierLevel}).`
            : `Nivel máximo elegible (Tier ${priorState.currentTierLevel}) ya notificado y sin nuevo escalamiento pendiente.`;

        recordAudit(
          'ACK_TIMEOUT_PROGRESSION',
          priorState.currentTierLevel,
          'PASSED',
          waitMessage,
          {
            nextEscalationAt,
          }
        );

        return buildSuppressedResult({
          action: 'NO_OP_WAITING_ACK_TIMEOUT',
          suppressionReason: waitMessage,
          selectedTierLevel: priorState.currentTierLevel,
          selectedTierName: currentTier?.name ?? null,
          nextEscalationAt,
          suppressed: false,
          nextState: {
            ...priorState,
            lastEvaluatedAt: now,
          },
        });
      }
    }

    // 7. Resolver rotación por zona horaria y quiet hours desde startingIdx
    let deferredByQuietHours = false;
    let suppressedByQuietHours = false;

    for (let idx = startingIdx; idx < eligibleTiers.length; idx += 1) {
      const tier = eligibleTiers[idx]!;
      const candidates = EscalationPolicyService.collectTierCandidates(
        tier,
        now,
        options.disabledChannelIds,
        recordAudit
      );

      if (candidates.length === 0) {
        const detail = `Tier ${tier.tierLevel} ("${tier.name}") no tiene destinos disponibles en este horario/rotación.`;
        skippedTiers.push({
          tierLevel: tier.tierLevel,
          tierName: tier.name,
          reason: tier.rotation ? 'OUTSIDE_ROTATION_WINDOW' : 'NO_AVAILABLE_TARGETS',
          detail,
        });
        recordAudit('TIER_EVALUATION', tier.tierLevel, 'SKIPPED', detail);
        if (idx > startingIdx) isEscalation = true;
        continue;
      }

      const quietBehavior = tier.quietHoursBehavior ?? 'SUPPRESS';
      const routedTargets: ResolvedEscalationTarget[] = [];
      let blockedCount = 0;

      for (const candidate of candidates) {
        const resolved = EscalationPolicyService.evaluateTargetQuietHours(
          candidate,
          policy,
          incident.severity,
          quietBehavior,
          now
        );

        if (resolved.routed) {
          routedTargets.push(resolved.routed);
          if (resolved.routed.bypassedQuietHours) {
            recordAudit(
              'QUIET_HOURS_CHECK',
              tier.tierLevel,
              'PASSED',
              `Break-glass (${incident.severity}): "${resolved.routed.displayName}" notificado pese a horario silencioso en ${resolved.routed.timezone} (${resolved.routed.localTime}).`
            );
          } else if (resolved.routed.downgradedToAsync) {
            recordAudit(
              'QUIET_HOURS_CHECK',
              tier.tierLevel,
              'MATCHED',
              `Degradación asíncrona en quiet hours para "${resolved.routed.displayName}" hacia ${resolved.routed.channelType}.`
            );
          }
        } else {
          blockedCount += 1;
          recordAudit(
            'QUIET_HOURS_CHECK',
            tier.tierLevel,
            'SUPPRESSED',
            resolved.reason
          );
        }
      }

      if (routedTargets.length > 0) {
        const escalatedBeyondStarting = idx > startingIdx;
        const escalatedFromPrior =
          priorState.currentTierLevel > 0 && tier.tierLevel > priorState.currentTierLevel;
        const finalIsEscalation =
          isEscalation || escalatedBeyondStarting || escalatedFromPrior;

        const finalAction: EscalationAction =
          intendedAction === 'REPEAT_NOTIFY' && !escalatedBeyondStarting
            ? 'REPEAT_NOTIFY'
            : finalIsEscalation
              ? 'ESCALATE_TIER'
              : 'PAGE_TIER';

        const nextTier = eligibleTiers[idx + 1];
        const tierEnteredAt =
          priorState.currentTierLevel === tier.tierLevel &&
          priorState.currentTierEnteredAt !== null
            ? priorState.currentTierEnteredAt
            : now;

        const nextEscalationAt = nextTier
          ? new Date(tierEnteredAt.getTime() + tier.ackTimeoutMinutes * 60_000).toISOString()
          : tier.repeatIntervalMinutes !== undefined
            ? new Date(nowMs + tier.repeatIntervalMinutes * 60_000).toISOString()
            : null;

        const cooldownUntilDate =
          policy.cooldownMinutes > 0
            ? new Date(nowMs + policy.cooldownMinutes * 60_000)
            : null;
        const cooldownUntilIso = cooldownUntilDate ? cooldownUntilDate.toISOString() : null;

        const notifiedTargetsSet = new Set<string>(priorState.notifiedTargetIds);
        for (const rt of routedTargets) {
          notifiedTargetsSet.add(rt.targetId);
        }

        const nextState: EscalationDispatchState = {
          incidentId,
          endpointId,
          currentTierLevel: tier.tierLevel,
          highestNotifiedTierLevel: Math.max(
            priorState.highestNotifiedTierLevel,
            tier.tierLevel
          ),
          lastNotifiedSeverity: incident.severity,
          currentTierEnteredAt: tierEnteredAt,
          lastNotifiedAt: now,
          lastEvaluatedAt: now,
          cooldownUntil: cooldownUntilDate,
          notificationCount: priorState.notificationCount + 1,
          suppressedCount: priorState.suppressedCount,
          acknowledged: false,
          resolved: false,
          notifiedTargetIds: Object.freeze(Array.from(notifiedTargetsSet)),
        };

        const targetSummary = routedTargets
          .map((t) => `${t.displayName} (${t.channelType})`)
          .join(', ');
        const summary = `${finalAction}: Tier ${tier.tierLevel} ("${tier.name}") enruta ${incident.severity} para ${incident.endpointName ?? endpointId} hacia [${targetSummary}].`;

        recordAudit('ROUTING_DECISION', tier.tierLevel, 'ROUTED', summary, {
          action: finalAction,
          routedCount: routedTargets.length,
          blockedByQuietHoursCount: blockedCount,
          nextEscalationAt,
          cooldownUntil: cooldownUntilIso,
        });

        return {
          evaluationFingerprint: `esc:${policy.policyId}:${incidentId}:${finalAction}:t${tier.tierLevel}:${nowIso}`,
          policyId: policy.policyId,
          policyName: policy.name,
          incidentId,
          endpointId,
          evaluatedAt: nowIso,
          severity: incident.severity,
          action: finalAction,
          shouldNotify: true,
          isEscalation: finalIsEscalation,
          suppressed: false,
          suppressionReason: null,
          selectedTierLevel: tier.tierLevel,
          selectedTierName: tier.name,
          previousTierLevel: priorState.currentTierLevel,
          elapsedSinceIncidentStartMinutes: elapsedSinceStartMin,
          elapsedSinceLastNotificationMinutes: elapsedSinceLastNotifiedMin,
          nextEscalationAt,
          cooldownUntil: cooldownUntilIso,
          routedTargets: Object.freeze(routedTargets),
          skippedTiers: Object.freeze(skippedTiers),
          stateSnapshot: nextState,
          auditTrail: Object.freeze(audit),
          summary,
        };
      }

      // Todos los destinos de este tier quedaron en quiet hours
      if (quietBehavior === 'DEFER_TO_NEXT_TIER') {
        deferredByQuietHours = true;
        const detail = `Tier ${tier.tierLevel} ("${tier.name}") diferido al siguiente nivel por horario silencioso.`;
        skippedTiers.push({
          tierLevel: tier.tierLevel,
          tierName: tier.name,
          reason: 'QUIET_HOURS',
          detail,
        });
        recordAudit('TIER_EVALUATION', tier.tierLevel, 'SKIPPED', detail, {
          quietHoursBehavior: quietBehavior,
        });
        isEscalation = true;
        continue;
      }

      suppressedByQuietHours = true;
      const reason = `Notificación en Tier ${tier.tierLevel} ("${tier.name}") suprimida por horario silencioso para severidad ${incident.severity}.`;
      recordAudit('ROUTING_DECISION', tier.tierLevel, 'SUPPRESSED', reason, {
        quietHoursBehavior: quietBehavior,
      });
      return buildSuppressedResult({
        action: 'SUPPRESS_QUIET_HOURS',
        suppressionReason: reason,
        nextState: {
          ...priorState,
          lastEvaluatedAt: now,
          suppressedCount: priorState.suppressedCount + 1,
        },
      });
    }

    const fallbackReason =
      deferredByQuietHours || suppressedByQuietHours
        ? `Todos los tiers elegibles quedaron suprimidos o diferidos por horario silencioso para severidad ${incident.severity}.`
        : 'Ningún tier elegible tuvo destinos disponibles en rotación o canales activos.';

    recordAudit('ROUTING_DECISION', null, 'SUPPRESSED', fallbackReason);

    return buildSuppressedResult({
      action:
        deferredByQuietHours || suppressedByQuietHours
          ? 'SUPPRESS_QUIET_HOURS'
          : 'SUPPRESS_SEVERITY_FILTER',
      suppressionReason: fallbackReason,
      nextState: {
        ...priorState,
        lastEvaluatedAt: now,
        suppressedCount: priorState.suppressedCount + 1,
      },
    });
  }

  private static collectTierCandidates(
    tier: EscalationTierRule,
    now: Date,
    disabledChannelIds: ReadonlySet<string> | undefined,
    recordAudit: (
      stage: EscalationAuditStage,
      tierLevel: number | null,
      outcome: EscalationAuditOutcome,
      message: string,
      details?: Readonly<Record<string, string | number | boolean | null>>
    ) => void
  ): CandidateTargetEntry[] {
    const collected: CandidateTargetEntry[] = [];
    const seenTargetIds = new Set<string>();

    const pushIfAvailable = (entry: CandidateTargetEntry): void => {
      if (seenTargetIds.has(entry.target.targetId)) {
        return;
      }
      if (
        entry.target.channelId &&
        disabledChannelIds &&
        disabledChannelIds.has(entry.target.channelId)
      ) {
        recordAudit(
          'TIER_EVALUATION',
          tier.tierLevel,
          'SKIPPED',
          `Destino "${entry.target.displayName}" omitido porque el canal "${entry.target.channelId}" está deshabilitado.`
        );
        return;
      }
      seenTargetIds.add(entry.target.targetId);
      collected.push(entry);
    };

    if (tier.rotation) {
      const rotationResult = EscalationPolicyService.resolveRotationTarget(tier.rotation, now);
      if (!rotationResult.activeInWindow) {
        recordAudit(
          'TIMEZONE_ROTATION',
          tier.tierLevel,
          'SKIPPED',
          `Rotación "${rotationResult.rotationId}" fuera de ventana activa en ${rotationResult.timezone} (${rotationResult.localTime.formattedLocalTime}).`
        );
      } else {
        if (rotationResult.primary) {
          recordAudit(
            'TIMEZONE_ROTATION',
            tier.tierLevel,
            'MATCHED',
            `Rotación "${rotationResult.rotationId}" (${rotationResult.timezone}, ${rotationResult.localTime.formattedLocalTime}) asigna turno #${rotationResult.shiftIndex} a "${rotationResult.primary.displayName}".`,
            {
              shiftIndex: rotationResult.shiftIndex,
              timezone: rotationResult.timezone,
            }
          );
          pushIfAvailable({
            target: rotationResult.primary,
            source: 'ROTATION_PRIMARY',
            rotationShiftIndex: rotationResult.shiftIndex,
            rotationTimezone: rotationResult.timezone,
          });
        }
        if (rotationResult.secondary) {
          pushIfAvailable({
            target: rotationResult.secondary,
            source: 'ROTATION_SECONDARY',
            rotationShiftIndex: rotationResult.shiftIndex,
            rotationTimezone: rotationResult.timezone,
          });
        }
      }
    }

    for (const staticTarget of tier.targets ?? []) {
      pushIfAvailable({
        target: staticTarget,
        source: 'STATIC',
        rotationShiftIndex: null,
      });
    }

    return collected;
  }

  private static assessQuietRule(
    now: Date,
    rule: QuietHoursRule,
    fallbackTimezone: string,
    severity: EscalationSeverity,
    bypassOnCriticalDefault: boolean
  ): QuietHoursAssessment {
    const timezone = rule.timezone?.trim() || fallbackTimezone;
    const localTime = EscalationPolicyService.getZonedLocalTime(now, timezone);
    const active = isWithinLocalTimeWindow(
      localTime,
      rule.startTime,
      rule.endTime,
      rule.daysOfWeek
    );

    if (!active) {
      return { active: false, bypassed: false, timezone, localTime };
    }

    const bypassed =
      rule.allowedSeverities !== undefined
        ? rule.allowedSeverities.includes(severity)
        : severity === 'CRITICAL' && bypassOnCriticalDefault;

    return { active: true, bypassed, timezone, localTime };
  }

  private static evaluateTargetQuietHours(
    candidate: CandidateTargetEntry,
    policy: NormalizedPolicy,
    severity: EscalationSeverity,
    behavior: QuietHoursBehavior,
    now: Date
  ): { routed: ResolvedEscalationTarget | null; reason: string } {
    const { target, source, rotationShiftIndex, rotationTimezone } = candidate;
    const targetTimezone =
      target.timezone?.trim() || rotationTimezone || policy.defaultTimezone;
    const targetLocal = EscalationPolicyService.getZonedLocalTime(now, targetTimezone);
    const bypassDefault = target.bypassQuietHoursOnCritical !== false;

    const targetAssessment = target.quietHours
      ? EscalationPolicyService.assessQuietRule(
          now,
          target.quietHours,
          targetTimezone,
          severity,
          bypassDefault
        )
      : null;

    const globalAssessment = policy.globalQuietHours
      ? EscalationPolicyService.assessQuietRule(
          now,
          policy.globalQuietHours,
          policy.defaultTimezone,
          severity,
          bypassDefault
        )
      : null;

    const blockedByTarget = Boolean(
      targetAssessment?.active && !targetAssessment.bypassed
    );
    const blockedByGlobal = Boolean(
      globalAssessment?.active && !globalAssessment.bypassed
    );
    const blocked = blockedByTarget || blockedByGlobal;

    const inQuietHours = Boolean(targetAssessment?.active || globalAssessment?.active);
    const bypassedQuietHours =
      !blocked &&
      Boolean(
        (targetAssessment?.active && targetAssessment.bypassed) ||
          (globalAssessment?.active && globalAssessment.bypassed)
      );

    if (!blocked || behavior === 'ALLOW') {
      return {
        routed: {
          targetId: target.targetId,
          displayName: target.displayName,
          channelType: target.channelType,
          channelId: target.channelId ?? null,
          destination: target.destination ?? null,
          timezone: targetTimezone,
          localTime: targetLocal.formattedLocalTime,
          source,
          rotationShiftIndex,
          inQuietHours,
          bypassedQuietHours: bypassedQuietHours || (blocked && behavior === 'ALLOW'),
          downgradedToAsync: false,
        },
        reason: '',
      };
    }

    if (behavior === 'DOWNGRADE_TO_ASYNC') {
      if (ASYNC_CHANNEL_TYPES.has(target.channelType)) {
        return {
          routed: {
            targetId: target.targetId,
            displayName: target.displayName,
            channelType: target.channelType,
            channelId: target.channelId ?? null,
            destination: target.destination ?? null,
            timezone: targetTimezone,
            localTime: targetLocal.formattedLocalTime,
            source,
            rotationShiftIndex,
            inQuietHours: true,
            bypassedQuietHours: false,
            downgradedToAsync: true,
          },
          reason: '',
        };
      }

      if (target.asyncFallbackTarget) {
        return {
          routed: {
            targetId: target.targetId,
            displayName: target.displayName,
            channelType: target.asyncFallbackTarget.channelType,
            channelId: target.asyncFallbackTarget.channelId ?? target.channelId ?? null,
            destination: target.asyncFallbackTarget.destination ?? target.destination ?? null,
            timezone: targetTimezone,
            localTime: targetLocal.formattedLocalTime,
            source,
            rotationShiftIndex,
            inQuietHours: true,
            bypassedQuietHours: false,
            downgradedToAsync: true,
          },
          reason: '',
        };
      }

      return {
        routed: null,
        reason: `Destino "${target.displayName}" (${target.channelType}) en horario silencioso (${targetLocal.formattedLocalTime} ${targetTimezone}) sin fallback asíncrono.`,
      };
    }

    const activeTz = blockedByTarget
      ? (targetAssessment?.timezone ?? targetTimezone)
      : (globalAssessment?.timezone ?? policy.defaultTimezone);
    const activeTime = blockedByTarget
      ? (targetAssessment?.localTime.formattedLocalTime ?? targetLocal.formattedLocalTime)
      : (globalAssessment?.localTime.formattedLocalTime ?? targetLocal.formattedLocalTime);

    return {
      routed: null,
      reason: `Destino "${target.displayName}" en horario silencioso (${activeTime} ${activeTz}) para severidad ${severity}.`,
    };
  }
}
