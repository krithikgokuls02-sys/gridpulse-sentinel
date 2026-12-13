---
name: gridpulse-sentinel-lab
description: Interactive guided lab for GridPulse Sentinel (TypeScript + React EV fast-charging telemetry cleaning, ML overload risk prediction, 3-hour forecasting, and SLA load-shedding simulation).
---

# GridPulse Sentinel Interactive Guided Lab

Walk the user step-by-step through the four core data science modules of **GridPulse Sentinel** inside this repository:

1. **Stage 1 — Deterministic Regional EV & Grid Telemetry (`src/lib/gridData.ts`)**:
   - Inspect `generateGridDatasets(42, 192)`, which synthesizes 48 hours of 15-minute intervals across 6 substations (`SUB-BAY-01`, `SUB-BAY-02`, `SUB-SJC-01`, `SUB-VAL-01`, `SUB-COA-01`, `SUB-CEN-01`), 18 charging hubs, and 54 fast chargers.
   - Review the intentionally injected raw telemetry traps: null timestamps, Watts-vs-kW unit mismatches (`fw-2.1-raw-w`), Fahrenheit-vs-Celsius mismatches (`fw-legacy-f`), duplicate `(chargerId, eventTs)` heartbeats, and out-of-bounds SoC/energy values.

2. **Stage 2 — Telemetry Anomaly Detection & Cleaning (`src/lib/lakehouseClean.ts`)**:
   - Walk through `cleanAndDeduplicateTelemetry` and `aggregateTelemetryBySubstation`.
   - Open the **Data Quality** tab in the app to compare raw vs. curated counts (`10,535` raw rows -> `10,148` curated rows) and inspect individual before/after remediation records.

3. **Stage 3 — In-Browser Feature Engineering, Classification & Forecasting (`src/lib/mlPipeline.ts`, `src/components/SubstationLoadChart.tsx`)**:
   - Inspect `buildFeatureRecords` and `trainAndEvaluateOverloadModel` (80/20 chronological split, z-score standardization across 7 features, class-balanced logistic regression, confusion matrix, ROC-AUC, and 3-hour exponential smoothing load forecasts).
   - Open the **ML Forecast** and **Overview** tabs to inspect feature attributions and hover the dual-axis SVG load/forecast chart.

4. **Stage 4 — Semantic Metrics & SLA Guardrail Simulation (`src/lib/governance.ts`, `src/App.tsx`)**:
   - Review `SEMANTIC_METRICS`, `REROUTING_POLICIES`, and `evaluateInterventionPolicy`.
   - In the **SLA Simulator** view, inject a `+16.0 MW` EV fleet surge on `SUB-BAY-01`, test requesting a `95 kW` cap (observing automatic clamping to the `100 kW` critical corridor SLA floor), and replay the same idempotency key to verify `noop_duplicate` protection.
