import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Endpoint } from '@/core/domain/entities/endpoint.entity';
import { ServiceDependency } from '@/core/domain/entities/service-dependency.entity';
import { IEndpointRepository } from '@/core/domain/ports/endpoint.repository';
import { IServiceDependencyRepository } from '@/core/domain/ports/service-dependency.repository';
import { HttpMethodVo } from '@/core/domain/value-objects/http-method.vo';
import { UrlVo } from '@/core/domain/value-objects/url.vo';
import { ManageServiceTopologyUseCase } from '@/core/application/use-cases/manage-service-topology.use-case';

const mockState = vi.hoisted(() => ({
  useCase: null as unknown as ManageServiceTopologyUseCase,
}));

vi.mock('@/infrastructure/db/migrate-local', () => ({
  initDatabase: vi.fn(async () => {}),
}));

vi.mock('@/infrastructure/container', () => ({
  get manageServiceTopologyUseCase() {
    return mockState.useCase;
  },
}));

import { DELETE, GET, POST } from './route';

const makeEndpoint = (id: string, name: string, tags: string[]): Endpoint =>
  new Endpoint({
    id,
    name,
    url: new UrlVo(`https://${id}.pulsetrack.internal/health`),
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

describe('API /api/topology', () => {
  let storedDeps: ServiceDependency[];

  beforeEach(() => {
    storedDeps = [];
    const endpoints = [
      makeEndpoint('ep-gw', 'API Gateway', ['tier-0']),
      makeEndpoint('ep-auth', 'Auth Core', ['auth', 'tier-0']),
      makeEndpoint('ep-db', 'Primary DB', ['database']),
    ];

    const endpointRepo: IEndpointRepository = {
      findById: async (id) => endpoints.find((e) => e.id === id) ?? null,
      findAll: async () => [...endpoints],
      findAllActive: async () => [...endpoints],
      save: async () => {},
      update: async () => {},
      delete: async () => {},
    };

    const dependencyRepo: IServiceDependencyRepository = {
      findById: async (id) => storedDeps.find((d) => d.id === id) ?? null,
      findAll: async () => [...storedDeps],
      findBySourceServiceId: async (src) =>
        storedDeps.filter((d) => d.sourceServiceId === src),
      findByTargetServiceId: async (tgt) =>
        storedDeps.filter((d) => d.targetServiceId === tgt),
      findEdge: async (src, tgt) =>
        storedDeps.find((d) => d.sourceServiceId === src && d.targetServiceId === tgt) ??
        null,
      save: async (dep) => {
        storedDeps.push(dep);
      },
      delete: async (id) => {
        storedDeps = storedDeps.filter((d) => d.id !== id);
      },
    };

    mockState.useCase = new ManageServiceTopologyUseCase(endpointRepo, dependencyRepo);
  });

  it('registra aristas vía POST, expone snapshot + Blast Radius en GET y permite DELETE', async () => {
    const postRes = await POST(
      new NextRequest('http://localhost:3000/api/topology', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'dep-gw-auth',
          sourceServiceId: 'ep-gw',
          targetServiceId: 'ep-auth',
          type: 'HARD',
          timeoutMs: 2000,
        }),
      })
    );

    expect(postRes.status).toBe(201);
    const postBody = await postRes.json();
    expect(postBody.success).toBe(true);
    expect(postBody.data.dependency.id).toBe('dep-gw-auth');

    const getRes = await GET(
      new NextRequest('http://localhost:3000/api/topology?simulateFailure=ep-auth')
    );
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getBody.success).toBe(true);
    expect(getBody.data.dependencies).toHaveLength(1);
    expect(getBody.data.blastRadiusSimulation.blastRadius.unreachableServiceIds).toContain(
      'ep-gw'
    );

    const deleteRes = await DELETE(
      new NextRequest('http://localhost:3000/api/topology?id=dep-gw-auth', {
        method: 'DELETE',
      })
    );
    expect(deleteRes.status).toBe(200);
    expect(storedDeps).toHaveLength(0);
  });

  it('retorna 409 Conflict ante ciclos y 400/404 ante entradas inválidas o inexistentes', async () => {
    await POST(
      new NextRequest('http://localhost:3000/api/topology', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceServiceId: 'ep-gw',
          targetServiceId: 'ep-auth',
          type: 'HARD',
        }),
      })
    );

    const cycleRes = await POST(
      new NextRequest('http://localhost:3000/api/topology', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceServiceId: 'ep-auth',
          targetServiceId: 'ep-gw',
          type: 'HARD',
        }),
      })
    );
    expect(cycleRes.status).toBe(409);
    const cycleBody = await cycleRes.json();
    expect(cycleBody.code).toBe('CYCLE_DETECTED');

    const badPayloadRes = await POST(
      new NextRequest('http://localhost:3000/api/topology', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceServiceId: '' }),
      })
    );
    expect(badPayloadRes.status).toBe(400);

    const missingIdDel = await DELETE(
      new NextRequest('http://localhost:3000/api/topology', { method: 'DELETE' })
    );
    expect(missingIdDel.status).toBe(400);

    const notFoundDel = await DELETE(
      new NextRequest('http://localhost:3000/api/topology?id=unknown-dep', {
        method: 'DELETE',
      })
    );
    expect(notFoundDel.status).toBe(404);
  });
});
