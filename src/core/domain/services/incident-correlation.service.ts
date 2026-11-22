import {
  Incident,
  IncidentSeverity,
  IncidentStatus,
} from '../entities/incident.entity';
import {
  DependencyCriticality,
  DependencyEdge,
  ServiceNode,
} from '../entities/service-dependency.entity';
import { ServiceDependencyTopologyService } from './service-dependency-topology.service';

export type CascadePropagationType =
  | 'HARD_CASCADE'
  | 'DEGRADED_FALLBACK'
  | 'SOFT_DEGRADATION';

export interface CorrelatedRootCauseInfo {
  readonly incidentId: string;
  readonly serviceId: string;
  readonly serviceName: string;
  readonly tier: DependencyCriticality;
  readonly severity: IncidentSeverity;
  readonly status: IncidentStatus;
  readonly startedAt: string;
  readonly summary: string;
  readonly blastRadiusScore: number;
  readonly singlePointOfFailureRisk: boolean;
}

export interface CorrelatedSymptomIncident {
  readonly incidentId: string;
  readonly serviceId: string;
  readonly serviceName: string;
  readonly tier: DependencyCriticality;
  readonly severity: IncidentSeverity;
  readonly status: IncidentStatus;
  readonly startedAt: string;
  readonly hopDistance: number;
  readonly dependencyPath: readonly string[];
  readonly propagationType: CascadePropagationType;
  readonly timeLagSeconds: number;
  readonly confidenceScore: number;
  readonly suppressibleAlert: boolean;
  readonly rationale: string;
}

export interface CorrelatedIncidentCluster {
  readonly clusterId: string;
  readonly rootCauseIncident: CorrelatedRootCauseInfo;
  readonly correlatedSymptoms: readonly CorrelatedSymptomIncident[];
  readonly totalIncidentsInCluster: number;
  readonly suppressibleSymptomCount: number;
  readonly affectedTiers: readonly DependencyCriticality[];
  readonly recommendedActions: readonly string[];
}

export interface IndependentIncidentSummary {
  readonly incidentId: string;
  readonly serviceId: string;
  readonly serviceName: string;
  readonly tier: DependencyCriticality;
  readonly severity: IncidentSeverity;
  readonly status: IncidentStatus;
  readonly startedAt: string;
  readonly summary: string;
  readonly blastRadiusScore: number;
}

export interface IncidentCorrelationOptions {
  readonly temporalWindowMinutes?: number;
  readonly probeJitterToleranceMinutes?: number;
  readonly includeResolved?: boolean;
  readonly minConfidenceScore?: number;
  readonly suppressibleConfidenceThreshold?: number;
}

export interface IncidentCorrelationReport {
  readonly totalAnalyzedIncidents: number;
  readonly probableRootCauseCount: number;
  readonly correlatedClusterCount: number;
  readonly correlatedSymptomCount: number;
  readonly suppressibleAlertCount: number;
  readonly alertNoiseReductionPercentage: number;
  readonly clusters: readonly CorrelatedIncidentCluster[];
  readonly independentIncidents: readonly IndependentIncidentSummary[];
}

interface UpstreamPathCandidate {
  readonly upstreamServiceId: string;
  readonly hopDistance: number;
  readonly dependencyPath: readonly string[];
  readonly propagationType: CascadePropagationType;
}

interface ScoredUpstreamLink {
  readonly upstreamIncident: Incident;
  readonly path: UpstreamPathCandidate;
  readonly timeLagSeconds: number;
  readonly confidenceScore: number;
  readonly rationale: string;
}

const UPSTREAM_FAILURE_PATTERN =
  /502|503|504|bad gateway|service unavailable|gateway timeout|etimedout|timeout|econnrefused|econnreset|upstream|dependency|dependencia|cascad/i;

const PROPAGATION_RANK: Record<CascadePropagationType, number> = {
  HARD_CASCADE: 3,
  DEGRADED_FALLBACK: 2,
  SOFT_DEGRADATION: 1,
};

/**
 * Servicio de Dominio de Correlación de Incidentes basada en Topología (Topology-Aware RCA):
 * - Cruza incidentes concurrentes contra el DAG de dependencias de servicios.
 * - Separa causas raíz probables (nodos upstream) de síntomas en cascada (nodos downstream).
 * - Pondera confianza causal por tipo de arista, distancia de saltos, precedencia temporal
 *   con tolerancia a jitter de sondeo y firma de error de red.
 * - Cuantifica la reducción de ruido de alertas (alert suppression) para guardia SRE.
 */
