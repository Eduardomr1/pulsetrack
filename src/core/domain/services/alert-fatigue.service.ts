import { HealthCheckResult } from '../entities/health-check.entity';
import {
  Incident,
  IncidentSeverity,
  IncidentStatus,
} from '../entities/incident.entity';
import { HealthStatusType } from '../value-objects/health-status.vo';

export type AlertFatigueStatus =
  | 'healthy'
  | 'elevated'
  | 'fatigued'
  | 'burnout_risk';

export type RemediationPriority = 'low' | 'medium' | 'high' | 'critical';

export type RemediationActionCode =
  | 'INCREASE_CONSECUTIVE_FAILURES'
  | 'ADD_COOLDOWN_SECONDS'
  | 'ENABLE_DEDUPLICATION_WINDOW'
  | 'SUPPRESS_FLAPPING'
  | 'CONFIGURE_QUIET_HOURS_ROUTING'
  | 'MAINTAIN_CURRENT_POLICY';

export interface AlertFatigueProbeSample {
  readonly timestamp: Date;
  readonly isUp?: boolean;
  readonly status?: HealthStatusType | 'UP';
  readonly statusCode?: number | null;
}

export interface AlertFatigueIncidentRecord {
  readonly id: string;
  readonly startedAt: Date;
  readonly resolvedAt?: Date | null;
  readonly acknowledgedAt?: Date | null;
  readonly status?: IncidentStatus;
  readonly severity?: IncidentSeverity;
  readonly consecutiveFailures?: number;
  readonly summary?: string;
}

export interface AlertFatigueConfig {
  readonly flapWindowMinutes?: number;
  readonly flapTransitionThreshold?: number;
  readonly transientThresholdSeconds?: number;
  readonly burstWindowMinutes?: number;
  readonly minBurstSize?: number;
  readonly quietHoursStartHour?: number;
  readonly quietHoursEndHour?: number;
  readonly timezoneOffsetMinutes?: number;
  readonly currentMinConsecutiveFailures?: number;
  readonly currentCooldownSeconds?: number;
  readonly now?: Date;
}

export interface FlappingWindowMetrics {
  readonly flapWindowMinutes: number;
  readonly flapTransitionThreshold: number;
  readonly totalProbes: number;
  readonly validProbes: number;
  readonly totalStateTransitions: number;
  readonly maxTransitionsInWindow: number;
  readonly transitionsPerHour: number;
  readonly transitionDensity: number;
  readonly flapEpisodeCount: number;
  readonly flappingIndex: number;
  readonly isFlapping: boolean;
  readonly peakWindowStart: string | null;
  readonly peakWindowEnd: string | null;
}

export interface TransientNoiseMetrics {
  readonly transientThresholdSeconds: number;
  readonly totalIncidents: number;
  readonly resolvedIncidents: number;
  readonly openIncidents: number;
  readonly transientCount: number;
  readonly transientRatio: number;
  readonly unacknowledgedTransientCount: number;
  readonly meanDurationSeconds: number | null;
  readonly medianDurationSeconds: number | null;
  readonly transientIncidentIds: readonly string[];
}

export interface AlertBurstCluster {
  readonly clusterId: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly spanMinutes: number;
  readonly incidentCount: number;
  readonly incidentIds: readonly string[];
  readonly peakSeverity: IncidentSeverity;
}

export interface AlertStormMetrics {
  readonly burstWindowMinutes: number;
  readonly minBurstSize: number;
  readonly totalClusters: number;
  readonly stormClusterCount: number;
  readonly maxBurstSize: number;
  readonly incidentsInStorms: number;
  readonly stormIncidentRatio: number;
  readonly hasAlertStorm: boolean;
  readonly stormClusters: readonly AlertBurstCluster[];
}

export interface OffHoursBurdenMetrics {
  readonly quietHoursStartHour: number;
  readonly quietHoursEndHour: number;
  readonly timezoneOffsetMinutes: number;
  readonly quietHoursLabel: string;
  readonly totalIncidents: number;
  readonly offHoursIncidentCount: number;
  readonly offHoursRatio: number;
  readonly criticalOffHoursCount: number;
  readonly offHoursIncidentIds: readonly string[];
}

export interface FatigueScoreBreakdown {
  readonly flappingScore: number;
  readonly transientNoiseScore: number;
  readonly alertStormScore: number;
  readonly offHoursScore: number;
}

export interface AlertFatigueRecommendation {
  readonly code: RemediationActionCode;
  readonly priority: RemediationPriority;
  readonly title: string;
  readonly description: string;
  readonly suggestedSetting?: {
    readonly parameter: string;
    readonly value: string | number;
  };
}

export interface AlertFatigueReport {
  readonly evaluatedAt: string;
  readonly fatigueScore: number;
  readonly status: AlertFatigueStatus;
  readonly scoreBreakdown: FatigueScoreBreakdown;
  readonly flapping: FlappingWindowMetrics;
  readonly transientNoise: TransientNoiseMetrics;
  readonly alertStorms: AlertStormMetrics;
  readonly offHours: OffHoursBurdenMetrics;
  readonly recommendations: readonly AlertFatigueRecommendation[];
  readonly summary: string;
}

