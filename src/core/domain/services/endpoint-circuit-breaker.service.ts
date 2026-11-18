import { HealthCheckResult } from '../entities/health-check.entity';
import { HealthStatusVo } from '../value-objects/health-status.vo';
import { LatencyAnalyticsService } from './latency-analytics.service';
import { MultiWindowBurnReport } from './multi-window-burn-rate.service';

export type CircuitBreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export type CircuitTripReason =
  | 'CONSECUTIVE_FAILURES'
  | 'ERROR_BUDGET_BURN_SPIKE'
  | 'P95_LATENCY_BREACH';

export type CircuitTransitionAction =
  | 'REMAIN_CLOSED'
  | 'SUPPRESSED_BY_MAINTENANCE'
  | 'TRIP_OPEN'
  | 'REMAIN_OPEN'
  | 'TRANSITION_HALF_OPEN'
  | 'PROBE_HALF_OPEN'
  | 'RECOVER_CLOSED'
  | 'REOPEN_FROM_HALF_OPEN';

export type CircuitProbeOutcome = 'HEALTHY' | 'OPERATIONAL' | 'DEGRADED' | 'DOWN';

export interface CircuitBreakerPolicyConfig {
  readonly consecutiveFailuresThreshold: number;
  readonly burnRateTripThreshold: number;
  readonly p95LatencyThresholdMs: number;
  readonly p95BreachConsecutiveWindows: number;
  readonly openCooldownSeconds: number;
  readonly p95BreachCooldownSeconds: number;
  readonly halfOpenCanaryMaxProbes: number;
  readonly halfOpenRecoveryRatio: number;
  readonly halfOpenTrafficRatio: number;
  readonly countDegradedAsSuccessInHalfOpen: boolean;
}

export interface CircuitBreakerTelemetryInput {
  readonly endpointId: string;
  readonly now?: Date;
  readonly consecutiveFailures?: number;
  readonly latestProbeStatus?: CircuitProbeOutcome;
  readonly canaryProbeOutcomes?: readonly CircuitProbeOutcome[];
  readonly burnRate?: number;
  readonly isBurnFiring?: boolean;
  readonly burnReport?: MultiWindowBurnReport;
  readonly p95LatencyMs?: number;
  readonly recentChecks?: readonly HealthCheckResult[];
  readonly inMaintenanceWindow?: boolean;
}

export interface EndpointCircuitBreakerState {
  readonly endpointId: string;
  readonly state: CircuitBreakerState;
  readonly tripReasons: readonly CircuitTripReason[];
  readonly openedAt: Date | null;
  readonly cooldownUntil: Date | null;
  readonly halfOpenEnteredAt: Date | null;
  readonly lastEvaluatedAt: Date | null;
  readonly consecutiveP95BreachWindows: number;
  readonly canaryTotalProbes: number;
  readonly canarySuccessProbes: number;
  readonly canaryFailureProbes: number;
  readonly tripCount: number;
  readonly lastRecoveryAt: Date | null;
}

export interface CircuitActiveTriggers {
  readonly consecutiveFailuresBreached: boolean;
  readonly burnRateBreached: boolean;
  readonly p95LatencyBreached: boolean;
}

export interface CircuitCanaryProgress {
  readonly totalProbes: number;
  readonly targetProbes: number;
  readonly successProbes: number;
  readonly failureProbes: number;
  readonly currentRecoveryRatio: number;
  readonly requiredRecoveryRatio: number;
}

export interface CircuitMetricsSnapshot {
  readonly consecutiveFailures: number;
  readonly burnRate: number;
  readonly p95LatencyMs: number;
  readonly consecutiveP95BreachWindows: number;
}

export interface CircuitBreakerDecision {
  readonly endpointId: string;
  readonly evaluatedAt: string;
  readonly previousState: CircuitBreakerState;
  readonly state: CircuitBreakerState;
  readonly action: CircuitTransitionAction;
  readonly allowTraffic: boolean;
  readonly trafficAllocationRatio: number;
  readonly tripReasons: readonly CircuitTripReason[];
  readonly activeTriggers: CircuitActiveTriggers;
  readonly cooldownUntil: string | null;
  readonly remainingCooldownSeconds: number;
  readonly canaryProgress: CircuitCanaryProgress;
  readonly metricsSnapshot: CircuitMetricsSnapshot;
  readonly stateSnapshot: EndpointCircuitBreakerState;
  readonly advisorySummary: string;
  readonly recommendedActions: readonly string[];
}