export class IncidentCorrelationService {
  public static correlate(
    incidents: readonly Incident[],
    nodes: readonly ServiceNode[],
    edges: readonly DependencyEdge[],
    options: IncidentCorrelationOptions = {}
  ): IncidentCorrelationReport {
    const temporalWindowMinutes = Math.max(1, options.temporalWindowMinutes ?? 15);
    const probeJitterToleranceMinutes = Math.max(0, options.probeJitterToleranceMinutes ?? 2);
    const includeResolved = options.includeResolved ?? false;
    const minConfidenceScore = Math.max(0, Math.min(100, options.minConfidenceScore ?? 45));
    const suppressibleThreshold = Math.max(
      0,
      Math.min(100, options.suppressibleConfidenceThreshold ?? 70)
    );

    const analyzedIncidents = includeResolved
      ? [...incidents]
      : incidents.filter((incident) => incident.isOpen());

    if (analyzedIncidents.length === 0) {
      return {
        totalAnalyzedIncidents: 0,
        probableRootCauseCount: 0,
        correlatedClusterCount: 0,
        correlatedSymptomCount: 0,
        suppressibleAlertCount: 0,
        alertNoiseReductionPercentage: 0,
        clusters: [],
        independentIncidents: [],
      };
    }

    const nodeMap = new Map<string, ServiceNode>(nodes.map((node) => [node.id, node]));
    const outgoingEdgesMap = new Map<string, DependencyEdge[]>();
    for (const edge of edges) {
      const list = outgoingEdgesMap.get(edge.sourceServiceId);
      if (list) {
        list.push(edge);
      } else {
        outgoingEdgesMap.set(edge.sourceServiceId, [edge]);
      }
    }

    const incidentsByService = new Map<string, Incident[]>();
    const failingServiceIds = new Set<string>();
    for (const incident of analyzedIncidents) {
      failingServiceIds.add(incident.endpointId);
      const list = incidentsByService.get(incident.endpointId);
      if (list) {
        list.push(incident);
      } else {
        incidentsByService.set(incident.endpointId, [incident]);
      }
    }

    // Paso 1: Para cada incidente, encontrar todos los enlaces causales upstream válidos
    const candidateLinksByIncident = new Map<string, ScoredUpstreamLink[]>();
    for (const incident of analyzedIncidents) {
      const upstreamPaths = this.discoverUpstreamPaths(
        incident.endpointId,
        outgoingEdgesMap,
        nodeMap,
        failingServiceIds
      );

      const links: ScoredUpstreamLink[] = [];
      for (const path of upstreamPaths) {
        const upstreamIncidents = incidentsByService.get(path.upstreamServiceId) ?? [];
        for (const upstreamIncident of upstreamIncidents) {
          if (upstreamIncident.id === incident.id) continue;

          const scored = this.scoreCausalLink(
            incident,
            upstreamIncident,
            path,
            temporalWindowMinutes,
            probeJitterToleranceMinutes
          );
          if (scored && scored.confidenceScore >= minConfidenceScore) {
            links.push(scored);
          }
        }
      }

      links.sort((a, b) => this.compareScoredLinks(a, b));
      candidateLinksByIncident.set(incident.id, links);
    }

    // Paso 2: Identificar incidentes raíz (sin causa upstream válida)
    const rootIncidentIds = new Set<string>();
    for (const incident of analyzedIncidents) {
      const links = candidateLinksByIncident.get(incident.id) ?? [];
      if (links.length === 0) {
        rootIncidentIds.add(incident.id);
      }
    }

    // Paso 3: Asignar cada incidente síntoma a su mejor causa raíz upstream
    const symptomsByRootId = new Map<string, CorrelatedSymptomIncident[]>();
    const assignedSymptomIds = new Set<string>();

    for (const incident of analyzedIncidents) {
      if (rootIncidentIds.has(incident.id)) continue;

      const links = candidateLinksByIncident.get(incident.id) ?? [];
      if (links.length === 0) continue;

      const rootLinks = links.filter((link) => rootIncidentIds.has(link.upstreamIncident.id));
      const chosenLink = rootLinks[0] ?? links[0];
      if (!chosenLink) continue;

      // Si el elegido no era raíz (solo posible ante grafos con ciclos), promoverlo con desempate determinista
      const chosenRootId = chosenLink.upstreamIncident.id;
      if (!rootIncidentIds.has(chosenRootId)) {
        if (chosenLink.upstreamIncident.startedAt.getTime() > incident.startedAt.getTime()) {
          rootIncidentIds.add(incident.id);
          continue;
        }
        rootIncidentIds.add(chosenRootId);
      }

      const serviceNode = nodeMap.get(incident.endpointId);
      const suppressibleAlert =
        chosenLink.path.propagationType === 'HARD_CASCADE' &&
        chosenLink.confidenceScore >= suppressibleThreshold;

      const symptom: CorrelatedSymptomIncident = {
        incidentId: incident.id,
        serviceId: incident.endpointId,
        serviceName: serviceNode?.name ?? incident.endpointId,
        tier: serviceNode?.tier ?? 'TIER_1',
        severity: incident.severity,
        status: incident.status,
        startedAt: incident.startedAt.toISOString(),
        hopDistance: chosenLink.path.hopDistance,
        dependencyPath: chosenLink.path.dependencyPath,
        propagationType: chosenLink.path.propagationType,
        timeLagSeconds: chosenLink.timeLagSeconds,
        confidenceScore: chosenLink.confidenceScore,
        suppressibleAlert,
        rationale: chosenLink.rationale,
      };

      const existingSymptoms = symptomsByRootId.get(chosenRootId);
      if (existingSymptoms) {
        existingSymptoms.push(symptom);
      } else {
        symptomsByRootId.set(chosenRootId, [symptom]);
      }
      assignedSymptomIds.add(incident.id);
    }

    // Paso 4: Construir clústeres correlacionados e incidentes independientes
    const clusters: CorrelatedIncidentCluster[] = [];
    const independentIncidents: IndependentIncidentSummary[] = [];

    for (const incident of analyzedIncidents) {
      if (assignedSymptomIds.has(incident.id)) continue;

      const node = nodeMap.get(incident.endpointId);
      const blast = ServiceDependencyTopologyService.calculateBlastRadius(
        incident.endpointId,
        nodes,
        edges
      );
      const symptoms = symptomsByRootId.get(incident.id) ?? [];

      if (symptoms.length === 0) {
        independentIncidents.push({
          incidentId: incident.id,
          serviceId: incident.endpointId,
          serviceName: node?.name ?? incident.endpointId,
          tier: node?.tier ?? 'TIER_1',
          severity: incident.severity,
          status: incident.status,
          startedAt: incident.startedAt.toISOString(),
          summary: incident.summary,
          blastRadiusScore: blast.blastRadiusScore,
        });
        continue;
      }

      const sortedSymptoms = [...symptoms].sort((a, b) => {
        if (a.hopDistance !== b.hopDistance) return a.hopDistance - b.hopDistance;
        if (b.confidenceScore !== a.confidenceScore) {
          return b.confidenceScore - a.confidenceScore;
        }
        return a.serviceId.localeCompare(b.serviceId);
      });

      const rootInfo: CorrelatedRootCauseInfo = {
        incidentId: incident.id,
        serviceId: incident.endpointId,
        serviceName: node?.name ?? incident.endpointId,
        tier: node?.tier ?? 'TIER_1',
        severity: incident.severity,
        status: incident.status,
        startedAt: incident.startedAt.toISOString(),
        summary: incident.summary,
        blastRadiusScore: blast.blastRadiusScore,
        singlePointOfFailureRisk: blast.singlePointOfFailureRisk,
      };

      const affectedTiersSet = new Set<DependencyCriticality>([rootInfo.tier]);
      for (const symptom of sortedSymptoms) {
        affectedTiersSet.add(symptom.tier);
      }

      const suppressibleSymptomCount = sortedSymptoms.filter(
        (symptom) => symptom.suppressibleAlert
      ).length;

      clusters.push({
        clusterId: `cluster_${incident.id}`,
        rootCauseIncident: rootInfo,
        correlatedSymptoms: sortedSymptoms,
        totalIncidentsInCluster: 1 + sortedSymptoms.length,
        suppressibleSymptomCount,
        affectedTiers: Array.from(affectedTiersSet),
        recommendedActions: this.buildClusterRecommendations(
          rootInfo,
          sortedSymptoms,
          suppressibleSymptomCount
        ),
      });
    }

    clusters.sort((a, b) => {
      if (b.totalIncidentsInCluster !== a.totalIncidentsInCluster) {
        return b.totalIncidentsInCluster - a.totalIncidentsInCluster;
      }
      if (b.rootCauseIncident.blastRadiusScore !== a.rootCauseIncident.blastRadiusScore) {
        return b.rootCauseIncident.blastRadiusScore - a.rootCauseIncident.blastRadiusScore;
      }
      return a.rootCauseIncident.startedAt.localeCompare(b.rootCauseIncident.startedAt);
    });

    independentIncidents.sort((a, b) => {
      if (b.blastRadiusScore !== a.blastRadiusScore) {
        return b.blastRadiusScore - a.blastRadiusScore;
      }
      return a.startedAt.localeCompare(b.startedAt);
    });

    const correlatedSymptomCount = clusters.reduce(
      (acc, cluster) => acc + cluster.correlatedSymptoms.length,
      0
    );
    const suppressibleAlertCount = clusters.reduce(
      (acc, cluster) => acc + cluster.suppressibleSymptomCount,
      0
    );
    const alertNoiseReductionPercentage =
      analyzedIncidents.length > 0
        ? Number(((suppressibleAlertCount / analyzedIncidents.length) * 100).toFixed(1))
        : 0;

    return {
      totalAnalyzedIncidents: analyzedIncidents.length,
      probableRootCauseCount: clusters.length + independentIncidents.length,
      correlatedClusterCount: clusters.length,
      correlatedSymptomCount,
      suppressibleAlertCount,
      alertNoiseReductionPercentage,
      clusters,
      independentIncidents,
    };
  }

