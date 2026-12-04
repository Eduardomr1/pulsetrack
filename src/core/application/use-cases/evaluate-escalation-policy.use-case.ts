import { AlertChannel } from '../../domain/entities/alert-channel.entity';
import { Endpoint } from '../../domain/entities/endpoint.entity';
import { HealthCheckResult } from '../../domain/entities/health-check.entity';
import { Incident } from '../../domain/entities/incident.entity';
import { IAlertChannelRepository } from '../../domain/ports/alert-channel.repository';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import { IHealthCheckRepository } from '../../domain/ports/health-check.repository';
import { IIncidentRepository } from '../../domain/ports/incident.repository';
import { IMaintenanceWindowRepository } from '../../domain/ports/maintenance-window.repository';
import { IAlertNotifier } from '../../domain/ports/notifier.port';
import {
  EscalationDispatchState,
  EscalationEvaluationDecision,
  EscalationIncidentInput,
  EscalationPolicyConfig,
  EscalationPolicyService,
  EscalationTarget,
  ResolvedEscalationTarget,
} from '../../domain/services/escalation-policy.service';
import { HealthStatusVo } from '../../domain/value-objects/health-status.vo';
import { LatencyBreakdownVo } from '../../domain/value-objects/latency-breakdown.vo';

export type EscalationPolicyErrorCode =
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'NO_ACTIVE_INCIDENT';

export class EscalationPolicyError extends Error {
  public readonly code: EscalationPolicyErrorCode;

  constructor(code: EscalationPolicyErrorCode, message: string) {
    super(message);
    this.name = 'EscalationPolicyError';
    this.code = code;
  }
}

export interface EscalationDispatchPayload {
  readonly incident: Incident;
  readonly endpoint: Endpoint;
  readonly decision: EscalationEvaluationDecision;
  readonly targets: readonly ResolvedEscalationTarget[];
  readonly occurredAt: Date;
}

export interface IEscalationAlertDispatcher {
  dispatchEscalation(payload: EscalationDispatchPayload): Promise<void>;
}

export interface EvaluateEscalationPolicyCommand {
  readonly incidentId?: string;
  readonly endpointId?: string;
  readonly policy?: EscalationPolicyConfig;
  readonly evaluationTime?: Date;
  readonly overrideMaintenanceWindow?: boolean;
  readonly dryRun?: boolean;
  readonly dispatchViaAlertNotifier?: boolean;
  readonly recordIncidentTimeline?: boolean;
  readonly priorState?: EscalationDispatchState;
  readonly strictChannelValidation?: boolean;
}

export interface EvaluateActiveFleetEscalationCommand {
  readonly policy?: EscalationPolicyConfig;
  readonly evaluationTime?: Date;
  readonly dryRun?: boolean;
  readonly incidentLimit?: number;
  readonly dispatchViaAlertNotifier?: boolean;
  readonly recordIncidentTimeline?: boolean;
  readonly strictChannelValidation?: boolean;
}

export interface ChannelResolutionSummary {
  readonly registeredChannelsCount: number;
  readonly enabledChannelIds: readonly string[];
  readonly disabledChannelIds: readonly string[];
  readonly usedDefaultDerivedPolicy: boolean;
}

export interface EvaluateEscalationPolicyResult {
  readonly incidentId: string;
  readonly endpointId: string;
  readonly endpointName: string;
  readonly decision: EscalationEvaluationDecision;
  readonly channelResolution: ChannelResolutionSummary;
  readonly maintenanceSuppressed: boolean;
  readonly activeMaintenanceTitles: readonly string[];
  readonly dispatchedNotification: boolean;
  readonly timelineRecorded: boolean;
}

export interface ActiveFleetEscalationSummary {
  readonly evaluatedAt: string;
  readonly totalActiveIncidents: number;
  readonly notifiedCount: number;
  readonly escalatedCount: number;
  readonly suppressedCount: number;
  readonly waitingAckCount: number;
  readonly results: readonly EvaluateEscalationPolicyResult[];
}

/**
 * Caso de Uso de Aplicación que orquesta la evaluación de políticas de escalamiento
 * on-call y enrutamiento de alertas componiendo incidentes, endpoints, ventanas de
 * mantenimiento activas, canales registrados y el motor de dominio `EscalationPolicyService`.
 */
export class EvaluateEscalationPolicyUseCase {
  constructor(
    private readonly incidentRepo: IIncidentRepository,
    private readonly endpointRepo: IEndpointRepository,
    private readonly maintenanceWindowRepo?: IMaintenanceWindowRepository,
    private readonly alertChannelRepo?: IAlertChannelRepository,
    private readonly escalationService: EscalationPolicyService = new EscalationPolicyService(),
    private readonly dispatcher?: IEscalationAlertDispatcher,
    private readonly notifier?: IAlertNotifier,
    private readonly healthCheckRepo?: IHealthCheckRepository
  ) {}

