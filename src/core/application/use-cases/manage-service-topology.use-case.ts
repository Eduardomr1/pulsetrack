import { randomUUID } from 'node:crypto';
import { Endpoint } from '../../domain/entities/endpoint.entity';
import {
  DependencyEdge,
  DependencyType,
  inferServiceCriticalityFromTags,
  ServiceDependency,
  ServiceNode,
} from '../../domain/entities/service-dependency.entity';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import { IHealthCheckRepository } from '../../domain/ports/health-check.repository';
import { IServiceDependencyRepository } from '../../domain/ports/service-dependency.repository';
import {
  ServiceDependencyTopologyService,
  SinglePointOfFailureInfo,
  TopologyValidationResult,
} from '../../domain/services/service-dependency-topology.service';
import {
  AnalyzeDependencyBlastRadiusUseCase,
  DependencyBlastRadiusAnalysisResult,
} from './analyze-dependency-blast-radius.use-case';

export type TopologyErrorCode =
  | 'NOT_FOUND'
  | 'DUPLICATE_EDGE'
  | 'CYCLE_DETECTED'
  | 'VALIDATION_ERROR';

export class TopologyOperationError extends Error {
  public readonly code: TopologyErrorCode;

  constructor(code: TopologyErrorCode, message: string) {
    super(message);
    this.name = 'TopologyOperationError';
    this.code = code;
  }
}

export interface RegisterServiceDependencyCommand {
  readonly id?: string;
  readonly sourceServiceId: string;
  readonly targetServiceId: string;
  readonly type: DependencyType;
  readonly timeoutMs?: number | null;
  readonly fallbackServiceId?: string | null;
}

export interface RegisterServiceDependencyResult {
  readonly dependency: ServiceDependency;
  readonly validation: TopologyValidationResult;
  readonly systemSpofs: readonly SinglePointOfFailureInfo[];
}

export interface TopologySnapshotQuery {
  readonly simulateFailureEndpointId?: string;
  readonly lookbackHours?: number;
}

export interface TopologyNodeSnapshot extends ServiceNode {
  readonly compositeAvailabilityPercentage: number;
  readonly incomingDependencyCount: number;
  readonly outgoingDependencyCount: number;
}

export interface TopologySnapshotResult {
  readonly generatedAt: string;
  readonly isTopologyValid: boolean;
  readonly topologyErrors: readonly string[];
  readonly detectedCycles: readonly (readonly string[])[];
  readonly nodes: readonly TopologyNodeSnapshot[];
  readonly dependencies: readonly ReturnType<ServiceDependency['toJSON']>[];
  readonly systemSpofs: readonly SinglePointOfFailureInfo[];
  readonly blastRadiusSimulation: DependencyBlastRadiusAnalysisResult | null;
}

/**
 * Caso de Uso de Aplicación para administrar la topología persistida de dependencias
 * entre endpoints, bloquear ciclos antes de persistir y proyectar instantáneas de salud
 * y simulación de Blast Radius con métricas reales de disponibilidad.
 */
export class ManageServiceTopologyUseCase {
  constructor(
    private readonly endpointRepo: IEndpointRepository,
    private readonly dependencyRepo: IServiceDependencyRepository,
    private readonly healthCheckRepo?: IHealthCheckRepository,
    private readonly blastRadiusUseCase: AnalyzeDependencyBlastRadiusUseCase = new AnalyzeDependencyBlastRadiusUseCase()
  ) {}

  public async registerDependency(
    command: RegisterServiceDependencyCommand
  ): Promise<RegisterServiceDependencyResult> {
    let candidate: ServiceDependency;
    try {
      candidate = new ServiceDependency({
        id: command.id ?? `dep_${randomUUID()}`,
        sourceServiceId: command.sourceServiceId,
        targetServiceId: command.targetServiceId,
        type: command.type,
        timeoutMs: command.timeoutMs,
        fallbackServiceId: command.fallbackServiceId,
      });
    } catch (error) {
      throw new TopologyOperationError(
        'VALIDATION_ERROR',
        error instanceof Error ? error.message : 'Dependencia inválida'
      );
    }

    const [endpoints, existingEdge, existingDependencies] = await Promise.all([
      this.endpointRepo.findAll(),
      this.dependencyRepo.findEdge(candidate.sourceServiceId, candidate.targetServiceId),
      this.dependencyRepo.findAll(),
    ]);

    const endpointMap = new Map<string, Endpoint>(endpoints.map((ep) => [ep.id, ep]));

    if (!endpointMap.has(candidate.sourceServiceId)) {
      throw new TopologyOperationError(
        'NOT_FOUND',
        `Endpoint origen no encontrado: "${candidate.sourceServiceId}"`
      );
    }
    if (!endpointMap.has(candidate.targetServiceId)) {
      throw new TopologyOperationError(
        'NOT_FOUND',
        `Endpoint destino no encontrado: "${candidate.targetServiceId}"`
      );
    }
    if (candidate.fallbackServiceId && !endpointMap.has(candidate.fallbackServiceId)) {
      throw new TopologyOperationError(
        'NOT_FOUND',
        `Endpoint de fallback no encontrado: "${candidate.fallbackServiceId}"`
      );
    }

    if (existingEdge) {
      throw new TopologyOperationError(
        'DUPLICATE_EDGE',
        `Ya existe una dependencia registrada entre "${candidate.sourceServiceId}" y "${candidate.targetServiceId}"`
      );
    }

    const nodes = endpoints.map((ep) => this.toBaseServiceNode(ep));
    const proposedEdges: DependencyEdge[] = [
      ...existingDependencies.map((dep) => dep.toEdge()),
      candidate.toEdge(),
    ];

    const validation = ServiceDependencyTopologyService.validateTopology(nodes, proposedEdges);
    if (!validation.isValid) {
      if (validation.cycles.length > 0) {
        const cycleSummary = validation.cycles.map((c) => c.join(' -> ')).join(' | ');
        throw new TopologyOperationError(
          'CYCLE_DETECTED',
          `La dependencia introduce un ciclo en la topología: ${cycleSummary}`
        );
      }
      throw new TopologyOperationError('VALIDATION_ERROR', validation.errors.join('; '));
    }

    await this.dependencyRepo.save(candidate);
    const systemSpofs = ServiceDependencyTopologyService.findSinglePointsOfFailure(
      nodes,
      proposedEdges
    );

    return {
      dependency: candidate,
      validation,
      systemSpofs,
    };
  }