interface ResolvedAlertFatigueConfig {
  readonly flapWindowMinutes: number;
  readonly flapTransitionThreshold: number;
  readonly transientThresholdSeconds: number;
  readonly burstWindowMinutes: number;
  readonly minBurstSize: number;
  readonly quietHoursStartHour: number;
  readonly quietHoursEndHour: number;
  readonly timezoneOffsetMinutes: number;
  readonly currentMinConsecutiveFailures: number;
  readonly currentCooldownSeconds: number;
  readonly now?: Date;
}

interface NormalizedProbe {
  readonly timestampMs: number;
  readonly isUp: boolean;
}

interface NormalizedIncident {
  readonly id: string;
  readonly startedAtMs: number;
  readonly resolvedAtMs: number | null;
  readonly acknowledgedAtMs: number | null;
  readonly isResolved: boolean;
  readonly severity: IncidentSeverity;
}

const DEFAULT_FLAP_WINDOW_MINUTES = 60;
const DEFAULT_FLAP_TRANSITION_THRESHOLD = 4;
const DEFAULT_TRANSIENT_THRESHOLD_SECONDS = 120;
const DEFAULT_BURST_WINDOW_MINUTES = 30;
const DEFAULT_MIN_BURST_SIZE = 3;
const DEFAULT_QUIET_HOURS_START = 22;
const DEFAULT_QUIET_HOURS_END = 7;
const DEFAULT_TIMEZONE_OFFSET_MINUTES = 0;
const DEFAULT_MIN_CONSECUTIVE_FAILURES = 3;
const DEFAULT_COOLDOWN_SECONDS = 30;

const MS_PER_SECOND = 1_000;
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;

const SEVERITY_RANK: Readonly<Record<IncidentSeverity, number>> = {
  INFO: 1,
  WARNING: 2,
  CRITICAL: 3,
};

const PRIORITY_RANK: Readonly<Record<RemediationPriority, number>> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

/**
 * Pure Domain Service implementing the SRE Alert Noise & Fatigue Auditor:
 * - Quantifies UP<->DOWN flapping inside sliding probe windows (`flapWindowMinutes`)
 * - Computes short-lived / transient incident noise ratio (`transientThresholdSeconds`)
 * - Clusters alert bursts within `burstWindowMinutes` to surface alert storms and max burst size
 * - Measures off-hours / night-page burden across configurable quiet hours and timezone offsets
 * - Synthesizes a deterministic Composite Fatigue Score (`0-100`), status tier
 *   (`healthy | elevated | fatigued | burnout_risk`), and prioritized remediation recommendations.
 */
export class AlertFatigueService {
  public static fromHealthChecks(
    checks: readonly HealthCheckResult[]
  ): AlertFatigueProbeSample[] {
    return checks.map((check) => ({
      timestamp: check.timestamp,
      isUp: !check.isFailed(),
      status: check.status.value,
      statusCode: check.statusCode,
    }));
  }

  public static fromIncidents(
    incidents: readonly Incident[]
  ): AlertFatigueIncidentRecord[] {
    return incidents.map((incident) => ({
      id: incident.id,
      startedAt: incident.startedAt,
      resolvedAt: incident.resolvedAt,
      acknowledgedAt: incident.acknowledgedAt,
      status: incident.status,
      severity: incident.severity,
      consecutiveFailures: incident.consecutiveFailures,
      summary: incident.summary,
    }));
  }

  public analyze(
    probes: readonly AlertFatigueProbeSample[],
    incidents: readonly AlertFatigueIncidentRecord[],
    config: AlertFatigueConfig = {}
  ): AlertFatigueReport {
    return AlertFatigueService.analyze(probes, incidents, config);
  }

  public static analyze(
    probes: readonly AlertFatigueProbeSample[],
    incidents: readonly AlertFatigueIncidentRecord[],
    config: AlertFatigueConfig = {}
  ): AlertFatigueReport {
    const resolved = this.resolveConfig(config);
    const normalizedProbes = this.normalizeProbes(probes);
    const normalizedIncidents = this.normalizeIncidents(incidents);

    const evaluatedAtMs = this.resolveEvaluatedAtMs(
      resolved.now,
      normalizedProbes,
      normalizedIncidents
    );
    const evaluatedAt = new Date(evaluatedAtMs);

    const flapping = this.computeFlappingMetrics(
      probes.length,
      normalizedProbes,
      resolved
    );
    const transientNoise = this.computeTransientNoiseMetrics(
      normalizedIncidents,
      resolved
    );
    const alertStorms = this.computeAlertStormMetrics(
      normalizedIncidents,
      resolved
    );
    const offHours = this.computeOffHoursMetrics(normalizedIncidents, resolved);

    const scoreBreakdown = this.computeScoreBreakdown(
      flapping,
      transientNoise,
      alertStorms,
      offHours
    );

    const fatigueScore = this.round2(
      this.clamp(
        scoreBreakdown.flappingScore +
          scoreBreakdown.transientNoiseScore +
          scoreBreakdown.alertStormScore +
          scoreBreakdown.offHoursScore,
        0,
        100
      )
    );

    const status = this.classifyStatus(fatigueScore);

    const recommendations = this.buildRecommendations({
      flapping,
      transientNoise,
      alertStorms,
      offHours,
      scoreBreakdown,
      config: resolved,
    });

    const summary = this.buildSummary({
      fatigueScore,
      status,
      flapping,
      transientNoise,
      alertStorms,
      offHours,
    });

    return {
      evaluatedAt: evaluatedAt.toISOString(),
      fatigueScore,
      status,
      scoreBreakdown,
      flapping,
      transientNoise,
      alertStorms,
      offHours,
      recommendations: Object.freeze(recommendations),
      summary,
    };
  }