export const DEFAULT_CIRCUIT_BREAKER_POLICY: CircuitBreakerPolicyConfig = {
  consecutiveFailuresThreshold: 5,
  burnRateTripThreshold: 14.4,
  p95LatencyThresholdMs: 1500,
  p95BreachConsecutiveWindows: 2,
  openCooldownSeconds: 60,
  p95BreachCooldownSeconds: 90,
  halfOpenCanaryMaxProbes: 5,
  halfOpenRecoveryRatio: 0.8,
  halfOpenTrafficRatio: 0.1,
  countDegradedAsSuccessInHalfOpen: false,
};

interface ResolvedMetrics {
  readonly consecutiveFailures: number;
  readonly burnRate: number;
  readonly p95LatencyMs: number;
  readonly isBurnFiring: boolean;
}

/**
 * Servicio de Dominio SRE que actúa como asesor con estado de Circuit Breaker por endpoint
 * (`CLOSED | OPEN | HALF_OPEN`). Evalúa tres vectores de disparo independientes:
 * 1. Racha de fallos consecutivos de sondeo (`CONSECUTIVE_FAILURES`).
 * 2. Picos severos de consumo de Error Budget (`ERROR_BUDGET_BURN_SPIKE`).
 * 3. Brechas sostenidas de latencia p95 con cooldown dedicado (`P95_LATENCY_BREACH`).
 *
 * Tras expirar el enfriamiento en `OPEN`, transiciona a `HALF_OPEN` para validar recuperación
 * gradual mediante ratio mínimo de sondas canary exitosas.
 */
export class EndpointCircuitBreakerService {
  private readonly states: Map<string, EndpointCircuitBreakerState> = new Map();
  private readonly policy: CircuitBreakerPolicyConfig;

  constructor(policyOverrides?: Partial<CircuitBreakerPolicyConfig>) {
    this.policy = EndpointCircuitBreakerService.resolvePolicy(policyOverrides);
  }

  public static resolvePolicy(
    overrides?: Partial<CircuitBreakerPolicyConfig>
  ): CircuitBreakerPolicyConfig {
    const merged: CircuitBreakerPolicyConfig = {
      ...DEFAULT_CIRCUIT_BREAKER_POLICY,
      ...overrides,
    };

    if (!Number.isInteger(merged.consecutiveFailuresThreshold) || merged.consecutiveFailuresThreshold < 1) {
      throw new Error('consecutiveFailuresThreshold debe ser un entero >= 1');
    }
    if (!Number.isFinite(merged.burnRateTripThreshold) || merged.burnRateTripThreshold <= 0) {
      throw new Error('burnRateTripThreshold debe ser un número finito > 0');
    }
    if (!Number.isFinite(merged.p95LatencyThresholdMs) || merged.p95LatencyThresholdMs <= 0) {
      throw new Error('p95LatencyThresholdMs debe ser un número finito > 0');
    }
    if (!Number.isInteger(merged.p95BreachConsecutiveWindows) || merged.p95BreachConsecutiveWindows < 1) {
      throw new Error('p95BreachConsecutiveWindows debe ser un entero >= 1');
    }
    if (!Number.isFinite(merged.openCooldownSeconds) || merged.openCooldownSeconds <= 0) {
      throw new Error('openCooldownSeconds debe ser un número finito > 0');
    }
    if (!Number.isFinite(merged.p95BreachCooldownSeconds) || merged.p95BreachCooldownSeconds <= 0) {
      throw new Error('p95BreachCooldownSeconds debe ser un número finito > 0');
    }
    if (!Number.isInteger(merged.halfOpenCanaryMaxProbes) || merged.halfOpenCanaryMaxProbes < 1) {
      throw new Error('halfOpenCanaryMaxProbes debe ser un entero >= 1');
    }
    if (
      !Number.isFinite(merged.halfOpenRecoveryRatio) ||
      merged.halfOpenRecoveryRatio <= 0 ||
      merged.halfOpenRecoveryRatio > 1
    ) {
      throw new Error('halfOpenRecoveryRatio debe ubicarse en el rango (0, 1]');
    }
    if (
      !Number.isFinite(merged.halfOpenTrafficRatio) ||
      merged.halfOpenTrafficRatio <= 0 ||
      merged.halfOpenTrafficRatio > 1
    ) {
      throw new Error('halfOpenTrafficRatio debe ubicarse en el rango (0, 1]');
    }

    return Object.freeze(merged);
  }

