import { describe, it, expect } from 'vitest';
import { Endpoint } from '../entities/endpoint.entity';
import { Incident } from '../entities/incident.entity';
import { MaintenanceWindow } from '../entities/maintenance-window.entity';
import { ApdexThresholdVo } from '../value-objects/apdex-threshold.vo';
import { HttpMethodVo } from '../value-objects/http-method.vo';
import { UrlVo } from '../value-objects/url.vo';
import { IncidentReliabilityService } from './incident-reliability.service';
import {
  LatencyAnalyticsService,
  LatencyTelemetrySample,
} from './latency-analytics.service';
import { SlaExecutiveReportService } from './sla-executive-report.service';

function makeEndpoint(): Endpoint {
  return new Endpoint({
    id: 'ep-billing',
    name: 'Billing Ledger API',
    url: new UrlVo('https://billing.pulsetrack.internal/v1/health'),
    method: new HttpMethodVo('GET'),
    intervalSeconds: 30,
    timeoutMs: 5000,
    expectedStatusCodes: [200],
    assertions: [],
    isActive: true,
    tags: ['tier-0', 'billing'],
    createdAt: new Date('2026-10-01T00:00:00Z'),
    updatedAt: new Date('2026-10-01T00:00:00Z'),
    consecutiveFailuresThreshold: 3,
  });
}

