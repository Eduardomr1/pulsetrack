import { describe, expect, it } from 'vitest';
import { Incident } from '../entities/incident.entity';
import { DependencyEdge, ServiceNode } from '../entities/service-dependency.entity';
import { IncidentCorrelationService } from './incident-correlation.service';

describe('IncidentCorrelationService', () => {
  const nodes: ServiceNode[] = [
    { id: 'gateway', name: 'API Gateway', tier: 'TIER_0', baseAvailabilityPercentage: 99.99, isHealthy: false },
    { id: 'auth', name: 'Auth Service', tier: 'TIER_0', baseAvailabilityPercentage: 99.95, isHealthy: false },
    { id: 'billing', name: 'Billing API', tier: 'TIER_1', baseAvailabilityPercentage: 99.9, isHealthy: false },
    { id: 'notifications', name: 'Notification Worker', tier: 'TIER_2', baseAvailabilityPercentage: 99.5, isHealthy: false },
    { id: 'db-primary', name: 'Primary PostgreSQL', tier: 'TIER_0', baseAvailabilityPercentage: 99.99, isHealthy: false },
    { id: 'db-replica', name: 'Read Replica DB', tier: 'TIER_1', baseAvailabilityPercentage: 99.9, isHealthy: true },
    { id: 'search', name: 'Search Engine', tier: 'TIER_1', baseAvailabilityPercentage: 99.9, isHealthy: false },
  ];

  const makeIncident = (params: {
    id: string;
    endpointId: string;
    startedAt: string;
    summary: string;
    severity?: 'CRITICAL' | 'WARNING' | 'INFO';
    status?: 'OPEN' | 'INVESTIGATING' | 'RESOLVED';
  }): Incident =>
    new Incident({
      id: params.id,
      endpointId: params.endpointId,
      status: params.status ?? 'OPEN',
      severity: params.severity ?? 'CRITICAL',
      startedAt: new Date(params.startedAt),
      summary: params.summary,
      consecutiveFailures: 3,
    });

  it('correlaciona una caída transitiva multi-salto en un único clúster y cuantifica reducción de ruido', () => {
    const edges: DependencyEdge[] = [
      { sourceServiceId: 'auth', targetServiceId: 'db-primary', type: 'HARD' },
      { sourceServiceId: 'gateway', targetServiceId: 'auth', type: 'HARD' },
      { sourceServiceId: 'billing', targetServiceId: 'auth', type: 'HARD' },
      { sourceServiceId: 'notifications', targetServiceId: 'billing', type: 'HARD' },
    ];

    const incidents = [
      makeIncident({
        id: 'inc-db',
        endpointId: 'db-primary',
        startedAt: '2026-11-22T10:00:00Z',
        summary: 'ECONNREFUSED on Primary PostgreSQL port 5432',
      }),
      makeIncident({
        id: 'inc-auth',
        endpointId: 'auth',
        startedAt: '2026-11-22T10:00:25Z',
        summary: 'HTTP 503 Service Unavailable: upstream database timeout',
      }),
      makeIncident({
        id: 'inc-gw',
        endpointId: 'gateway',
        startedAt: '2026-11-22T10:00:40Z',
        summary: 'HTTP 502 Bad Gateway al validar sesión en Auth',
      }),
      makeIncident({
        id: 'inc-bill',
        endpointId: 'billing',
        startedAt: '2026-11-22T10:00:50Z',
        summary: 'HTTP 504 Gateway Timeout en validación de token',
      }),
      makeIncident({
        id: 'inc-notif',
        endpointId: 'notifications',
        startedAt: '2026-11-22T10:01:10Z',
        summary: 'Upstream dependency timeout en Billing API',
      }),
    ];

    const report = IncidentCorrelationService.correlate(incidents, nodes, edges);

    expect(report.totalAnalyzedIncidents).toBe(5);
    expect(report.probableRootCauseCount).toBe(1);
    expect(report.correlatedClusterCount).toBe(1);
    expect(report.correlatedSymptomCount).toBe(4);
    expect(report.suppressibleAlertCount).toBe(4);
    expect(report.alertNoiseReductionPercentage).toBe(80);
    expect(report.independentIncidents).toHaveLength(0);

    const cluster = report.clusters[0]!;
    expect(cluster.rootCauseIncident.serviceId).toBe('db-primary');
    expect(cluster.rootCauseIncident.singlePointOfFailureRisk).toBe(true);
    expect(cluster.totalIncidentsInCluster).toBe(5);
    expect(cluster.affectedTiers).toEqual(expect.arrayContaining(['TIER_0', 'TIER_1', 'TIER_2']));

    const gwSymptom = cluster.correlatedSymptoms.find((s) => s.serviceId === 'gateway');
    expect(gwSymptom?.hopDistance).toBe(2);
    expect(gwSymptom?.dependencyPath).toEqual(['gateway', 'auth', 'db-primary']);
    expect(gwSymptom?.propagationType).toBe('HARD_CASCADE');
    expect(gwSymptom?.confidenceScore).toBeGreaterThanOrEqual(85);
    expect(gwSymptom?.suppressibleAlert).toBe(true);

    const notifSymptom = cluster.correlatedSymptoms.find((s) => s.serviceId === 'notifications');
    expect(notifSymptom?.hopDistance).toBe(3);
    expect(notifSymptom?.dependencyPath).toEqual(['notifications', 'billing', 'auth', 'db-primary']);
  });

  it('clasifica cascada con fallback saludable como DEGRADED_FALLBACK y escala a HARD_CASCADE si el fallback también falla', () => {
    const edges: DependencyEdge[] = [
      {
        sourceServiceId: 'auth',
        targetServiceId: 'db-primary',
        type: 'HARD',
        fallbackServiceId: 'db-replica',
      },
    ];

    const incidentsHealthyFallback = [
      makeIncident({
        id: 'inc-db',
        endpointId: 'db-primary',
        startedAt: '2026-11-22T10:00:00Z',
        summary: 'Primary DB down',
      }),
      makeIncident({
        id: 'inc-auth',
        endpointId: 'auth',
        startedAt: '2026-11-22T10:00:20Z',
        summary: 'Latencia elevada operando en modo fallback',
        severity: 'WARNING',
      }),
    ];

    const degradedReport = IncidentCorrelationService.correlate(
      incidentsHealthyFallback,
      nodes,
      edges
    );
    expect(degradedReport.clusters).toHaveLength(1);
    const degradedSymptom = degradedReport.clusters[0]!.correlatedSymptoms[0]!;
    expect(degradedSymptom.propagationType).toBe('DEGRADED_FALLBACK');
    expect(degradedSymptom.suppressibleAlert).toBe(false);

    // Ahora el fallback también presenta incidente activo
    const incidentsFailedFallback = [
      ...incidentsHealthyFallback,
      makeIncident({
        id: 'inc-replica',
        endpointId: 'db-replica',
        startedAt: '2026-11-22T10:00:10Z',
        summary: 'Read Replica connection refused',
      }),
    ];

    const escalatedReport = IncidentCorrelationService.correlate(
      incidentsFailedFallback,
      nodes,
      edges
    );
    const dbCluster = escalatedReport.clusters.find(
      (c) => c.rootCauseIncident.serviceId === 'db-primary'
    );
    expect(dbCluster?.correlatedSymptoms[0]?.propagationType).toBe('HARD_CASCADE');
    expect(dbCluster?.correlatedSymptoms[0]?.suppressibleAlert).toBe(true);
  });

  it('tolera jitter menor de intervalos de sondeo pero rechaza incidentes fuera de la ventana temporal', () => {
    const edges: DependencyEdge[] = [
      { sourceServiceId: 'gateway', targetServiceId: 'auth', type: 'HARD' },
    ];

    // Gateway sondó 45s antes de que Auth registrara su incidente (dentro de jitter de 2 min)
    const jitterReport = IncidentCorrelationService.correlate(
      [
        makeIncident({
          id: 'inc-gw',
          endpointId: 'gateway',
          startedAt: '2026-11-22T10:00:00Z',
          summary: 'HTTP 502 Bad Gateway',
        }),
        makeIncident({
          id: 'inc-auth',
          endpointId: 'auth',
          startedAt: '2026-11-22T10:00:45Z',
          summary: 'Auth process crashed',
        }),
      ],
      nodes,
      edges,
      { probeJitterToleranceMinutes: 2 }
    );

    expect(jitterReport.correlatedClusterCount).toBe(1);
    expect(jitterReport.clusters[0]?.rootCauseIncident.serviceId).toBe('auth');
    expect(jitterReport.clusters[0]?.correlatedSymptoms[0]?.timeLagSeconds).toBe(-45);

    // Incidentes separados por 2 horas no deben correlacionarse
    const farApartReport = IncidentCorrelationService.correlate(
      [
        makeIncident({
          id: 'inc-auth-old',
          endpointId: 'auth',
          startedAt: '2026-11-22T08:00:00Z',
          summary: 'Auth timeout',
        }),
        makeIncident({
          id: 'inc-gw-later',
          endpointId: 'gateway',
          startedAt: '2026-11-22T10:00:00Z',
          summary: 'HTTP 502 Bad Gateway',
        }),
      ],
      nodes,
      edges,
      { temporalWindowMinutes: 15 }
    );

    expect(farApartReport.correlatedClusterCount).toBe(0);
    expect(farApartReport.independentIncidents).toHaveLength(2);
  });

  it('mantiene separados incidentes independientes y respeta el filtro includeResolved', () => {
    const edges: DependencyEdge[] = [
      { sourceServiceId: 'gateway', targetServiceId: 'auth', type: 'HARD' },
    ];

    const incidents = [
      makeIncident({
        id: 'inc-auth',
        endpointId: 'auth',
        startedAt: '2026-11-22T10:00:00Z',
        summary: 'Auth outage',
      }),
      makeIncident({
        id: 'inc-gw',
        endpointId: 'gateway',
        startedAt: '2026-11-22T10:00:15Z',
        summary: 'HTTP 503 upstream',
      }),
      makeIncident({
        id: 'inc-search',
        endpointId: 'search',
        startedAt: '2026-11-22T10:01:00Z',
        summary: 'Elasticsearch OOM',
      }),
      makeIncident({
        id: 'inc-resolved',
        endpointId: 'billing',
        startedAt: '2026-11-22T09:00:00Z',
        summary: 'Billing resolved earlier',
        status: 'RESOLVED',
      }),
    ];

    const activeOnly = IncidentCorrelationService.correlate(incidents, nodes, edges);
    expect(activeOnly.totalAnalyzedIncidents).toBe(3);
    expect(activeOnly.correlatedClusterCount).toBe(1);
    expect(activeOnly.independentIncidents.map((i) => i.serviceId)).toEqual(['search']);
    expect(activeOnly.probableRootCauseCount).toBe(2);

    const withResolved = IncidentCorrelationService.correlate(incidents, nodes, edges, {
      includeResolved: true,
    });
    expect(withResolved.totalAnalyzedIncidents).toBe(4);
    expect(withResolved.independentIncidents.map((i) => i.serviceId)).toContain('billing');
  });

  it('retorna reporte vacío limpio cuando no hay incidentes activos', () => {
    const report = IncidentCorrelationService.correlate([], nodes, []);
    expect(report.totalAnalyzedIncidents).toBe(0);
    expect(report.probableRootCauseCount).toBe(0);
    expect(report.alertNoiseReductionPercentage).toBe(0);
    expect(report.clusters).toEqual([]);
    expect(report.independentIncidents).toEqual([]);
  });
});
