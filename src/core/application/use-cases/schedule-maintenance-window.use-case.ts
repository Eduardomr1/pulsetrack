import { randomUUID } from 'node:crypto';
import { MaintenanceWindow } from '../../domain/entities/maintenance-window.entity';
import {
  DependencyEdge,
  inferServiceCriticalityFromTags,
  ServiceNode,
} from '../../domain/entities/service-dependency.entity';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import { IMaintenanceWindowRepository } from '../../domain/ports/maintenance-window.repository';
import { IServiceDependencyRepository } from '../../domain/ports/service-dependency.repository';
import {
  MaintenanceScheduleAdvisorService,
  MaintenanceScheduleAdvisory,
} from '../../domain/services/maintenance-schedule-advisor.service';

export interface ScheduleMaintenanceWindowCommand {
  readonly id?: string;
  readonly title: string;
  readonly description?: string | null;
  readonly startTime: Date;
  readonly endTime: Date;
  readonly affectedEndpoints?: readonly string[];
  readonly targetSloPercentage?: number;
  readonly sloWindowDays?: number;
  readonly adjacentBufferMinutes?: number;
  readonly topologyNodes?: readonly ServiceNode[];
  readonly topologyEdges?: readonly DependencyEdge[];
  readonly rejectOnOverlapConflict?: boolean;
  readonly rejectOnUncoveredDownstream?: boolean;
}

export interface ScheduleMaintenanceWindowResult {
  readonly window: MaintenanceWindow;
  readonly advisory: MaintenanceScheduleAdvisory;
}

/**
 * Caso de Uso de Aplicación para validar, auditar colisiones, evaluar radio de
 * explosión sobre la topología persistida y persistir una ventana de mantenimiento.
 */
export class ScheduleMaintenanceWindowUseCase {
  constructor(
    private readonly maintenanceRepo: IMaintenanceWindowRepository,
    private readonly endpointRepo?: IEndpointRepository,
    private readonly serviceDependencyRepo?: IServiceDependencyRepository
  ) {}

  public async execute(
    command: ScheduleMaintenanceWindowCommand
  ): Promise<ScheduleMaintenanceWindowResult> {
    const candidate = new MaintenanceWindow({
      id: command.id ?? `maint_${randomUUID()}`,
      title: command.title,
      description: command.description,
      startTime: command.startTime,
      endTime: command.endTime,
      affectedEndpoints: command.affectedEndpoints ?? ['*'],
      status: 'SCHEDULED',
      createdAt: new Date(),
    });

    const bufferMs = Math.max(0, command.adjacentBufferMinutes ?? 15) * 60_000;
    const searchFrom = new Date(candidate.startTime.getTime() - bufferMs);
    const searchTo = new Date(candidate.endTime.getTime() + bufferMs);

    const existingNearby = await this.maintenanceRepo.findOverlappingRange({
      from: searchFrom,
      to: searchTo,
    });

    const { topologyNodes, topologyEdges } = await this.resolveTopologyContext(
      candidate,
      command.topologyNodes,
      command.topologyEdges
    );

    const advisory = MaintenanceScheduleAdvisorService.evaluateSchedule(
      candidate,
      existingNearby,
      {
        adjacentBufferMinutes: command.adjacentBufferMinutes,
        targetSloPercentage: command.targetSloPercentage,
        sloWindowDays: command.sloWindowDays,
        topologyNodes,
        topologyEdges,
      }
    );

    if (command.rejectOnOverlapConflict && advisory.hasBlockingOverlap) {
      const conflictSummary = advisory.conflicts
        .filter((c) => c.conflictType !== 'ADJACENT_WINDOW')
        .map((c) => c.description)
        .join(' | ');
      throw new Error(
        `Conflicto bloqueante al programar ventana de mantenimiento: ${conflictSummary}`
      );
    }

    if (
      command.rejectOnUncoveredDownstream &&
      advisory.topologyImpact.missingDownstreamServiceIds.length > 0
    ) {
      throw new Error(
        `Cobertura topológica incompleta: faltan servicios dependientes críticos [${advisory.topologyImpact.missingDownstreamServiceIds.join(', ')}] en affectedEndpoints`
      );
    }

    await this.maintenanceRepo.save(candidate);

    return {
      window: candidate,
      advisory,
    };
  }

  private async resolveTopologyContext(
    candidate: MaintenanceWindow,
    explicitNodes?: readonly ServiceNode[],
    explicitEdges?: readonly DependencyEdge[]
  ): Promise<{
    topologyNodes?: readonly ServiceNode[];
    topologyEdges?: readonly DependencyEdge[];
  }> {
    if (explicitNodes !== undefined || explicitEdges !== undefined) {
      return {
        topologyNodes: explicitNodes,
        topologyEdges: explicitEdges,
      };
    }

    if (
      candidate.affectedEndpoints.includes('*') ||
      !this.endpointRepo ||
      !this.serviceDependencyRepo
    ) {
      return {};
    }

    const [endpoints, dependencies] = await Promise.all([
      this.endpointRepo.findAll(),
      this.serviceDependencyRepo.findAll(),
    ]);

    if (endpoints.length === 0 || dependencies.length === 0) {
      return {};
    }

    const topologyNodes: ServiceNode[] = endpoints.map((ep) => ({
      id: ep.id,
      name: ep.name,
      tier: inferServiceCriticalityFromTags(ep.tags),
      baseAvailabilityPercentage: 99.9,
      isHealthy: ep.isActive,
      tags: [...ep.tags],
    }));

    const topologyEdges: DependencyEdge[] = dependencies.map((dep) => dep.toEdge());

    return { topologyNodes, topologyEdges };
  }
}
