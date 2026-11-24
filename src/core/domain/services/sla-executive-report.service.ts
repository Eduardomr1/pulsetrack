import { Endpoint } from '../entities/endpoint.entity';
import { ApdexRating } from '../value-objects/apdex-threshold.vo';
import { SlaCreditTier } from './incident-postmortem.service';
import {
  CoalescedIncidentEpisode,
  EndpointReliabilityReport,
} from './incident-reliability.service';
import {
  LatencyAnalyticsReport,
  SocketPhaseName,
} from './latency-analytics.service';

export type SlaComplianceStatus =
  | 'CERTIFIED_COMPLIANT'
  | 'COMPLIANT_WITH_PERFORMANCE_WARNINGS'
  | 'SLA_BREACHED';

export type P95PerformanceTier =
  | 'ELITE'
  | 'COMPLIANT'
  | 'WARNING'
  | 'BREACHED'
  | 'NO_DATA';

export interface SlaCreditTierRule extends SlaCreditTier {
  readonly label: string;
}

export interface ResolvedSlaCreditTier extends SlaCreditTierRule {
  readonly matched: boolean;
}

export interface SlaExecutiveEndpointContext {
  readonly id: string;
  readonly name: string;
  readonly targetUrl: string;
  readonly tags?: readonly string[];
}

export interface SlaExecutiveReportOptions {
  readonly periodLabel?: string;
  readonly targetSlaPercentage?: number;
  readonly targetApdexScore?: number;
  readonly p95SloTargetMs?: number;
  readonly customCreditTiers?: readonly SlaCreditTier[];
  readonly generatedAt?: Date;
  readonly certificateSerial?: string;
}

export interface SlaExecutiveComplianceSummary {
  readonly status: SlaComplianceStatus;
  readonly availabilityCompliant: boolean;
  readonly apdexCompliant: boolean;
  readonly p95Compliant: boolean;
  readonly targetSlaPercentage: number;
  readonly rawUptimePercentage: number;
  readonly maintenanceExcludedUptimePercentage: number;
  readonly uptimeDeltaSavedByMaintenance: number;
  readonly wasSavedByMaintenanceExclusion: boolean;
  readonly errorBudgetAllowedMinutes: number;
  readonly errorBudgetConsumedMinutes: number;
  readonly errorBudgetRemainingMinutes: number;
  readonly errorBudgetRemainingPercentage: number;
}

export interface SlaExecutiveCreditEvaluation {
  readonly eligibleCreditPercentage: number;
  readonly appliedTierLabel: string;
  readonly breachedThresholdPercentage: number | null;
  readonly tierSchedule: readonly ResolvedSlaCreditTier[];
}

export interface SlaExecutiveReliabilityKpis {
  readonly mttdSeconds: number;
  readonly mttdMinutes: number;
  readonly mttaMinutes: number | null;
  readonly mttrMinutes: number | null;
  readonly mtbfHours: number | null;
  readonly totalRawIncidents: number;
  readonly coalescedEpisodesCount: number;
  readonly unplannedEpisodesCount: number;
  readonly maintenanceCoveredEpisodesCount: number;
  readonly flappingEpisodesCount: number;
  readonly suppressedMicroOutagesCount: number;
}

export interface SlaExecutivePerformanceSummary {
  readonly sampleCount: number;
  readonly apdexScore: number;
  readonly apdexRating: ApdexRating;
  readonly targetApdexScore: number;
  readonly apdexSatisfiedThresholdMs: number;
  readonly apdexToleratingThresholdMs: number;
  readonly p50Ms: number;
  readonly p90Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly meanMs: number;
  readonly p95SloTargetMs: number;
  readonly p95Tier: P95PerformanceTier;
  readonly dominantBottleneckPhase: SocketPhaseName | null;
  readonly dominantBottleneckSharePercent: number;
  readonly anomalyCount: number;
}

