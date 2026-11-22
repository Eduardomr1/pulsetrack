import { describe, expect, it } from 'vitest';
import { Endpoint } from '../../domain/entities/endpoint.entity';
import { MaintenanceWindow } from '../../domain/entities/maintenance-window.entity';
import { ServiceDependency } from '../../domain/entities/service-dependency.entity';
import { IEndpointRepository } from '../../domain/ports/endpoint.repository';
import {
  IMaintenanceWindowRepository,
  MaintenanceWindowRangeQuery,
} from '../../domain/ports/maintenance-window.repository';
import { IServiceDependencyRepository } from '../../domain/ports/service-dependency.repository';
import { HttpMethodVo } from '../../domain/value-objects/http-method.vo';
import { UrlVo } from '../../domain/value-objects/url.vo';
import { ScheduleMaintenanceWindowUseCase } from './schedule-maintenance-window.use-case';

class InMemoryMaintenanceRepo implements IMaintenanceWindowRepository {
  public readonly store: MaintenanceWindow[] = [];

  public async findById(id: string): Promise<MaintenanceWindow | null> {
    return this.store.find((w) => w.id === id) ?? null;
  }

  public async findAll(): Promise<MaintenanceWindow[]> {
    return [...this.store];
  }

  public async findOverlappingRange(
    query: MaintenanceWindowRangeQuery
  ): Promise<MaintenanceWindow[]> {
    return this.store.filter(
      (w) => w.isEffective() && w.computeOverlapMs(query.from, query.to, query.endpointId) > 0
    );
  }

  public async findActiveAt(timestamp: Date, endpointId?: string): Promise<MaintenanceWindow[]> {
    return this.store.filter((w) => w.containsTimestamp(timestamp, endpointId));
  }

  public async save(window: MaintenanceWindow): Promise<void> {
    this.store.push(window);
  }

  public async update(window: MaintenanceWindow): Promise<void> {
    const idx = this.store.findIndex((w) => w.id === window.id);
    if (idx >= 0) this.store[idx] = window;
  }
}

