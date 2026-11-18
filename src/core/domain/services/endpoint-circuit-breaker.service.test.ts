import { describe, it, expect } from 'vitest';
import { HealthCheckResult } from '../entities/health-check.entity';
import { HealthStatusVo } from '../value-objects/health-status.vo';
import { LatencyBreakdownVo } from '../value-objects/latency-breakdown.vo';
import { BurnRatePolicyVo } from '../value-objects/burn-rate-window.vo';
import {
  BurnRateSample,
  MultiWindowBurnRateEvaluator,
} from './multi-window-burn-rate.service';
import { EndpointCircuitBreakerService } from './endpoint-circuit-breaker.service';

const BASE_TIME = new Date('2026-11-18T11:00:00.000Z');

function atSeconds(offsetSeconds: number): Date {
  return new Date(BASE_TIME.getTime() + offsetSeconds * 1000);
}

function makeCheck(
  id: string,
  offsetSeconds: number,
  status: 'HEALTHY' | 'DEGRADED' | 'DOWN',
  totalMs: number
): HealthCheckResult {
  return new HealthCheckResult({
    id,
    endpointId: 'ep-payments',
    timestamp: atSeconds(offsetSeconds),
    status: HealthStatusVo.fromString(status),
    statusCode: status === 'DOWN' ? 503 : 200,
    statusText: status === 'DOWN' ? 'Service Unavailable' : 'OK',
    latency: new LatencyBreakdownVo({
      dnsLookupMs: 4,
      tcpConnectMs: 6,
      tlsHandshakeMs: 10,
      ttfbMs: Math.max(0, totalMs - 22),
      contentTransferMs: 2,
      totalMs,
    }),
    failedAssertions: status === 'DOWN' ? ['statusCode'] : [],
  });
}

