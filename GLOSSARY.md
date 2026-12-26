# PulseTrack

Synthetic endpoint monitoring and Site Reliability Engineering (SRE) telemetry platform for uptime, latency SLOs, incident correlation, and release gating.

## Language

### Monitoring & Telemetry

**Endpoint**:
A monitored HTTP target with its probe cadence, timeout, expected status codes, custom assertions, and operational tags.
_Avoid_: Target, service, monitor, URL

**Probe**:
A single synthetic execution against an **Endpoint** that records HTTP status, timing breakdown (DNS, TCP, TLS, TTFB, transfer), and assertion outcomes.
_Avoid_: Ping, health check, sample

**Maintenance Window**:
A scheduled time range covering one or more **Endpoints** during which degradations are excluded from availability SLO calculations and incident escalation is suppressed.
_Avoid_: Downtime schedule, blackout period

### Reliability & Incidents

**Incident**:
A coalesced outage or sustained degradation lifecycle for an **Endpoint**, protected by anti-flapping hysteresis so transient micro-blips do not spawn duplicate pages.
_Avoid_: Outage, alert, ticket

**Error Budget**:
The permissible fraction of failed **Probes** or downtime implied by an **Endpoint**'s availability SLO target over a rolling window.
_Avoid_: SLA allowance, failure quota

**Burn Rate**:
The speed at which an **Endpoint** is consuming its **Error Budget** relative to a sustainable 1x baseline pace across short and long evaluation windows.
_Avoid_: Error velocity, consumption rate

**Blast Radius**:
The set of downstream **Endpoints** degraded or broken when an upstream dependency in the **Service Topology** fails, accounting for serial vs. redundant fallbacks.
_Avoid_: Impact scope, cascade list

**Service Topology**:
The directed dependency graph linking upstream and downstream **Endpoints**, used for **Blast Radius** simulation and root-cause **Incident** correlation.
_Avoid_: Dependency tree, service map

**Quorum Consensus**:
Multi-region agreement across edge probe locations distinguishing a true global outage from an isolated regional POP failure.
_Avoid_: Regional vote, geo check

### Operational Decisions

**Escalation Policy**:
A multi-tier on-call routing ladder with timezone-aware rotations, quiet hours, acknowledgment timeouts, and cooldown suppression governing how an **Incident** pages responders.
_Avoid_: Alert rule, notification schedule

**Canary Gate**:
A pre-promotion decision (`PROMOTE`, `HOLD`, or `ROLLBACK`) weighing candidate telemetry against historical latency baselines, open **Incidents**, **Maintenance Windows**, and **Error Budget** headroom.
_Avoid_: Release check, deploy approval

**Capacity Forecast**:
A forward projection of an **Endpoint**'s tail latency saturation ETA, remaining headroom ratio, and **Error Budget** exhaustion timeline derived from trend regression over historical **Probes**.
_Avoid_: Scaling estimate, load forecast

**Alert Fatigue**:
Operational pager overload quantified from **Incident** volume, short transient flaps, burst clusters, and off-hours disruptions.
_Avoid_: Alert noise, paging spam