export interface SlaExecutiveReport {
  readonly certificateId: string;
  readonly periodLabel: string;
  readonly generatedAt: string;
  readonly endpoint: {
    readonly id: string;
    readonly name: string;
    readonly targetUrl: string;
    readonly tags: readonly string[];
  };
  readonly window: {
    readonly start: string;
    readonly end: string;
    readonly totalMinutes: number;
    readonly scheduledMaintenanceMinutes: number;
    readonly eligibleServiceMinutes: number;
    readonly rawDowntimeMinutes: number;
    readonly excludedMaintenanceDowntimeMinutes: number;
    readonly effectiveUnplannedDowntimeMinutes: number;
  };
  readonly compliance: SlaExecutiveComplianceSummary;
  readonly credit: SlaExecutiveCreditEvaluation;
  readonly kpis: SlaExecutiveReliabilityKpis;
  readonly performance: SlaExecutivePerformanceSummary;
  readonly executiveSummary: string;
  readonly markdown: string;
}

/**
 * Servicio de Dominio SRE que consolida el certificado ejecutivo mensual de SLA
 * a partir de los reportes ya computados por `IncidentReliabilityService` y
 * `LatencyAnalyticsService`, determinando cumplimiento ajustado por mantenimiento,
 * KPIs MTTD/MTTA/MTTR/MTBF, tiering de Apdex y P95, créditos contractuales y
 * exportación ejecutiva en Markdown.
 */
export class SlaExecutiveReportService {
  public static generate(
    endpoint: Endpoint | SlaExecutiveEndpointContext,
    reliability: EndpointReliabilityReport,
    latency: LatencyAnalyticsReport,
    options: SlaExecutiveReportOptions = {}
  ): SlaExecutiveReport {
    const targetSla = options.targetSlaPercentage ?? 99.9;
    if (!Number.isFinite(targetSla) || targetSla <= 0 || targetSla >= 100) {
      throw new Error('targetSlaPercentage debe ubicarse en el rango (0, 100)');
    }

    const targetApdex = options.targetApdexScore ?? 0.85;
    if (!Number.isFinite(targetApdex) || targetApdex <= 0 || targetApdex > 1) {
      throw new Error('targetApdexScore debe ubicarse en el rango (0, 1]');
    }

    const p95TargetMs = options.p95SloTargetMs ?? 500;
    if (!Number.isFinite(p95TargetMs) || p95TargetMs <= 0) {
      throw new Error('p95SloTargetMs debe ser mayor a 0 ms');
    }

    const generatedAt = options.generatedAt ?? new Date();
    if (!Number.isFinite(generatedAt.getTime())) {
      throw new Error('generatedAt debe ser una fecha válida');
    }

    const endpointMeta = SlaExecutiveReportService.normalizeEndpoint(endpoint);
    const periodLabel =
      options.periodLabel?.trim() ||
      SlaExecutiveReportService.derivePeriodLabel(
        reliability.windowStart,
        reliability.windowEnd
      );
    const certificateId =
      options.certificateSerial?.trim() ||
      `SLA-${endpointMeta.id.toUpperCase()}-${periodLabel}`;

    const complianceBase = SlaExecutiveReportService.computeComplianceSummary(
      reliability,
      latency,
      targetSla,
      targetApdex,
      p95TargetMs
    );

    const tierRules = SlaExecutiveReportService.resolveCreditTiers(
      targetSla,
      options.customCreditTiers
    );
    const credit = SlaExecutiveReportService.evaluateCreditTiers(
      complianceBase.maintenanceExcludedUptimePercentage,
      targetSla,
      tierRules
    );

    const kpis: SlaExecutiveReliabilityKpis = {
      mttdSeconds: reliability.meanTimeToDetectSeconds,
      mttdMinutes: Number((reliability.meanTimeToDetectSeconds / 60).toFixed(2)),
      mttaMinutes: reliability.meanTimeToAcknowledgeMinutes,
      mttrMinutes: reliability.meanTimeToResolveMinutes,
      mtbfHours: reliability.meanTimeBetweenFailuresHours,
      totalRawIncidents: reliability.totalRawIncidents,
      coalescedEpisodesCount: reliability.coalescedEpisodesCount,
      unplannedEpisodesCount: reliability.unplannedEpisodesCount,
      maintenanceCoveredEpisodesCount: reliability.maintenanceCoveredEpisodesCount,
      flappingEpisodesCount: reliability.flappingEpisodesCount,
      suppressedMicroOutagesCount: reliability.suppressedMicroOutagesCount,
    };

    const p95Tier = SlaExecutiveReportService.classifyP95Tier(
      latency.distribution.p95Ms,
      latency.distribution.sampleCount,
      p95TargetMs
    );

    const performance: SlaExecutivePerformanceSummary = {
      sampleCount: latency.distribution.sampleCount,
      apdexScore: latency.apdex.score,
      apdexRating: latency.apdex.rating,
      targetApdexScore: targetApdex,
      apdexSatisfiedThresholdMs: latency.apdex.satisfiedThresholdMs,
      apdexToleratingThresholdMs: latency.apdex.toleratingThresholdMs,
      p50Ms: latency.distribution.p50Ms,
      p90Ms: latency.distribution.p90Ms,
      p95Ms: latency.distribution.p95Ms,
      p99Ms: latency.distribution.p99Ms,
      meanMs: latency.distribution.meanMs,
      p95SloTargetMs: p95TargetMs,
      p95Tier,
      dominantBottleneckPhase: latency.bottleneck.dominantPhase,
      dominantBottleneckSharePercent: latency.bottleneck.dominantSharePercent,
      anomalyCount: latency.anomalies.length,
    };

    const window = {
      start: reliability.windowStart,
      end: reliability.windowEnd,
      totalMinutes: reliability.totalWindowMinutes,
      scheduledMaintenanceMinutes: reliability.scheduledMaintenanceMinutes,
      eligibleServiceMinutes: reliability.eligibleServiceMinutes,
      rawDowntimeMinutes: reliability.rawDowntimeMinutes,
      excludedMaintenanceDowntimeMinutes: reliability.excludedMaintenanceDowntimeMinutes,
      effectiveUnplannedDowntimeMinutes: reliability.effectiveUnplannedDowntimeMinutes,
    };

    const executiveSummary = SlaExecutiveReportService.buildExecutiveSummary(
      endpointMeta.name,
      periodLabel,
      complianceBase,
      credit,
      performance
    );

    const markdown = SlaExecutiveReportService.renderMarkdown({
      certificateId,
      periodLabel,
      generatedAt: generatedAt.toISOString(),
      endpoint: endpointMeta,
      window,
      compliance: complianceBase,
      credit,
      kpis,
      performance,
      episodes: reliability.episodes,
      executiveSummary,
    });

    return {
      certificateId,
      periodLabel,
      generatedAt: generatedAt.toISOString(),
      endpoint: endpointMeta,
      window,
      compliance: complianceBase,
      credit,
      kpis,
      performance,
      executiveSummary,
      markdown,
    };
  }

