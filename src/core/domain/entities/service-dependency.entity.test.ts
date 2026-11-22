import { describe, expect, it } from 'vitest';
import {
  inferServiceCriticalityFromTags,
  ServiceDependency,
} from './service-dependency.entity';

describe('ServiceDependency entity & criticality inference', () => {
  it('crea una dependencia HARD válida y la proyecta a DependencyEdge', () => {
    const dep = new ServiceDependency({
      id: 'dep-1',
      sourceServiceId: 'ep-gateway',
      targetServiceId: 'ep-auth',
      type: 'HARD',
      timeoutMs: 2500.4,
    });

    expect(dep.id).toBe('dep-1');
    expect(dep.timeoutMs).toBe(2500);
    expect(dep.hasFallback()).toBe(false);
    expect(dep.isCriticalPath()).toBe(true);
    expect(dep.toEdge()).toEqual({
      sourceServiceId: 'ep-gateway',
      targetServiceId: 'ep-auth',
      type: 'HARD',
      timeoutMs: 2500,
    });
    expect(dep.toJSON().isCriticalPath).toBe(true);
  });

  it('permite dependencias FALLBACK con contingencia distinta y no las marca como ruta crítica única', () => {
    const dep = new ServiceDependency({
      id: 'dep-2',
      sourceServiceId: 'ep-auth',
      targetServiceId: 'ep-db-primary',
      type: 'FALLBACK',
      fallbackServiceId: 'ep-db-replica',
    });

    expect(dep.hasFallback()).toBe(true);
    expect(dep.isCriticalPath()).toBe(false);
    expect(dep.toEdge()).toEqual({
      sourceServiceId: 'ep-auth',
      targetServiceId: 'ep-db-primary',
      type: 'FALLBACK',
      fallbackServiceId: 'ep-db-replica',
    });
  });

  it('rechaza auto-dependencias, FALLBACK sin fallbackServiceId, fallbacks circulares y timeouts inválidos', () => {
    expect(
      () =>
        new ServiceDependency({
          id: 'dep-self',
          sourceServiceId: 'ep-a',
          targetServiceId: 'ep-a',
          type: 'HARD',
        })
    ).toThrow(/auto-dependencia/);

    expect(
      () =>
        new ServiceDependency({
          id: 'dep-missing-fb',
          sourceServiceId: 'ep-a',
          targetServiceId: 'ep-b',
          type: 'FALLBACK',
        })
    ).toThrow(/fallbackServiceId/);

    expect(
      () =>
        new ServiceDependency({
          id: 'dep-bad-fb',
          sourceServiceId: 'ep-a',
          targetServiceId: 'ep-b',
          type: 'HARD',
          fallbackServiceId: 'ep-b',
        })
    ).toThrow(/distinto/);

    expect(
      () =>
        new ServiceDependency({
          id: 'dep-bad-timeout',
          sourceServiceId: 'ep-a',
          targetServiceId: 'ep-b',
          type: 'SOFT',
          timeoutMs: 200_000,
        })
    ).toThrow(/timeout/);
  });

  it('infiere correctamente el tier de criticidad desde las etiquetas del endpoint', () => {
    expect(inferServiceCriticalityFromTags(['payments', 'prod'])).toBe('TIER_0');
    expect(inferServiceCriticalityFromTags(['tier-0', 'async'])).toBe('TIER_0');
    expect(inferServiceCriticalityFromTags(['tier-1', 'public-api'])).toBe('TIER_1');
    expect(inferServiceCriticalityFromTags(['analytics', 'batch'])).toBe('TIER_2');
    expect(inferServiceCriticalityFromTags(['custom-service'])).toBe('TIER_1');
  });
});
