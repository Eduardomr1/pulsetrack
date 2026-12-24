import { db } from './db/drizzle.client';
import { DrizzleEndpointRepository } from './db/repositories/drizzle-endpoint.repository';
import { DrizzleHealthCheckRepository } from './db/repositories/drizzle-health-check.repository';
import { DrizzleIncidentRepository } from './db/repositories/drizzle-incident.repository';
import { DrizzleAlertChannelRepository } from './db/repositories/drizzle-alert-channel.repository';
import { DrizzleMaintenanceWindowRepository } from './db/repositories/drizzle-maintenance-window.repository';
import { DrizzleServiceDependencyRepository } from './db/repositories/drizzle-service-dependency.repository';
import { HttpProberEngine } from './prober/http-prober.engine';
import { ExecuteProbeUseCase } from '../core/application/use-cases/execute-probe.use-case';
import { RegisterEndpointUseCase } from '../core/application/use-cases/register-endpoint.use-case';
import { ScheduleMaintenanceWindowUseCase } from '../core/application/use-cases/schedule-maintenance-window.use-case';
import { ManageServiceTopologyUseCase } from '../core/application/use-cases/manage-service-topology.use-case';
import { CorrelateActiveIncidentsUseCase } from '../core/application/use-cases/correlate-active-incidents.use-case';
import { GenerateSlaScorecardUseCase } from '../core/application/use-cases/generate-sla-scorecard.use-case';
import { EvaluateEscalationPolicyUseCase } from '../core/application/use-cases/evaluate-escalation-policy.use-case';
import { DetectLatencyAnomaliesUseCase } from '../core/application/use-cases/detect-latency-anomalies.use-case';
import { EvaluateCanaryReleaseUseCase } from '../core/application/use-cases/evaluate-canary-release.use-case';
import { ForecastEndpointCapacityUseCase } from '../core/application/use-cases/forecast-endpoint-capacity.use-case';
import { AnalyzeAlertFatigueUseCase } from '../core/application/use-cases/analyze-alert-fatigue.use-case';
import { ComputeProbeScheduleUseCase } from '../core/application/use-cases/compute-probe-schedule.use-case';
import { EvaluateReleaseFreezeUseCase } from '../core/application/use-cases/evaluate-release-freeze.use-case';
import { EscalationPolicyService } from '../core/domain/services/escalation-policy.service';
import { LatencyAnomalyService } from '../core/domain/services/latency-anomaly.service';
import { CanaryReleaseGateService } from '../core/domain/services/canary-release-gate.service';
import { CapacityForecastService } from '../core/domain/services/capacity-forecast.service';
import { AlertFatigueService } from '../core/domain/services/alert-fatigue.service';
import { ProbeBudgetSchedulerService } from '../core/domain/services/probe-budget-scheduler.service';
import { ReleaseFreezePolicyService } from '../core/domain/services/release-freeze-policy.service';
import { PollingScheduler } from './scheduler/polling-scheduler';
import { AlertManagerService } from './notifiers/alert-manager.service';
import { AlertChannel } from '../core/domain/entities/alert-channel.entity';
import { telemetryEventBus } from './events/telemetry-event-bus';

// Singletons / Factory instances
export const endpointRepository = new DrizzleEndpointRepository(db);
export const healthCheckRepository = new DrizzleHealthCheckRepository(db);
export const incidentRepository = new DrizzleIncidentRepository(db);
export const alertChannelRepository = new DrizzleAlertChannelRepository(db);
export const maintenanceWindowRepository = new DrizzleMaintenanceWindowRepository(db);
export const serviceDependencyRepository = new DrizzleServiceDependencyRepository(db);
export const alertManagerService = new AlertManagerService(db, { cooldownSeconds: 30 });