  /**
   * Recorre el grafo hacia arriba (source -> target) desde un servicio afectado para
   * descubrir rutas hacia dependencias upstream, conservando el mejor tipo de propagación
   * por cada ancestro alcanzable.
   */
  private static discoverUpstreamPaths(
    startServiceId: string,
    outgoingEdgesMap: ReadonlyMap<string, readonly DependencyEdge[]>,
    nodeMap: ReadonlyMap<string, ServiceNode>,
    failingServiceIds: ReadonlySet<string>
  ): UpstreamPathCandidate[] {
    interface QueueEntry {
      readonly serviceId: string;
      readonly path: readonly string[];
      readonly propagationType: CascadePropagationType;
    }

    const bestByAncestor = new Map<string, UpstreamPathCandidate>();
    const queue: QueueEntry[] = [
      {
        serviceId: startServiceId,
        path: [startServiceId],
        propagationType: 'HARD_CASCADE',
      },
    ];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const outgoing = outgoingEdgesMap.get(current.serviceId) ?? [];

      for (const edge of outgoing) {
        const nextId = edge.targetServiceId;
        if (current.path.includes(nextId)) {
          continue; // Evitar bucles si existiera un ciclo en entrada no validada
        }

        const edgePropagation = this.classifyEdgePropagation(edge, nodeMap, failingServiceIds);
        const combinedPropagation = this.combinePropagationTypes(
          current.propagationType,
          edgePropagation
        );
        const nextPath = [...current.path, nextId];
        const hopDistance = nextPath.length - 1;

        const existing = bestByAncestor.get(nextId);
        const isBetter =
          !existing ||
          PROPAGATION_RANK[combinedPropagation] > PROPAGATION_RANK[existing.propagationType] ||
          (PROPAGATION_RANK[combinedPropagation] === PROPAGATION_RANK[existing.propagationType] &&
            hopDistance < existing.hopDistance);

        if (isBetter) {
          const candidate: UpstreamPathCandidate = {
            upstreamServiceId: nextId,
            hopDistance,
            dependencyPath: nextPath,
            propagationType: combinedPropagation,
          };
          bestByAncestor.set(nextId, candidate);
          queue.push({
            serviceId: nextId,
            path: nextPath,
            propagationType: combinedPropagation,
          });
        }
      }
    }

