import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../schema';
import { Database } from '../drizzle.client';
import { ServiceDependency } from '../../../core/domain/entities/service-dependency.entity';
import { DrizzleServiceDependencyRepository } from './drizzle-service-dependency.repository';

describe('DrizzleServiceDependencyRepository (SQLite in-memory)', () => {
  let repo: DrizzleServiceDependencyRepository;
  let client: ReturnType<typeof createClient>;

  beforeEach(async () => {
    client = createClient({ url: ':memory:' });
    await client.execute('PRAGMA foreign_keys = ON;');
    await client.execute(`
      CREATE TABLE endpoints (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        method TEXT NOT NULL DEFAULT 'GET',
        headers TEXT DEFAULT '{}',
        body TEXT,
        interval_seconds INTEGER NOT NULL DEFAULT 30,
        timeout_ms INTEGER NOT NULL DEFAULT 5000,
        expected_status_codes TEXT NOT NULL DEFAULT '[200]',
        assertions TEXT NOT NULL DEFAULT '[]',
        is_active INTEGER NOT NULL DEFAULT 1,
        tags TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    await client.execute(`
      CREATE TABLE service_dependencies (
        id TEXT PRIMARY KEY,
        source_endpoint_id TEXT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
        target_endpoint_id TEXT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
        dependency_type TEXT NOT NULL DEFAULT 'HARD',
        timeout_ms INTEGER,
        fallback_endpoint_id TEXT REFERENCES endpoints(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    await client.execute(`
      CREATE UNIQUE INDEX idx_service_dependencies_edge
      ON service_dependencies (source_endpoint_id, target_endpoint_id);
    `);

    const now = Date.now();
    for (const [id, name] of [
      ['ep-gw', 'API Gateway'],
      ['ep-auth', 'Auth Service'],
      ['ep-db', 'Primary DB'],
      ['ep-replica', 'Replica DB'],
    ] as const) {
      await client.execute({
        sql: `INSERT INTO endpoints (id, name, url, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
        args: [id, name, `https://${id}.internal/health`, now, now],
      });
    }

    const testDb = drizzle(client, { schema }) as unknown as Database;
    repo = new DrizzleServiceDependencyRepository(testDb);
  });

  it('persiste, consulta por id/origen/destino/arista y elimina dependencias', async () => {
    const depGwAuth = new ServiceDependency({
      id: 'dep-1',
      sourceServiceId: 'ep-gw',
      targetServiceId: 'ep-auth',
      type: 'HARD',
      timeoutMs: 1500,
      createdAt: new Date('2026-11-22T08:00:00Z'),
    });
    const depAuthDb = new ServiceDependency({
      id: 'dep-2',
      sourceServiceId: 'ep-auth',
      targetServiceId: 'ep-db',
      type: 'FALLBACK',
      fallbackServiceId: 'ep-replica',
      timeoutMs: 3000,
      createdAt: new Date('2026-11-22T08:01:00Z'),
    });

    await repo.save(depGwAuth);
    await repo.save(depAuthDb);

    const byId = await repo.findById('dep-1');
    expect(byId?.sourceServiceId).toBe('ep-gw');
    expect(byId?.targetServiceId).toBe('ep-auth');
    expect(byId?.timeoutMs).toBe(1500);

    const all = await repo.findAll();
    expect(all.map((d) => d.id)).toEqual(['dep-1', 'dep-2']);

    const bySource = await repo.findBySourceServiceId('ep-auth');
    expect(bySource).toHaveLength(1);
    expect(bySource[0]?.fallbackServiceId).toBe('ep-replica');

    const byTarget = await repo.findByTargetServiceId('ep-auth');
    expect(byTarget.map((d) => d.id)).toEqual(['dep-1']);

    const exactEdge = await repo.findEdge('ep-gw', 'ep-auth');
    expect(exactEdge?.id).toBe('dep-1');

    await repo.delete('dep-1');
    expect(await repo.findById('dep-1')).toBeNull();
    expect(await repo.findAll()).toHaveLength(1);
  });

  it('impide duplicar la misma arista dirigida (source -> target) mediante índice único', async () => {
    await repo.save(
      new ServiceDependency({
        id: 'dep-a',
        sourceServiceId: 'ep-gw',
        targetServiceId: 'ep-auth',
        type: 'HARD',
      })
    );

    await expect(
      repo.save(
        new ServiceDependency({
          id: 'dep-b',
          sourceServiceId: 'ep-gw',
          targetServiceId: 'ep-auth',
          type: 'SOFT',
        })
      )
    ).rejects.toThrow();
  });

  it('mantiene integridad referencial en SQLite al borrar endpoints origen/destino o fallback', async () => {
    await repo.save(
      new ServiceDependency({
        id: 'dep-gw-auth',
        sourceServiceId: 'ep-gw',
        targetServiceId: 'ep-auth',
        type: 'HARD',
      })
    );
    await repo.save(
      new ServiceDependency({
        id: 'dep-auth-db',
        sourceServiceId: 'ep-auth',
        targetServiceId: 'ep-db',
        type: 'FALLBACK',
        fallbackServiceId: 'ep-replica',
      })
    );

    // Eliminar el fallback dispara ON DELETE SET NULL y normaliza FALLBACK -> HARD en rehidratación
    await client.execute({ sql: `DELETE FROM endpoints WHERE id = ?`, args: ['ep-replica'] });
    const rehydrated = await repo.findById('dep-auth-db');
    expect(rehydrated).not.toBeNull();
    expect(rehydrated?.fallbackServiceId).toBeNull();
    expect(rehydrated?.type).toBe('HARD');

    // Eliminar ep-auth dispara ON DELETE CASCADE en ambas aristas conectadas
    await client.execute({ sql: `DELETE FROM endpoints WHERE id = ?`, args: ['ep-auth'] });
    expect(await repo.findAll()).toHaveLength(0);
  });
});