describe('SlaExecutiveReportService', () => {
  const reliabilityService = new IncidentReliabilityService();
  const latencyService = new LatencyAnalyticsService();
  const windowStart = new Date('2026-11-01T00:00:00Z');
  const windowEnd = new Date('2026-12-01T00:00:00Z'); // 30 días = 43,200 min

  it('valida parámetros contractuales y rechaza umbrales fuera de rango', () => {
    const endpoint = makeEndpoint();
    const reliability = reliabilityService.evaluate([], [], {
      endpointId: endpoint.id,
      windowStart,
      windowEnd,
    });
    const latency = latencyService.analyze([]);

    expect(() =>
      SlaExecutiveReportService.generate(endpoint, reliability, latency, {
        targetSlaPercentage: 100,
      })
    ).toThrow('targetSlaPercentage');

    expect(() =>
      SlaExecutiveReportService.generate(endpoint, reliability, latency, {
        targetApdexScore: 1.5,
      })
    ).toThrow('targetApdexScore');

    expect(() =>
      SlaExecutiveReportService.generate(endpoint, reliability, latency, {
        p95SloTargetMs: 0,
      })
    ).toThrow('p95SloTargetMs');

    expect(() =>
      SlaExecutiveReportService.generate(endpoint, reliability, latency, {
        customCreditTiers: [{ thresholdPercentage: 105, creditPercentage: 10 }],
      })
    ).toThrow('thresholdPercentage');
  });

  it('emite certificado CERTIFIED_COMPLIANT con uptime ajustado por mantenimiento, KPIs y Markdown ejecutivo', () => {
    const endpoint = makeEndpoint();

    // Ventana de mantenimiento de 120 min y caída cubierta de 90 min (sin mantenimiento violaría 99.9%)
    const maintenanceWindows = [
      new MaintenanceWindow({
        id: 'mw-nov-10',
        title: 'Upgrade de clúster PostgreSQL',
        startTime: new Date('2026-11-10T02:00:00Z'),
        endTime: new Date('2026-11-10T04:00:00Z'),
        affectedEndpoints: [endpoint.id],
      }),
    ];

    const incidents = [
      new Incident({
        id: 'inc-maint-covered',
        endpointId: endpoint.id,
        status: 'RESOLVED',
        severity: 'CRITICAL',
        startedAt: new Date('2026-11-10T02:10:00Z'),
        resolvedAt: new Date('2026-11-10T03:40:00Z'),
        summary: 'Failover programado de base de datos',
        consecutiveFailures: 60,
      }),
      new Incident({
        id: 'inc-real-minor',
        endpointId: endpoint.id,
        status: 'RESOLVED',
        severity: 'WARNING',
        startedAt: new Date('2026-11-18T14:00:00Z'),
        acknowledgedAt: new Date('2026-11-18T14:03:00Z'),
        resolvedAt: new Date('2026-11-18T14:15:00Z'),
        summary: 'Saturación momentánea de pool TLS',
        consecutiveFailures: 5,
      }),
    ];

    const reliability = reliabilityService.evaluate(incidents, maintenanceWindows, {
      endpointId: endpoint.id,
      windowStart,
      windowEnd,
      probeIntervalSeconds: 30,
      consecutiveFailuresThreshold: 3,
    });

    const samples: LatencyTelemetrySample[] = [80, 95, 110, 120, 140, 160].map(
      (ms, idx) => ({
        timestamp: new Date(windowStart.getTime() + (idx + 1) * 3600_000),
        totalMs: ms,
        dnsLookupMs: 5,
        tcpConnectMs: 10,
        tlsHandshakeMs: 15,
        ttfbMs: ms - 30,
        contentTransferMs: 0,
      })
    );
    const latency = latencyService.analyze(samples, {
      apdexThreshold: ApdexThresholdVo.standardWebApi(250),
    });

    const report = SlaExecutiveReportService.generate(
      endpoint,
      reliability,
      latency,
      {
        targetSlaPercentage: 99.9,
        p95SloTargetMs: 500,
        generatedAt: new Date('2026-11-24T10:15:00Z'),
      }
    );

    expect(report.periodLabel).toBe('2026-11');
    expect(report.certificateId).toBe('SLA-EP-BILLING-2026-11');
    expect(report.compliance.status).toBe('CERTIFIED_COMPLIANT');
    expect(report.compliance.availabilityCompliant).toBe(true);
    expect(report.compliance.wasSavedByMaintenanceExclusion).toBe(true);
    expect(report.compliance.rawUptimePercentage).toBeLessThan(99.9);
    expect(report.compliance.maintenanceExcludedUptimePercentage).toBeGreaterThanOrEqual(
      99.9
    );
    expect(report.credit.eligibleCreditPercentage).toBe(0);
    expect(report.credit.appliedTierLabel).toBe('COMPLIANT_NO_CREDIT');

    expect(report.kpis.mttdSeconds).toBe(90);
    expect(report.kpis.mttaMinutes).toBe(3);
    expect(report.kpis.mttrMinutes).toBe(15);
    expect(report.kpis.unplannedEpisodesCount).toBe(1);
    expect(report.kpis.maintenanceCoveredEpisodesCount).toBe(1);

    expect(report.performance.apdexRating).toBe('EXCELLENT');
    expect(report.performance.p95Tier).toBe('ELITE');
    expect(report.performance.dominantBottleneckPhase).toBe('TTFB');

    expect(report.markdown).toContain('Certificado Ejecutivo SLA — Billing Ledger API');
    expect(report.markdown).toContain('CERTIFIED_COMPLIANT');
    expect(report.markdown).toContain('inc-real-minor');
    expect(report.markdown).toContain('Saturación momentánea de pool TLS');
  });

  it('marca COMPLIANT_WITH_PERFORMANCE_WARNINGS cuando disponibilidad cumple SLA pero Apdex o p95 fallan', () => {
    const endpoint = makeEndpoint();
    const reliability = reliabilityService.evaluate([], [], {
      endpointId: endpoint.id,
      windowStart,
      windowEnd,
    });

    // Latencias elevadas (> 750ms p95 y Apdex bajo con muestras frustradas)
    const slowSamples: LatencyTelemetrySample[] = [900, 1100, 1250, 1300].map(
      (ms, idx) => ({
        timestamp: new Date(windowStart.getTime() + (idx + 1) * 60_000),
        totalMs: ms,
      })
    );
    const latency = latencyService.analyze(slowSamples, {
      apdexThreshold: ApdexThresholdVo.standardWebApi(250),
    });

    const report = SlaExecutiveReportService.generate(
      endpoint,
      reliability,
      latency,
      {
        targetSlaPercentage: 99.9,
        targetApdexScore: 0.85,
        p95SloTargetMs: 500,
      }
    );

    expect(report.compliance.availabilityCompliant).toBe(true);
    expect(report.compliance.apdexCompliant).toBe(false);
    expect(report.compliance.p95Compliant).toBe(false);
    expect(report.compliance.status).toBe('COMPLIANT_WITH_PERFORMANCE_WARNINGS');
    expect(report.performance.p95Tier).toBe('BREACHED');
    expect(report.credit.eligibleCreditPercentage).toBe(0);
  });

  it('calcula correctamente los tramos escalonados de crédito SLA (10%, 25%, 50%) y tiers personalizados', () => {
    const endpoint = makeEndpoint();

    const evaluateWithDowntimeHours = (
      hours: number,
      targetSlaPercentage = 99.9,
      customCreditTiers?: Array<{ thresholdPercentage: number; creditPercentage: number }>
    ) => {
      const incident = new Incident({
        id: `inc-${hours}h`,
        endpointId: endpoint.id,
        status: 'RESOLVED',
        severity: 'CRITICAL',
        startedAt: new Date('2026-11-05T00:00:00Z'),
        resolvedAt: new Date(
          new Date('2026-11-05T00:00:00Z').getTime() + hours * 3600_000
        ),
        summary: 'Caída mayor en región primaria',
        consecutiveFailures: 100,
      });
      const rel = reliabilityService.evaluate([incident], [], {
        endpointId: endpoint.id,
        windowStart,
        windowEnd,
      });
      const lat = latencyService.analyze([]);
      return SlaExecutiveReportService.generate(endpoint, rel, lat, {
        targetSlaPercentage,
        customCreditTiers,
      });
    };

    // 2h en 720h => 99.72% (< 99.9 y >= 99.0) => 10%
    const tier1 = evaluateWithDowntimeHours(2);
    expect(tier1.compliance.status).toBe('SLA_BREACHED');
    expect(tier1.credit.eligibleCreditPercentage).toBe(10);
    expect(tier1.credit.appliedTierLabel).toBe('TIER_1_MINOR_BREACH');

    // 10h en 720h => 98.61% (< 99.0 y >= 95.0) => 25%
    const tier2 = evaluateWithDowntimeHours(10);
    expect(tier2.credit.eligibleCreditPercentage).toBe(25);
    expect(tier2.credit.appliedTierLabel).toBe('TIER_2_SEVERE_BREACH');

    // 50h en 720h => 93.05% (< 95.0) => 50%
    const tier3 = evaluateWithDowntimeHours(50);
    expect(tier3.credit.eligibleCreditPercentage).toBe(50);
    expect(tier3.credit.appliedTierLabel).toBe('TIER_3_CRITICAL_BREACH');
    expect(tier3.markdown).toContain('✅ Aplicado');

    // Esquema personalizado con target 99.5% y uptime 98.61%
    const custom = evaluateWithDowntimeHours(10, 99.5, [
      { thresholdPercentage: 99.5, creditPercentage: 15 },
      { thresholdPercentage: 98.0, creditPercentage: 40 },
    ]);
    expect(custom.credit.eligibleCreditPercentage).toBe(15);
    expect(custom.credit.appliedTierLabel).toBe('CUSTOM_TIER_1');
  });

  it('maneja periodos sin muestras ni incidentes de forma segura con rating NO_DATA', () => {
    const reliability = reliabilityService.evaluate([], [], {
      endpointId: 'ep-clean',
      windowStart: new Date('2026-11-01T00:00:00Z'),
      windowEnd: new Date('2026-11-15T00:00:00Z'),
    });
    const latency = latencyService.analyze([]);

    const report = SlaExecutiveReportService.generate(
      {
        id: 'ep-clean',
        name: 'Clean Service',
        targetUrl: 'https://clean.pulsetrack.internal/health',
      },
      reliability,
      latency
    );

    expect(report.periodLabel).toBe('2026-11-01_to_2026-11-15');
    expect(report.compliance.status).toBe('CERTIFIED_COMPLIANT');
    expect(report.performance.p95Tier).toBe('NO_DATA');
    expect(report.performance.apdexRating).toBe('NO_DATA');
    expect(report.kpis.mttrMinutes).toBeNull();
    expect(report.kpis.mtbfHours).toBeNull();
    expect(report.markdown).toContain(
      'Sin episodios de caída no planificada contabilizados contra SLA'
    );
  });
});