  private static normalizeEndpoint(
    endpoint: Endpoint | SlaExecutiveEndpointContext
  ): {
    readonly id: string;
    readonly name: string;
    readonly targetUrl: string;
    readonly tags: readonly string[];
  } {
    if (endpoint instanceof Endpoint) {
      return {
        id: endpoint.id,
        name: endpoint.name,
        targetUrl: endpoint.url.value,
        tags: Object.freeze([...endpoint.tags]),
      };
    }

    return {
      id: endpoint.id,
      name: endpoint.name,
      targetUrl: endpoint.targetUrl,
      tags: Object.freeze([...(endpoint.tags ?? [])]),
    };
  }

  private static derivePeriodLabel(windowStartIso: string, windowEndIso: string): string {
    const startDate = new Date(windowStartIso);
    const endDate = new Date(windowEndIso);
    if (!Number.isFinite(startDate.getTime()) || !Number.isFinite(endDate.getTime())) {
      return 'custom-period';
    }
    const startYearMonth = windowStartIso.slice(0, 7);
    const isExactCalendarMonth =
      startDate.getUTCDate() === 1 &&
      endDate.getUTCDate() === 1 &&
      endDate.getTime() > startDate.getTime() &&
      endDate.getTime() - startDate.getTime() <= 32 * 86_400_000;

    if (isExactCalendarMonth) {
      return startYearMonth;
    }
    return `${windowStartIso.slice(0, 10)}_to_${windowEndIso.slice(0, 10)}`;
  }

