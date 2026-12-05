import { describe, it, expect } from 'vitest';
import { AlertChannel } from '../../domain/entities/alert-channel.entity';
import { Endpoint } from '../../domain/entities/endpoint.entity';
import { HealthCheckResult } from '../../domain/entities/health-check.entity';
import { Incident } from '../../domain/entities/incident.entity';
import { MaintenanceWindow } from '../../domain/entities/maintenance-window.entity';
import { IAlertChannelRepository } from '../../domain/ports/alert-channel.repository';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import {
  EndpointAggregates,
  IHealthCheckRepository,
  TimeSeriesFilter,
} from '../../domain/ports/health-check.repository';
import { IIncidentRepository } from '../../domain/ports/incident.repository';
import {
  IMaintenanceWindowRepository,
  MaintenanceWindowRangeQuery,
} from '../../domain/ports/maintenance-window.repository';
import {
  AlertNotificationPayload,
  IAlertNotifier,
} from '../../domain/ports/notifier.port';
import {
  EscalationPolicyConfig,
  EscalationPolicyService,
} from '../../domain/services/escalation-policy.service';
import { HealthStatusVo } from '../../domain/value-objects/health-status.vo';
import { HttpMethodVo } from '../../domain/value-objects/http-method.vo';
import { LatencyBreakdownVo } from '../../domain/value-objects/latency-breakdown.vo';
import { UrlVo } from '../../domain/value-objects/url.vo';
import {
  EscalationDispatchPayload,
  EscalationPolicyError,
  EvaluateEscalationPolicyUseCase,
  IEscalationAlertDispatcher,
} from './evaluate-escalation-policy.use-case';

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

class InMemoryIncidentRepo implements IIncidentRepository {
  private readonly store = new Map<string, Incident>();
  public updateCalls = 0;

  public async findById(id: string): Promise<Incident | null> {
    return this.store.get(id) ?? null;
  }

  public async findAll(limit?: number): Promise<Incident[]> {
    const items = Array.from(this.store.values());
    return limit ? items.slice(0, limit) : items;
  }

  public async findActiveByEndpointId(endpointId: string): Promise<Incident | null> {
    return (
      Array.from(this.store.values()).find(
        (i) => i.endpointId === endpointId && i.isOpen()
      ) ?? null
    );
  }

  public async findByEndpointId(
    endpointId: string,
    limit?: number
  ): Promise<Incident[]> {
    const filtered = Array.from(this.store.values()).filter(
      (i) => i.endpointId === endpointId
    );
    return limit ? filtered.slice(0, limit) : filtered;
  }

  public async findRecent(limit?: number): Promise<Incident[]> {
    const items = Array.from(this.store.values()).sort(
      (a, b) => b.startedAt.getTime() - a.startedAt.getTime()
    );
    return limit ? items.slice(0, limit) : items;
  }

  public async countActive(): Promise<number> {
    return Array.from(this.store.values()).filter((i) => i.isOpen()).length;
  }

  public async save(incident: Incident): Promise<void> {
    this.store.set(incident.id, incident);
  }

  public async update(incident: Incident): Promise<void> {
    this.updateCalls += 1;
    this.store.set(incident.id, incident);
  }
}

class InMemoryMaintenanceRepo implements IMaintenanceWindowRepository {
  private readonly windows: MaintenanceWindow[] = [];

  public async findById(id: string): Promise<MaintenanceWindow | null> {
    return this.windows.find((w) => w.id === id) ?? null;
  }

  public async findAll(): Promise<MaintenanceWindow[]> {
    return [...this.windows];
  }

  public async findOverlappingRange(
    query: MaintenanceWindowRangeQuery
  ): Promise<MaintenanceWindow[]> {
    return this.windows.filter(
      (w) => w.computeOverlapMs(query.from, query.to, query.endpointId) > 0
    );
  }

  public async findActiveAt(
    timestamp: Date,
    endpointId?: string
  ): Promise<MaintenanceWindow[]> {
    return this.windows.filter((w) => w.containsTimestamp(timestamp, endpointId));
  }