  public static createInitialState(endpointId: string): EndpointCircuitBreakerState {
    const normalizedId = endpointId.trim();
    if (!normalizedId) {
      throw new Error('endpointId es obligatorio para inicializar el Circuit Breaker');
    }
    return {
      endpointId: normalizedId,
      state: 'CLOSED',
      tripReasons: Object.freeze([]),
      openedAt: null,
      cooldownUntil: null,
      halfOpenEnteredAt: null,
      lastEvaluatedAt: null,
      consecutiveP95BreachWindows: 0,
      canaryTotalProbes: 0,
      canarySuccessProbes: 0,
      canaryFailureProbes: 0,
      tripCount: 0,
      lastRecoveryAt: null,
    };
  }

  public static computeConsecutiveFailureStreak(checks: readonly HealthCheckResult[]): number {
    if (checks.length === 0) return 0;
    const chronological = [...checks].sort(
      (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
    );
    let streak = 0;
    for (let i = chronological.length - 1; i >= 0; i -= 1) {
      const check = chronological[i];
      if (!check || !check.isFailed()) {
        break;
      }
      streak += 1;
    }
    return streak;
  }

  public getPolicy(): CircuitBreakerPolicyConfig {
    return this.policy;
  }

  public getState(endpointId: string): EndpointCircuitBreakerState | undefined {
    return this.states.get(endpointId.trim());
  }

  public resetEndpoint(endpointId: string): void {
    this.states.delete(endpointId.trim());
  }

  public clearAll(): void {
    this.states.clear();
  }

  public forceState(
    endpointId: string,
    targetState: CircuitBreakerState,
    now: Date = new Date(),
    reason: CircuitTripReason = 'CONSECUTIVE_FAILURES'
  ): EndpointCircuitBreakerState {
    const id = endpointId.trim();
    const current = this.states.get(id) ?? EndpointCircuitBreakerService.createInitialState(id);
    const nowMs = now.getTime();
    let nextState: EndpointCircuitBreakerState;

    if (targetState === 'CLOSED') {
      nextState = {
        ...current,
        state: 'CLOSED',
        tripReasons: Object.freeze([]),
        openedAt: null,
        cooldownUntil: null,
        halfOpenEnteredAt: null,
        lastEvaluatedAt: now,
        consecutiveP95BreachWindows: 0,
        canaryTotalProbes: 0,
        canarySuccessProbes: 0,
        canaryFailureProbes: 0,
        lastRecoveryAt: now,
      };
    } else if (targetState === 'OPEN') {
      const cooldownSeconds =
        reason === 'P95_LATENCY_BREACH'
          ? Math.max(this.policy.openCooldownSeconds, this.policy.p95BreachCooldownSeconds)
          : this.policy.openCooldownSeconds;
      nextState = {
        ...current,
        state: 'OPEN',
        tripReasons: Object.freeze([reason]),
        openedAt: now,
        cooldownUntil: new Date(nowMs + cooldownSeconds * 1000),
        halfOpenEnteredAt: null,
        lastEvaluatedAt: now,
        canaryTotalProbes: 0,
        canarySuccessProbes: 0,
        canaryFailureProbes: 0,
        tripCount: current.tripCount + 1,
      };
    } else {
      nextState = {
        ...current,
        state: 'HALF_OPEN',
        tripReasons:
          current.tripReasons.length > 0 ? current.tripReasons : Object.freeze([reason]),
        cooldownUntil: null,
        halfOpenEnteredAt: now,
        lastEvaluatedAt: now,
        canaryTotalProbes: 0,
        canarySuccessProbes: 0,
        canaryFailureProbes: 0,
      };
    }

    this.states.set(id, nextState);
    return nextState;
  }

  public evaluate(input: CircuitBreakerTelemetryInput): CircuitBreakerDecision {
    const endpointId = input.endpointId.trim();
    if (!endpointId) {
      throw new Error('endpointId es obligatorio para evaluar el Circuit Breaker');
    }
    const current =
      this.states.get(endpointId) ??
      EndpointCircuitBreakerService.createInitialState(endpointId);

    const decision = EndpointCircuitBreakerService.evaluateTransition(
      current,
      input,
      this.policy
    );
    this.states.set(endpointId, decision.stateSnapshot);
    return decision;
  }

  public static evaluateTransition(
    current: EndpointCircuitBreakerState,
    input: CircuitBreakerTelemetryInput,
    policyInput?: Partial<CircuitBreakerPolicyConfig>
  ): CircuitBreakerDecision {
    const policy = EndpointCircuitBreakerService.resolvePolicy(policyInput);
    const now = input.now ?? new Date();
    const nowMs = now.getTime();
    if (!Number.isFinite(nowMs)) {
      throw new Error('La fecha de evaluación (now) del Circuit Breaker es inválida');
    }

    const metrics = EndpointCircuitBreakerService.resolveTelemetryMetrics(input);
    const previousState = current.state;

    if (previousState === 'OPEN') {
      return EndpointCircuitBreakerService.handleOpenState(
        current,
        input,
        metrics,
        policy,
        now
      );
    }

    if (previousState === 'HALF_OPEN') {
      return EndpointCircuitBreakerService.handleHalfOpenState(
        current,
        input,
        metrics,
        policy,
        now
      );
    }

    return EndpointCircuitBreakerService.handleClosedState(
      current,
      input,
      metrics,
      policy,
      now
    );
  }

  private static resolveTelemetryMetrics(
    input: CircuitBreakerTelemetryInput
  ): ResolvedMetrics {
    const checks = input.recentChecks ?? [];

    const consecutiveFailures =
      input.consecutiveFailures !== undefined
        ? Math.max(0, Math.floor(input.consecutiveFailures))
        : EndpointCircuitBreakerService.computeConsecutiveFailureStreak(checks);

    let burnRate = 0;
    let isBurnFiring = Boolean(input.isBurnFiring);

    if (input.burnReport) {
      isBurnFiring = input.burnReport.isFiring;
      const highestTier = input.burnReport.tiers.find(
        (t) => t.tier === input.burnReport?.highestFiringTier
      );
      if (highestTier) {
        burnRate = Math.max(
          highestTier.shortWindow.burnRate,
          highestTier.longWindow.burnRate
        );
      } else if (input.burnReport.tiers.length > 0) {
        burnRate = Math.max(
          ...input.burnReport.tiers.map((t) =>
            Math.max(t.shortWindow.burnRate, t.longWindow.burnRate)
          )
        );
      }
    }

    if (input.burnRate !== undefined && Number.isFinite(input.burnRate)) {
      burnRate = Math.max(0, input.burnRate);
    }

    let p95LatencyMs = 0;
    if (input.p95LatencyMs !== undefined && Number.isFinite(input.p95LatencyMs)) {
      p95LatencyMs = Math.max(0, input.p95LatencyMs);
    } else if (checks.length > 0) {
      const analytics = new LatencyAnalyticsService();
      const samples = LatencyAnalyticsService.fromHealthChecks(checks);
      p95LatencyMs = analytics.analyze(samples).distribution.p95Ms;
    }

    return {
      consecutiveFailures,
      burnRate: Number(burnRate.toFixed(2)),
      p95LatencyMs: Number(p95LatencyMs.toFixed(2)),
      isBurnFiring,
    };
  }

  private static handleClosedState(
    current: EndpointCircuitBreakerState,
    input: CircuitBreakerTelemetryInput,
    metrics: ResolvedMetrics,
    policy: CircuitBreakerPolicyConfig,
    now: Date
  ): CircuitBreakerDecision {
    if (input.inMaintenanceWindow) {
      const nextState: EndpointCircuitBreakerState = {
        ...current,
        lastEvaluatedAt: now,
      };
      return EndpointCircuitBreakerService.buildDecision({
        previousState: current.state,
        nextState,
        action: 'SUPPRESSED_BY_MAINTENANCE',
        activeTriggers: {
          consecutiveFailuresBreached: false,
          burnRateBreached: false,
          p95LatencyBreached: false,
        },
        metrics: {
          ...metrics,
          consecutiveP95BreachWindows: current.consecutiveP95BreachWindows,
        },
        policy,
        now,
        advisorySummary:
          'Ventana de mantenimiento activa: evaluación de disparo de Circuit Breaker suprimida.',
        recommendedActions: [
          'Mantener tráfico sujeto al plan de mantenimiento programado.',
        ],
      });
    }

    const consecutiveFailuresBreached =
      metrics.consecutiveFailures >= policy.consecutiveFailuresThreshold;
    const burnRateBreached =
      metrics.burnRate >= policy.burnRateTripThreshold ||
      (metrics.isBurnFiring &&
        input.burnRate === undefined &&
        input.burnReport === undefined);

    const p95OverThreshold = metrics.p95LatencyMs > policy.p95LatencyThresholdMs;
    const nextP95Windows = p95OverThreshold ? current.consecutiveP95BreachWindows + 1 : 0;
    const p95LatencyBreached = nextP95Windows >= policy.p95BreachConsecutiveWindows;

    const activeTriggers: CircuitActiveTriggers = {
      consecutiveFailuresBreached,
      burnRateBreached,
      p95LatencyBreached,
    };

    const tripReasons: CircuitTripReason[] = [];
    if (consecutiveFailuresBreached) tripReasons.push('CONSECUTIVE_FAILURES');
    if (burnRateBreached) tripReasons.push('ERROR_BUDGET_BURN_SPIKE');
    if (p95LatencyBreached) tripReasons.push('P95_LATENCY_BREACH');

    if (tripReasons.length > 0) {
      const cooldownSeconds = p95LatencyBreached
        ? Math.max(policy.openCooldownSeconds, policy.p95BreachCooldownSeconds)
        : policy.openCooldownSeconds;
      const cooldownUntil = new Date(now.getTime() + cooldownSeconds * 1000);

      const nextState: EndpointCircuitBreakerState = {
        ...current,
        state: 'OPEN',
        tripReasons: Object.freeze(tripReasons),
        openedAt: now,
        cooldownUntil,
        halfOpenEnteredAt: null,
        lastEvaluatedAt: now,
        consecutiveP95BreachWindows: nextP95Windows,
        canaryTotalProbes: 0,
        canarySuccessProbes: 0,
        canaryFailureProbes: 0,
        tripCount: current.tripCount + 1,
      };

      const recommendedActions = [
        `Abrir circuito durante ${cooldownSeconds}s y desviar tráfico hacia fallback o POP secundario.`,
      ];
      if (consecutiveFailuresBreached) {
        recommendedActions.push(
          `Inspeccionar errores consecutivos (${metrics.consecutiveFailures}/${policy.consecutiveFailuresThreshold}) en upstream.`
        );
      }
      if (burnRateBreached) {
        recommendedActions.push(
          `Mitigar fuga acelerada de Error Budget (burn-rate ${metrics.burnRate}x >= ${policy.burnRateTripThreshold}x).`
        );
      }
      if (p95LatencyBreached) {
        recommendedActions.push(
          `Aplicar enfriamiento por latencia p95 (${metrics.p95LatencyMs}ms > ${policy.p95LatencyThresholdMs}ms durante ${nextP95Windows} ventanas).`
        );
      }

      return EndpointCircuitBreakerService.buildDecision({
        previousState: current.state,
        nextState,
        action: 'TRIP_OPEN',
        activeTriggers,
        metrics: { ...metrics, consecutiveP95BreachWindows: nextP95Windows },
        policy,
        now,
        advisorySummary: `Circuito ABIERTO para ${current.endpointId} por [${tripReasons.join(', ')}]. Cooldown de ${cooldownSeconds}s hasta prueba canary.`,
        recommendedActions,
      });
    }

    const nextState: EndpointCircuitBreakerState = {
      ...current,
      state: 'CLOSED',
      tripReasons: Object.freeze([]),
      lastEvaluatedAt: now,
      consecutiveP95BreachWindows: nextP95Windows,
    };

    const recommendedActions: string[] = [];
    if (p95OverThreshold) {
      recommendedActions.push(
        `Vigilar latencia p95 elevada (${metrics.p95LatencyMs}ms > ${policy.p95LatencyThresholdMs}ms; ventana ${nextP95Windows}/${policy.p95BreachConsecutiveWindows}).`
      );
    } else {
      recommendedActions.push('Operación nominal en estado CLOSED; mantener sondeo estándar.');
    }

    return EndpointCircuitBreakerService.buildDecision({
      previousState: current.state,
      nextState,
      action: 'REMAIN_CLOSED',
      activeTriggers,
      metrics: { ...metrics, consecutiveP95BreachWindows: nextP95Windows },
      policy,
      now,
      advisorySummary: p95OverThreshold
        ? `Circuito CLOSED con advertencia de p95 (${nextP95Windows}/${policy.p95BreachConsecutiveWindows} ventanas sobre umbral).`
        : `Circuito CLOSED saludable para ${current.endpointId}.`,
      recommendedActions,
    });
  }

  private static handleOpenState(
    current: EndpointCircuitBreakerState,
    input: CircuitBreakerTelemetryInput,
    metrics: ResolvedMetrics,
    policy: CircuitBreakerPolicyConfig,
    now: Date
  ): CircuitBreakerDecision {
    const cooldownMs = current.cooldownUntil?.getTime() ?? 0;
    const nowMs = now.getTime();

    if (nowMs < cooldownMs) {
      const remainingSeconds = Math.ceil((cooldownMs - nowMs) / 1000);
      const nextState: EndpointCircuitBreakerState = {
        ...current,
        lastEvaluatedAt: now,
      };
      return EndpointCircuitBreakerService.buildDecision({
        previousState: current.state,
        nextState,
        action: 'REMAIN_OPEN',
        activeTriggers: {
          consecutiveFailuresBreached: current.tripReasons.includes('CONSECUTIVE_FAILURES'),
          burnRateBreached: current.tripReasons.includes('ERROR_BUDGET_BURN_SPIKE'),
          p95LatencyBreached: current.tripReasons.includes('P95_LATENCY_BREACH'),
        },
        metrics: {
          ...metrics,
          consecutiveP95BreachWindows: current.consecutiveP95BreachWindows,
        },
        policy,
        now,
        advisorySummary: `Circuito OPEN en enfriamiento (${remainingSeconds}s restantes). Tráfico bloqueado para proteger upstream.`,
        recommendedActions: [
          `Esperar ${remainingSeconds}s antes de habilitar tráfico canary en HALF_OPEN.`,
          'Mantener ruta de contingencia o respuesta degradada cacheada.',
        ],
      });
    }

    const halfOpenState: EndpointCircuitBreakerState = {
      ...current,
      state: 'HALF_OPEN',
      cooldownUntil: null,
      halfOpenEnteredAt: now,
      lastEvaluatedAt: now,
      consecutiveP95BreachWindows: 0,
      canaryTotalProbes: 0,
      canarySuccessProbes: 0,
      canaryFailureProbes: 0,
    };

    if (input.canaryProbeOutcomes && input.canaryProbeOutcomes.length > 0) {
      return EndpointCircuitBreakerService.evaluateHalfOpenCanaries(
        current.state,
        halfOpenState,
        input.canaryProbeOutcomes,
        metrics,
        policy,
        now
      );
    }

    return EndpointCircuitBreakerService.buildDecision({
      previousState: current.state,
      nextState: halfOpenState,
      action: 'TRANSITION_HALF_OPEN',
      activeTriggers: {
        consecutiveFailuresBreached: false,
        burnRateBreached: false,
        p95LatencyBreached: false,
      },
      metrics: { ...metrics, consecutiveP95BreachWindows: 0 },
      policy,
      now,
      advisorySummary: `Cooldown expirado: circuito en HALF_OPEN habilitando ${(policy.halfOpenTrafficRatio * 100).toFixed(0)}% de tráfico canary (0/${policy.halfOpenCanaryMaxProbes} sondas).`,
      recommendedActions: [
        `Ejecutar hasta ${policy.halfOpenCanaryMaxProbes} sondas canary con ratio mínimo de recuperación ${(policy.halfOpenRecoveryRatio * 100).toFixed(0)}%.`,
      ],
    });
  }

  private static handleHalfOpenState(
    current: EndpointCircuitBreakerState,
    input: CircuitBreakerTelemetryInput,
    metrics: ResolvedMetrics,
    policy: CircuitBreakerPolicyConfig,
    now: Date
  ): CircuitBreakerDecision {
    const outcomes = EndpointCircuitBreakerService.extractHalfOpenOutcomes(
      current,
      input
    );

    if (outcomes.length === 0) {
      const nextState: EndpointCircuitBreakerState = {
        ...current,
        lastEvaluatedAt: now,
      };
      return EndpointCircuitBreakerService.buildDecision({
        previousState: current.state,
        nextState,
        action: 'PROBE_HALF_OPEN',
        activeTriggers: {
          consecutiveFailuresBreached: false,
          burnRateBreached: false,
          p95LatencyBreached: false,
        },
        metrics: {
          ...metrics,
          consecutiveP95BreachWindows: current.consecutiveP95BreachWindows,
        },
        policy,
        now,
        advisorySummary: `Circuito HALF_OPEN esperando sondas canary (${current.canarySuccessProbes}/${current.canaryTotalProbes} exitosas de ${policy.halfOpenCanaryMaxProbes}).`,
        recommendedActions: [
          `Continuar monitoreo canary hasta completar ${policy.halfOpenCanaryMaxProbes} muestras.`,
        ],
      });
    }

    return EndpointCircuitBreakerService.evaluateHalfOpenCanaries(
      current.state,
      current,
      outcomes,
      metrics,
      policy,
      now
    );
  }

  private static extractHalfOpenOutcomes(
    current: EndpointCircuitBreakerState,
    input: CircuitBreakerTelemetryInput
  ): CircuitProbeOutcome[] {
    if (input.canaryProbeOutcomes && input.canaryProbeOutcomes.length > 0) {
      return [...input.canaryProbeOutcomes];
    }

    if (input.latestProbeStatus !== undefined) {
      return [input.latestProbeStatus];
    }

    if (input.recentChecks && input.recentChecks.length > 0) {
      const enteredMs = current.halfOpenEnteredAt?.getTime() ?? 0;
      const lastEvalMs = current.lastEvaluatedAt?.getTime() ?? enteredMs;
      const newChecks = [...input.recentChecks]
        .filter((c) => c.timestamp.getTime() > lastEvalMs)
        .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

      return newChecks.map((c) => {
        if (c.isFailed()) return 'DOWN';
        if (c.isDegraded()) return 'DEGRADED';
        return 'HEALTHY';
      });
    }

    return [];
  }

  private static evaluateHalfOpenCanaries(
    originalPreviousState: CircuitBreakerState,
    baseState: EndpointCircuitBreakerState,
    outcomes: readonly CircuitProbeOutcome[],
    metrics: ResolvedMetrics,
    policy: CircuitBreakerPolicyConfig,
    now: Date
  ): CircuitBreakerDecision {
    let total = baseState.canaryTotalProbes;
    let successes = baseState.canarySuccessProbes;
    let failures = baseState.canaryFailureProbes;

    for (const rawOutcome of outcomes) {
      const vo = HealthStatusVo.fromString(rawOutcome);
      const isCanarySuccess =
        vo.isHealthy() ||
        (policy.countDegradedAsSuccessInHalfOpen && vo.isDegraded());

      total += 1;
      if (isCanarySuccess) {
        successes += 1;
      } else {
        failures += 1;
      }

      const remainingSlots = Math.max(0, policy.halfOpenCanaryMaxProbes - total);
      const maxAchievableRatio =
        (successes + remainingSlots) / policy.halfOpenCanaryMaxProbes;

      if (maxAchievableRatio < policy.halfOpenRecoveryRatio) {
        const reopenCooldownSeconds = baseState.tripReasons.includes('P95_LATENCY_BREACH')
          ? Math.max(policy.openCooldownSeconds, policy.p95BreachCooldownSeconds)
          : policy.openCooldownSeconds;
        const cooldownUntil = new Date(now.getTime() + reopenCooldownSeconds * 1000);

        const reopenedState: EndpointCircuitBreakerState = {
          ...baseState,
          state: 'OPEN',
          openedAt: now,
          cooldownUntil,
          halfOpenEnteredAt: null,
          lastEvaluatedAt: now,
          canaryTotalProbes: total,
          canarySuccessProbes: successes,
          canaryFailureProbes: failures,
          tripCount: baseState.tripCount + 1,
        };

        return EndpointCircuitBreakerService.buildDecision({
          previousState: originalPreviousState,
          nextState: reopenedState,
          action: 'REOPEN_FROM_HALF_OPEN',
          activeTriggers: {
            consecutiveFailuresBreached: true,
            burnRateBreached: false,
            p95LatencyBreached: false,
          },
          metrics: { ...metrics, consecutiveP95BreachWindows: 0 },
          policy,
          now,
          advisorySummary: `Canary fallido en HALF_OPEN (${successes}/${total} exitosas; máximo alcanzable ${(maxAchievableRatio * 100).toFixed(0)}% < ${(policy.halfOpenRecoveryRatio * 100).toFixed(0)}%). Reabriendo circuito por ${reopenCooldownSeconds}s.`,
          recommendedActions: [
            `Abortar restauración de tráfico y mantener circuito OPEN por ${reopenCooldownSeconds}s adicionales.`,
            'Validar salud del servicio antes de la siguiente ventana canary.',
          ],
        });
      }

      if (total >= policy.halfOpenCanaryMaxProbes) {
        const achievedRatio = successes / total;
        if (achievedRatio >= policy.halfOpenRecoveryRatio) {
          const recoveredState: EndpointCircuitBreakerState = {
            ...baseState,
            state: 'CLOSED',
            tripReasons: Object.freeze([]),
            openedAt: null,
            cooldownUntil: null,
            halfOpenEnteredAt: null,
            lastEvaluatedAt: now,
            consecutiveP95BreachWindows: 0,
            canaryTotalProbes: total,
            canarySuccessProbes: successes,
            canaryFailureProbes: failures,
            lastRecoveryAt: now,
          };

          return EndpointCircuitBreakerService.buildDecision({
            previousState: originalPreviousState,
            nextState: recoveredState,
            action: 'RECOVER_CLOSED',
            activeTriggers: {
              consecutiveFailuresBreached: false,
              burnRateBreached: false,
              p95LatencyBreached: false,
            },
            metrics: { ...metrics, consecutiveP95BreachWindows: 0 },
            policy,
            now,
            advisorySummary: `Recuperación canary validada (${successes}/${total} = ${(achievedRatio * 100).toFixed(1)}% >= ${(policy.halfOpenRecoveryRatio * 100).toFixed(1)}%). Circuito restaurado a CLOSED.`,
            recommendedActions: [
              'Restaurar 100% del tráfico productivo y limpiar contadores de disparo.',
            ],
          });
        }
      }
    }

    const probingState: EndpointCircuitBreakerState = {
      ...baseState,
      state: 'HALF_OPEN',
      lastEvaluatedAt: now,
      canaryTotalProbes: total,
      canarySuccessProbes: successes,
      canaryFailureProbes: failures,
    };

    const currentRatio = total > 0 ? successes / total : 0;

    return EndpointCircuitBreakerService.buildDecision({
      previousState: originalPreviousState,
      nextState: probingState,
      action: 'PROBE_HALF_OPEN',
      activeTriggers: {
        consecutiveFailuresBreached: false,
        burnRateBreached: false,
        p95LatencyBreached: false,
      },
      metrics: { ...metrics, consecutiveP95BreachWindows: 0 },
      policy,
      now,
      advisorySummary: `Validación canary en curso (${successes}/${total} exitosas, ratio actual ${(currentRatio * 100).toFixed(1)}%, meta ${policy.halfOpenCanaryMaxProbes} sondas).`,
      recommendedActions: [
        `Completar ${policy.halfOpenCanaryMaxProbes - total} sondas canary restantes manteniendo tasa >= ${(policy.halfOpenRecoveryRatio * 100).toFixed(0)}%.`,
      ],
    });
  }

  private static buildDecision(params: {
    previousState: CircuitBreakerState;
    nextState: EndpointCircuitBreakerState;
    action: CircuitTransitionAction;
    activeTriggers: CircuitActiveTriggers;
    metrics: ResolvedMetrics & { consecutiveP95BreachWindows: number };
    policy: CircuitBreakerPolicyConfig;
    now: Date;
    advisorySummary: string;
    recommendedActions: readonly string[];
  }): CircuitBreakerDecision {
    const {
      previousState,
      nextState,
      action,
      activeTriggers,
      metrics,
      policy,
      now,
      advisorySummary,
      recommendedActions,
    } = params;

    const allowTraffic = nextState.state !== 'OPEN';
    const trafficAllocationRatio =
      nextState.state === 'CLOSED'
        ? 1
        : nextState.state === 'HALF_OPEN'
          ? policy.halfOpenTrafficRatio
          : 0;

    const cooldownUntilMs = nextState.cooldownUntil?.getTime() ?? null;
    const remainingCooldownSeconds =
      nextState.state === 'OPEN' && cooldownUntilMs !== null
        ? Math.max(0, Math.ceil((cooldownUntilMs - now.getTime()) / 1000))
        : 0;

    const currentRecoveryRatio =
      nextState.canaryTotalProbes > 0
        ? Number((nextState.canarySuccessProbes / nextState.canaryTotalProbes).toFixed(3))
        : 0;

    return {
      endpointId: nextState.endpointId,
      evaluatedAt: now.toISOString(),
      previousState,
      state: nextState.state,
      action,
      allowTraffic,
      trafficAllocationRatio,
      tripReasons: nextState.tripReasons,
      activeTriggers,
      cooldownUntil: nextState.cooldownUntil ? nextState.cooldownUntil.toISOString() : null,
      remainingCooldownSeconds,
      canaryProgress: {
        totalProbes: nextState.canaryTotalProbes,
        targetProbes: policy.halfOpenCanaryMaxProbes,
        successProbes: nextState.canarySuccessProbes,
        failureProbes: nextState.canaryFailureProbes,
        currentRecoveryRatio,
        requiredRecoveryRatio: policy.halfOpenRecoveryRatio,
      },
      metricsSnapshot: {
        consecutiveFailures: metrics.consecutiveFailures,
        burnRate: metrics.burnRate,
        p95LatencyMs: metrics.p95LatencyMs,
        consecutiveP95BreachWindows: metrics.consecutiveP95BreachWindows,
      },
      stateSnapshot: nextState,
      advisorySummary,
      recommendedActions: Object.freeze([...recommendedActions]),
    };
  }
}