    return Array.from(bestByAncestor.values());
  }

  private static classifyEdgePropagation(
    edge: DependencyEdge,
    nodeMap: ReadonlyMap<string, ServiceNode>,
    failingServiceIds: ReadonlySet<string>
  ): CascadePropagationType {
    if (edge.type === 'SOFT') {
      return 'SOFT_DEGRADATION';
    }

    const fallbackId = edge.fallbackServiceId;
    if (fallbackId) {
      const fallbackNode = nodeMap.get(fallbackId);
      const isFallbackHealthy =
        fallbackNode?.isHealthy !== false && !failingServiceIds.has(fallbackId);

      if (isFallbackHealthy) {
        return 'DEGRADED_FALLBACK';
      }
    }

    return 'HARD_CASCADE';
  }

  private static combinePropagationTypes(
    accumulated: CascadePropagationType,
    edgeType: CascadePropagationType
  ): CascadePropagationType {
    return PROPAGATION_RANK[edgeType] < PROPAGATION_RANK[accumulated]
      ? edgeType
      : accumulated;
  }

  private static scoreCausalLink(
    downstream: Incident,
    upstream: Incident,
    path: UpstreamPathCandidate,
    temporalWindowMinutes: number,
    probeJitterToleranceMinutes: number
  ): ScoredUpstreamLink | null {
    const lagMs = downstream.startedAt.getTime() - upstream.startedAt.getTime();
    const maxWindowMs = temporalWindowMinutes * 60_000;
    const jitterMs = probeJitterToleranceMinutes * 60_000;

    if (lagMs > maxWindowMs || lagMs < -jitterMs) {
      return null;
    }

    const baseScore = this.computeBasePathScore(path.propagationType, path.hopDistance);

    let temporalBonus = 0;
    if (lagMs >= 0) {
      const proximity = 1 - lagMs / Math.max(1, maxWindowMs);
      temporalBonus = Math.round(15 + proximity * 10);
    } else {
      const proximity = 1 - Math.abs(lagMs) / Math.max(1, jitterMs);
      temporalBonus = Math.round(10 + proximity * 8);
    }

    const diagnosticText = `${downstream.summary} ${downstream.rootCause ?? ''}`;
    let signatureBonus = 0;
    if (UPSTREAM_FAILURE_PATTERN.test(diagnosticText)) {
      signatureBonus = 15;
    } else if (downstream.severity === 'CRITICAL' && upstream.severity === 'CRITICAL') {
      signatureBonus = 5;
    }

    const confidenceScore = Math.min(100, baseScore + temporalBonus + signatureBonus);
    const timeLagSeconds = Number((lagMs / 1000).toFixed(1));

    const propagationLabel =
      path.propagationType === 'HARD_CASCADE'
        ? 'dependencia crítica sin fallback saludable'
        : path.propagationType === 'DEGRADED_FALLBACK'
          ? 'dependencia con fallback degradado'
          : 'dependencia blanda (SOFT)';

    const timingLabel =
      timeLagSeconds >= 0
        ? `inició ${timeLagSeconds}s después del nodo upstream`
        : `detectado ${Math.abs(timeLagSeconds)}s antes por jitter de intervalo de sondeo`;

    const rationale =
      `Ruta ${path.dependencyPath.join(' -> ')} (${path.hopDistance} salto(s), ${propagationLabel}); ` +
      `${timingLabel}.`;

    return {
      upstreamIncident: upstream,
      path,
      timeLagSeconds,
      confidenceScore,
      rationale,
    };
  }

  private static computeBasePathScore(
    propagationType: CascadePropagationType,
    hopDistance: number
  ): number {
    const extraHops = Math.max(0, hopDistance - 1);
    switch (propagationType) {
      case 'HARD_CASCADE':
        return Math.max(40, 60 - extraHops * 7);
      case 'DEGRADED_FALLBACK':
        return Math.max(25, 42 - extraHops * 6);
      case 'SOFT_DEGRADATION':
        return Math.max(20, 34 - extraHops * 6);
    }
  }

  private static compareScoredLinks(a: ScoredUpstreamLink, b: ScoredUpstreamLink): number {
    if (b.confidenceScore !== a.confidenceScore) {
      return b.confidenceScore - a.confidenceScore;
    }
    if (PROPAGATION_RANK[b.path.propagationType] !== PROPAGATION_RANK[a.path.propagationType]) {
      return PROPAGATION_RANK[b.path.propagationType] - PROPAGATION_RANK[a.path.propagationType];
    }
    if (a.path.hopDistance !== b.path.hopDistance) {
      return a.path.hopDistance - b.path.hopDistance;
    }
    return a.upstreamIncident.startedAt.getTime() - b.upstreamIncident.startedAt.getTime();
  }

  private static buildClusterRecommendations(
    root: CorrelatedRootCauseInfo,
    symptoms: readonly CorrelatedSymptomIncident[],
    suppressibleCount: number
  ): string[] {
    const actions: string[] = [
      `Priorizar contención y diagnóstico SRE en "${root.serviceName}" (${root.tier}) como causa raíz probable del clúster.`,
    ];

    if (suppressibleCount > 0) {
      actions.push(
        `Suprimir o agrupar ${suppressibleCount} alerta(s) síntoma downstream para reducir fatiga de guardia durante la mitigación.`
      );
    }

    const hardDirectSymptoms = symptoms.filter(
      (s) => s.hopDistance === 1 && s.propagationType === 'HARD_CASCADE'
    );
    if (hardDirectSymptoms.length > 0) {
      actions.push(
        `Aislar consumo en [${hardDirectSymptoms.map((s) => s.serviceName).join(', ')}] activando Circuit Breakers o respuestas cacheadas.`
      );
    }

    if (root.singlePointOfFailureRisk) {
      actions.push(
        `Agendar remediación post-incidente: "${root.serviceName}" opera como Punto Único de Falla (SPOF) con Blast Radius ${root.blastRadiusScore}/100.`
      );
    }

    return actions;
  }
}
