import { describe, expect, it } from 'vitest';
import {
  MultiRegionQuorumService,
  RegionalProbeSnapshot,
} from './multi-region-quorum.service';

describe('MultiRegionQuorumService', () => {
  it('retorna evaluación segura en blanco cuando no hay snapshots regionales', () => {
    const analysis = MultiRegionQuorumService.evaluate([]);

    expect(analysis.verdict).toBe('HEALTHY');
    expect(analysis.shouldPageGlobalOnCall).toBe(false);
    expect(analysis.suppressedSingleRegionFalseAlarm).toBe(false);
    expect(analysis.counts.totalRegions).toBe(0);
    expect(analysis.healthiestEdgePop).toBeNull();
    expect(analysis.latencySpreadRatio).toBe(1);
    expect(analysis.latencyMetrics.hasGeographicDrift).toBe(false);
    expect(analysis.latencyOutliers).toHaveLength(0);
    expect(analysis.diagnosisSummary).toContain('Sin muestras regionales');
  });

  it('clasifica como HEALTHY sin falsos outliers ante propagación geográfica intercontinental normal', () => {
    const snapshots: RegionalProbeSnapshot[] = [
      { region: 'us-east-1', regionName: 'US East', status: 'OPERATIONAL', latencyMs: 30, statusCode: 200 },
      { region: 'eu-central-1', regionName: 'Frankfurt', status: 'HEALTHY', latencyMs: 112, statusCode: 200 },
      { region: 'sa-east-1', regionName: 'São Paulo', status: 'OPERATIONAL', latencyMs: 155, statusCode: 200 },
      { region: 'ap-southeast-1', regionName: 'Singapore', status: 'HEALTHY', latencyMs: 225, statusCode: 200 },
    ];

    const analysis = new MultiRegionQuorumService().evaluate(snapshots);

    expect(analysis.verdict).toBe('HEALTHY');
    expect(analysis.shouldPageGlobalOnCall).toBe(false);
    expect(analysis.suppressedSingleRegionFalseAlarm).toBe(false);
    expect(analysis.operationalRegions).toEqual([
      'us-east-1',
      'eu-central-1',
      'sa-east-1',
      'ap-southeast-1',
    ]);
    expect(analysis.degradedRegions).toEqual([]);
    expect(analysis.downRegions).toEqual([]);
    expect(analysis.healthiestEdgePop).toEqual({
      region: 'us-east-1',
      regionName: 'US East',
      status: 'OPERATIONAL',
      latencyMs: 30,
      statusCode: 200,
    });
    expect(analysis.latencySpreadRatio).toBe(7.5);
    expect(analysis.latencyMetrics.hasGeographicDrift).toBe(true);
    expect(analysis.latencyOutliers).toHaveLength(0);
    expect(analysis.diagnosisSummary).toContain('HEALTHY');
  });

  it('suprime falsa alarma de región única cuando 1 de 4 POPs está DOWN (REGIONAL_PARTIAL_OUTAGE)', () => {
    const snapshots: RegionalProbeSnapshot[] = [
      { region: 'us-east-1', status: 'OPERATIONAL', latencyMs: 40, statusCode: 200 },
      { region: 'eu-central-1', status: 'OPERATIONAL', latencyMs: 120, statusCode: 200 },
      { region: 'ap-southeast-1', status: 'OPERATIONAL', latencyMs: 200, statusCode: 200 },
      {
        region: 'sa-east-1',
        status: 'DOWN',
        latencyMs: 0,
        statusCode: null,
        errorMessage: 'ECONNREFUSED',
      },
    ];

    const analysis = MultiRegionQuorumService.evaluate(snapshots);

    expect(analysis.verdict).toBe('REGIONAL_PARTIAL_OUTAGE');
    expect(analysis.shouldPageGlobalOnCall).toBe(false);
    expect(analysis.suppressedSingleRegionFalseAlarm).toBe(true);
    expect(analysis.counts.downCount).toBe(1);
    expect(analysis.counts.downRatio).toBe(0.25);
    expect(analysis.downRegions).toEqual(['sa-east-1']);
    expect(analysis.healthiestEdgePop?.region).toBe('us-east-1');
    // El nodo DOWN con 0ms se excluye del cálculo de dispersión de POPs que responden
    expect(analysis.latencyMetrics.minLatencyMs).toBe(40);
    expect(analysis.latencyMetrics.maxLatencyMs).toBe(200);
    expect(analysis.latencySpreadRatio).toBe(5);
    expect(analysis.diagnosisSummary).toContain('Alarma global suprimida');
    expect(analysis.recommendedActions.some((a) => a.includes('sa-east-1'))).toBe(true);
  });

  it('mantiene consenso HEALTHY y suprime escalamiento cuando solo 1 de 4 regiones está DEGRADED', () => {
    const snapshots: RegionalProbeSnapshot[] = [
      { region: 'us-east-1', status: 'OPERATIONAL', latencyMs: 45, statusCode: 200 },
      { region: 'eu-central-1', status: 'OPERATIONAL', latencyMs: 110, statusCode: 200 },
      { region: 'sa-east-1', status: 'OPERATIONAL', latencyMs: 140, statusCode: 200 },
      { region: 'ap-southeast-1', status: 'DEGRADED', latencyMs: 1350, statusCode: 200 },
    ];

    const analysis = MultiRegionQuorumService.evaluate(snapshots);

    expect(analysis.verdict).toBe('HEALTHY');
    expect(analysis.shouldPageGlobalOnCall).toBe(false);
    expect(analysis.suppressedSingleRegionFalseAlarm).toBe(true);
    expect(analysis.degradedRegions).toEqual(['ap-southeast-1']);
    expect(analysis.healthiestEdgePop?.region).toBe('us-east-1');
    expect(analysis.latencyOutliers).toHaveLength(1);
    expect(analysis.latencyOutliers[0]?.region).toBe('ap-southeast-1');
    expect(analysis.latencyOutliers[0]?.severity).toBe('SEVERE_OUTLIER');
  });

  it('evita escalar GLOBAL_OUTAGE si solo reporta una región única por debajo del mínimo de quorum', () => {
    const analysis = MultiRegionQuorumService.evaluate([
      { region: 'us-east-1', status: 'DOWN', latencyMs: 0, statusCode: null },
    ]);

    expect(analysis.verdict).toBe('REGIONAL_PARTIAL_OUTAGE');
    expect(analysis.shouldPageGlobalOnCall).toBe(false);
    expect(analysis.suppressedSingleRegionFalseAlarm).toBe(true);
    expect(analysis.healthiestEdgePop).toBeNull();
    expect(analysis.diagnosisSummary).toContain('Muestra insuficiente');
  });

  it('declara GLOBAL_OUTAGE y escala guardia SRE al superar quorum de regiones DOWN', () => {
    const partialGlobal: RegionalProbeSnapshot[] = [
      { region: 'us-east-1', status: 'DOWN', latencyMs: 0, statusCode: 503 },
      { region: 'eu-central-1', status: 'DOWN', latencyMs: 0, statusCode: 503 },
      { region: 'sa-east-1', status: 'DOWN', latencyMs: 0, statusCode: 503 },
      { region: 'ap-southeast-1', status: 'OPERATIONAL', latencyMs: 210, statusCode: 200 },
    ];

    const analysis = MultiRegionQuorumService.evaluate(partialGlobal);
    expect(analysis.verdict).toBe('GLOBAL_OUTAGE');
    expect(analysis.shouldPageGlobalOnCall).toBe(true);
    expect(analysis.suppressedSingleRegionFalseAlarm).toBe(false);
    expect(analysis.downRegions).toEqual(['us-east-1', 'eu-central-1', 'sa-east-1']);
    expect(analysis.healthiestEdgePop?.region).toBe('ap-southeast-1');
    expect(analysis.diagnosisSummary).toContain('GLOBAL_OUTAGE');

    const totalBlackout: RegionalProbeSnapshot[] = [
      { region: 'us-east-1', status: 'DOWN', latencyMs: 80, statusCode: 502 },
      { region: 'eu-central-1', status: 'DOWN', latencyMs: 100, statusCode: 502 },
      { region: 'sa-east-1', status: 'DOWN', latencyMs: 90, statusCode: 502 },
      { region: 'ap-southeast-1', status: 'DOWN', latencyMs: 96, statusCode: 502 },
    ];
    const blackoutAnalysis = MultiRegionQuorumService.evaluate(totalBlackout);
    expect(blackoutAnalysis.verdict).toBe('GLOBAL_OUTAGE');
    expect(blackoutAnalysis.healthiestEdgePop).toBeNull();
    expect(blackoutAnalysis.latencySpreadRatio).toBe(1.25);
  });

  it('declara GLOBAL_DEGRADATION cuando la mayoría de regiones están DEGRADED y elige el POP menos degradado si no hay operacionales', () => {
    const snapshots: RegionalProbeSnapshot[] = [
      { region: 'us-east-1', status: 'DEGRADED', latencyMs: 720, statusCode: 200 },
      { region: 'eu-central-1', status: 'DEGRADED', latencyMs: 910, statusCode: 200 },
      { region: 'sa-east-1', status: 'DEGRADED', latencyMs: 1120, statusCode: 200 },
      { region: 'ap-southeast-1', status: 'DEGRADED', latencyMs: 1440, statusCode: 200 },
    ];

    const analysis = MultiRegionQuorumService.evaluate(snapshots);

    expect(analysis.verdict).toBe('GLOBAL_DEGRADATION');
    expect(analysis.shouldPageGlobalOnCall).toBe(true);
    expect(analysis.degradedRegions).toHaveLength(4);
    expect(analysis.healthiestEdgePop).toEqual({
      region: 'us-east-1',
      regionName: 'us-east-1',
      status: 'DEGRADED',
      latencyMs: 720,
      statusCode: 200,
    });
    expect(analysis.latencySpreadRatio).toBe(2);
    expect(analysis.diagnosisSummary).toContain('GLOBAL_DEGRADATION');
  });

  it('respeta quorumRatio configurable y escala impactos mixtos DOWN + DEGRADED que alcanzan quorum', () => {
    const splitSnapshots: RegionalProbeSnapshot[] = [
      { region: 'us-east-1', status: 'DOWN', latencyMs: 0, statusCode: 504 },
      { region: 'eu-central-1', status: 'DOWN', latencyMs: 0, statusCode: 504 },
      { region: 'sa-east-1', status: 'OPERATIONAL', latencyMs: 130, statusCode: 200 },
      { region: 'ap-southeast-1', status: 'OPERATIONAL', latencyMs: 210, statusCode: 200 },
    ];

    const defaultAnalysis = MultiRegionQuorumService.evaluate(splitSnapshots);
    expect(defaultAnalysis.verdict).toBe('REGIONAL_PARTIAL_OUTAGE');
    expect(defaultAnalysis.shouldPageGlobalOnCall).toBe(false);

    const strictHalfQuorum = MultiRegionQuorumService.evaluate(splitSnapshots, {
      quorumRatio: 0.5,
    });
    expect(strictHalfQuorum.verdict).toBe('GLOBAL_OUTAGE');
    expect(strictHalfQuorum.shouldPageGlobalOnCall).toBe(true);

    const mixedImpact: RegionalProbeSnapshot[] = [
      { region: 'us-east-1', status: 'DOWN', latencyMs: 0, statusCode: 500 },
      { region: 'eu-central-1', status: 'DEGRADED', latencyMs: 850, statusCode: 200 },
      { region: 'sa-east-1', status: 'DEGRADED', latencyMs: 920, statusCode: 200 },
      { region: 'ap-southeast-1', status: 'OPERATIONAL', latencyMs: 180, statusCode: 200 },
    ];
    const mixedAnalysis = MultiRegionQuorumService.evaluate(mixedImpact);
    expect(mixedAnalysis.verdict).toBe('REGIONAL_PARTIAL_OUTAGE');
    expect(mixedAnalysis.counts.affectedRatio).toBe(0.75);
    expect(mixedAnalysis.shouldPageGlobalOnCall).toBe(true);
    expect(mixedAnalysis.healthiestEdgePop?.region).toBe('ap-southeast-1');
  });

  it('detecta outliers geográficos tanto moderados como severos incluso con MAD igual a cero sin dispararse por jitter menor', () => {
    // Cluster homogéneo donde MAD = 0 y existe un outlier severo
    const zeroMadWithOutlier: RegionalProbeSnapshot[] = [
      { region: 'us-east-1', status: 'OPERATIONAL', latencyMs: 40, statusCode: 200 },
      { region: 'eu-central-1', status: 'OPERATIONAL', latencyMs: 40, statusCode: 200 },
      { region: 'sa-east-1', status: 'OPERATIONAL', latencyMs: 40, statusCode: 200 },
      { region: 'ap-southeast-1', status: 'OPERATIONAL', latencyMs: 200, statusCode: 200 },
    ];
    const zeroMadAnalysis = MultiRegionQuorumService.evaluate(zeroMadWithOutlier);
    expect(zeroMadAnalysis.latencyOutliers).toHaveLength(1);
    expect(zeroMadAnalysis.latencyOutliers[0]?.region).toBe('ap-southeast-1');
    expect(zeroMadAnalysis.latencyOutliers[0]?.severity).toBe('SEVERE_OUTLIER');
    expect(zeroMadAnalysis.latencyOutliers[0]?.ratioToMedian).toBe(5);

    // Cluster homogéneo con micro-jitter normal de 6ms no debe generar falsos positivos
    const tinyJitter: RegionalProbeSnapshot[] = [
      { region: 'us-east-1', status: 'OPERATIONAL', latencyMs: 40, statusCode: 200 },
      { region: 'eu-central-1', status: 'OPERATIONAL', latencyMs: 40, statusCode: 200 },
      { region: 'sa-east-1', status: 'OPERATIONAL', latencyMs: 40, statusCode: 200 },
      { region: 'ap-southeast-1', status: 'OPERATIONAL', latencyMs: 46, statusCode: 200 },
    ];
    expect(MultiRegionQuorumService.evaluate(tinyJitter).latencyOutliers).toHaveLength(0);

    // Outlier moderado: [30, 112, 155, 420] -> median 133.5, ratio 3.15x (< 4x), modZ 3.09 (< 5)
    const moderateOutlier: RegionalProbeSnapshot[] = [
      { region: 'us-east-1', status: 'OPERATIONAL', latencyMs: 30, statusCode: 200 },
      { region: 'eu-central-1', status: 'OPERATIONAL', latencyMs: 112, statusCode: 200 },
      { region: 'sa-east-1', status: 'OPERATIONAL', latencyMs: 155, statusCode: 200 },
      { region: 'ap-southeast-1', status: 'OPERATIONAL', latencyMs: 420, statusCode: 200 },
    ];
    const moderateAnalysis = MultiRegionQuorumService.evaluate(moderateOutlier);
    expect(moderateAnalysis.latencyOutliers).toHaveLength(1);
    expect(moderateAnalysis.latencyOutliers[0]?.severity).toBe('MODERATE_OUTLIER');
    expect(moderateAnalysis.latencyOutliers[0]?.modifiedZScore).toBeGreaterThanOrEqual(2.5);
  });

  it('valida parámetros de entrada e invariantes y deduplica regiones repetidas', () => {
    expect(() =>
      MultiRegionQuorumService.evaluate([], { quorumRatio: 0 })
    ).toThrow(/quorumRatio/);
    expect(() =>
      MultiRegionQuorumService.evaluate([], { quorumRatio: 1.5 })
    ).toThrow(/quorumRatio/);
    expect(() =>
      MultiRegionQuorumService.evaluate([], { minRegionsForGlobalQuorum: 0 })
    ).toThrow(/minRegionsForGlobalQuorum/);
    expect(() =>
      MultiRegionQuorumService.evaluate([
        { region: '   ', status: 'OPERATIONAL', latencyMs: 20, statusCode: 200 },
      ])
    ).toThrow(/region/);
    expect(() =>
      MultiRegionQuorumService.evaluate([
        { region: 'us-east-1', status: 'OPERATIONAL', latencyMs: -5, statusCode: 200 },
      ])
    ).toThrow(/Latencia inválida/);

    const deduped = MultiRegionQuorumService.evaluate([
      { region: 'us-east-1', status: 'DOWN', latencyMs: 0, statusCode: null },
      { region: 'us-east-1', status: 'OPERATIONAL', latencyMs: 28, statusCode: 200 },
      { region: 'eu-central-1', status: 'OPERATIONAL', latencyMs: 98, statusCode: 200 },
    ]);
    expect(deduped.counts.totalRegions).toBe(2);
    expect(deduped.verdict).toBe('HEALTHY');
    expect(deduped.healthiestEdgePop?.latencyMs).toBe(28);
  });
});
