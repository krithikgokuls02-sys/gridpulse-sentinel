# GridPulse Sentinel

**Interactive EV Fast-Charging & Regional Grid Load Data Science Console**

GridPulse Sentinel is a zero-config **TypeScript, React, and Tailwind CSS** application that runs an end-to-end EV fast-charging and substation load data science workflow directly in the browser—requiring no environment variables, external databases, or cloud credentials.

---

## Core Modules

| Module | Purpose | File |
| :--- | :--- | :--- |
| **Synthetic Grid & EV Generator** | Deterministic 48-hour (`192 × 15-min`) regional substation, hub, charger, and weather telemetry with intentional data-quality traps | `src/lib/gridData.ts` |
| **Data Quality & Cleaning** | Detects and repairs null timestamps, Watts-to-kW (`÷1000`) and °F-to-°C unit mismatches, duplicate heartbeats, and out-of-bounds SoC/kWh | `src/lib/lakehouseClean.ts` |
| **ML Classification & Forecasting** | Chronological 80/20 split, z-score normalization, class-balanced logistic regression (`ROC-AUC`, `F1`, confusion matrix), and 3-hour load forecasting | `src/lib/mlPipeline.ts` |
| **Semantic Metrics & SLA Guardrails** | Canonical utilization/headroom metrics, corridor SLA floors (`>= 100 kW`), and idempotent load-shedding/rerouting policy evaluation | `src/lib/governance.ts` |
| **Interactive Telemetry UI** | Dual-axis SVG load/forecast chart with crosshair probe, substation matrix, quality audit tables, and live surge/SLA simulator | `src/App.tsx`, `src/components/SubstationLoadChart.tsx` |

---

## Quickstart

```bash
npm install
npm run dev
```

Open `http://localhost:3000` in your browser.

### Verification Commands

```bash
npm run lint   # TypeScript type-check (tsc --noEmit)
npm run build  # Production Vite bundle
```

---

## Interactive Guided Lab Skill

This repository includes an interactive Agent Skill at `.agents/skills/gridpulse-sentinel-lab/SKILL.md` for walking through the data-quality, ML evaluation, and SLA guardrail workflows stage by stage.