  private static computeComplianceSummary(
    reliability: EndpointReliabilityReport,
    latency: LatencyAnalyticsReport,
    targetSla: number,
    targetApdex: number,
    p95TargetMs: number
  ): SlaExecutiveComplianceSummary {
    const maintenanceExcludedUptime = reliability.adjustedUptimePercentage;
    const rawUptime = reliability.rawUptimePercentage;
    const uptimeDeltaSaved = Number(
      Math.max(0, maintenanceExcludedUptime - rawUptime).toFixed(4)
    );

    const allowedErrorFraction = (100 - targetSla) / 100;
    const errorBudgetAllowedMinutes = Number(
      (reliability.eligibleServiceMinutes * allowedErrorFraction).toFixed(2)
    );
    const errorBudgetConsumedMinutes = reliability.effectiveUnplannedDowntimeMinutes;
    const errorBudgetRemainingMinutes = Math.max(
      0,
      Number((errorBudgetAllowedMinutes - errorBudgetConsumedMinutes).toFixed(2))
    );
    const errorBudgetRemainingPercentage =
      errorBudgetAllowedMinutes > 0
        ? Math.max(
            0,
            Math.min(
              100,
              Number(
                ((errorBudgetRemainingMinutes / errorBudgetAllowedMinutes) * 100).toFixed(2)
              )
            )
          )
        : 100;

    const availabilityCompliant = maintenanceExcludedUptime >= targetSla;
    const wasSavedByMaintenanceExclusion =
      rawUptime < targetSla && availabilityCompliant;

    const apdexCompliant =
      latency.apdex.totalSamples === 0 || latency.apdex.score >= targetApdex;
    const p95Compliant =
      latency.distribution.sampleCount === 0 ||
      latency.distribution.p95Ms <= p95TargetMs;

    let status: SlaComplianceStatus = 'CERTIFIED_COMPLIANT';
    if (!availabilityCompliant) {
      status = 'SLA_BREACHED';
    } else if (!apdexCompliant || !p95Compliant) {
      status = 'COMPLIANT_WITH_PERFORMANCE_WARNINGS';
    }

    return {
      status,
      availabilityCompliant,
      apdexCompliant,
      p95Compliant,
      targetSlaPercentage: targetSla,
      rawUptimePercentage: rawUptime,
      maintenanceExcludedUptimePercentage: maintenanceExcludedUptime,
      uptimeDeltaSavedByMaintenance: uptimeDeltaSaved,
      wasSavedByMaintenanceExclusion,
      errorBudgetAllowedMinutes,
      errorBudgetConsumedMinutes,
      errorBudgetRemainingMinutes,
      errorBudgetRemainingPercentage,
    };
  }

  private static resolveCreditTiers(
    targetSla: number,
    customTiers?: readonly SlaCreditTier[]
  ): SlaCreditTierRule[] {
    if (customTiers && customTiers.length > 0) {
      return [...customTiers]
        .map((tier, idx) => {
          if (
            !Number.isFinite(tier.thresholdPercentage) ||
            tier.thresholdPercentage <= 0 ||
            tier.thresholdPercentage > 100
          ) {
            throw new Error(
              'Cada tier de crédito SLA requiere thresholdPercentage en (0, 100]'
            );
          }
          if (
            !Number.isFinite(tier.creditPercentage) ||
            tier.creditPercentage < 0 ||
            tier.creditPercentage > 100
          ) {
            throw new Error(
              'Cada tier de crédito SLA requiere creditPercentage en [0, 100]'
            );
          }
          return {
            label: `CUSTOM_TIER_${idx + 1}`,
            thresholdPercentage: tier.thresholdPercentage,
            creditPercentage: tier.creditPercentage,
          };
        })
        .sort((a, b) => b.thresholdPercentage - a.thresholdPercentage);
    }

    if (targetSla > 99.0) {
      return [
        {
          label: 'TIER_1_MINOR_BREACH',
          thresholdPercentage: targetSla,
          creditPercentage: 10,
        },
        {
          label: 'TIER_2_SEVERE_BREACH',
          thresholdPercentage: 99.0,
          creditPercentage: 25,
        },
        {
          label: 'TIER_3_CRITICAL_BREACH',
          thresholdPercentage: 95.0,
          creditPercentage: 50,
        },
      ];
    }

    return [
      {
        label: 'TIER_1_MINOR_BREACH',
        thresholdPercentage: targetSla,
        creditPercentage: 10,
      },
      {
        label: 'TIER_2_SEVERE_BREACH',
        thresholdPercentage: Math.max(0, Number((targetSla - 4).toFixed(2))),
        creditPercentage: 25,
      },
      {
        label: 'TIER_3_CRITICAL_BREACH',
        thresholdPercentage: Math.max(0, Number((targetSla - 9).toFixed(2))),
        creditPercentage: 50,
      },
    ].filter((tier) => tier.thresholdPercentage > 0);
  }