  public async save(window: MaintenanceWindow): Promise<void> {
    this.windows.push(window);
  }

  public async update(): Promise<void> {}
}

class InMemoryAlertChannelRepo implements IAlertChannelRepository {
  private readonly channels = new Map<string, AlertChannel>();

  public async findById(id: string): Promise<AlertChannel | null> {
    return this.channels.get(id) ?? null;
  }

  public async findAll(): Promise<AlertChannel[]> {
    return Array.from(this.channels.values());
  }

  public async save(channel: AlertChannel): Promise<void> {
    this.channels.set(channel.id, channel);
  }

  public async update(channel: AlertChannel): Promise<void> {
    this.channels.set(channel.id, channel);
  }

  public async delete(id: string): Promise<void> {
    this.channels.delete(id);
  }

  public async countAlertsSentSince(): Promise<number> {
    return 0;
  }
}

class InMemoryHealthCheckRepo implements IHealthCheckRepository {
  private readonly checks: HealthCheckResult[] = [];

  public async save(result: HealthCheckResult): Promise<void> {
    this.checks.push(result);
  }

  public async findLatestByEndpointId(
    endpointId: string
  ): Promise<HealthCheckResult | null> {
    const matching = this.checks
      .filter((c) => c.endpointId === endpointId)
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
    return matching[0] ?? null;
  }

  public async findRecentByEndpointId(): Promise<HealthCheckResult[]> {
    return [...this.checks];
  }

  public async findHistory(filter: TimeSeriesFilter): Promise<HealthCheckResult[]> {
    return this.checks.filter((c) => c.endpointId === filter.endpointId);
  }