  public async removeDependency(id: string): Promise<{ deletedId: string }> {
    const existing = await this.dependencyRepo.findById(id);
    if (!existing) {
      throw new TopologyOperationError(
        'NOT_FOUND',
        `Dependencia de servicio no encontrada: "${id}"`
      );
    }

    await this.dependencyRepo.delete(id);
    return { deletedId: id };
  }

  public async getTopologySnapshot(
    query: TopologySnapshotQuery = {}
  ): Promise<TopologySnapshotResult> {
    const lookbackHours = Math.max(1, query.lookbackHours ?? 24);
    const since = new Date(Date.now() - lookbackHours * 3_600_000);

    const [endpoints, dependencies] = await Promise.all([
      this.endpointRepo.findAll(),
      this.dependencyRepo.findAll(),
    ]);

    const liveNodes = await Promise.all(
      endpoints.map((ep) => this.toLiveServiceNode(ep, since))
    );
    const edges = dependencies.map((dep) => dep.toEdge());

    const validation = ServiceDependencyTopologyService.validateTopology(liveNodes, edges);
    const systemSpofs = ServiceDependencyTopologyService.findSinglePointsOfFailure(
      liveNodes,
      edges
    );

    const incomingCounts = new Map<string, number>();
    const outgoingCounts = new Map<string, number>();
    for (const edge of edges) {
      outgoingCounts.set(
        edge.sourceServiceId,
        (outgoingCounts.get(edge.sourceServiceId) ?? 0) + 1
      );
      incomingCounts.set(
        edge.targetServiceId,
        (incomingCounts.get(edge.targetServiceId) ?? 0) + 1
      );
    }

    const nodeSnapshots: TopologyNodeSnapshot[] = liveNodes.map((node) => ({
      ...node,
      compositeAvailabilityPercentage:
        ServiceDependencyTopologyService.calculateCompositeAvailability(
          node.id,
          liveNodes,
          edges
        ),
      incomingDependencyCount: incomingCounts.get(node.id) ?? 0,
      outgoingDependencyCount: outgoingCounts.get(node.id) ?? 0,
    }));

    let blastRadiusSimulation: DependencyBlastRadiusAnalysisResult | null = null;
    if (query.simulateFailureEndpointId) {
      const exists = liveNodes.some((n) => n.id === query.simulateFailureEndpointId);
      if (!exists) {
        throw new TopologyOperationError(
          'NOT_FOUND',
          `Endpoint objetivo para simulación no encontrado: "${query.simulateFailureEndpointId}"`
        );
      }
      blastRadiusSimulation = this.blastRadiusUseCase.execute({
        targetServiceId: query.simulateFailureEndpointId,
        nodes: liveNodes,
        edges,
      });
    }

    return {
      generatedAt: new Date().toISOString(),
      isTopologyValid: validation.isValid,
      topologyErrors: validation.errors,
      detectedCycles: validation.cycles,
      nodes: nodeSnapshots,
      dependencies: dependencies.map((dep) => dep.toJSON()),
      systemSpofs,
      blastRadiusSimulation,
    };
  }

  private toBaseServiceNode(endpoint: Endpoint): ServiceNode {
    return {
      id: endpoint.id,
      name: endpoint.name,
      tier: inferServiceCriticalityFromTags(endpoint.tags),
      baseAvailabilityPercentage: 99.9,
      isHealthy: endpoint.isActive,
      tags: [...endpoint.tags],
    };
  }

  private async toLiveServiceNode(endpoint: Endpoint, since: Date): Promise<ServiceNode> {
    if (!this.healthCheckRepo) {
      return this.toBaseServiceNode(endpoint);
    }

    const [latest, aggregates] = await Promise.all([
      this.healthCheckRepo.findLatestByEndpointId(endpoint.id),
      this.healthCheckRepo.getAggregates(endpoint.id, since),
    ]);

    const isHealthy = latest ? !latest.isFailed() : endpoint.isActive;
    const baseAvailabilityPercentage =
      aggregates.totalChecks > 0 ? aggregates.uptimePercentage : 99.9;

    return {
      id: endpoint.id,
      name: endpoint.name,
      tier: inferServiceCriticalityFromTags(endpoint.tags),
      baseAvailabilityPercentage,
      isHealthy,
      tags: [...endpoint.tags],
    };
  }
}
