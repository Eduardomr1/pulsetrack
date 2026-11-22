import { and, asc, eq } from 'drizzle-orm';
import { Database } from '../drizzle.client';
import {
  ServiceDependencyRow,
  serviceDependenciesTable,
} from '../schema/service-dependencies.schema';
import { IServiceDependencyRepository } from '../../../core/domain/ports/service-dependency.repository';
import {
  DependencyType,
  ServiceDependency,
} from '../../../core/domain/entities/service-dependency.entity';

const VALID_TYPES = new Set<DependencyType>(['HARD', 'SOFT', 'FALLBACK']);

/**
 * Adaptador de persistencia Drizzle/SQLite para el grafo dirigido de dependencias
 * entre servicios monitoreados.
 */
export class DrizzleServiceDependencyRepository implements IServiceDependencyRepository {
  constructor(private readonly db: Database) {}

  private toDomain(row: ServiceDependencyRow): ServiceDependency {
    const rawType: DependencyType = VALID_TYPES.has(row.dependencyType as DependencyType)
      ? (row.dependencyType as DependencyType)
      : 'HARD';

    // Si el endpoint fallback fue eliminado vía ON DELETE SET NULL, degradamos
    // FALLBACK sin destino de contingencia a HARD para mantener integridad de dominio.
    const normalizedType: DependencyType =
      rawType === 'FALLBACK' && !row.fallbackEndpointId ? 'HARD' : rawType;

    return new ServiceDependency({
      id: row.id,
      sourceServiceId: row.sourceEndpointId,
      targetServiceId: row.targetEndpointId,
      type: normalizedType,
      timeoutMs: row.timeoutMs,
      fallbackServiceId: row.fallbackEndpointId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }

  public async findById(id: string): Promise<ServiceDependency | null> {
    const rows = await this.db
      .select()
      .from(serviceDependenciesTable)
      .where(eq(serviceDependenciesTable.id, id))
      .limit(1);

    const first = rows[0];
    return first ? this.toDomain(first) : null;
  }

  public async findAll(): Promise<ServiceDependency[]> {
    const rows = await this.db
      .select()
      .from(serviceDependenciesTable)
      .orderBy(asc(serviceDependenciesTable.createdAt));

    return rows.map((row) => this.toDomain(row));
  }

  public async findBySourceServiceId(
    sourceServiceId: string
  ): Promise<ServiceDependency[]> {
    const rows = await this.db
      .select()
      .from(serviceDependenciesTable)
      .where(eq(serviceDependenciesTable.sourceEndpointId, sourceServiceId))
      .orderBy(asc(serviceDependenciesTable.createdAt));

    return rows.map((row) => this.toDomain(row));
  }

  public async findByTargetServiceId(
    targetServiceId: string
  ): Promise<ServiceDependency[]> {
    const rows = await this.db
      .select()
      .from(serviceDependenciesTable)
      .where(eq(serviceDependenciesTable.targetEndpointId, targetServiceId))
      .orderBy(asc(serviceDependenciesTable.createdAt));

    return rows.map((row) => this.toDomain(row));
  }

  public async findEdge(
    sourceServiceId: string,
    targetServiceId: string
  ): Promise<ServiceDependency | null> {
    const rows = await this.db
      .select()
      .from(serviceDependenciesTable)
      .where(
        and(
          eq(serviceDependenciesTable.sourceEndpointId, sourceServiceId),
          eq(serviceDependenciesTable.targetEndpointId, targetServiceId)
        )
      )
      .limit(1);

    const first = rows[0];
    return first ? this.toDomain(first) : null;
  }

  public async save(dependency: ServiceDependency): Promise<void> {
    await this.db.insert(serviceDependenciesTable).values({
      id: dependency.id,
      sourceEndpointId: dependency.sourceServiceId,
      targetEndpointId: dependency.targetServiceId,
      dependencyType: dependency.type,
      timeoutMs: dependency.timeoutMs,
      fallbackEndpointId: dependency.fallbackServiceId,
      createdAt: dependency.createdAt,
      updatedAt: dependency.updatedAt,
    });
  }

  public async delete(id: string): Promise<void> {
    await this.db
      .delete(serviceDependenciesTable)
      .where(eq(serviceDependenciesTable.id, id));
  }
}
