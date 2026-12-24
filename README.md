# ⚡ PulseTrack — Production-Grade API Observability & Telemetry Engine

[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue.svg?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Next.js](https://img.shields.io/badge/Next.js-15-black.svg?logo=next.js&logoColor=white)](https://nextjs.org/)
[![Drizzle ORM](https://img.shields.io/badge/Drizzle_ORM-SQLite-orange.svg?logo=sqlite&logoColor=white)](https://orm.drizzle.team/)
[![Vitest](https://img.shields.io/badge/Vitest-333_tests_passed-green.svg?logo=vitest&logoColor=white)](https://vitest.dev/)
[![Playwright](https://img.shields.io/badge/Playwright-E2E_%26_A11y-45ba4b.svg?logo=playwright&logoColor=white)](https://playwright.dev/)
[![WCAG 2.1 AA](https://img.shields.io/badge/A11y-WCAG_2.1_AA_Compliant-blueviolet.svg)](https://www.w3.org/WAI/WCAG21/quickref/)

**PulseTrack** is a high-precision observability and continuous HTTP/gRPC endpoint monitoring platform. Designed under strict **Clean Architecture** principles, it combines a low-level socket telemetry probing engine with an accessible reactive UI and a multi-channel alert dispatcher featuring exponential backoff with full jitter.

---

## 🏛️ Clean Architecture & System Structure

The system enforces strict separation of concerns across Domain, Use Cases, Infrastructure, and Presentation, completely decoupling business logic from external technologies:

```mermaid
graph TD
    subgraph Presentation ["Outer Layers: Presentation & API"]
        UI[Next.js 15 App Router & Dashboard]
        Components[Animated Badges & SVG Latency Sparklines]
        API[REST API /api/topology, /api/incidents/correlate, /api/endpoints/:id/multi-region, /api/endpoints/:id/sla-report, /api/endpoints/:id/anomalies, /api/endpoints/:id/canary-gate, /api/endpoints/:id/capacity-forecast, /api/endpoints/:id/alert-fatigue, /api/endpoints/:id/probe-schedule, /api/endpoints/:id/release-freeze, /api/maintenance & SSE]
    end

    subgraph UseCases ["Use Cases (Application)"]
        ProbeUseCase[ExecuteProbeUseCase & ScheduleMaintenanceWindowUseCase]
        TopologyUseCase[ManageServiceTopologyUseCase & CorrelateActiveIncidentsUseCase]
        ReliabilityUseCase[AnalyzeEndpointReliability, AnalyzeAlertFatigue, ComputeProbeSchedule, EvaluateReleaseFreeze, ForecastEndpointCapacity, EvaluateEndpointSloBurn, GenerateSlaScorecard, DetectLatencyAnomalies, EvaluateCanaryRelease & EvaluateEscalationPolicy]
    end

    subgraph Domain ["Domain Core"]
        Entities[Endpoint, HealthCheck, Incident, ServiceDependency, MaintenanceWindow]
        Services[TopologyService, IncidentCorrelationService, EscalationPolicyService, CanaryReleaseGateService, CapacityForecastService, AlertFatigueService, ProbeBudgetSchedulerService, ReleaseFreezePolicyService, MultiRegionQuorum, CircuitBreakerService, SlaExecutiveReport, LatencyAnomalyService, MaintenanceAdvisor, SLO]
        DomainPorts[IEndpointRepository, IServiceDependencyRepository, IProberEngine, INotifierPort]
    end

    subgraph Infrastructure ["Infrastructure & Adapters"]
        DrizzleRepo[(Drizzle ORM + LibSQL SQLite)]
        ProberEngine[HttpProberEngine & Socket Diagnostics]
        Notifiers[Slack, Discord & Webhook Agents + Exponential Backoff]
    end

    UI --> UseCases
    API --> UseCases
    UseCases --> Domain
    Infrastructure -.->|Implements Ports| Domain
    UseCases --> Infrastructure
```

---

## ✨ Key Features

### 1. 🔍 Low-Level Socket Telemetry & RED Metrics
- Precision timing across network connection phases:
  - **DNS Lookup** (`dnsLookupMs`)
  - **TCP Handshake** (`tcpConnectMs`)
  - **TLS Negotiation** (`tlsHandshakeMs`)
  - **Time to First Byte** (`ttfbMs`)
  - **Content Transfer** (`contentTransferMs`)
- Granular network failure detection: `ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT`, and SSL/TLS certificate expiration tracking with remaining days calculation.

### 2. 🔀 State Transition Detector with Anti-Noise Filtering
- Real-time status classification: `OPERATIONAL`, `DEGRADED`, `DOWN`.
- Configurable consecutive-failure threshold to prevent false positives from transient network blips.
- Automatic incident creation and resolution with duration and severity calculation (`MINOR`, `MAJOR`, `CRITICAL`).

### 3. 📢 Multi-Channel Dispatch with Exponential Backoff & Jitter
- Native integration with **Slack Incoming Webhooks**, **Discord Webhooks**, and generic HTTP endpoints.
- **Exponential Backoff with Full Jitter** algorithm:
  $$\text{Delay} = \min(\text{InitialDelay} \times \text{Factor}^{\text{Attempt} - 1}, \text{MaxDelay}) + \text{Jitter}$$
- Distinguishes transient errors (HTTP 429, 5xx, network drops) from permanent configuration errors (HTTP 400, 401, 403, 404) to avoid pointless retries.

### 4. 🎨 Reactive UI & Accessibility (WCAG 2.1 AA)
- Modular components:
  - `<StatusBadge />`: Animated status badges (`animate-ping`) with semantic labels for screen readers.
  - `<LatencySparkline />`: Lightweight SVG vector charts with gradients, SLA threshold lines, and descriptive tooltips.
  - `<ServiceStatusCard />`: Cards with detailed socket connection breakdowns and latency percentiles (`p50`, `p95`, `p99`).
  - `<RegisterEndpointModal />`: Accessible form with URL validation and full keyboard support (`Escape`, tab navigation).
- **100% WCAG 2.1 AA compliance** verified with `@axe-core/playwright`.

---

## 🛡️ SRE Error Budgets, Multi-Burn-Rate, Automated Postmortems & Blast Radius

PulseTrack incorporates advanced Site Reliability Engineering (SRE) capabilities aligned with Google Cloud SRE guidelines:

- **Multi-Window Multi-Burn-Rate SLO Engine:** Simultaneous evaluation of short windows (fast alerting on severe degradations) and long windows (proactive detection of gradual error-budget burn).
- **Incident Coalescence & Anti-Flapping Hysteresis:** Merges intermittent micro-outages and suppresses cascading alerts during flapping windows.
- **Maintenance Windows & Probe Suppression:** Accurate exclusion of scheduled degradations from availability, MTTD, and MTTR calculations, plus automatic suppression of incident creation/escalation and alerts in `ExecuteProbeUseCase` during active windows backed by `DrizzleMaintenanceWindowRepository`.
- **Maintenance Schedule Advisor:** Pre-save collision auditing (`DIRECT_OVERLAP`, `WILDCARD_OVERLAP`, `ADJACENT_WINDOW`), automatic loading of persisted topology in `ScheduleMaintenanceWindowUseCase` to detect uncovered downstream dependencies (with optional `rejectOnUncoveredDownstream` guard), and monthly Error Budget protection estimates.
- **Automated SRE Postmortem Generator:** Structured postmortem export featuring root-cause analysis, event timeline, and SLA service credit evaluation.
- **Persistent Service Dependency Topology & Live Blast Radius (`/api/topology`):** Relational persistence of the dependency DAG (`service_dependencies` via `DrizzleServiceDependencyRepository`), pre-save cycle detection (`ManageServiceTopologyUseCase`), serial vs. redundant composite availability calculation with fallbacks, Single Point of Failure (SPOF) detection, and live Blast Radius simulation (`GET /api/topology?simulateFailure=<endpointId>`).
- **Topology-Aware Incident Root-Cause Correlation (`/api/incidents/correlate`):** `IncidentCorrelationService` and `CorrelateActiveIncidentsUseCase` cross-reference concurrent incidents against the persisted dependency graph to separate upstream root causes from cascading symptoms (`HARD_CASCADE`, `DEGRADED_FALLBACK`, `SOFT_DEGRADATION`), with probe-jitter tolerance, causal confidence scoring, and alert noise reduction metrics.
- **Multi-Region Quorum Consensus & Geographic Drift (`/api/endpoints/[id]/multi-region`):** `MultiRegionQuorumService` evaluates regional snapshots (`OPERATIONAL`, `DEGRADED`, `DOWN`) via configurable quorum (`quorumRatio`, default `0.6`) to distinguish true global outages (`GLOBAL_OUTAGE`, `GLOBAL_DEGRADATION`) from isolated POP/ISP failures (`REGIONAL_PARTIAL_OUTAGE` or localized degradation), suppressing single-region false alarms to global SRE on-call; identifies the `healthiestEdgePop`, degraded regions, latency dispersion ratio (`maxLatencyMs / minLatencyMs`), and robust MAD geographic outliers, enriching `/api/endpoints/[id]/multi-region` with backwards-compatible `quorumAnalysis`.
- **Stateful SRE Circuit Breaker Advisor:** `EndpointCircuitBreakerService` (`CLOSED | OPEN | HALF_OPEN`) evaluates consecutive failure streaks, accelerated Error Budget `burnRate` spikes, and sustained `p95` latency breaches with dedicated cooldown windows, suppresses trips during active maintenance, and validates gradual recovery via minimum canary probe ratios in `HALF_OPEN`.
- **Executive Monthly SLA Compliance Certificates (`/api/endpoints/[id]/sla-report`):** `SlaExecutiveReportService` and `GenerateSlaScorecardUseCase` compose `IncidentReliabilityService` and `LatencyAnalyticsService` over persisted repositories to issue monthly SLA certificates with maintenance-adjusted uptime, MTTD/MTTA/MTTR/MTBF KPIs, Apdex and `p95` tiering, tiered contractual credit calculation (10% / 25% / 50% or custom), and executive JSON/Markdown export (`GET /api/endpoints/[id]/sla-report?format=markdown`).
- **On-Call Escalation & Alert Routing Policy Engine:** `EscalationPolicyService` and `EvaluateEscalationPolicyUseCase` (`evaluateActiveFleet` and per-incident/endpoint evaluation) with multi-tier escalation ladders, `ackTimeoutMinutes` progression, IANA timezone & DST-aware on-call rotations (`DAILY`, `WEEKLY`, `CUSTOM_HOURS`, and *follow-the-sun* windows), `quietHours` evaluation with *break-glass* override on `CRITICAL` severity, deferral (`DEFER_TO_NEXT_TIER`) or async downgrade (`DOWNGRADE_TO_ASYNC`), ACK/maintenance/cooldown suppression, and a deterministic `auditTrail`.
- **Latency Anomaly & Regression Detector (`/api/endpoints/[id]/anomalies`):** `LatencyAnomalyService` and `DetectLatencyAnomaliesUseCase` evaluate probe time-series using EWMA smoothing (`ewmaAlpha`, trend classification, sustained-shift verification), robust Modified Z-Score (MAD with zero-MAD self-masking protection) and Tukey IQR fence outlier detection with dominant socket-phase attribution, `p95`/`p99` tail regression against historical baseline windows (automatic ratio split, `baselineSplitTimestamp`, or explicit `baselineFrom`/`baselineTo` ranges), optional `sloTargetP95Ms` breach tracking, and multi-signal `degradationSeverity` (`NONE`–`CRITICAL`) + `confidenceScore` (`0–100`).
- **Canary Rollout & SLO Release Gate (`POST /api/endpoints/[id]/canary-gate`):** `CanaryReleaseGateService` and `EvaluateCanaryReleaseUseCase` evaluate candidate release telemetry (from persisted probe windows or inline CI samples) against historical baselines across error-rate delta and failure ceilings, `p95`/`p99` tail latency regression ratios (with `LatencyAnomalyService` corroboration), open `CRITICAL`/`WARNING` incident freezes, active maintenance window suppression, and `SloCalculatorService` error-budget guards, producing a weighted Canary Health Score (`0–100`), a deterministic `PROMOTE | HOLD | ROLLBACK` verdict, and structured audit reasons.
- **Capacity Headroom & SLO Exhaustion Forecast Engine (`GET /api/endpoints/[id]/capacity-forecast`):** `CapacityForecastService` and `ForecastEndpointCapacityUseCase` aggregate historical probe telemetry into fixed time buckets (mean, `p95`, error rate), run Ordinary Least Squares (OLS) linear regression (`slopePerHour`, `rSquared`, `improving | stable | degrading`), project `p95` latency and error rates across configurable horizons, compute `hoursToLatencySaturation`, `latencyHeadroomRatio`, and `hoursToBudgetExhaustion`, classify risk (`healthy | watch | warning | critical`), and return prioritized SRE capacity recommendations.
- **Alert Noise & Fatigue Auditor (`GET /api/endpoints/[id]/alert-fatigue`):** `AlertFatigueService` and `AnalyzeAlertFatigueUseCase` audit endpoint probe history and incident records over configurable lookback windows (`windowHours`, default `168`h / 7 days) across four SRE noise dimensions: sliding-window UP↔DOWN flapping (`flapWindowMinutes`, `flappingIndex`, disjoint episode tracking), short-lived transient self-healing incident ratio (`transientThresholdSeconds`, unacknowledged auto-resolutions), alert storm / burst clustering (`burstWindowMinutes`, `stormClusterCount`, `maxBurstSize`), and off-hours / night-page burden (configurable quiet hours & timezone offset, default `22:00`–`07:00` UTC), producing a `0–100` Composite Fatigue Score, status tier (`healthy | elevated | fatigued | burnout_risk`), and prioritized remediation settings (`minConsecutiveFailures`, `cooldownSeconds`, deduplication windows, flapping suppression, quiet-hours routing).
- **Dynamic Probe Jitter & Rate-Budget Optimizer (`GET /api/endpoints/[id]/probe-schedule`):** `ProbeBudgetSchedulerService` and `ComputeProbeScheduleUseCase` compute deterministic stratified multi-region / multi-shard jitter dispersion and co-hosted endpoint phase staggering to eliminate thundering-herd probe spikes, enforce per-host RPS and hourly probe rate-budget caps (`maxHostRps`, `maxHostProbesPerHour`) via priority-weighted water-filling clamping, dynamically tighten cadence under open incidents (`INCIDENT_TIGHTENED`) or accelerated SLO burn-rate alerts (`BURN_RATE_TIGHTENED`), apply backoff relaxation under `OPEN` circuit breakers (`CIRCUIT_OPEN_BACKOFF`) or maintenance suppression (`MAINTENANCE_BACKOFF`), and report quantitative burst-reduction and inter-probe gap metrics.
- **SLO Error-Budget Deployment Freeze Policy Engine (`GET /api/endpoints/[id]/release-freeze`):** `ReleaseFreezePolicyService` and `EvaluateReleaseFreezeUseCase` compose `SloCalculatorService`, `MultiWindowBurnRateEvaluator`, `EndpointCircuitBreakerService`, open incident severity counts (`CRITICAL`, `MAJOR`, `MINOR`), and active maintenance suppression to issue deterministic deployment postures (`ALLOW | CANARY_ONLY | FREEZE`) across risk tiers (`STANDARD`, `HIGH_RISK`, `EMERGENCY_HOTFIX`), project multi-window error-budget exhaustion and rolling-window unfreeze ETAs (`estimatedUnfreezeEtaMinutes`), enforce `emergencyHotfixOverride` canary gating with required approval roles (`SRE_ON_CALL`, `SERVICE_OWNER`, `INCIDENT_COMMANDER`, `ENGINEERING_DIRECTOR`), and expose query parameters (`windowHours`, `tier`, `minRemainingBudgetPct`, `emergencyHotfixOverride`, `nowIso`) with deterministic rationale codes.

---

## 🚀 Getting Started

### Prerequisites
- Node.js 18+
- npm / pnpm

### Installation
```bash
# Clone and enter the project directory
cd pulsetrack

# Install dependencies
npm install
```

### Running Tests
```bash
# Run unit and integration test suite (Vitest)
npm test

# Strict TypeScript static type checking (0 errors)
npm run typecheck

# Run E2E and accessibility audit with Playwright and axe-core
npm run test:e2e
```

### Development Mode
```bash
npm run dev
# Open http://localhost:3000 in your browser
```

---

## 📊 Coverage Matrix & Quality Metrics

| Layer | Files / Modules | Tests | Status |
|---|---|---|---|
| **Domain & SRE Services** | `Endpoint`, `ServiceDependency`, `ReleaseFreezePolicyService`, `ProbeBudgetSchedulerService`, `AlertFatigueService`, `CapacityForecastService`, `EscalationPolicyService`, `CanaryReleaseGateService`, `EndpointCircuitBreakerService`, `SlaExecutiveReportService`, `LatencyAnomalyService`, `IncidentCorrelationService`, `MultiRegionQuorumService`, `MaintenanceScheduleAdvisorService`, `TopologyService`, `SLO`, `Latency` | 173 | ✅ 100% |
| **Application Use Cases** | `ExecuteProbeUseCase`, `EvaluateReleaseFreezeUseCase`, `ComputeProbeScheduleUseCase`, `AnalyzeAlertFatigueUseCase`, `ForecastEndpointCapacityUseCase`, `EvaluateCanaryReleaseUseCase`, `DetectLatencyAnomaliesUseCase`, `EvaluateEscalationPolicyUseCase`, `GenerateSlaScorecardUseCase`, `ManageServiceTopologyUseCase`, `CorrelateActiveIncidentsUseCase`, `ScheduleMaintenanceWindowUseCase`, `BlastRadius`, `Reliability` | 54 | ✅ 100% |
| **Infrastructure & DB** | `DrizzleServiceDependencyRepository`, `DrizzleMaintenanceWindowRepository`, `HttpProberEngine`, `retry.util` | 24 | ✅ 100% |
| **API Routes (Integration)** | `/api/topology`, `/api/incidents/correlate`, `/api/endpoints/[id]/multi-region`, `/api/endpoints/[id]/sla-report`, `/api/endpoints/[id]/anomalies`, `/api/endpoints/[id]/canary-gate`, `/api/endpoints/[id]/capacity-forecast`, `/api/endpoints/[id]/alert-fatigue`, `/api/endpoints/[id]/probe-schedule`, `/api/endpoints/[id]/release-freeze` | 34 | ✅ 100% |
| **View Models** | `register-endpoint-validation`, `sparkline-math`, `status-presentation` | 37 | ✅ 100% |
| **UI Components** | `<StatusBadge />`, `<LatencySparkline />`, `<ServiceStatusCard />`, `<RegisterEndpointModal />` | 11 | ✅ 100% |
| **Total** | **PulseTrack Test Suite** | **333 Tests (52 Suites)** | **✅ 100% Passing** |

---

## 👨‍💻 Author
**Eduardo Maytorena**  
- GitHub: [@Eduardomr1](https://github.com/Eduardomr1)  
- Email: [eduardo_maytorenar@outlook.com](mailto:eduardo_maytorenar@outlook.com)
