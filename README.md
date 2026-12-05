# ⚡ PulseTrack — Production-Grade API Observability & Telemetry Engine

[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue.svg?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Next.js](https://img.shields.io/badge/Next.js-15-black.svg?logo=next.js&logoColor=white)](https://nextjs.org/)
[![Drizzle ORM](https://img.shields.io/badge/Drizzle_ORM-SQLite-orange.svg?logo=sqlite&logoColor=white)](https://orm.drizzle.team/)
[![Vitest](https://img.shields.io/badge/Vitest-210_tests_passed-green.svg?logo=vitest&logoColor=white)](https://vitest.dev/)
[![Playwright](https://img.shields.io/badge/Playwright-E2E_%26_A11y-45ba4b.svg?logo=playwright&logoColor=white)](https://playwright.dev/)
[![WCAG 2.1 AA](https://img.shields.io/badge/A11y-WCAG_2.1_AA_Compliant-blueviolet.svg)](https://www.w3.org/WAI/WCAG21/quickref/)

**PulseTrack** es una plataforma integral de observabilidad de alta precisión y monitoreo continuo de endpoints HTTP/gRPC. Diseñada bajo principios estrictos de **Clean Architecture**, combina un motor de sondeo telemétrico de sockets a bajo nivel con una interfaz reactiva accesible y un sistema de despacho multicanal con reintentos exponenciales con jitter.

---

## 🏛️ Clean Architecture & Estructura del Sistema

El sistema implementa una separación estricta de responsabilidades entre Dominio, Casos de Uso, Infraestructura y Presentación, desacoplando completamente la lógica de negocio de las tecnologías externas:

```mermaid
graph TD
    subgraph Presentation ["Capas Externas: Presentation & API"]
        UI[Next.js 15 App Router & Dashboard]
        Components[Badges Animados & Latency Sparklines SVG]
        API[REST API /api/topology, /api/incidents/correlate, /api/endpoints/:id/multi-region, /api/endpoints/:id/sla-report, /api/maintenance & SSE]
    end

    subgraph UseCases ["Casos de Uso (Application)"]
        ProbeUseCase[ExecuteProbeUseCase & ScheduleMaintenanceWindowUseCase]
        TopologyUseCase[ManageServiceTopologyUseCase & CorrelateActiveIncidentsUseCase]
        ReliabilityUseCase[AnalyzeEndpointReliability, EvaluateEndpointSloBurn, GenerateSlaScorecard & EvaluateEscalationPolicy]
    end

    subgraph Domain ["Núcleo de Dominio (Domain Core)"]
        Entities[Endpoint, HealthCheck, Incident, ServiceDependency, MaintenanceWindow]
        Services[TopologyService, IncidentCorrelationService, EscalationPolicyService, MultiRegionQuorum, CircuitBreakerService, SlaExecutiveReport, MaintenanceAdvisor, SLO]
        DomainPorts[IEndpointRepository, IServiceDependencyRepository, IProberEngine, INotifierPort]
    end

    subgraph Infrastructure ["Infraestructura & Adaptadores"]
        DrizzleRepo[(Drizzle ORM + LibSQL SQLite)]
        ProberEngine[HttpProberEngine & Socket Diagnostics]
        Notifiers[Slack, Discord & Webhook Agents + Exponential Backoff]
    end

    UI --> UseCases
    API --> UseCases
    UseCases --> Domain
    Infrastructure -.->|Implementa Ports| Domain
    UseCases --> Infrastructure
```

---

## ✨ Características Principales

### 1. 🔍 Telemetría de Socket y RED Metrics a Bajo Nivel
- Medición precisa de fases de conexión de red:
  - **DNS Lookup** (`dnsLookupMs`)
  - **TCP Handshake** (`tcpConnectMs`)
  - **TLS Negotiation** (`tlsHandshakeMs`)
  - **Time to First Byte** (`ttfbMs`)
  - **Content Transfer** (`contentTransferMs`)
- Detección de fallos de red granular: `ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT` y expiración de certificados SSL/TLS con cálculo de días restantes.

### 2. 🔀 Detector de Transiciones de Estado con Filtro Antirruido
- Clasificación de estado en tiempo real: `OPERATIONAL`, `DEGRADED`, `DOWN`.
- Conteo configurable de fallos consecutivos para evitar falsos positivos por parpadeos transitorios de red.
- Generación y cierre automático de incidentes con cálculo de duración y severidad (`MINOR`, `MAJOR`, `CRITICAL`).

### 3. 📢 Despacho Multicanal con Reintentos Exponenciales y Jitter
- Integración nativa con **Slack Incoming Webhooks**, **Discord Webhooks** y endpoints HTTP genéricos.
- Algoritmo de **Exponential Backoff con Full Jitter**:
  $$\text{Delay} = \min(\text{InitialDelay} \times \text{Factor}^{\text{Intento} - 1}, \text{MaxDelay}) + \text{Jitter}$$
- Diferenciación entre errores transitorios (HTTP 429, 5xx, cortes de red) y errores permanentes de configuración (HTTP 400, 401, 403, 404), evitando reintentos inútiles.

### 4. 🎨 UI Reactiva y Accesibilidad (WCAG 2.1 AA)
- Componentes modulares:
  - `<StatusBadge />`: Badges animados con pulsos de estado (`animate-ping`) y etiquetas semánticas para lectores de pantalla.
  - `<LatencySparkline />`: Gráficos vectoriales SVG ligeros con gradientes, líneas de umbral SLA y tooltips descriptivos.
  - `<ServiceStatusCard />`: Tarjetas con desglose detallado de conexión socket y percentiles (p50, p95, p99).
  - `<RegisterEndpointModal />`: Formulario accesible con validación de URL y soporte de teclado (`Escape`, navegación por tabulación).
- **100% de cumplimiento WCAG 2.1 AA** verificado mediante `@axe-core/playwright`.

---

## 🛡️ SRE Error Budgets, Multi-Burn-Rate, Automated Postmortems & Blast Radius

PulseTrack incorpora capacidades avanzadas de ingeniería de confiabilidad de sitios (SRE) alineadas a los lineamientos de Google Cloud SRE:

- **Multi-Window Multi-Burn-Rate SLO Engine:** Evaluación simultánea de ventanas cortas (alerta rápida ante degradaciones severas) y ventanas largas (detección proactiva de fuga gradual de error budget).
- **Incident Coalescence & Anti-Flapping Hysteresis:** Fusión de micro-cortes intermitentes y supresión de alertas en cascada durante ventanas de flapping.
- **Maintenance Windows & Probe Suppression:** Exclusión precisa de degradaciones programadas en los cálculos de disponibilidad, MTTD y MTTR, junto con supresión automática de creación/escalamiento de incidentes y alertas en `ExecuteProbeUseCase` durante ventanas activas respaldada por `DrizzleMaintenanceWindowRepository`.
- **Maintenance Schedule Advisor:** Auditoría previa de colisiones temporales (`DIRECT_OVERLAP`, `WILDCARD_OVERLAP`, `ADJACENT_WINDOW`), carga automática de la topología persistida en `ScheduleMaintenanceWindowUseCase` para detectar servicios dependientes downstream omitidos (con bloqueo opcional `rejectOnUncoveredDownstream`) y estimación de Error Budget mensual protegido.
- **Automated SRE Postmortem Generator:** Exportación estructurada de postmortems con análisis de causa raíz, cronología de eventos y evaluación de crédito de servicio SLA.
- **Persistent Service Dependency Topology & Live Blast Radius (`/api/topology`):** Persistencia relacional del DAG de dependencias (`service_dependencies` vía `DrizzleServiceDependencyRepository`), validación anti-ciclos previa al guardado (`ManageServiceTopologyUseCase`), cálculo de disponibilidad compuesta serial vs. redundante con fallbacks, detección de puntos únicos de falla (SPOF) y simulación de Blast Radius sobre salud en vivo (`GET /api/topology?simulateFailure=<endpointId>`).
- **Topology-Aware Incident Root-Cause Correlation (`/api/incidents/correlate`):** Motor `IncidentCorrelationService` y caso de uso `CorrelateActiveIncidentsUseCase` que cruzan incidentes concurrentes contra el grafo persistido para separar causas raíz upstream de síntomas en cascada (`HARD_CASCADE`, `DEGRADED_FALLBACK`, `SOFT_DEGRADATION`), con tolerancia a jitter de sondeo, puntuación de confianza causal y cuantificación de reducción de ruido de alertas.
- **Multi-Region Quorum Consensus & Geographic Drift (`/api/endpoints/[id]/multi-region`):** Motor `MultiRegionQuorumService` que evalúa snapshots regionales (`OPERATIONAL`, `DEGRADED`, `DOWN`) mediante quorum configurable (`quorumRatio`, por defecto `0.6`) para distinguir caídas globales reales (`GLOBAL_OUTAGE`, `GLOBAL_DEGRADATION`) de fallos aislados de POP/ISP (`REGIONAL_PARTIAL_OUTAGE` o degradación localizada), suprimiendo falsas alarmas de una sola región hacia guardia SRE global; identifica el POP edge más saludable (`healthiestEdgePop`), regiones degradadas, ratio de dispersión de latencia (`maxLatencyMs / minLatencyMs`) y outliers geográficos robustos por MAD, enriqueciendo `/api/endpoints/[id]/multi-region` con `quorumAnalysis` retrocompatible.
- **Stateful SRE Circuit Breaker Advisor:** Motor `EndpointCircuitBreakerService` (`CLOSED | OPEN | HALF_OPEN`) que evalúa rachas de fallos consecutivos, picos acelerados de consumo de Error Budget (`burnRate`) y brechas sostenidas de latencia `p95` con ventanas de enfriamiento dedicadas, suprime disparos durante mantenimientos activos y valida la restauración gradual mediante ratio mínimo de sondas canary en `HALF_OPEN`.
- **Executive Monthly SLA Compliance Certificates (`/api/endpoints/[id]/sla-report`):** Motor `SlaExecutiveReportService` y caso de uso `GenerateSlaScorecardUseCase` que componen `IncidentReliabilityService` y `LatencyAnalyticsService` sobre repositorios persistidos para emitir certificados mensuales SLA con uptime ajustado excluyendo mantenimiento, KPIs MTTD/MTTA/MTTR/MTBF, tiering de Apdex y `p95`, cálculo escalonado de créditos contractuales (10% / 25% / 50% o personalizados) y exportación ejecutiva en JSON/Markdown (`GET /api/endpoints/[id]/sla-report?format=markdown`).
- **On-Call Escalation & Alert Routing Policy Engine:** Motor `EscalationPolicyService` y caso de uso `EvaluateEscalationPolicyUseCase` (`evaluateActiveFleet` y evaluación por incidente/endpoint) con escalera multi-tier, progresión por `ackTimeoutMinutes`, rotaciones on-call conscientes de zonas horarias IANA y cambios DST (`DAILY`, `WEEKLY`, `CUSTOM_HOURS` y ventanas *follow-the-sun*), evaluación de `quietHours` con *break-glass* en severidad `CRITICAL`, diferimiento (`DEFER_TO_NEXT_TIER`) o degradación a canales asíncronos (`DOWNGRADE_TO_ASYNC`), supresión por reconocimiento (ACK), mantenimiento activo y cooldown, además de bitácora de auditoría determinista (`auditTrail`).

---

## 🚀 Puesta en Marcha

### Prerrequisitos
- Node.js 18+ o superior
- npm / pnpm

### Instalación
```bash
# Clonar y entrar al proyecto
cd pulsetrack

# Instalar dependencias
npm install
```

### Ejecución de Pruebas
```bash
# Ejecutar suite de pruebas unitarias y de integración (Vitest)
npm test

# Verificación estricta de tipado estático TypeScript (0 errores)
npm run typecheck

# Ejecutar auditoría E2E y de accesibilidad con Playwright y axe-core
npm run test:e2e
```

### Modo Desarrollo
```bash
npm run dev
# Abrir http://localhost:3000 en el navegador
```

---

## 📊 Matriz de Cobertura y Métricas de Calidad

| Capa | Archivos / Módulos | Tests | Estado |
|---|---|---|---|
| **Domain & SRE Services** | `Endpoint`, `ServiceDependency`, `EscalationPolicyService`, `EndpointCircuitBreakerService`, `SlaExecutiveReportService`, `IncidentCorrelationService`, `MultiRegionQuorumService`, `MaintenanceScheduleAdvisorService`, `TopologyService`, `SLO`, `Latency` | 99 | ✅ 100% |
| **Application Use Cases** | `ExecuteProbeUseCase`, `EvaluateEscalationPolicyUseCase`, `GenerateSlaScorecardUseCase`, `ManageServiceTopologyUseCase`, `CorrelateActiveIncidentsUseCase`, `ScheduleMaintenanceWindowUseCase`, `BlastRadius`, `Reliability` | 29 | ✅ 100% |
| **Infrastructure & DB** | `DrizzleServiceDependencyRepository`, `DrizzleMaintenanceWindowRepository`, `HttpProberEngine`, `retry.util` | 24 | ✅ 100% |
| **API Routes (Integration)** | `/api/topology`, `/api/incidents/correlate`, `/api/endpoints/[id]/multi-region`, `/api/endpoints/[id]/sla-report` | 10 | ✅ 100% |
| **View Models** | `register-endpoint-validation`, `sparkline-math`, `status-presentation` | 37 | ✅ 100% |
| **UI Components** | `<StatusBadge />`, `<LatencySparkline />`, `<ServiceStatusCard />`, `<RegisterEndpointModal />` | 11 | ✅ 100% |
| **Total** | **PulseTrack Test Suite** | **210 Tests (34 Suites)** | **✅ 100% Verde** |

---

## 👨‍💻 Autor
**Eduardo Maytorena**  
- GitHub: [@Eduardomr1](https://github.com/Eduardomr1)  
- Email: [eduardo_maytorenar@outlook.com](mailto:eduardo_maytorenar@outlook.com)