  public async getAggregates(): Promise<EndpointAggregates> {
    return {
      totalChecks: 0,
      healthyChecks: 0,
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

class SpyEscalationDispatcher implements IEscalationAlertDispatcher {
  public readonly dispatches: EscalationDispatchPayload[] = [];

  public async dispatchEscalation(
    payload: EscalationDispatchPayload
  ): Promise<void> {
    this.dispatches.push(payload);
  }
}

class SpyAlertNotifier implements IAlertNotifier {
  public readonly notifications: AlertNotificationPayload[] = [];

  public async notify(payload: AlertNotificationPayload): Promise<void> {
    this.notifications.push(payload);
  }
}

function makeEndpoint(id = 'ep-payments', name = 'Payments Gateway'): Endpoint {
  return new Endpoint({
    id,
    name,
    url: new UrlVo(`https://${id}.pulsetrack.io/health`),
    method: new HttpMethodVo('GET'),
    intervalSeconds: 30,
    timeoutMs: 5000,
    expectedStatusCodes: [200],
    assertions: [],
    isActive: true,
    tags: ['tier-0', 'payments'],
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    updatedAt: new Date('2026-11-01T00:00:00.000Z'),
  });
}

function makeChannel(
  id: string,
  type: 'SLACK' | 'DISCORD' | 'WEBHOOK',
  isEnabled = true
): AlertChannel {
  return new AlertChannel({
    id,
    name: `Channel ${id}`,
    type,
    config: { webhookUrl: `https://hooks.example.test/${id}` },
    events: ['DOWN', 'DEGRADED', 'RECOVERED'],
    isEnabled,
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    updatedAt: new Date('2026-11-01T00:00:00.000Z'),
  });
}

describe('EvaluateEscalationPolicyUseCase', () => {
  it('lanza EscalationPolicyError tipado ante parámetros faltantes, recursos inexistentes o sin incidente activo', async () => {
    const incidentRepo = new InMemoryIncidentRepo();
    const endpointRepo = new InMemoryEndpointRepo();
    const useCase = new EvaluateEscalationPolicyUseCase(incidentRepo, endpointRepo);

    await expect(useCase.execute({})).rejects.toMatchObject({
      code: 'VALIDATION_ERROR' satisfies EscalationPolicyError['code'],
    });

    await expect(
      useCase.execute({
        incidentId: 'inc-1',
        evaluationTime: new Date('invalid-date'),
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await expect(
      useCase.execute({ incidentId: 'inc-missing' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      useCase.execute({ endpointId: 'ep-missing' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await endpointRepo.save(makeEndpoint('ep-clean'));
    await expect(
      useCase.execute({ endpointId: 'ep-clean' })
    ).rejects.toMatchObject({ code: 'NO_ACTIVE_INCIDENT' });

    const inc = new Incident({
      id: 'inc-mismatch',
      endpointId: 'ep-clean',
      status: 'OPEN',
      severity: 'CRITICAL',
      startedAt: new Date('2026-12-04T12:00:00.000Z'),
      summary: 'HTTP 503',
      consecutiveFailures: 3,
    });
    await incidentRepo.save(inc);

    await expect(
      useCase.execute({ incidentId: 'inc-mismatch', endpointId: 'ep-other' })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('compone repositorios para suprimir escalamiento durante mantenimiento y filtrar canales deshabilitados', async () => {
    const incidentRepo = new InMemoryIncidentRepo();
    const endpointRepo = new InMemoryEndpointRepo();
    const maintenanceRepo = new InMemoryMaintenanceRepo();
    const channelRepo = new InMemoryAlertChannelRepo();
    const dispatcher = new SpyEscalationDispatcher();

    const ep = makeEndpoint('ep-payments');
    await endpointRepo.save(ep);

    const inc = new Incident({
      id: 'inc-101',
      endpointId: ep.id,
      status: 'OPEN',
      severity: 'CRITICAL',
      startedAt: new Date('2026-12-04T15:00:00.000Z'),
      summary: 'Timeout contra procesador de tarjetas',
      consecutiveFailures: 5,
    });
    await incidentRepo.save(inc);

    await channelRepo.save(makeChannel('ch-slack-disabled', 'SLACK', false));
    await channelRepo.save(makeChannel('ch-webhook-active', 'WEBHOOK', true));

    // Ventana de mantenimiento activa de 15:00 a 15:30 UTC
    await maintenanceRepo.save(
      new MaintenanceWindow({
        id: 'mw-1',
        title: 'Rotación de certificados TLS',
        startTime: new Date('2026-12-04T15:00:00.000Z'),
        endTime: new Date('2026-12-04T15:30:00.000Z'),
        affectedEndpoints: [ep.id],
      })
    );

    const customPolicy: EscalationPolicyConfig = {
      policyId: 'pol-custom',
      name: 'Payments Custom Policy',
      cooldownMinutes: 10,
      tiers: [
        {
          tierLevel: 1,
          name: 'L1 Slack Primary',
          ackTimeoutMinutes: 5,
          targets: [
            {
              targetId: 'slack-primary',
              displayName: 'Slack Primary',
              channelType: 'SLACK',
              channelId: 'ch-slack-disabled',
            },
          ],
        },
        {
          tierLevel: 2,
          name: 'L2 Webhook Backup',
          ackTimeoutMinutes: 0,
          targets: [
            {
              targetId: 'webhook-backup',
              displayName: 'PagerDuty Bridge Webhook',
              channelType: 'WEBHOOK',
              channelId: 'ch-webhook-active',
            },
          ],
        },
      ],
    };

    const useCase = new EvaluateEscalationPolicyUseCase(
      incidentRepo,
      endpointRepo,
      maintenanceRepo,
      channelRepo,
      new EscalationPolicyService(),
      dispatcher
    );

    // 15:10 UTC: suprimido automáticamente por mantenimiento activo
    const suppressed = await useCase.execute({
      endpointId: ep.id,
      policy: customPolicy,
      evaluationTime: new Date('2026-12-04T15:10:00.000Z'),
    });
    expect(suppressed.maintenanceSuppressed).toBe(true);
    expect(suppressed.activeMaintenanceTitles).toEqual([
      'Rotación de certificados TLS',
    ]);
    expect(suppressed.decision.action).toBe('SUPPRESS_MAINTENANCE');
    expect(suppressed.dispatchedNotification).toBe(false);
    expect(dispatcher.dispatches).toHaveLength(0);

    // 15:35 UTC: fuera de mantenimiento -> L1 deshabilitado por repo, salta a L2 activo!
    const routed = await useCase.execute({
      incidentId: inc.id,
      policy: customPolicy,
      evaluationTime: new Date('2026-12-04T15:35:00.000Z'),
      recordIncidentTimeline: true,
    });
    expect(routed.maintenanceSuppressed).toBe(false);
    expect(routed.decision.shouldNotify).toBe(true);
    expect(routed.decision.selectedTierLevel).toBe(2);
    expect(routed.decision.routedTargets.map((t) => t.channelId)).toEqual([
      'ch-webhook-active',
    ]);
    expect(routed.channelResolution.disabledChannelIds).toContain(
      'ch-slack-disabled'
    );
    expect(routed.dispatchedNotification).toBe(true);
    expect(routed.timelineRecorded).toBe(true);
    expect(incidentRepo.updateCalls).toBe(1);
    expect(dispatcher.dispatches).toHaveLength(1);
  });

  it('deriva política por defecto desde canales habilitados, respeta dryRun y detiene tras ACK', async () => {
    const incidentRepo = new InMemoryIncidentRepo();
    const endpointRepo = new InMemoryEndpointRepo();
    const maintenanceRepo = new InMemoryMaintenanceRepo();
    const channelRepo = new InMemoryAlertChannelRepo();
    const healthRepo = new InMemoryHealthCheckRepo();
    const notifier = new SpyAlertNotifier();

    const ep = makeEndpoint('ep-orders', 'Orders Service');
    await endpointRepo.save(ep);
    await channelRepo.save(makeChannel('ch-slack-ops', 'SLACK', true));
    await channelRepo.save(makeChannel('ch-wh-esc', 'WEBHOOK', true));

    const t0 = new Date('2026-12-04T16:00:00.000Z');
    const inc = new Incident({
      id: 'inc-orders-1',
      endpointId: ep.id,
      status: 'OPEN',
      severity: 'CRITICAL',
      startedAt: t0,
      summary: 'Error 500 persistente',
      consecutiveFailures: 4,
    });
    await incidentRepo.save(inc);

    await healthRepo.save(
      new HealthCheckResult({
        id: 'chk-latest',
        endpointId: ep.id,
        timestamp: t0,
        status: HealthStatusVo.DOWN,
        statusCode: 500,
        statusText: 'Internal Server Error',
        latency: new LatencyBreakdownVo({
          dnsLookupMs: 2,
          tcpConnectMs: 3,
          tlsHandshakeMs: 5,
          ttfbMs: 120,
          contentTransferMs: 5,
          totalMs: 135,
        }),
        errorMessage: 'HTTP 500',
        failedAssertions: ['statusCode'],
      })
    );

    const escService = new EscalationPolicyService();
    const useCase = new EvaluateEscalationPolicyUseCase(
      incidentRepo,
      endpointRepo,
      maintenanceRepo,
      channelRepo,
      escService,
      undefined,
      notifier,
      healthRepo
    );

    // dryRun no muta estado ni despacha notificación
    const dryRunRes = await useCase.execute({
      incidentId: inc.id,
      evaluationTime: t0,
      dryRun: true,
      dispatchViaAlertNotifier: true,
    });
    expect(dryRunRes.channelResolution.usedDefaultDerivedPolicy).toBe(true);
    expect(dryRunRes.decision.action).toBe('PAGE_TIER');
    expect(dryRunRes.decision.selectedTierLevel).toBe(1);
    expect(dryRunRes.dispatchedNotification).toBe(false);
    expect(escService.getIncidentState(inc.id)).toBeUndefined();
    expect(notifier.notifications).toHaveLength(0);

    // Evaluación real despacha al fallback IAlertNotifier y registra Tier 1
    const liveTier1 = await useCase.execute({
      incidentId: inc.id,
      evaluationTime: t0,
      dispatchViaAlertNotifier: true,
    });
    expect(liveTier1.dispatchedNotification).toBe(true);
    expect(notifier.notifications).toHaveLength(1);
    expect(notifier.notifications[0]?.type).toBe('DOWN');
    expect(notifier.notifications[0]?.result.id).toBe('chk-latest');

    // A los +10m (sin ACK) escala a Tier 2 (WEBHOOK)
    const liveTier2 = await useCase.execute({
      incidentId: inc.id,
      evaluationTime: new Date('2026-12-04T16:10:00.000Z'),
      dispatchViaAlertNotifier: true,
    });
    expect(liveTier2.decision.action).toBe('ESCALATE_TIER');
    expect(liveTier2.decision.selectedTierLevel).toBe(2);
    expect(liveTier2.decision.routedTargets[0]?.channelId).toBe('ch-wh-esc');
    expect(notifier.notifications).toHaveLength(2);

    // Al reconocer el incidente se suprime cualquier evaluación posterior
    inc.acknowledge(new Date('2026-12-04T16:12:00.000Z'), 'Mitigando rollout', 'SRE');
    const afterAck = await useCase.execute({
      incidentId: inc.id,
      evaluationTime: new Date('2026-12-04T16:15:00.000Z'),
      dispatchViaAlertNotifier: true,
    });
    expect(afterAck.decision.action).toBe('SUPPRESS_ACKNOWLEDGED');
    expect(afterAck.dispatchedNotification).toBe(false);
    expect(notifier.notifications).toHaveLength(2);
  });

  it('evalúa toda la flota de incidentes activos en evaluateActiveFleet omitiendo resueltos', async () => {
    const incidentRepo = new InMemoryIncidentRepo();
    const endpointRepo = new InMemoryEndpointRepo();
    const maintenanceRepo = new InMemoryMaintenanceRepo();
    const dispatcher = new SpyEscalationDispatcher();

    const ep1 = makeEndpoint('ep-api-1', 'API Core');
    const ep2 = makeEndpoint('ep-api-2', 'Billing Worker');
    const ep3 = makeEndpoint('ep-api-3', 'Search Index');
    await Promise.all([
      endpointRepo.save(ep1),
      endpointRepo.save(ep2),
      endpointRepo.save(ep3),
    ]);

    const t0 = new Date('2026-12-04T17:00:00.000Z');
    await incidentRepo.save(
      new Incident({
        id: 'inc-open-1',
        endpointId: ep1.id,
        status: 'OPEN',
        severity: 'CRITICAL',
        startedAt: t0,
        summary: 'API Core down',
        consecutiveFailures: 3,
      })
    );
    await incidentRepo.save(
      new Incident({
        id: 'inc-ack-2',
        endpointId: ep2.id,
        status: 'INVESTIGATING',
        severity: 'WARNING',
        startedAt: t0,
        acknowledgedAt: new Date('2026-12-04T17:01:00.000Z'),
        summary: 'Billing latency spike',
        consecutiveFailures: 2,
      })
    );
    await incidentRepo.save(
      new Incident({
        id: 'inc-res-3',
        endpointId: ep3.id,
        status: 'RESOLVED',
        severity: 'WARNING',
        startedAt: t0,
        resolvedAt: new Date('2026-12-04T17:02:00.000Z'),
        summary: 'Recovered',
        consecutiveFailures: 2,
      })
    );

    const useCase = new EvaluateEscalationPolicyUseCase(
      incidentRepo,
      endpointRepo,
      maintenanceRepo,
      undefined,
      new EscalationPolicyService(),
      dispatcher
    );

    const fleetSummary = await useCase.evaluateActiveFleet({
      evaluationTime: new Date('2026-12-04T17:05:00.000Z'),
    });

    expect(fleetSummary.totalActiveIncidents).toBe(2);
    expect(fleetSummary.notifiedCount).toBe(1);
    expect(fleetSummary.suppressedCount).toBe(1);
    expect(fleetSummary.waitingAckCount).toBe(0);
    expect(dispatcher.dispatches).toHaveLength(1);
    expect(dispatcher.dispatches[0]?.incident.id).toBe('inc-open-1');
  });
});