  private static resolveConfig(
    config: AlertFatigueConfig
  ): ResolvedAlertFatigueConfig {
    const flapWindowMinutes =
      config.flapWindowMinutes ?? DEFAULT_FLAP_WINDOW_MINUTES;
    if (!Number.isFinite(flapWindowMinutes) || flapWindowMinutes <= 0) {
      throw new Error('flapWindowMinutes must be a finite number > 0');
    }

    const flapTransitionThreshold =
      config.flapTransitionThreshold ?? DEFAULT_FLAP_TRANSITION_THRESHOLD;
    if (
      !Number.isInteger(flapTransitionThreshold) ||
      flapTransitionThreshold < 2
    ) {
      throw new Error('flapTransitionThreshold must be an integer >= 2');
    }

    const transientThresholdSeconds =
      config.transientThresholdSeconds ?? DEFAULT_TRANSIENT_THRESHOLD_SECONDS;
    if (
      !Number.isFinite(transientThresholdSeconds) ||
      transientThresholdSeconds <= 0
    ) {
      throw new Error('transientThresholdSeconds must be a finite number > 0');
    }

    const burstWindowMinutes =
      config.burstWindowMinutes ?? DEFAULT_BURST_WINDOW_MINUTES;
    if (!Number.isFinite(burstWindowMinutes) || burstWindowMinutes <= 0) {
      throw new Error('burstWindowMinutes must be a finite number > 0');
    }

    const minBurstSize = config.minBurstSize ?? DEFAULT_MIN_BURST_SIZE;
    if (!Number.isInteger(minBurstSize) || minBurstSize < 2) {
      throw new Error('minBurstSize must be an integer >= 2');
    }

    const quietHoursStartHour =
      config.quietHoursStartHour ?? DEFAULT_QUIET_HOURS_START;
    if (
      !Number.isInteger(quietHoursStartHour) ||
      quietHoursStartHour < 0 ||
      quietHoursStartHour > 23
    ) {
      throw new Error(
        'quietHoursStartHour must be an integer between 0 and 23'
      );
    }

    const quietHoursEndHour =
      config.quietHoursEndHour ?? DEFAULT_QUIET_HOURS_END;
    if (
      !Number.isInteger(quietHoursEndHour) ||
      quietHoursEndHour < 0 ||
      quietHoursEndHour > 23
    ) {
      throw new Error('quietHoursEndHour must be an integer between 0 and 23');
    }

    const timezoneOffsetMinutes =
      config.timezoneOffsetMinutes ?? DEFAULT_TIMEZONE_OFFSET_MINUTES;
    if (
      !Number.isInteger(timezoneOffsetMinutes) ||
      timezoneOffsetMinutes < -720 ||
      timezoneOffsetMinutes > 840
    ) {
      throw new Error(
        'timezoneOffsetMinutes must be an integer between -720 and 840'
      );
    }

    const currentMinConsecutiveFailures =
      config.currentMinConsecutiveFailures ?? DEFAULT_MIN_CONSECUTIVE_FAILURES;
    if (
      !Number.isInteger(currentMinConsecutiveFailures) ||
      currentMinConsecutiveFailures < 1
    ) {
      throw new Error('currentMinConsecutiveFailures must be an integer >= 1');
    }

    const currentCooldownSeconds =
      config.currentCooldownSeconds ?? DEFAULT_COOLDOWN_SECONDS;
    if (!Number.isFinite(currentCooldownSeconds) || currentCooldownSeconds < 0) {
      throw new Error('currentCooldownSeconds must be a finite number >= 0');
    }

    if (config.now !== undefined && !Number.isFinite(config.now.getTime())) {
      throw new Error('now must be a valid Date');
    }

    return {
      flapWindowMinutes,
      flapTransitionThreshold,
      transientThresholdSeconds,
      burstWindowMinutes,
      minBurstSize,
      quietHoursStartHour,
      quietHoursEndHour,
      timezoneOffsetMinutes,
      currentMinConsecutiveFailures,
      currentCooldownSeconds,
      now: config.now,
    };
  }