  public async execute(
    command: EvaluateEscalationPolicyCommand
  ): Promise<EvaluateEscalationPolicyResult> {
    const evaluationTime = command.evaluationTime ?? new Date();
    if (!Number.isFinite(evaluationTime.getTime())) {
      throw new EscalationPolicyError(
        'VALIDATION_ERROR',
        'evaluationTime debe ser una fecha válida'
      );
    }

    const { incident, endpoint } = await this.resolveIncidentAndEndpoint(command);
    const channels = this.alertChannelRepo
      ? await this.alertChannelRepo.findAll()
      : [];

    return this.evaluateResolvedIncident({
      incident,
      endpoint,
      channels,
      command,
      evaluationTime,
    });
  }

  public async evaluateActiveFleet(
    command: EvaluateActiveFleetEscalationCommand = {}
  ): Promise<ActiveFleetEscalationSummary> {
    const evaluationTime = command.evaluationTime ?? new Date();
    if (!Number.isFinite(evaluationTime.getTime())) {
      throw new EscalationPolicyError(
        'VALIDATION_ERROR',
        'evaluationTime debe ser una fecha válida'
      );
    }

    const limit = Math.max(1, Math.min(500, command.incidentLimit ?? 100));
    const [recentIncidents, endpoints, channels] = await Promise.all([
      this.incidentRepo.findRecent(limit),
      this.endpointRepo.findAll(),
      this.alertChannelRepo ? this.alertChannelRepo.findAll() : Promise.resolve([]),
    ]);

    const endpointMap = new Map<string, Endpoint>(endpoints.map((ep) => [ep.id, ep]));
    const activeIncidents = recentIncidents
      .filter((inc) => inc.isOpen())
      .sort(
        (a, b) =>
          a.startedAt.getTime() - b.startedAt.getTime() ||
          a.id.localeCompare(b.id)
      );

    const results: EvaluateEscalationPolicyResult[] = [];
    for (const incident of activeIncidents) {
      const endpoint = endpointMap.get(incident.endpointId);
      if (!endpoint) {
        continue;
      }

      const evaluation = await this.evaluateResolvedIncident({
        incident,
        endpoint,
        channels,
        command: {
          policy: command.policy,
          evaluationTime,
          dryRun: command.dryRun,
          dispatchViaAlertNotifier: command.dispatchViaAlertNotifier,
          recordIncidentTimeline: command.recordIncidentTimeline,
          strictChannelValidation: command.strictChannelValidation,
        },
        evaluationTime,
      });
      results.push(evaluation);
    }

    const notifiedCount = results.filter((r) => r.decision.shouldNotify).length;
    const escalatedCount = results.filter(
      (r) => r.decision.shouldNotify && r.decision.isEscalation
    ).length;
    const suppressedCount = results.filter((r) => r.decision.suppressed).length;
    const waitingAckCount = results.filter(
      (r) => r.decision.action === 'NO_OP_WAITING_ACK_TIMEOUT'
    ).length;

    return {
      evaluatedAt: evaluationTime.toISOString(),
      totalActiveIncidents: results.length,
      notifiedCount,
      escalatedCount,
      suppressedCount,
      waitingAckCount,
      results: Object.freeze(results),
    };
  }

  private async resolveIncidentAndEndpoint(
    command: EvaluateEscalationPolicyCommand
  ): Promise<{ incident: Incident; endpoint: Endpoint }> {
    const incidentId = command.incidentId?.trim();
    const endpointId = command.endpointId?.trim();

    if (!incidentId && !endpointId) {
      throw new EscalationPolicyError(
        'VALIDATION_ERROR',
        'Debe especificar incidentId o endpointId para evaluar la política de escalamiento'
      );
    }

    if (incidentId) {
      const incident = await this.incidentRepo.findById(incidentId);
      if (!incident) {
        throw new EscalationPolicyError(
          'NOT_FOUND',
          `Incidente no encontrado: ${incidentId}`
        );
      }

      if (endpointId && endpointId !== incident.endpointId) {
        throw new EscalationPolicyError(
          'VALIDATION_ERROR',
          `El incidente "${incidentId}" pertenece al endpoint "${incident.endpointId}", no a "${endpointId}"`
        );
      }

      const endpoint = await this.endpointRepo.findById(incident.endpointId);
      if (!endpoint) {
        throw new EscalationPolicyError(
          'NOT_FOUND',
          `Endpoint asociado al incidente no encontrado: ${incident.endpointId}`
        );
      }

      return { incident, endpoint };
    }

    const endpoint = await this.endpointRepo.findById(endpointId!);
    if (!endpoint) {
      throw new EscalationPolicyError(
        'NOT_FOUND',
        `Endpoint no encontrado: ${endpointId}`
      );
    }

    const incident = await this.incidentRepo.findActiveByEndpointId(endpoint.id);
    if (!incident) {
      throw new EscalationPolicyError(
        'NO_ACTIVE_INCIDENT',
        `No existe ningún incidente activo para el endpoint: ${endpoint.id}`
      );
    }

    return { incident, endpoint };
  }