describe('EndpointCircuitBreakerService', () => {
  describe('Validación de política e invariantes', () => {
    it('rechaza parámetros inválidos de política y endpointId vacío', () => {
      expect(
        () => new EndpointCircuitBreakerService({ consecutiveFailuresThreshold: 0 })
      ).toThrow('consecutiveFailuresThreshold');
      expect(
        () => new EndpointCircuitBreakerService({ burnRateTripThreshold: -2 })
      ).toThrow('burnRateTripThreshold');
      expect(
        () => new EndpointCircuitBreakerService({ p95LatencyThresholdMs: 0 })
      ).toThrow('p95LatencyThresholdMs');
      expect(
        () => new EndpointCircuitBreakerService({ halfOpenRecoveryRatio: 1.2 })
      ).toThrow('halfOpenRecoveryRatio');
      expect(
        () => new EndpointCircuitBreakerService({ halfOpenTrafficRatio: 0 })
      ).toThrow('halfOpenTrafficRatio');

      const breaker = new EndpointCircuitBreakerService();
      expect(() =>
        breaker.evaluate({ endpointId: '   ', now: BASE_TIME })
      ).toThrow('endpointId');
      expect(() =>
        breaker.evaluate({ endpointId: 'ep-1', now: new Date('invalid-date') })
      ).toThrow('inválida');
    });
  });

  describe('Disparos desde CLOSED hacia OPEN', () => {
    it('abre el circuito por racha de fallos consecutivos desde recentChecks y bloquea tráfico durante cooldown', () => {
      const breaker = new EndpointCircuitBreakerService({
        consecutiveFailuresThreshold: 4,
        openCooldownSeconds: 60,
      });

      const belowThresholdChecks = [
        makeCheck('c1', 0, 'HEALTHY', 45),
        makeCheck('c2', 10, 'DOWN', 300),
        makeCheck('c3', 20, 'DOWN', 310),
        makeCheck('c4', 30, 'DOWN', 320),
      ];

      const closedDecision = breaker.evaluate({
        endpointId: 'ep-payments',
        now: atSeconds(30),
        recentChecks: belowThresholdChecks,
      });

      expect(closedDecision.state).toBe('CLOSED');
      expect(closedDecision.action).toBe('REMAIN_CLOSED');
      expect(closedDecision.allowTraffic).toBe(true);
      expect(closedDecision.trafficAllocationRatio).toBe(1);
      expect(closedDecision.metricsSnapshot.consecutiveFailures).toBe(3);

      const tripChecks = [
        ...belowThresholdChecks,
        makeCheck('c5', 40, 'DOWN', 330),
      ];
      const openDecision = breaker.evaluate({
        endpointId: 'ep-payments',
        now: atSeconds(40),
        recentChecks: tripChecks,
      });

      expect(openDecision.previousState).toBe('CLOSED');
      expect(openDecision.state).toBe('OPEN');
      expect(openDecision.action).toBe('TRIP_OPEN');
      expect(openDecision.allowTraffic).toBe(false);
      expect(openDecision.trafficAllocationRatio).toBe(0);
      expect(openDecision.tripReasons).toEqual(['CONSECUTIVE_FAILURES']);
      expect(openDecision.remainingCooldownSeconds).toBe(60);
      expect(openDecision.stateSnapshot.tripCount).toBe(1);

      const stillOpenDecision = breaker.evaluate({
        endpointId: 'ep-payments',
        now: atSeconds(75),
        consecutiveFailures: 0,
      });

      expect(stillOpenDecision.state).toBe('OPEN');
      expect(stillOpenDecision.action).toBe('REMAIN_OPEN');
      expect(stillOpenDecision.allowTraffic).toBe(false);
      expect(stillOpenDecision.remainingCooldownSeconds).toBe(25);
    });

    it('dispara apertura ante pico de burn-rate proveniente de MultiWindowBurnRateEvaluator', () => {
      const burnEvaluator = new MultiWindowBurnRateEvaluator();
      const evalTime = atSeconds(3600);
      const policy = BurnRatePolicyVo.googleSreDefaults(99.9, 30);

      // Generar muestras DOWN recientes en ventana corta/larga para activar PAGE_FAST_BURN (>= 14.4x)
      const samples: BurnRateSample[] = [];
      for (let m = 0; m < 60; m += 1) {
        samples.push({
          timestamp: new Date(evalTime.getTime() - m * 60_000),
          status: m < 10 ? 'DOWN' : 'HEALTHY',
        });
      }
      const burnReport = burnEvaluator.evaluate(samples, {
        policy,
        evaluationTime: evalTime,
      });
      expect(burnReport.isFiring).toBe(true);

      const breaker = new EndpointCircuitBreakerService({
        burnRateTripThreshold: 14.4,
        openCooldownSeconds: 45,
      });

      const decision = breaker.evaluate({
        endpointId: 'ep-checkout',
        now: evalTime,
        consecutiveFailures: 1,
        burnReport,
      });

      expect(decision.state).toBe('OPEN');
      expect(decision.action).toBe('TRIP_OPEN');
      expect(decision.activeTriggers.burnRateBreached).toBe(true);
      expect(decision.tripReasons).toEqual(['ERROR_BUDGET_BURN_SPIKE']);
      expect(decision.remainingCooldownSeconds).toBe(45);
    });

    it('exige ventanas consecutivas de brecha p95, reinicia racha al recuperarse y aplica cooldown extendido al disparar', () => {
      const breaker = new EndpointCircuitBreakerService({
        p95LatencyThresholdMs: 800,
        p95BreachConsecutiveWindows: 2,
        openCooldownSeconds: 30,
        p95BreachCooldownSeconds: 120,
      });

      // Ventana 1 sobre umbral -> permanece CLOSED (1/2)
      const warn1 = breaker.evaluate({
        endpointId: 'ep-search',
        now: atSeconds(10),
        p95LatencyMs: 950,
      });
      expect(warn1.state).toBe('CLOSED');
      expect(warn1.metricsSnapshot.consecutiveP95BreachWindows).toBe(1);

      // Ventana saludable -> reinicia racha a 0
      const recovered = breaker.evaluate({
        endpointId: 'ep-search',
        now: atSeconds(20),
        p95LatencyMs: 420,
      });
      expect(recovered.state).toBe('CLOSED');
      expect(recovered.metricsSnapshot.consecutiveP95BreachWindows).toBe(0);

      // Dos ventanas consecutivas vía recentChecks (> 800ms en p95) -> dispara OPEN con 120s de cooldown
      const slowChecks = [
        makeCheck('s1', 30, 'HEALTHY', 200),
        makeCheck('s2', 35, 'HEALTHY', 300),
        makeCheck('s3', 40, 'HEALTHY', 980),
        makeCheck('s4', 45, 'HEALTHY', 1200),
      ];
      const breach1 = breaker.evaluate({
        endpointId: 'ep-search',
        now: atSeconds(45),
        recentChecks: slowChecks,
      });
      expect(breach1.state).toBe('CLOSED');
      expect(breach1.metricsSnapshot.consecutiveP95BreachWindows).toBe(1);

      const breach2 = breaker.evaluate({
        endpointId: 'ep-search',
        now: atSeconds(60),
        recentChecks: slowChecks,
      });
      expect(breach2.state).toBe('OPEN');
      expect(breach2.tripReasons).toEqual(['P95_LATENCY_BREACH']);
      expect(breach2.remainingCooldownSeconds).toBe(120);
    });

    it('combina múltiples triggers activos en tripReasons cuando fallos, burn-rate y p95 brechan simultáneamente', () => {
      const breaker = new EndpointCircuitBreakerService({
        consecutiveFailuresThreshold: 3,
        burnRateTripThreshold: 10,
        p95LatencyThresholdMs: 500,
        p95BreachConsecutiveWindows: 1,
        openCooldownSeconds: 40,
        p95BreachCooldownSeconds: 100,
      });

      const decision = breaker.evaluate({
        endpointId: 'ep-multi',
        now: atSeconds(0),
        consecutiveFailures: 5,
        burnRate: 18.5,
        p95LatencyMs: 1400,
      });

      expect(decision.state).toBe('OPEN');
      expect(decision.tripReasons).toEqual([
        'CONSECUTIVE_FAILURES',
        'ERROR_BUDGET_BURN_SPIKE',
        'P95_LATENCY_BREACH',
      ]);
      expect(decision.remainingCooldownSeconds).toBe(100);
    });
  });

  describe('Transición OPEN -> HALF_OPEN y recuperación canary', () => {
    it('transiciona a HALF_OPEN tras expirar cooldown y recupera a CLOSED al alcanzar el ratio canary exigido', () => {
      const breaker = new EndpointCircuitBreakerService({
        consecutiveFailuresThreshold: 3,
        openCooldownSeconds: 60,
        halfOpenCanaryMaxProbes: 5,
        halfOpenRecoveryRatio: 0.8,
        halfOpenTrafficRatio: 0.15,
      });

      breaker.evaluate({
        endpointId: 'ep-orders',
        now: atSeconds(0),
        consecutiveFailures: 3,
      });

      // Cooldown expirado a los 60s -> HALF_OPEN
      const halfOpen = breaker.evaluate({
        endpointId: 'ep-orders',
        now: atSeconds(60),
      });
      expect(halfOpen.previousState).toBe('OPEN');
      expect(halfOpen.state).toBe('HALF_OPEN');
      expect(halfOpen.action).toBe('TRANSITION_HALF_OPEN');
      expect(halfOpen.allowTraffic).toBe(true);
      expect(halfOpen.trafficAllocationRatio).toBe(0.15);

      // 4 sondas HEALTHY + 1 sonda DOWN = 4/5 = 0.80 (>= 0.80) -> RECOVER_CLOSED
      const outcomes: Array<'HEALTHY' | 'DOWN'> = [
        'HEALTHY',
        'DOWN',
        'HEALTHY',
        'HEALTHY',
        'HEALTHY',
      ];
      let latestDecision = halfOpen;
      for (let i = 0; i < outcomes.length; i += 1) {
        latestDecision = breaker.evaluate({
          endpointId: 'ep-orders',
          now: atSeconds(65 + i * 5),
          latestProbeStatus: outcomes[i],
        });
        if (i < outcomes.length - 1) {
          expect(latestDecision.state).toBe('HALF_OPEN');
          expect(latestDecision.action).toBe('PROBE_HALF_OPEN');
        }
      }

      expect(latestDecision.previousState).toBe('HALF_OPEN');
      expect(latestDecision.state).toBe('CLOSED');
      expect(latestDecision.action).toBe('RECOVER_CLOSED');
      expect(latestDecision.allowTraffic).toBe(true);
      expect(latestDecision.trafficAllocationRatio).toBe(1);
      expect(latestDecision.tripReasons).toEqual([]);
      expect(latestDecision.canaryProgress.currentRecoveryRatio).toBe(0.8);
      expect(latestDecision.stateSnapshot.lastRecoveryAt?.toISOString()).toBe(
        atSeconds(85).toISOString()
      );
    });

    it('reabre el circuito anticipadamente desde HALF_OPEN si el ratio canary se vuelve matemáticamente inalcanzable', () => {
      const breaker = new EndpointCircuitBreakerService({
        consecutiveFailuresThreshold: 2,
        openCooldownSeconds: 30,
        halfOpenCanaryMaxProbes: 5,
        halfOpenRecoveryRatio: 0.8,
      });

      breaker.evaluate({
        endpointId: 'ep-auth',
        now: atSeconds(0),
        consecutiveFailures: 2,
      });

      // Expira cooldown y envía lote canary con 2 fallos (máximo posible = 3/5 = 0.6 < 0.8)
      const reopenDecision = breaker.evaluate({
        endpointId: 'ep-auth',
        now: atSeconds(30),
        canaryProbeOutcomes: ['HEALTHY', 'DOWN', 'DOWN', 'HEALTHY'],
      });

      expect(reopenDecision.previousState).toBe('OPEN');
      expect(reopenDecision.state).toBe('OPEN');
      expect(reopenDecision.action).toBe('REOPEN_FROM_HALF_OPEN');
      expect(reopenDecision.allowTraffic).toBe(false);
      expect(reopenDecision.canaryProgress.totalProbes).toBe(3);
      expect(reopenDecision.canaryProgress.failureProbes).toBe(2);
      expect(reopenDecision.remainingCooldownSeconds).toBe(30);
      expect(reopenDecision.stateSnapshot.tripCount).toBe(2);
    });

    it('considera sondas DEGRADED como fallo canary por defecto y permite configurarlas como válidas', () => {
      const strictBreaker = new EndpointCircuitBreakerService({
        consecutiveFailuresThreshold: 1,
        openCooldownSeconds: 20,
        halfOpenCanaryMaxProbes: 2,
        halfOpenRecoveryRatio: 1.0,
      });
      strictBreaker.evaluate({
        endpointId: 'ep-strict',
        now: atSeconds(0),
        consecutiveFailures: 1,
      });
      const strictReopen = strictBreaker.evaluate({
        endpointId: 'ep-strict',
        now: atSeconds(25),
        canaryProbeOutcomes: ['DEGRADED'],
      });
      expect(strictReopen.state).toBe('OPEN');
      expect(strictReopen.action).toBe('REOPEN_FROM_HALF_OPEN');

      const lenientBreaker = new EndpointCircuitBreakerService({
        consecutiveFailuresThreshold: 1,
        openCooldownSeconds: 20,
        halfOpenCanaryMaxProbes: 2,
        halfOpenRecoveryRatio: 1.0,
        countDegradedAsSuccessInHalfOpen: true,
      });
      lenientBreaker.evaluate({
        endpointId: 'ep-lenient',
        now: atSeconds(0),
        consecutiveFailures: 1,
      });
      const lenientRecover = lenientBreaker.evaluate({
        endpointId: 'ep-lenient',
        now: atSeconds(25),
        canaryProbeOutcomes: ['DEGRADED', 'HEALTHY'],
      });
      expect(lenientRecover.state).toBe('CLOSED');
      expect(lenientRecover.action).toBe('RECOVER_CLOSED');
    });
  });

  describe('Supresión por mantenimiento, aislamiento por endpoint y control manual', () => {
    it('suprime disparos mientras el endpoint está en ventana de mantenimiento y mantiene aislamiento por endpoint', () => {
      const breaker = new EndpointCircuitBreakerService({
        consecutiveFailuresThreshold: 2,
        burnRateTripThreshold: 5,
      });

      const suppressed = breaker.evaluate({
        endpointId: 'ep-maint',
        now: atSeconds(0),
        consecutiveFailures: 10,
        burnRate: 40,
        inMaintenanceWindow: true,
      });
      expect(suppressed.state).toBe('CLOSED');
      expect(suppressed.action).toBe('SUPPRESSED_BY_MAINTENANCE');
      expect(suppressed.allowTraffic).toBe(true);

      // Otro endpoint sin mantenimiento sí abre su circuito independientemente
      const otherTripped = breaker.evaluate({
        endpointId: 'ep-prod',
        now: atSeconds(0),
        consecutiveFailures: 3,
      });
      expect(otherTripped.state).toBe('OPEN');
      expect(breaker.getState('ep-maint')?.state).toBe('CLOSED');
      expect(breaker.getState('ep-prod')?.state).toBe('OPEN');

      // Override manual y reset
      const forcedClosed = breaker.forceState('ep-prod', 'CLOSED', atSeconds(10));
      expect(forcedClosed.state).toBe('CLOSED');
      breaker.resetEndpoint('ep-prod');
      expect(breaker.getState('ep-prod')).toBeUndefined();
    });

    it('evalúa recuperación canary incrementando desde recentChecks nuevos posteriores a la entrada en HALF_OPEN', () => {
      const breaker = new EndpointCircuitBreakerService({
        consecutiveFailuresThreshold: 2,
        openCooldownSeconds: 30,
        halfOpenCanaryMaxProbes: 3,
        halfOpenRecoveryRatio: 0.66,
      });

      const preChecks = [
        makeCheck('pre-1', 0, 'DOWN', 500),
        makeCheck('pre-2', 10, 'DOWN', 500),
      ];

      breaker.evaluate({
        endpointId: 'ep-payments',
        now: atSeconds(10),
        recentChecks: preChecks,
      });

      const enteredHalfOpen = breaker.evaluate({
        endpointId: 'ep-payments',
        now: atSeconds(45),
        recentChecks: preChecks,
      });
      expect(enteredHalfOpen.state).toBe('HALF_OPEN');
      expect(enteredHalfOpen.canaryProgress.totalProbes).toBe(0);

      // Solo las sondas posteriores a atSeconds(45) deben contabilizarse como canary
      const withCanaryChecks = [
        ...preChecks,
        makeCheck('can-1', 50, 'HEALTHY', 60),
        makeCheck('can-2', 55, 'DOWN', 300),
        makeCheck('can-3', 60, 'HEALTHY', 55),
      ];

      const recovered = breaker.evaluate({
        endpointId: 'ep-payments',
        now: atSeconds(60),
        recentChecks: withCanaryChecks,
      });
      expect(recovered.state).toBe('CLOSED');
      expect(recovered.action).toBe('RECOVER_CLOSED');
      expect(recovered.canaryProgress.successProbes).toBe(2);
      expect(recovered.canaryProgress.totalProbes).toBe(3);
    });
  });
});