  private static normalizeProbes(
    probes: readonly AlertFatigueProbeSample[]
  ): NormalizedProbe[] {
    const normalized: NormalizedProbe[] = [];

    for (const probe of probes) {
      const tsMs =
        probe.timestamp instanceof Date ? probe.timestamp.getTime() : NaN;
      if (!Number.isFinite(tsMs)) {
        continue;
      }

      let isUp: boolean;
      if (probe.isUp !== undefined) {
        isUp = Boolean(probe.isUp);
      } else if (probe.status !== undefined) {
        const upper = String(probe.status).toUpperCase();
        isUp = upper !== 'DOWN';
      } else if (
        probe.statusCode !== undefined &&
        probe.statusCode !== null &&
        Number.isFinite(probe.statusCode)
      ) {
        isUp = probe.statusCode >= 200 && probe.statusCode < 400;
      } else {
        isUp = true;
      }

      normalized.push({ timestampMs: tsMs, isUp });
    }

    normalized.sort((a, b) => a.timestampMs - b.timestampMs);
    return normalized;
  }

  private static normalizeIncidents(
    incidents: readonly AlertFatigueIncidentRecord[]
  ): NormalizedIncident[] {
    const normalized: NormalizedIncident[] = [];

    for (let idx = 0; idx < incidents.length; idx += 1) {
      const incident = incidents[idx]!;
      const startedAtMs =
        incident.startedAt instanceof Date
          ? incident.startedAt.getTime()
          : NaN;
      if (!Number.isFinite(startedAtMs)) {
        continue;
      }

      let resolvedAtMs: number | null = null;
      if (incident.resolvedAt instanceof Date) {
        const rawResolved = incident.resolvedAt.getTime();
        if (Number.isFinite(rawResolved)) {
          resolvedAtMs = Math.max(startedAtMs, rawResolved);
        }
      }

      let acknowledgedAtMs: number | null = null;
      if (incident.acknowledgedAt instanceof Date) {
        const rawAck = incident.acknowledgedAt.getTime();
        if (Number.isFinite(rawAck)) {
          acknowledgedAtMs = Math.max(startedAtMs, rawAck);
        }
      }

      const isResolved =
        resolvedAtMs !== null && incident.status !== 'OPEN' && incident.status !== 'INVESTIGATING';

      const severity: IncidentSeverity =
        incident.severity === 'CRITICAL' ||
        incident.severity === 'WARNING' ||
        incident.severity === 'INFO'
          ? incident.severity
          : 'WARNING';

      normalized.push({
        id: incident.id?.trim() || `incident-${idx + 1}`,
        startedAtMs,
        resolvedAtMs: isResolved ? resolvedAtMs : null,
        acknowledgedAtMs,
        isResolved,
        severity,
      });
    }

    normalized.sort((a, b) => a.startedAtMs - b.startedAtMs);
    return normalized;
  }

  private static resolveEvaluatedAtMs(
    now: Date | undefined,
    probes: readonly NormalizedProbe[],
    incidents: readonly NormalizedIncident[]
  ): number {
    if (now !== undefined) {
      return now.getTime();
    }

    let latestMs: number | null = null;
    if (probes.length > 0) {
      latestMs = probes[probes.length - 1]!.timestampMs;
    }
    if (incidents.length > 0) {
      const lastIncident = incidents[incidents.length - 1]!;
      const candidateMs = lastIncident.resolvedAtMs ?? lastIncident.startedAtMs;
      latestMs = latestMs === null ? candidateMs : Math.max(latestMs, candidateMs);
    }

    return latestMs ?? Date.now();
  }

