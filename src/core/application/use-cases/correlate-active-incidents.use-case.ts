import { Endpoint } from '../../domain/entities/endpoint.entity';
import {
  inferServiceCriticalityFromTags,
  ServiceNode,
} from '../../domain/entities/service-dependency.entity';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import { IHealthCheckRepository } from '../../domain/ports/health-check.repository';
import { IIncidentRepository } from '../../domain/ports/incident.repository';
import { IServiceDependencyRepository } from '../../domain/ports/service-dependency.repository';
import {
  IncidentCorrelationReport,
  IncidentCorrelationService,
} from '../../domain/services/incident-correlation.service';

export interface CorrelateActiveIncidentsCommand {
  readonly temporalWindowMinutes?: number;
  readonly probeJitterToleranceMinutes?: number;
  readonly includeResolved?: boolean;
  readonly minConfidenceScore?: number;
  readonly suppressibleConfidenceThreshold?: number;
  readonly incidentLimit?: number;
}

export interface TopologyCoverageSummary {
  readonly totalMonitoredServices: number;
  readonly totalDependencyEdges: number;
  readonly hasPersistedTopology: boolean;
}

export interface IncidentCorrelationAnalysisResult {
  readonly evaluatedAt: string;
  readonly topologyCoverage: TopologyCoverageSummary;
  readonly report: IncidentCorrelationReport;
  readonly executiveSummary: string;
}

/**
 * Caso de Uso de Aplicación que cruza los incidentes recientes contra el grafo
 * persistido de dependencias y el estado de salud en vivo para diagnosticar causas
 * raíz probables, agrupar síntomas en cascada y cuantificar reducción de ruido.
 */
export class CorrelateActiveIncidentsUseCase {
  constructor(
    private readonly endpointRepo: IEndpointRepository,
    private readonly incidentRepo: IIncidentRepository,
    private readonly dependencyRepo: IServiceDependencyRepository,
    private readonly healthCheckRepo?: IHealthCheckRepository
  ) {}

  public async execute(
    command: CorrelateActiveIncidentsCommand = {}
  ): Promise<IncidentCorrelationAnalysisResult> {
    const incidentLimit = Math.max(1, Math.min(500, command.incidentLimit ?? 100));

    const [endpoints, incidents, dependencies] = await Promise.all([
      this.endpointRepo.findAll(),
      this.incidentRepo.findRecent(incidentLimit),
      this.dependencyRepo.findAll(),
    ]);

    const nodes = await Promise.all(
      endpoints.map((endpoint) => this.buildLiveServiceNode(endpoint))
    );
    const edges = dependencies.map((dependency) => dependency.toEdge());

    const report = IncidentCorrelationService.correlate(incidents, nodes, edges, {
      temporalWindowMinutes: command.temporalWindowMinutes,
      probeJitterToleranceMinutes: command.probeJitterToleranceMinutes,
      includeResolved: command.includeResolved,
      minConfidenceScore: command.minConfidenceScore,
      suppressibleConfidenceThreshold: command.suppressibleConfidenceThreshold,
    });

    const topologyCoverage: TopologyCoverageSummary = {
      totalMonitoredServices: endpoints.length,
      totalDependencyEdges: edges.length,
      hasPersistedTopology: edges.length > 0,
    };

    const executiveSummary = this.buildExecutiveSummary(report, topologyCoverage);

    return {
      evaluatedAt: new Date().toISOString(),
      topologyCoverage,
      report,
      executiveSummary,
    };
  }

  private async buildLiveServiceNode(endpoint: Endpoint): Promise<ServiceNode> {
    let isHealthy = endpoint.isActive;
    if (this.healthCheckRepo) {
      const latest = await this.healthCheckRepo.findLatestByEndpointId(endpoint.id);
      if (latest) {
        isHealthy = !latest.isFailed();
      }
    }

    return {
      id: endpoint.id,
      name: endpoint.name,
      tier: inferServiceCriticalityFromTags(endpoint.tags),
      baseAvailabilityPercentage: 99.9,
      isHealthy,
      tags: [...endpoint.tags],
    };
  }

  private buildExecutiveSummary(
    report: IncidentCorrelationReport,
    coverage: TopologyCoverageSummary
  ): string {
    if (report.totalAnalyzedIncidents === 0) {
      return 'No se registran incidentes activos para correlacionar; la flota monitoreada opera sin cascadas activas.';
    }

    if (report.correlatedClusterCount > 0) {
      const primaryCluster = report.clusters[0]!;
      return (
        `Correlación SRE: ${report.totalAnalyzedIncidents} incidente(s) consolidados en ` +
        `${report.probableRootCauseCount} causa(s) raíz probable(s) (${report.correlatedClusterCount} clúster(es) en cascada). ` +
        `Causa raíz principal: "${primaryCluster.rootCauseIncident.serviceName}" (${primaryCluster.rootCauseIncident.tier}) ` +
        `con ${primaryCluster.correlatedSymptoms.length} síntoma(s) downstream. ` +
        `Reducción estimada de ruido de alertas: ${report.alertNoiseReductionPercentage}% ` +
        `(${report.suppressibleAlertCount} alerta(s) suprimibles).`
      );
    }

    return (
      `Correlación SRE: ${report.totalAnalyzedIncidents} incidente(s) independiente(s) evaluado(s) sobre ` +
      `${coverage.totalDependencyEdges} dependencia(s) persistida(s); no se detectaron fallas en cascada correlacionadas.`
    );
  }
}