describe('ScheduleMaintenanceWindowUseCase', () => {
  it('persiste ventana sin conflictos y retorna reporte de asesoría LOW', async () => {
    const repo = new InMemoryMaintenanceRepo();
    const useCase = new ScheduleMaintenanceWindowUseCase(repo);

    const result = await useCase.execute({
      title: 'Rotación de certificados TLS',
      startTime: new Date('2026-11-13T04:00:00Z'),
      endTime: new Date('2026-11-13T04:10:00Z'),
      affectedEndpoints: ['ep-auth'],
    });

    expect(repo.store).toHaveLength(1);
    expect(result.window.title).toBe('Rotación de certificados TLS');
    expect(result.advisory.riskLevel).toBe('LOW');
    expect(result.advisory.hasBlockingOverlap).toBe(false);
  });

  it('rechaza el guardado cuando rejectOnOverlapConflict=true y existe colisión', async () => {
    const repo = new InMemoryMaintenanceRepo();
    repo.store.push(
      new MaintenanceWindow({
        id: 'mw-1',
        title: 'Mantenimiento Core',
        startTime: new Date('2026-11-13T02:00:00Z'),
        endTime: new Date('2026-11-13T03:00:00Z'),
        affectedEndpoints: ['ep-payments'],
      })
    );

    const useCase = new ScheduleMaintenanceWindowUseCase(repo);

    await expect(
      useCase.execute({
        title: 'Upgrade paralelo',
        startTime: new Date('2026-11-13T02:30:00Z'),
        endTime: new Date('2026-11-13T03:15:00Z'),
        affectedEndpoints: ['ep-payments'],
        rejectOnOverlapConflict: true,
      })
    ).rejects.toThrow(/Conflicto bloqueante/);

    expect(repo.store).toHaveLength(1);
  });

  it('permite programar con advertencia de solapamiento cuando rejectOnOverlapConflict=false', async () => {
    const repo = new InMemoryMaintenanceRepo();
    repo.store.push(
      new MaintenanceWindow({
        id: 'mw-1',
        title: 'Cambio Base de Datos',
        startTime: new Date('2026-11-13T02:00:00Z'),
        endTime: new Date('2026-11-13T02:30:00Z'),
        affectedEndpoints: ['ep-orders'],
      })
    );

    const useCase = new ScheduleMaintenanceWindowUseCase(repo);

    const result = await useCase.execute({
      title: 'Purga de caché',
      startTime: new Date('2026-11-13T02:15:00Z'),
      endTime: new Date('2026-11-13T02:45:00Z'),
      affectedEndpoints: ['ep-orders'],
      rejectOnOverlapConflict: false,
    });

    expect(repo.store).toHaveLength(2);
    expect(result.advisory.hasBlockingOverlap).toBe(true);
    expect(result.advisory.conflicts[0]?.overlapMinutes).toBe(15);
  });

  it('carga automáticamente la topología persistida para alertar o bloquear dependencias downstream omitidas', async () => {
    const repo = new InMemoryMaintenanceRepo();
    const makeEp = (id: string, name: string, tags: string[]) =>
      new Endpoint({
        id,
        name,
        url: new UrlVo(`https://${id}.internal/health`),
        method: new HttpMethodVo('GET'),
        intervalSeconds: 30,
        timeoutMs: 5000,
        expectedStatusCodes: [200],
        assertions: [],
        isActive: true,
        tags,
        createdAt: new Date('2026-11-22T00:00:00Z'),
        updatedAt: new Date('2026-11-22T00:00:00Z'),
      });

    const endpointRepo: IEndpointRepository = {
      findById: async () => null,
      findAll: async () => [
        makeEp('ep-db', 'Primary DB', ['database']),
        makeEp('ep-auth', 'Auth API', ['auth', 'tier-0']),
        makeEp('ep-gw', 'API Gateway', ['tier-0']),
      ],
      findAllActive: async () => [],
      save: async () => {},
      update: async () => {},
      delete: async () => {},
    };

    const dependencyRepo: IServiceDependencyRepository = {
      findById: async () => null,
      findAll: async () => [
        new ServiceDependency({
          id: 'dep-auth-db',
          sourceServiceId: 'ep-auth',
          targetServiceId: 'ep-db',
          type: 'HARD',
        }),
        new ServiceDependency({
          id: 'dep-gw-auth',
          sourceServiceId: 'ep-gw',
          targetServiceId: 'ep-auth',
          type: 'HARD',
        }),
      ],
      findBySourceServiceId: async () => [],
      findByTargetServiceId: async () => [],
      findEdge: async () => null,
      save: async () => {},
      delete: async () => {},
    };

    const useCase = new ScheduleMaintenanceWindowUseCase(repo, endpointRepo, dependencyRepo);

    // Con rejectOnUncoveredDownstream=true debe bloquear la ventana incompleta
    await expect(
      useCase.execute({
        title: 'Reindexado Primary DB',
        startTime: new Date('2026-11-22T03:00:00Z'),
        endTime: new Date('2026-11-22T03:20:00Z'),
        affectedEndpoints: ['ep-db'],
        rejectOnUncoveredDownstream: true,
      })
    ).rejects.toThrow(/Cobertura topológica incompleta/);
    expect(repo.store).toHaveLength(0);

    // Sin bloqueo estricto, persiste pero advierte los downstream faltantes y eleva riesgo a CRITICAL
    const result = await useCase.execute({
      title: 'Reindexado Primary DB',
      startTime: new Date('2026-11-22T03:00:00Z'),
      endTime: new Date('2026-11-22T03:20:00Z'),
      affectedEndpoints: ['ep-db'],
    });

    expect(repo.store).toHaveLength(1);
    expect(result.advisory.riskLevel).toBe('CRITICAL');
    expect(result.advisory.topologyImpact.missingDownstreamServiceIds).toEqual(
      expect.arrayContaining(['ep-auth', 'ep-gw'])
    );
  });
});