  private static computeFlappingMetrics(
    totalInputProbes: number,
    probes: readonly NormalizedProbe[],
    config: ResolvedAlertFatigueConfig
  ): FlappingWindowMetrics {
    const transitionTimestamps: number[] = [];
    for (let i = 1; i < probes.length; i += 1) {
      if (probes[i]!.isUp !== probes[i - 1]!.isUp) {
        transitionTimestamps.push(probes[i]!.timestampMs);
      }
    }

    const totalStateTransitions = transitionTimestamps.length;
    const flapWindowMs = config.flapWindowMinutes * MS_PER_MINUTE;

    let maxTransitionsInWindow = 0;
    let peakStartMs: number | null = null;
    let peakEndMs: number | null = null;
    const rawEpisodes: Array<{ start: number; end: number }> = [];

    let left = 0;
    for (let right = 0; right < transitionTimestamps.length; right += 1) {
      const rightTs = transitionTimestamps[right]!;
      while (rightTs - transitionTimestamps[left]! > flapWindowMs) {
        left += 1;
      }

      const count = right - left + 1;
      if (count > maxTransitionsInWindow) {
        maxTransitionsInWindow = count;
        peakStartMs = transitionTimestamps[left]!;
        peakEndMs = rightTs;
      }

      if (count >= config.flapTransitionThreshold) {
        rawEpisodes.push({
          start: transitionTimestamps[left]!,
          end: rightTs,
        });
      }
    }

    // Coalesce overlapping flapping windows into distinct episodes
    let flapEpisodeCount = 0;
    let currentEpisodeEnd = -Infinity;
    for (const ep of rawEpisodes) {
      if (ep.start > currentEpisodeEnd) {
        flapEpisodeCount += 1;
        currentEpisodeEnd = ep.end;
      } else {
        currentEpisodeEnd = Math.max(currentEpisodeEnd, ep.end);
      }
    }

    const spanHours =
      probes.length >= 2
        ? (probes[probes.length - 1]!.timestampMs - probes[0]!.timestampMs) /
          MS_PER_HOUR
        : 0;
    const transitionsPerHour =
      spanHours > 0 ? this.round2(totalStateTransitions / spanHours) : 0;
    const transitionDensity =
      probes.length > 1
        ? this.round4(totalStateTransitions / (probes.length - 1))
        : 0;

    // A single normal outage (UP -> DOWN -> UP) has 2 transitions and is not flapping noise.
    const nonFlappingBaseline = Math.min(2, config.flapTransitionThreshold - 1);
    const excessTransitions = Math.max(
      0,
      maxTransitionsInWindow - nonFlappingBaseline
    );
    const saturationExcess = Math.max(1, config.flapTransitionThreshold * 2);
    const flappingIndex = this.round4(
      this.clamp(excessTransitions / saturationExcess, 0, 1)
    );

    const isFlapping =
      maxTransitionsInWindow >= config.flapTransitionThreshold;

    return {
      flapWindowMinutes: config.flapWindowMinutes,
      flapTransitionThreshold: config.flapTransitionThreshold,
      totalProbes: totalInputProbes,
      validProbes: probes.length,
      totalStateTransitions,
      maxTransitionsInWindow,
      transitionsPerHour,
      transitionDensity,
      flapEpisodeCount,
      flappingIndex,
      isFlapping,
      peakWindowStart:
        peakStartMs !== null ? new Date(peakStartMs).toISOString() : null,
      peakWindowEnd:
        peakEndMs !== null ? new Date(peakEndMs).toISOString() : null,
    };
  }

  private static computeTransientNoiseMetrics(
    incidents: readonly NormalizedIncident[],
    config: ResolvedAlertFatigueConfig
  ): TransientNoiseMetrics {
    const totalIncidents = incidents.length;
    const resolvedDurationsSec: number[] = [];
    const transientIds: string[] = [];
    let resolvedIncidents = 0;
    let openIncidents = 0;
    let unacknowledgedTransientCount = 0;

    for (const incident of incidents) {
      if (incident.isResolved && incident.resolvedAtMs !== null) {
        resolvedIncidents += 1;
        const durationSec = Math.max(
          0,
          (incident.resolvedAtMs - incident.startedAtMs) / MS_PER_SECOND
        );
        resolvedDurationsSec.push(durationSec);

        if (durationSec <= config.transientThresholdSeconds) {
          transientIds.push(incident.id);
          if (incident.acknowledgedAtMs === null) {
            unacknowledgedTransientCount += 1;
          }
        }
      } else {
        openIncidents += 1;
      }
    }

    const transientCount = transientIds.length;
    const transientRatio =
      totalIncidents > 0 ? this.round4(transientCount / totalIncidents) : 0;

    let meanDurationSeconds: number | null = null;
    let medianDurationSeconds: number | null = null;
    if (resolvedDurationsSec.length > 0) {
      const sum = resolvedDurationsSec.reduce((acc, v) => acc + v, 0);
      meanDurationSeconds = this.round2(sum / resolvedDurationsSec.length);

      const sorted = [...resolvedDurationsSec].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const rawMedian =
        sorted.length % 2 === 1
          ? sorted[mid]!
          : (sorted[mid - 1]! + sorted[mid]!) / 2;
      medianDurationSeconds = this.round2(rawMedian);
    }

    return {
      transientThresholdSeconds: config.transientThresholdSeconds,
      totalIncidents,
      resolvedIncidents,
      openIncidents,
      transientCount,
      transientRatio,
      unacknowledgedTransientCount,
      meanDurationSeconds,
      medianDurationSeconds,
      transientIncidentIds: Object.freeze(transientIds),
    };
  }