  private static evaluateCreditTiers(
    adjustedUptimePercentage: number,
    targetSla: number,
    rules: readonly SlaCreditTierRule[]
  ): SlaExecutiveCreditEvaluation {
    if (adjustedUptimePercentage >= targetSla) {
      return {
        eligibleCreditPercentage: 0,
        appliedTierLabel: 'COMPLIANT_NO_CREDIT',
        breachedThresholdPercentage: null,
        tierSchedule: Object.freeze(
          rules.map((r) => ({ ...r, matched: false }))
        ),
      };
    }

    const matchingRules = rules.filter(
      (r) => adjustedUptimePercentage < r.thresholdPercentage
    );

    let appliedRule: SlaCreditTierRule | null = null;
    for (const rule of matchingRules) {
      if (
        !appliedRule ||
        rule.creditPercentage > appliedRule.creditPercentage ||
        (rule.creditPercentage === appliedRule.creditPercentage &&
          rule.thresholdPercentage < appliedRule.thresholdPercentage)
      ) {
        appliedRule = rule;
      }
    }

    const schedule: ResolvedSlaCreditTier[] = rules.map((r) => ({
      ...r,
      matched: appliedRule !== null && r.label === appliedRule.label,
    }));

    return {
      eligibleCreditPercentage: appliedRule ? appliedRule.creditPercentage : 0,
      appliedTierLabel: appliedRule
        ? appliedRule.label
        : 'BREACHED_BELOW_CREDIT_FLOOR',
      breachedThresholdPercentage: appliedRule
        ? appliedRule.thresholdPercentage
        : null,
      tierSchedule: Object.freeze(schedule),
    };
  }

  private static classifyP95Tier(
    p95Ms: number,
    sampleCount: number,
    p95TargetMs: number
  ): P95PerformanceTier {
    if (sampleCount === 0) return 'NO_DATA';
    if (p95Ms <= p95TargetMs * 0.5) return 'ELITE';
    if (p95Ms <= p95TargetMs) return 'COMPLIANT';
    if (p95Ms <= p95TargetMs * 1.5) return 'WARNING';
    return 'BREACHED';
  }

