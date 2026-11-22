import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { endpointsTable } from './endpoints.schema';

export const serviceDependenciesTable = sqliteTable(
  'service_dependencies',
  {
    id: text('id').primaryKey(),
    sourceEndpointId: text('source_endpoint_id')
      .notNull()
      .references(() => endpointsTable.id, { onDelete: 'cascade' }),
    targetEndpointId: text('target_endpoint_id')
      .notNull()
      .references(() => endpointsTable.id, { onDelete: 'cascade' }),
    dependencyType: text('dependency_type').notNull().default('HARD'), // 'HARD' | 'SOFT' | 'FALLBACK'
    timeoutMs: integer('timeout_ms'),
    fallbackEndpointId: text('fallback_endpoint_id').references(
      () => endpointsTable.id,
      { onDelete: 'set null' }
    ),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    uniqueIndex('idx_service_dependencies_edge').on(
      table.sourceEndpointId,
      table.targetEndpointId
    ),
    index('idx_service_dependencies_source').on(table.sourceEndpointId),
    index('idx_service_dependencies_target').on(table.targetEndpointId),
  ]
);

export type ServiceDependencyRow = typeof serviceDependenciesTable.$inferSelect;
export type InsertServiceDependencyRow = typeof serviceDependenciesTable.$inferInsert;