  private static computeAlertStormMetrics(
    incidents: readonly NormalizedIncident[],
    config: ResolvedAlertFatigueConfig
  ): AlertStormMetrics {
    if (incidents.length === 0) {
      return {
        burstWindowMinutes: config.burstWindowMinutes,
        minBurstSize: config.minBurstSize,
        totalClusters: 0,
        stormClusterCount: 0,
        maxBurstSize: 0,
        incidentsInStorms: 0,
        stormIncidentRatio: 0,
        hasAlertStorm: false,
        stormClusters: Object.freeze([]),
      };
    }

    const burstWindowMs = config.burstWindowMinutes * MS_PER_MINUTE;
    const clusters: NormalizedIncident[][] = [];
    let currentCluster: NormalizedIncident[] = [incidents[0]!];

    for (let i = 1; i < incidents.length; i += 1) {
      const prev = incidents[i - 1]!;
      const curr = incidents[i]!;
      if (curr.startedAtMs - prev.startedAtMs <= burstWindowMs) {
        currentCluster.push(curr);
      } else {
        clusters.push(currentCluster);
        currentCluster = [curr];
      }
    }
    clusters.push(currentCluster);

    let maxBurstSize = 0;
    let incidentsInStorms = 0;
    const stormClusters: AlertBurstCluster[] = [];

    for (const cluster of clusters) {
      if (cluster.length > maxBurstSize) {
        maxBurstSize = cluster.length;
      }

      if (cluster.length >= config.minBurstSize) {
        incidentsInStorms += cluster.length;
        const first = cluster[0]!;
        const last = cluster[cluster.length - 1]!;
        let peakSeverity: IncidentSeverity = 'INFO';
        for (const item of cluster) {
          if (SEVERITY_RANK[item.severity] > SEVERITY_RANK[peakSeverity]) {
            peakSeverity = item.severity;
          }
        }

        stormClusters.push({
          clusterId: `storm-${stormClusters.length + 1}`,
          startedAt: new Date(first.startedAtMs).toISOString(),
          endedAt: new Date(last.startedAtMs).toISOString(),
          spanMinutes: this.round2(
            (last.startedAtMs - first.startedAtMs) / MS_PER_MINUTE
          ),
          incidentCount: cluster.length,
          incidentIds: Object.freeze(cluster.map((c) => c.id)),
          peakSeverity,
        });
      }
    }

    const stormIncidentRatio = this.round4(
      incidentsInStorms / incidents.length
    );

    return {
      burstWindowMinutes: config.burstWindowMinutes,
      minBurstSize: config.minBurstSize,
      totalClusters: clusters.length,
      stormClusterCount: stormClusters.length,
      maxBurstSize,
      incidentsInStorms,
      stormIncidentRatio,
      hasAlertStorm: stormClusters.length > 0,
      stormClusters: Object.freeze(stormClusters),
    };
  }

  private static computeOffHoursMetrics(
    incidents: readonly NormalizedIncident[],
    config: ResolvedAlertFatigueConfig
  ): OffHoursBurdenMetrics {
    const offHoursIncidentIds: string[] = [];
    let criticalOffHoursCount = 0;

    for (const incident of incidents) {
      if (
        this.isWithinQuietHours(
          incident.startedAtMs,
          config.quietHoursStartHour,
          config.quietHoursEndHour,
          config.timezoneOffsetMinutes
        )
      ) {
        offHoursIncidentIds.push(incident.id);
        if (incident.severity === 'CRITICAL') {
          criticalOffHoursCount += 1;
        }
      }
    }

    const totalIncidents = incidents.length;
    const offHoursIncidentCount = offHoursIncidentIds.length;
    const offHoursRatio =
      totalIncidents > 0
        ? this.round4(offHoursIncidentCount / totalIncidents)
        : 0;

    return {
      quietHoursStartHour: config.quietHoursStartHour,
      quietHoursEndHour: config.quietHoursEndHour,
      timezoneOffsetMinutes: config.timezoneOffsetMinutes,
      quietHoursLabel: this.formatQuietHoursLabel(
        config.quietHoursStartHour,
        config.quietHoursEndHour,
        config.timezoneOffsetMinutes
      ),
      totalIncidents,
      offHoursIncidentCount,
      offHoursRatio,
      criticalOffHoursCount,
      offHoursIncidentIds: Object.freeze(offHoursIncidentIds),
    };
  }

  private static isWithinQuietHours(
    timestampMs: number,
    startHour: number,
    endHour: number,
    timezoneOffsetMinutes: number
  ): boolean {
    if (startHour === endHour) {
      return false;
    }

    const shifted = new Date(
      timestampMs + timezoneOffsetMinutes * MS_PER_MINUTE
    );
    const localMinutesOfDay =
      shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
    const startMinutes = startHour * 60;
    const endMinutes = endHour * 60;

    if (startMinutes > endMinutes) {
      // Overnight quiet window (e.g. 22:00-07:00)
      return localMinutesOfDay >= startMinutes || localMinutesOfDay < endMinutes;
    }

    // Same-day quiet window (e.g. 00:00-06:00)
    return localMinutesOfDay >= startMinutes && localMinutesOfDay < endMinutes;
  }

  private static formatQuietHoursLabel(
    startHour: number,
    endHour: number,
    timezoneOffsetMinutes: number
  ): string {
    const startStr = `${String(startHour).padStart(2, '0')}:00`;
    const endStr = `${String(endHour).padStart(2, '0')}:00`;
    if (timezoneOffsetMinutes === 0) {
      return `${startStr}-${endStr} UTC`;
    }
    const sign = timezoneOffsetMinutes > 0 ? '+' : '-';
    const absMinutes = Math.abs(timezoneOffsetMinutes);
    const offsetH = String(Math.floor(absMinutes / 60)).padStart(2, '0');
    const offsetM = String(absMinutes % 60).padStart(2, '0');
    return `${startStr}-${endStr} UTC${sign}${offsetH}:${offsetM}`;
  }