  private static buildExecutiveSummary(
    endpointName: string,
    periodLabel: string,
    compliance: SlaExecutiveComplianceSummary,
    credit: SlaExecutiveCreditEvaluation,
    performance: SlaExecutivePerformanceSummary
  ): string {
    const maintenanceNote = compliance.wasSavedByMaintenanceExclusion
      ? ` La exclusión de mantenimiento preservó el cumplimiento contractual (bruto ${compliance.rawUptimePercentage}% -> ajustado ${compliance.maintenanceExcludedUptimePercentage}%).`
      : '';

    if (compliance.status === 'SLA_BREACHED') {
      return `Incumplimiento contractual de SLA para ${endpointName} (${periodLabel}): disponibilidad ajustada de ${compliance.maintenanceExcludedUptimePercentage}% frente a objetivo ${compliance.targetSlaPercentage}% (crédito elegible ${credit.eligibleCreditPercentage}%, Apdex ${performance.apdexScore}, p95 ${performance.p95Ms}ms).`;
    }

    if (compliance.status === 'COMPLIANT_WITH_PERFORMANCE_WARNINGS') {
      return `Disponibilidad SLA certificada (${compliance.maintenanceExcludedUptimePercentage}% >= ${compliance.targetSlaPercentage}%) para ${endpointName} (${periodLabel}) con advertencias de latencia/experiencia (Apdex ${performance.apdexScore} [${performance.apdexRating}], p95 ${performance.p95Ms}ms [${performance.p95Tier}]).${maintenanceNote}`;
    }

    return `Certificado SLA en cumplimiento total para ${endpointName} (${periodLabel}): disponibilidad ajustada de ${compliance.maintenanceExcludedUptimePercentage}% (>= ${compliance.targetSlaPercentage}%), Apdex ${performance.apdexScore} (${performance.apdexRating}) y p95 de ${performance.p95Ms}ms (${performance.p95Tier}).${maintenanceNote}`;
  }

