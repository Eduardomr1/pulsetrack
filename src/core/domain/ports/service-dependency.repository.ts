import { ServiceDependency } from '../entities/service-dependency.entity';

/**
 * Puerto de Repositorio para la persistencia del grafo dirigido de dependencias
 * entre servicios monitoreados por PulseTrack.
 */
export interface IServiceDependencyRepository {
  findById(id: string): Promise<ServiceDependency | null>;
  findAll(): Promise<ServiceDependency[]>;
  findBySourceServiceId(sourceServiceId: string): Promise<ServiceDependency[]>;
  findByTargetServiceId(targetServiceId: string): Promise<ServiceDependency[]>;
  findEdge(sourceServiceId: string, targetServiceId: string): Promise<ServiceDependency | null>;
  save(dependency: ServiceDependency): Promise<void>;
  delete(id: string): Promise<void>;
}