  private static computeScoreBreakdown(
    flapping: FlappingWindowMetrics,
    transientNoise: TransientNoiseMetrics,
    alertStorms: AlertStormMetrics,
    offHours: OffHoursBurdenMetrics
  ): FatigueScoreBreakdown {
    // 1. Flapping penalty (0-25)
    const flappingBase = flapping.flappingIndex * 22;
    const recurringFlapBonus = Math.min(
      3,
      Math.max(0, flapping.flapEpisodeCount - 1) * 1.5
    );
    const flappingScore = this.round2(
      this.clamp(flappingBase + recurringFlapBonus, 0, 25)
    );

    // 2. Transient / short-lived noise penalty (0-25)
    let transientNoiseScore = 0;
    if (transientNoise.transientCount > 0) {
      const volumeFactor = Math.min(1, transientNoise.transientCount / 4);
      const base = 22 * transientNoise.transientRatio * volumeFactor;
      const unackRatio =
        transientNoise.totalIncidents > 0
          ? transientNoise.unacknowledgedTransientCount /
            transientNoise.totalIncidents
          : 0;
      const unackBonus = 3 * unackRatio * volumeFactor;
      transientNoiseScore = this.round2(this.clamp(base + unackBonus, 0, 25));
    }

    // 3. Alert storm / burst clustering penalty (0-25)
    let alertStormScore = 0;
    if (alertStorms.stormClusterCount > 0) {
      const sizeComponent = Math.min(
        15,
        (alertStorms.maxBurstSize / (alertStorms.minBurstSize * 2)) * 15
      );
      const clusterComponent = Math.min(
        10,
        alertStorms.stormClusterCount * 3.5 +
          alertStorms.stormIncidentRatio * 3
      );
      alertStormScore = this.round2(
        this.clamp(sizeComponent + clusterComponent, 0, 25)
      );
    }

    // 4. Off-hours / night-page burden penalty (0-25)
    let offHoursScore = 0;
    if (offHours.offHoursIncidentCount > 0) {
      const volumeFactor = Math.min(1, offHours.offHoursIncidentCount / 4);
      const base = 19 * (0.45 * offHours.offHoursRatio + 0.55 * volumeFactor);
      const criticalBonus = Math.min(6, offHours.criticalOffHoursCount * 1.5);
      offHoursScore = this.round2(this.clamp(base + criticalBonus, 0, 25));
    }

    return {
      flappingScore,
      transientNoiseScore,
      alertStormScore,
      offHoursScore,
    };
  }

  private static classifyStatus(fatigueScore: number): AlertFatigueStatus {
    if (fatigueScore >= 70) return 'burnout_risk';
    if (fatigueScore >= 45) return 'fatigued';
    if (fatigueScore >= 20) return 'elevated';
    return 'healthy';
  }