  private static renderMarkdown(params: {
    certificateId: string;
    periodLabel: string;
    generatedAt: string;
    endpoint: {
      id: string;
      name: string;
      targetUrl: string;
      tags: readonly string[];
    };
    window: SlaExecutiveReport['window'];
    compliance: SlaExecutiveComplianceSummary;
    credit: SlaExecutiveCreditEvaluation;
    kpis: SlaExecutiveReliabilityKpis;
    performance: SlaExecutivePerformanceSummary;
    episodes: readonly CoalescedIncidentEpisode[];
    executiveSummary: string;
  }): string {
    const {
      certificateId,
      periodLabel,
      generatedAt,
      endpoint,
      window,
      compliance,
      credit,
      kpis,
      performance,
      episodes,
      executiveSummary,
    } = params;

    const statusBadge =
      compliance.status === 'CERTIFIED_COMPLIANT'
        ? '✅ CERTIFIED_COMPLIANT'
        : compliance.status === 'COMPLIANT_WITH_PERFORMANCE_WARNINGS'
          ? '⚠️ COMPLIANT_WITH_PERFORMANCE_WARNINGS'
          : '❌ SLA_BREACHED';

    const creditRows = credit.tierSchedule
      .map(
        (t) =>
          `| \`${t.label}\` | \`< ${t.thresholdPercentage}%\` | **${t.creditPercentage}%** | ${t.matched ? '✅ Aplicado' : '—'} |`
      )
      .join('\n');

    const unplannedEpisodes = episodes.filter((ep) => ep.countsTowardSlaBreach);
    const episodesSection =
      unplannedEpisodes.length === 0
        ? '_Sin episodios de caída no planificada contabilizados contra SLA en este periodo._'
        : [
            '| Episodio | Severidad | Inicio | Fin | Duración Efectiva (min) | MTTD (s) | MTTR (min) | Resumen |',
            '| :--- | :---: | :--- | :--- | :---: | :---: | :---: | :--- |',
            ...unplannedEpisodes.map(
              (ep) =>
                `| \`${ep.episodeId}\` | \`${ep.severity}\` | ${ep.startedAt} | ${ep.endedAt} | ${ep.unplannedOutageMinutes} | ${ep.timeToDetectSeconds} | ${ep.effectiveMttrMinutes ?? 'En curso'} | ${ep.primarySummary} |`
            ),
          ].join('\n');

    return `# Certificado Ejecutivo SLA — ${endpoint.name}

- **Certificado ID:** \`${certificateId}\`
- **Periodo Evaluado:** \`${periodLabel}\` (\`${window.start}\` → \`${window.end}\`)
- **Estado de Cumplimiento:** ${statusBadge}
- **Endpoint:** ${endpoint.name} (\`${endpoint.targetUrl}\`)
- **Emitido:** ${generatedAt}

> ${executiveSummary}

---

## 1. Disponibilidad y Presupuesto de Error (Maintenance-Excluded)

| Métrica | Valor | Detalle |
| :--- | :---: | :--- |
| **Objetivo Contractual SLA** | **${compliance.targetSlaPercentage}%** | Presupuesto permitido: ${compliance.errorBudgetAllowedMinutes} min |
| **Disponibilidad Bruta** | ${compliance.rawUptimePercentage}% | Tiempo total de ventana: ${window.totalMinutes} min |
| **Disponibilidad Ajustada (Excl. Mantenimiento)** | **${compliance.maintenanceExcludedUptimePercentage}%** | Tiempo elegible: ${window.eligibleServiceMinutes} min |
| **Mantenimiento Programado Excluido** | ${window.scheduledMaintenanceMinutes} min | Caída cubierta por mantenimiento: ${window.excludedMaintenanceDowntimeMinutes} min |
| **Inactividad Efectiva No Planificada** | ${window.effectiveUnplannedDowntimeMinutes} min | Error Budget restante: ${compliance.errorBudgetRemainingMinutes} min (${compliance.errorBudgetRemainingPercentage}%) |
| **Salvado por Exclusión de Mantenimiento** | ${compliance.wasSavedByMaintenanceExclusion ? 'Sí (+' + compliance.uptimeDeltaSavedByMaintenance + '%)' : 'No'} | Cumplimiento disponibilidad: ${compliance.availabilityCompliant ? 'Sí' : 'No'} |

---

## 2. Evaluación de Créditos Contractuales SLA

- **Crédito Contractual Elegible:** **${credit.eligibleCreditPercentage}%**
- **Nivel Aplicado:** \`${credit.appliedTierLabel}\`

| Nivel Contractual | Umbral de Disponibilidad | Crédito | Estado |
| :--- | :---: | :---: | :---: |
${creditRows}

---

## 3. KPIs de Confiabilidad e Incidentes (MTTD / MTTA / MTTR / MTBF)

| KPI | Valor |
| :--- | :---: |
| **MTTD (Mean Time To Detect)** | ${kpis.mttdSeconds} s (${kpis.mttdMinutes} min) |
| **MTTA (Mean Time To Acknowledge)** | ${kpis.mttaMinutes !== null ? `${kpis.mttaMinutes} min` : 'N/A'} |
| **MTTR (Mean Time To Resolve)** | ${kpis.mttrMinutes !== null ? `${kpis.mttrMinutes} min` : 'N/A'} |
| **MTBF (Mean Time Between Failures)** | ${kpis.mtbfHours !== null ? `${kpis.mtbfHours} h` : 'Sin fallas'} |
| **Incidentes Brutos / Episodios Coalescidos** | ${kpis.totalRawIncidents} / ${kpis.coalescedEpisodesCount} |
| **Episodios No Planificados / Cubiertos por Mantenimiento** | ${kpis.unplannedEpisodesCount} / ${kpis.maintenanceCoveredEpisodesCount} |
| **Episodios con Flapping / Micro-cortes Suprimidos** | ${kpis.flappingEpisodesCount} / ${kpis.suppressedMicroOutagesCount} |

---

## 4. Calidad de Experiencia y Latencia (Apdex & P95 Tiering)

| Indicador | Valor | Umbral / Tier |
| :--- | :---: | :---: |
| **Muestras Evaluadas** | ${performance.sampleCount} | Anomalías detectadas: ${performance.anomalyCount} |
| **Apdex Score** | **${performance.apdexScore}** (${performance.apdexRating}) | Meta >= ${performance.targetApdexScore} (T=${performance.apdexSatisfiedThresholdMs}ms / 4T=${performance.apdexToleratingThresholdMs}ms) |
| **Latencia Media / p50** | ${performance.meanMs} ms / ${performance.p50Ms} ms | — |
| **Latencia p90 / p95 / p99** | ${performance.p90Ms} / **${performance.p95Ms}** / ${performance.p99Ms} ms | Meta p95 <= ${performance.p95SloTargetMs}ms (**${performance.p95Tier}**) |
| **Fase Cuello de Botella Dominante** | ${performance.dominantBottleneckPhase ?? 'N/A'} | ${performance.dominantBottleneckSharePercent}% del tiempo total |

---

## 5. Episodios No Planificados Impactando SLA

${episodesSection}
`;
  }
}