// Auto-register default channels if environment variables are configured
if (process.env.SLACK_WEBHOOK_URL) {
  alertManagerService.registerChannel(
    new AlertChannel({
      id: 'env-slack-channel',
      name: 'Slack Production Alerts',
      type: 'SLACK',
      config: {
        webhookUrl: process.env.SLACK_WEBHOOK_URL,
        mentionOnCritical: true,
      },
      events: ['DOWN', 'DEGRADED', 'RECOVERED'],
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  );
}

if (process.env.DISCORD_WEBHOOK_URL) {
  alertManagerService.registerChannel(
    new AlertChannel({
      id: 'env-discord-channel',
      name: 'Discord Ops Channel',
      type: 'DISCORD',
      config: {
        webhookUrl: process.env.DISCORD_WEBHOOK_URL,
      },
      events: ['DOWN', 'DEGRADED', 'RECOVERED'],
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  );
}

if (process.env.INCIDENT_WEBHOOK_URL) {
  alertManagerService.registerChannel(
    new AlertChannel({
      id: 'env-generic-webhook',
      name: 'Generic Incident Webhook',
      type: 'WEBHOOK',
      config: {
        webhookUrl: process.env.INCIDENT_WEBHOOK_URL,
        secretKey: process.env.WEBHOOK_SECRET ?? 'pulsetrack-secret-key',
      },
      events: ['DOWN', 'DEGRADED', 'RECOVERED'],
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  );
}

import { StateTransitionDetector } from '../core/engine/state-transition-detector';

export const stateTransitionDetector = new StateTransitionDetector();

export const proberEngine = new HttpProberEngine(process.env.MONITOR_REGION ?? 'us-east-edge');

export const executeProbeUseCase = new ExecuteProbeUseCase(
  proberEngine,
  healthCheckRepository,
  incidentRepository,
  alertManagerService,
  telemetryEventBus,
  stateTransitionDetector,
  maintenanceWindowRepository
);

export const scheduleMaintenanceWindowUseCase = new ScheduleMaintenanceWindowUseCase(
  maintenanceWindowRepository,
  endpointRepository,
  serviceDependencyRepository
);

export const manageServiceTopologyUseCase = new ManageServiceTopologyUseCase(
  endpointRepository,
  serviceDependencyRepository,
  healthCheckRepository
);

export const correlateActiveIncidentsUseCase = new CorrelateActiveIncidentsUseCase(
  endpointRepository,
  incidentRepository,
  serviceDependencyRepository,
  healthCheckRepository
);

export const generateSlaScorecardUseCase = new GenerateSlaScorecardUseCase(
  endpointRepository,
  incidentRepository,
  maintenanceWindowRepository,
  healthCheckRepository
);

export const escalationPolicyService = new EscalationPolicyService();

export const evaluateEscalationPolicyUseCase = new EvaluateEscalationPolicyUseCase(
  incidentRepository,
  endpointRepository,
  maintenanceWindowRepository,
  alertChannelRepository,
  escalationPolicyService,
  undefined,
  alertManagerService,
  healthCheckRepository
);

export const latencyAnomalyService = new LatencyAnomalyService();

export const detectLatencyAnomaliesUseCase = new DetectLatencyAnomaliesUseCase(
  endpointRepository,
  healthCheckRepository,
  latencyAnomalyService
);

export const canaryReleaseGateService = new CanaryReleaseGateService();

export const evaluateCanaryReleaseUseCase = new EvaluateCanaryReleaseUseCase(
  endpointRepository,
  healthCheckRepository,
  incidentRepository,
  maintenanceWindowRepository,
  canaryReleaseGateService
);

export const capacityForecastService = new CapacityForecastService();

export const forecastEndpointCapacityUseCase = new ForecastEndpointCapacityUseCase(
  endpointRepository,
  healthCheckRepository,
  capacityForecastService
);

export const alertFatigueService = new AlertFatigueService();

export const analyzeAlertFatigueUseCase = new AnalyzeAlertFatigueUseCase(
  endpointRepository,
  healthCheckRepository,
  incidentRepository,
  alertFatigueService
);

export const probeBudgetSchedulerService = new ProbeBudgetSchedulerService();

export const computeProbeScheduleUseCase = new ComputeProbeScheduleUseCase(
  endpointRepository,
  incidentRepository,
  maintenanceWindowRepository,
  healthCheckRepository,
  probeBudgetSchedulerService
);

export const releaseFreezePolicyService = new ReleaseFreezePolicyService();

export const evaluateReleaseFreezeUseCase = new EvaluateReleaseFreezeUseCase(
  endpointRepository,
  healthCheckRepository,
  incidentRepository,
  maintenanceWindowRepository,
  releaseFreezePolicyService
);

export const registerEndpointUseCase = new RegisterEndpointUseCase(
  endpointRepository,
  executeProbeUseCase
);

import { MultiRegionSimulatorService } from './prober/multi-region-simulator';

export const multiRegionSimulatorService = new MultiRegionSimulatorService(proberEngine);

export const pollingScheduler = new PollingScheduler(
  endpointRepository,
  executeProbeUseCase,
  10, // Max concurrent probes
  2000 // Ticks every 2s
);

export { telemetryEventBus };