  private static buildRecommendations(params: {
    flapping: FlappingWindowMetrics;
    transientNoise: TransientNoiseMetrics;
    alertStorms: AlertStormMetrics;
    offHours: OffHoursBurdenMetrics;
    scoreBreakdown: FatigueScoreBreakdown;
    config: ResolvedAlertFatigueConfig;
  }): AlertFatigueRecommendation[] {
    const {
      flapping,
      transientNoise,
      alertStorms,
      offHours,
      config,
    } = params;

    const recs: AlertFatigueRecommendation[] = [];

    if (flapping.isFlapping) {
      recs.push({
        code: 'SUPPRESS_FLAPPING',
        priority: flapping.flappingIndex >= 0.75 ? 'critical' : 'high',
        title: 'Enable flapping suppression and hysteresis',
        description: `Detected ${flapping.maxTransitionsInWindow} UP/DOWN transitions within a ${flapping.flapWindowMinutes}m window (${flapping.flapEpisodeCount} episode${flapping.flapEpisodeCount === 1 ? '' : 's'}); suppress flapping notifications until health stabilizes across consecutive recovery probes.`,
        suggestedSetting: {
          parameter: 'flapSuppressionWindowMinutes',
          value: Math.max(15, Math.round(flapping.flapWindowMinutes / 2)),
        },
      });
    }

    if (
      transientNoise.transientCount > 0 &&
      (transientNoise.transientRatio >= 0.25 || transientNoise.transientCount >= 2)
    ) {
      const delta = transientNoise.transientRatio >= 0.6 ? 2 : 1;
      const suggestedFailures = Math.min(
        10,
        config.currentMinConsecutiveFailures + delta
      );
      const pct = this.round2(transientNoise.transientRatio * 100);
      recs.push({
        code: 'INCREASE_CONSECUTIVE_FAILURES',
        priority:
          transientNoise.transientRatio >= 0.5 &&
          transientNoise.transientCount >= 3
            ? 'high'
            : 'medium',
        title: 'Increase minConsecutiveFailures threshold',
        description: `${transientNoise.transientCount}/${transientNoise.totalIncidents} incidents (${pct}%) auto-resolved within ${transientNoise.transientThresholdSeconds}s; raise minConsecutiveFailures from ${config.currentMinConsecutiveFailures} to ${suggestedFailures} to filter self-healing blips.`,
        suggestedSetting: {
          parameter: 'minConsecutiveFailures',
          value: suggestedFailures,
        },
      });
    }

    if (alertStorms.hasAlertStorm) {
      recs.push({
        code: 'ENABLE_DEDUPLICATION_WINDOW',
        priority:
          alertStorms.maxBurstSize >= alertStorms.minBurstSize * 2
            ? 'critical'
            : 'high',
        title: 'Enable alert deduplication & burst grouping window',
        description: `Observed ${alertStorms.stormClusterCount} alert storm cluster${alertStorms.stormClusterCount === 1 ? '' : 's'} (peak burst: ${alertStorms.maxBurstSize} incidents within ${alertStorms.burstWindowMinutes}m gaps); enable deduplication to collapse correlated pages into a single incident thread.`,
        suggestedSetting: {
          parameter: 'deduplicationWindowMinutes',
          value: alertStorms.burstWindowMinutes,
        },
      });
    }

    if (alertStorms.hasAlertStorm || transientNoise.transientCount >= 3) {
      const suggestedCooldown = Math.max(
        300,
        config.currentCooldownSeconds * 3,
        Math.round(config.transientThresholdSeconds * 2)
      );
      recs.push({
        code: 'ADD_COOLDOWN_SECONDS',
        priority: alertStorms.stormClusterCount >= 2 ? 'high' : 'medium',
        title: 'Increase notification cooldownSeconds',
        description: `Rapid repeat paging detected; increase cooldownSeconds from ${config.currentCooldownSeconds}s to ${suggestedCooldown}s to prevent repeated pages while issues recover.`,
        suggestedSetting: {
          parameter: 'cooldownSeconds',
          value: suggestedCooldown,
        },
      });
    }

    if (
      offHours.offHoursIncidentCount > 0 &&
      (offHours.offHoursRatio >= 0.3 || offHours.offHoursIncidentCount >= 3)
    ) {
      const pct = this.round2(offHours.offHoursRatio * 100);
      recs.push({
        code: 'CONFIGURE_QUIET_HOURS_ROUTING',
        priority:
          offHours.criticalOffHoursCount >= 2 ||
          offHours.offHoursIncidentCount >= 4
            ? 'high'
            : 'medium',
        title: 'Configure quiet-hours routing and async downgrade',
        description: `${offHours.offHoursIncidentCount}/${offHours.totalIncidents} incidents (${pct}%, ${offHours.criticalOffHoursCount} critical) started during ${offHours.quietHoursLabel}; downgrade non-critical pages to async digests or follow-the-sun rotations.`,
        suggestedSetting: {
          parameter: 'quietHoursWindow',
          value: offHours.quietHoursLabel,
        },
      });
    }

    if (recs.length === 0) {
      recs.push({
        code: 'MAINTAIN_CURRENT_POLICY',
        priority: 'low',
        title: 'Alert hygiene is healthy',
        description:
          'No flapping episodes, alert storms, or excessive transient/off-hours noise detected; keep current alerting thresholds.',
      });
    }

    recs.sort((a, b) => PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority]);
    return recs;
  }

  private static buildSummary(params: {
    fatigueScore: number;
    status: AlertFatigueStatus;
    flapping: FlappingWindowMetrics;
    transientNoise: TransientNoiseMetrics;
    alertStorms: AlertStormMetrics;
    offHours: OffHoursBurdenMetrics;
  }): string {
    const {
      fatigueScore,
      status,
      flapping,
      transientNoise,
      alertStorms,
      offHours,
    } = params;

    const transientPct = this.round2(transientNoise.transientRatio * 100);
    const offHoursPct = this.round2(offHours.offHoursRatio * 100);

    return `Alert fatigue audit (${status}, score ${fatigueScore}/100): peak ${flapping.maxTransitionsInWindow} UP/DOWN transitions per ${flapping.flapWindowMinutes}m (flappingIndex=${flapping.flappingIndex}), ${transientNoise.transientCount}/${transientNoise.totalIncidents} (${transientPct}%) transient incidents <=${transientNoise.transientThresholdSeconds}s, ${alertStorms.stormClusterCount} storm cluster${alertStorms.stormClusterCount === 1 ? '' : 's'} (max burst ${alertStorms.maxBurstSize}), and ${offHours.offHoursIncidentCount}/${offHours.totalIncidents} (${offHoursPct}%) off-hours pages (${offHours.quietHoursLabel}).`;
  }

  private static clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    return Math.max(min, Math.min(max, value));
  }

  private static round2(value: number): number {
    return this.roundTo(value, 2);
  }

  private static round4(value: number): number {
    return this.roundTo(value, 4);
  }

  private static roundTo(value: number, decimals: number): number {
    if (!Number.isFinite(value)) return 0;
    const factor = 10 ** decimals;
    const rounded = Math.round(value * factor) / factor;
    return Object.is(rounded, -0) ? 0 : rounded;
  }
}