  private async evaluateResolvedIncident(params: {
    incident: Incident;
    endpoint: Endpoint;
    channels: readonly AlertChannel[];
    command: EvaluateEscalationPolicyCommand;
    evaluationTime: Date;
  }): Promise<EvaluateEscalationPolicyResult> {
    const { incident, endpoint, channels, command, evaluationTime } = params;

    const activeWindows =
      command.overrideMaintenanceWindow === undefined && this.maintenanceWindowRepo
        ? await this.maintenanceWindowRepo.findActiveAt(evaluationTime, endpoint.id)
        : [];
    const effectiveMaintenanceWindows = activeWindows.filter((win) =>
      win.containsTimestamp(evaluationTime, endpoint.id)
    );
    const activeMaintenanceTitles = effectiveMaintenanceWindows.map((win) => win.title);
    const inMaintenanceWindow =
      command.overrideMaintenanceWindow ?? effectiveMaintenanceWindows.length > 0;

    const enabledChannelIds = channels.filter((c) => c.isEnabled).map((c) => c.id);
    const disabledSet = new Set<string>(
      channels.filter((c) => !c.isEnabled).map((c) => c.id)
    );

    const usedDefaultDerivedPolicy = command.policy === undefined;
    const effectivePolicy =
      command.policy ?? this.buildDefaultDerivedPolicy(endpoint, channels);

    if (command.strictChannelValidation) {
      const knownIds = new Set(channels.map((c) => c.id));
      for (const tier of effectivePolicy.tiers) {
        for (const target of tier.targets ?? []) {
          if (target.channelId && !knownIds.has(target.channelId)) {
            disabledSet.add(target.channelId);
          }
        }
        for (const participant of tier.rotation?.participants ?? []) {
          if (participant.channelId && !knownIds.has(participant.channelId)) {
            disabledSet.add(participant.channelId);
          }
        }
      }
    }

    const incidentInput: EscalationIncidentInput = {
      incidentId: incident.id,
      endpointId: endpoint.id,
      endpointName: endpoint.name,
      severity: incident.severity,
      status: incident.status,
      startedAt: incident.startedAt,
      acknowledgedAt: incident.acknowledgedAt,
      resolvedAt: incident.resolvedAt,
      inMaintenanceWindow,
      maintenanceWindowTitle: activeMaintenanceTitles[0] ?? null,
      tags: [...endpoint.tags],
    };

    let decision: EscalationEvaluationDecision;
    try {
      if (command.dryRun) {
        decision = EscalationPolicyService.evaluatePolicy(effectivePolicy, incidentInput, {
          now: evaluationTime,
          priorState:
            command.priorState ?? this.escalationService.getIncidentState(incident.id),
          endpointCooldown:
            this.escalationService.getEndpointCooldown(endpoint.id) ?? null,
          disabledChannelIds: disabledSet,
        });
      } else {
        decision = this.escalationService.evaluate(
          incidentInput,
          {
            now: evaluationTime,
            priorState: command.priorState,
            disabledChannelIds: disabledSet,
          },
          effectivePolicy
        );
      }
    } catch (error) {
      throw new EscalationPolicyError(
        'VALIDATION_ERROR',
        error instanceof Error
          ? error.message
          : 'Configuración inválida en política de escalamiento'
      );
    }

    let dispatchedNotification = false;
    if (!command.dryRun && decision.shouldNotify) {
      dispatchedNotification = await this.dispatchDecisionNotification(
        incident,
        endpoint,
        decision,
        evaluationTime,
        Boolean(command.dispatchViaAlertNotifier)
      );
    }

    let timelineRecorded = false;
    if (
      !command.dryRun &&
      command.recordIncidentTimeline &&
      decision.shouldNotify
    ) {
      const targetLabels = decision.routedTargets
        .map((t) => `${t.displayName} [${t.channelType}]`)
        .join(', ');
      incident.addTimelineEvent({
        id: `tl_esc_t${decision.selectedTierLevel ?? 0}_${evaluationTime.getTime()}`,
        timestamp: evaluationTime.toISOString(),
        message: `${decision.action} Tier ${decision.selectedTierLevel ?? 0}: ${targetLabels}`,
        author: 'PulseTrack Escalation Policy Engine',
        type: 'UPDATE',
      });
      await this.incidentRepo.update(incident);
      timelineRecorded = true;
    }

    return {
      incidentId: incident.id,
      endpointId: endpoint.id,
      endpointName: endpoint.name,
      decision,
      channelResolution: {
        registeredChannelsCount: channels.length,
        enabledChannelIds: Object.freeze(enabledChannelIds),
        disabledChannelIds: Object.freeze(Array.from(disabledSet)),
        usedDefaultDerivedPolicy,
      },
      maintenanceSuppressed: decision.action === 'SUPPRESS_MAINTENANCE',
      activeMaintenanceTitles: Object.freeze(activeMaintenanceTitles),
      dispatchedNotification,
      timelineRecorded,
    };
  }

  private async dispatchDecisionNotification(
    incident: Incident,
    endpoint: Endpoint,
    decision: EscalationEvaluationDecision,
    occurredAt: Date,
    allowFallbackNotifier: boolean
  ): Promise<boolean> {
    if (this.dispatcher) {
      await this.dispatcher.dispatchEscalation({
        incident,
        endpoint,
        decision,
        targets: decision.routedTargets,
        occurredAt,
      });
      return true;
    }

    if (allowFallbackNotifier && this.notifier) {
      const latestCheck = this.healthCheckRepo
        ? await this.healthCheckRepo.findLatestByEndpointId(endpoint.id)
        : null;

      const syntheticStatus =
        incident.severity === 'CRITICAL'
          ? HealthStatusVo.DOWN
          : HealthStatusVo.DEGRADED;

      const checkForPayload =
        latestCheck ??
        new HealthCheckResult({
          id: `esc-probe-${incident.id}-${occurredAt.getTime()}`,
          endpointId: endpoint.id,
          timestamp: occurredAt,
          status: syntheticStatus,
          statusCode: incident.severity === 'CRITICAL' ? 503 : 200,
          statusText: incident.summary,
          latency: new LatencyBreakdownVo({
            dnsLookupMs: 0,
            tcpConnectMs: 0,
            tlsHandshakeMs: 0,
            ttfbMs: 0,
            contentTransferMs: 0,
            totalMs: 0,
          }),
          errorMessage: incident.summary,
          failedAssertions: [],
        });

      await this.notifier.notify({
        endpoint,
        result: checkForPayload,
        incident,
        type: incident.severity === 'CRITICAL' ? 'DOWN' : 'DEGRADED',
      });
      return true;
    }

    return false;
  }

  private buildDefaultDerivedPolicy(
    endpoint: Endpoint,
    channels: readonly AlertChannel[]
  ): EscalationPolicyConfig {
    const enabled = channels.filter((ch) => ch.isEnabled);
    const primaryChatChannels = enabled.filter(
      (ch) => ch.type === 'SLACK' || ch.type === 'DISCORD'
    );
    const escalationWebhookChannels = enabled.filter((ch) => ch.type === 'WEBHOOK');

    const tier1Targets: EscalationTarget[] =
      primaryChatChannels.length > 0
        ? primaryChatChannels.map((ch) => ({
            targetId: `channel-${ch.id}`,
            displayName: ch.name,
            channelType: ch.type,
            channelId: ch.id,
          }))
        : [
            {
              targetId: `default-l1-${endpoint.id}`,
              displayName: 'Primary SRE On-Call',
              channelType: 'SLACK',
              destination: '#sre-alerts',
            },
          ];

    const tier2Targets: EscalationTarget[] =
      escalationWebhookChannels.length > 0
        ? escalationWebhookChannels.map((ch) => ({
            targetId: `channel-${ch.id}`,
            displayName: ch.name,
            channelType: ch.type,
            channelId: ch.id,
          }))
        : [
            {
              targetId: `default-l2-${endpoint.id}`,
              displayName: 'Secondary Incident Commander',
              channelType: 'PAGER',
              destination: 'oncall-secondary',
            },
          ];

    return {
      policyId: `default-policy-${endpoint.id}`,
      name: `Default On-Call Escalation (${endpoint.name})`,
      defaultTimezone: 'UTC',
      cooldownMinutes: 15,
      suppressDuringMaintenance: true,
      tiers: [
        {
          tierLevel: 1,
          name: 'L1 Primary Alert Channels',
          ackTimeoutMinutes: 10,
          targets: tier1Targets,
        },
        {
          tierLevel: 2,
          name: 'L2 Secondary Escalation',
          ackTimeoutMinutes: 0,
          minSeverity: 'WARNING',
          targets: tier2Targets,
        },
      ],
    };
  }
}
