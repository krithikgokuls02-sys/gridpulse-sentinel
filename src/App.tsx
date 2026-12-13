import {useMemo, useState} from 'react';
import {SubstationLoadChart} from './components/SubstationLoadChart.tsx';
import {
  REROUTING_POLICIES,
  SEMANTIC_METRICS,
  computeSubstationMetrics,
  evaluateInterventionPolicy,
} from './lib/governance.ts';
import {
  type ChargerUnit,
  type ChargingHub,
  type PriorityTier,
  generateGridDatasets,
} from './lib/gridData.ts';
import {
  aggregateTelemetryBySubstation,
  cleanAndDeduplicateTelemetry,
} from './lib/lakehouseClean.ts';
import {trainAndEvaluateOverloadModel} from './lib/mlPipeline.ts';

type ActiveView = 'overview' | 'quality' | 'ml' | 'sla';
type ActionType = 'throttle_chargers' | 'reroute_new_arrivals' | 'release_throttle';

interface LiveSubstationState {
  substationId: string;
  region: string;
  feederName: string;
  ratedCapacityMw: number;
  currentLoadMw: number;
  evLoadMw: number;
  utilizationPct: number;
  evLoadSharePct: number;
  transformerTempC: number;
  thermalHeadroomC: number;
  warningThresholdPct: number;
  criticalThresholdPct: number;
  activeEvSessions: number;
}

interface InterventionRecord {
  interventionId: string;
  idempotencyKey: string;
  substationId: string;
  actionType: ActionType;
  status: 'applied' | 'noop_duplicate' | 'rejected';
  effectiveKwCap: number;
  estimatedShedMw: number;
  affectedChargers: number;
  policyId: string;
  reason: string;
  createdAt: string;
}

function buildInitialSimulationState() {
  const dataset = generateGridDatasets(42, 192);
  const cleaned = cleanAndDeduplicateTelemetry(
    dataset.chargerTelemetryRaw,
    dataset.chargingSessions,
  );
  const telemetrySummary = aggregateTelemetryBySubstation(
    cleaned.curatedTelemetry,
    dataset.weatherGridStress,
  );
  const ml = trainAndEvaluateOverloadModel(
    dataset.substationLoadSnapshots,
    dataset.weatherGridStress,
  );

  const latestSnap = new Map<string, (typeof dataset.substationLoadSnapshots)[number]>();
  for (const snap of dataset.substationLoadSnapshots) {
    latestSnap.set(snap.substationId, snap);
  }

  const liveSubstations: Record<string, LiveSubstationState> = {};
  for (const sub of dataset.substations) {
    const snap = latestSnap.get(sub.substationId)!;
    const metrics = computeSubstationMetrics(
      snap.loadMw,
      sub.ratedCapacityMw,
      snap.evLoadMw,
      snap.transformerTempC,
    );
    liveSubstations[sub.substationId] = {
      substationId: sub.substationId,
      region: sub.region,
      feederName: sub.feederName,
      ratedCapacityMw: sub.ratedCapacityMw,
      currentLoadMw: snap.loadMw,
      evLoadMw: snap.evLoadMw,
      utilizationPct: metrics.utilizationPct,
      evLoadSharePct: metrics.evLoadSharePct,
      transformerTempC: snap.transformerTempC,
      thermalHeadroomC: metrics.thermalHeadroomC,
      warningThresholdPct: sub.warningThresholdPct,
      criticalThresholdPct: sub.criticalThresholdPct,
      activeEvSessions: snap.activeEvSessions,
    };
  }

  return {
    dataset,
    cleaned,
    telemetrySummary,
    ml,
    liveSubstations,
    chargers: dataset.chargers.map((c) => ({...c})),
    hubs: dataset.hubs,
  };
}

export default function App() {
  const [simVersion, setSimVersion] = useState(0);
  const base = useMemo(() => buildInitialSimulationState(), [simVersion]);

  const [activeView, setActiveView] = useState<ActiveView>('overview');
  const [substations, setSubstations] = useState<Record<string, LiveSubstationState>>(
    () => base.liveSubstations,
  );
  const [chargers, setChargers] = useState<ChargerUnit[]>(() => base.chargers);
  const [interventions, setInterventions] = useState<InterventionRecord[]>([]);
  const [selectedSubId, setSelectedSubId] = useState<string>('SUB-BAY-01');
  const [surgeMw, setSurgeMw] = useState<number>(16);
  const [actionType, setActionType] = useState<ActionType>('throttle_chargers');
  const [targetCapKw, setTargetCapKw] = useState<number>(95);
  const [idempotencyInput, setIdempotencyInput] = useState<string>('');
  const [notice, setNotice] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');

  const handleResetSimulation = () => {
    const fresh = buildInitialSimulationState();
    setSimVersion((v) => v + 1);
    setSubstations(fresh.liveSubstations);
    setChargers(fresh.chargers);
    setInterventions([]);
    setSelectedSubId('SUB-BAY-01');
    setNotice('Dataset and substation telemetry reset to baseline.');
  };

  const predMap = useMemo(
    () => new Map(base.ml.evaluation.latestPredictions.map((p) => [p.substationId, p])),
    [base.ml.evaluation.latestPredictions],
  );
  const forecastMap = useMemo(
    () => new Map(base.ml.evaluation.forecastsNext3h.map((f) => [f.substationId, f])),
    [base.ml.evaluation.forecastsNext3h],
  );

  const substationRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return Object.values(substations)
      .filter(
        (s) =>
          !q ||
          s.substationId.toLowerCase().includes(q) ||
          s.region.toLowerCase().includes(q) ||
          s.feederName.toLowerCase().includes(q),
      )
      .map((s) => {
        const subChargers = chargers.filter((c) => c.substationId === s.substationId);
        const throttledCount = subChargers.filter((c) => c.operationalStatus !== 'online').length;
        return {
          ...s,
          chargerCount: subChargers.length,
          throttledCount,
          overloadProb: predMap.get(s.substationId)?.overloadProbability ?? 0,
          forecast3hMw: forecastMap.get(s.substationId)?.forecastLoadMw3h ?? s.currentLoadMw,
        };
      })
      .sort((a, b) => b.utilizationPct - a.utilizationPct);
  }, [substations, chargers, predMap, forecastMap, searchQuery]);

  const selectedSub = substations[selectedSubId] ?? Object.values(substations)[0];
  const selectedSeries = useMemo(
    () => base.ml.features.filter((f) => f.substationId === selectedSub.substationId),
    [base.ml.features, selectedSub.substationId],
  );

  const handleInjectSurge = () => {
    const sub = substations[selectedSub.substationId];
    if (!sub) return;
    const nextLoad = Math.round((sub.currentLoadMw + Math.max(0, surgeMw)) * 1000) / 1000;
    const nextEvLoad = Math.round((sub.evLoadMw + Math.max(0, surgeMw)) * 1000) / 1000;
    const nextTemp = Math.round(Math.min(94.5, sub.transformerTempC + surgeMw * 0.75) * 100) / 100;
    const metrics = computeSubstationMetrics(nextLoad, sub.ratedCapacityMw, nextEvLoad, nextTemp);

    setSubstations((prev) => ({
      ...prev,
      [sub.substationId]: {
        ...sub,
        currentLoadMw: nextLoad,
        evLoadMw: nextEvLoad,
        transformerTempC: nextTemp,
        utilizationPct: metrics.utilizationPct,
        evLoadSharePct: metrics.evLoadSharePct,
        thermalHeadroomC: metrics.thermalHeadroomC,
      },
    }));
    setNotice(
      `Injected +${surgeMw.toFixed(1)} MW surge on ${sub.substationId}: utilization is now ${metrics.utilizationPct.toFixed(1)}% (${nextTemp.toFixed(1)} °C).`,
    );
  };

  const handleApplyPolicy = () => {
    const sub = substations[selectedSub.substationId];
    if (!sub) return;

    const resolvedKey =
      idempotencyInput.trim() ||
      `KEY-${sub.substationId}-${actionType}-${Math.round(sub.utilizationPct)}`;

    const existing = interventions.find((item) => item.idempotencyKey === resolvedKey);
    if (existing) {
      const dupRecord: InterventionRecord = {
        ...existing,
        interventionId: `SIM-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
        status: 'noop_duplicate',
        affectedChargers: 0,
        estimatedShedMw: 0,
        reason: 'Duplicate idempotency key detected; mutation skipped.',
        createdAt: new Date().toISOString().slice(11, 19) + ' UTC',
      };
      setInterventions((prev) => [dupRecord, ...prev]);
      setNotice(`Idempotency guard skipped duplicate key ${resolvedKey}.`);
      return;
    }

    const subHubs: ChargingHub[] = base.hubs.filter((h) => h.substationId === sub.substationId);
    const strictTier: PriorityTier = subHubs.some((h) => h.priorityTier === 'critical_corridor')
      ? 'critical_corridor'
      : (subHubs[0]?.priorityTier ?? 'urban_retail');

    const timestamp = new Date().toISOString().slice(11, 19) + ' UTC';
    const interventionId = `SIM-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

    if (actionType === 'release_throttle') {
      let releasedCount = 0;
      setChargers((prev) =>
        prev.map((c) => {
          if (c.substationId !== sub.substationId) return c;
          releasedCount += 1;
          return {...c, currentKwCap: c.ratedKw, operationalStatus: 'online'};
        }),
      );
      const rec: InterventionRecord = {
        interventionId,
        idempotencyKey: resolvedKey,
        substationId: sub.substationId,
        actionType,
        status: 'applied',
        effectiveKwCap: 350,
        estimatedShedMw: 0,
        affectedChargers: releasedCount,
        policyId: 'POL-RELEASE',
        reason: 'Restored nominal charger caps.',
        createdAt: timestamp,
      };
      setInterventions((prev) => [rec, ...prev]);
      setNotice(`Released throttle limits across ${releasedCount} chargers on ${sub.substationId}.`);
      return;
    }

    const policyEval = evaluateInterventionPolicy(
      strictTier,
      targetCapKw,
      sub.utilizationPct,
      sub.transformerTempC,
    );

    if (!policyEval.allowed) {
      const rejected: InterventionRecord = {
        interventionId,
        idempotencyKey: resolvedKey,
        substationId: sub.substationId,
        actionType,
        status: 'rejected',
        effectiveKwCap: policyEval.effectiveCapKw,
        estimatedShedMw: 0,
        affectedChargers: 0,
        policyId: policyEval.policyId,
        reason: policyEval.reason,
        createdAt: timestamp,
      };
      setInterventions((prev) => [rejected, ...prev]);
      setNotice(`Rejected by ${policyEval.policyId}: ${policyEval.reason}`);
      return;
    }

    const hubTierMap = new Map(subHubs.map((h) => [h.hubId, h.priorityTier]));
    let shedKw = 0;
    let affected = 0;
    const nextStatus = actionType === 'reroute_new_arrivals' ? 'rerouting' : 'throttled';

    setChargers((prev) =>
      prev.map((c) => {
        if (c.substationId !== sub.substationId || c.operationalStatus === 'maintenance') return c;
        const hTier = hubTierMap.get(c.hubId) ?? strictTier;
        const floor = REROUTING_POLICIES[hTier].minChargerCapKw;
        const appliedCap = Math.min(c.ratedKw, Math.max(policyEval.effectiveCapKw, floor));
        if (appliedCap < c.currentKwCap) {
          shedKw += (c.currentKwCap - appliedCap) * 0.65;
        }
        affected += 1;
        return {...c, currentKwCap: appliedCap, operationalStatus: nextStatus};
      }),
    );

    const shedMw = Math.round(Math.min(sub.evLoadMw, shedKw / 1000) * 1000) / 1000;
    const nextLoad = Math.round(Math.max(0, sub.currentLoadMw - shedMw) * 1000) / 1000;
    const nextEvLoad = Math.round(Math.max(0, sub.evLoadMw - shedMw) * 1000) / 1000;
    const nextTemp = Math.round(Math.max(42, sub.transformerTempC - shedMw * 0.6) * 100) / 100;
    const metrics = computeSubstationMetrics(nextLoad, sub.ratedCapacityMw, nextEvLoad, nextTemp);

    setSubstations((prev) => ({
      ...prev,
      [sub.substationId]: {
        ...sub,
        currentLoadMw: nextLoad,
        evLoadMw: nextEvLoad,
        transformerTempC: nextTemp,
        utilizationPct: metrics.utilizationPct,
        evLoadSharePct: metrics.evLoadSharePct,
        thermalHeadroomC: metrics.thermalHeadroomC,
      },
    }));

    const applied: InterventionRecord = {
      interventionId,
      idempotencyKey: resolvedKey,
      substationId: sub.substationId,
      actionType,
      status: 'applied',
      effectiveKwCap: policyEval.effectiveCapKw,
      estimatedShedMw: shedMw,
      affectedChargers: affected,
      policyId: policyEval.policyId,
      reason: policyEval.reason,
      createdAt: timestamp,
    };
    setInterventions((prev) => [applied, ...prev]);
    setNotice(`${policyEval.reason} Shed ${shedMw.toFixed(3)} MW across ${affected} chargers.`);
  };

  const qr = base.cleaned.qualityReport;
  const ev = base.ml.evaluation;

  return (
    <div className="min-h-screen bg-[#070b11] text-slate-100">
      <header className="border-b border-slate-800 bg-[#0b111b]">
        <div className="max-w-[1440px] mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <span className="text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0">
            GridPulse Sentinel
          </span>

          <nav className="flex items-center gap-6 overflow-x-auto">
            {(
              [
                ['overview', 'Overview'],
                ['quality', 'Data Quality'],
                ['ml', 'ML Forecast'],
                ['sla', 'SLA Simulator'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveView(key)}
                className={`text-sm font-medium pb-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  activeView === key
                    ? 'text-cyan-400 border-cyan-400'
                    : 'text-slate-400 border-transparent hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          <button
            type="button"
            onClick={handleResetSimulation}
            className="px-4 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            Reset Simulation
          </button>
        </div>
      </header>

      <main className="max-w-[1440px] mx-auto px-6 py-6 space-y-6">
        {notice && (
          <div className="bg-[#0e1926] border border-cyan-900/70 rounded-lg px-4 py-3 flex items-center justify-between gap-4 text-sm text-slate-200">
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-xs text-slate-400 hover:text-slate-200 whitespace-nowrap shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-4">
            <div className="text-xs text-slate-400">Overload Classifier</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-semibold font-mono tabular-nums text-slate-100">
                {(ev.accuracy * 100).toFixed(1)}%
              </span>
              <span className="text-xs font-mono text-slate-400">
                AUC {ev.rocAuc.toFixed(3)}
              </span>
            </div>
            <div className="mt-1.5 text-xs text-slate-400">
              F1 {ev.f1Score.toFixed(3)} · {ev.trainRows} train / {ev.testRows} eval
            </div>
          </div>

          <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-4">
            <div className="text-xs text-slate-400">Curated Telemetry Rows</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-semibold font-mono tabular-nums text-slate-100">
                {qr.curatedRows.toLocaleString()}
              </span>
              <span className="text-xs font-mono text-slate-400">
                / {qr.rawRows.toLocaleString()} raw
              </span>
            </div>
            <div className="mt-1.5 text-xs text-slate-400">
              {qr.repairedWattUnits} W→kW · {qr.repairedFahrenheitUnits} °F→°C ·{' '}
              {qr.deduplicatedHeartbeats} dups
            </div>
          </div>

          <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-4">
            <div className="text-xs text-slate-400">Corridor SLA Floor</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-semibold font-mono tabular-nums text-slate-100">
                100.0
              </span>
              <span className="text-xs font-mono text-slate-400">kW min</span>
            </div>
            <div className="mt-1.5 text-xs text-slate-400">
              3 SLA tiers · {qr.repairedNegativeEnergySessions} session energy fixes
            </div>
          </div>

          <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-4">
            <div className="text-xs text-slate-400">Policy Interventions</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-semibold font-mono tabular-nums text-slate-100">
                {interventions.length}
              </span>
              <span className="text-xs font-mono text-slate-400">logged</span>
            </div>
            <div className="mt-1.5 text-xs text-slate-400">
              Idempotent simulation · 54 regional chargers
            </div>
          </div>
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-6 items-start">
          <aside className="bg-[#0e1520] border border-slate-800 rounded-lg p-5 space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-100">Grid Simulation Controls</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Inject regional EV charging surges and test SLA throttling guardrails.
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label htmlFor="substation-select" className="block text-xs text-slate-400 mb-1">
                  Target Substation
                </label>
                <select
                  id="substation-select"
                  value={selectedSub.substationId}
                  onChange={(e) => setSelectedSubId(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-[#131d2b] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-cyan-400"
                >
                  {Object.values(substations).map((s) => (
                    <option key={s.substationId} value={s.substationId}>
                      {s.substationId} · {s.region} ({s.utilizationPct.toFixed(1)}%)
                    </option>
                  ))}
                </select>
              </div>

              <div className="pt-2 border-t border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">EV Fleet Surge Load</span>
                  <span className="font-mono tabular-nums text-amber-400">
                    +{surgeMw.toFixed(1)} MW
                  </span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={28}
                  step={1}
                  value={surgeMw}
                  onChange={(e) => setSurgeMw(Number(e.target.value))}
                  className="w-full accent-amber-500"
                />
                <button
                  type="button"
                  onClick={handleInjectSurge}
                  className="w-full py-2 px-4 text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-white rounded-md transition-colors whitespace-nowrap"
                >
                  Inject Surge Load
                </button>
              </div>

              <div className="pt-3 border-t border-slate-800 space-y-3">
                <div>
                  <label htmlFor="action-select" className="block text-xs text-slate-400 mb-1">
                    Intervention Action
                  </label>
                  <select
                    id="action-select"
                    value={actionType}
                    onChange={(e) => setActionType(e.target.value as ActionType)}
                    className="w-full px-3 py-2 text-sm bg-[#131d2b] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-cyan-400"
                  >
                    <option value="throttle_chargers">Throttle Chargers</option>
                    <option value="reroute_new_arrivals">Reroute New Arrivals</option>
                    <option value="release_throttle">Release Throttle</option>
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label htmlFor="cap-input" className="block text-xs text-slate-400 mb-1">
                      Target Cap (kW)
                    </label>
                    <input
                      id="cap-input"
                      type="number"
                      step={5}
                      value={targetCapKw}
                      onChange={(e) => setTargetCapKw(Number(e.target.value))}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-[#131d2b] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div>
                    <label htmlFor="idem-input" className="block text-xs text-slate-400 mb-1">
                      Idempotency Key
                    </label>
                    <input
                      id="idem-input"
                      type="text"
                      placeholder="Auto"
                      value={idempotencyInput}
                      onChange={(e) => setIdempotencyInput(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono bg-[#131d2b] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleApplyPolicy}
                  className="w-full py-2 px-4 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded-md transition-colors whitespace-nowrap"
                >
                  Apply SLA Policy
                </button>
              </div>
            </div>
          </aside>

          <div className="space-y-6 min-w-0">
            {activeView === 'overview' && (
              <>
                <SubstationLoadChart
                  substationId={selectedSub.substationId}
                  region={selectedSub.region}
                  ratedCapacityMw={selectedSub.ratedCapacityMw}
                  warningThresholdPct={selectedSub.warningThresholdPct}
                  criticalThresholdPct={selectedSub.criticalThresholdPct}
                  series={selectedSeries}
                  forecast={forecastMap.get(selectedSub.substationId)}
                  liveLoadMw={selectedSub.currentLoadMw}
                />

                <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-5">
                  <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
                    <div>
                      <h2 className="text-base font-semibold text-slate-100">
                        Regional Substation Telemetry Matrix
                      </h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Click any row to inspect its 24-hour curve and run policy simulations.
                      </p>
                    </div>
                    <input
                      type="search"
                      placeholder="Filter substation or region..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-60 px-3 py-1.5 text-xs bg-[#131d2b] border border-slate-700 rounded-md text-slate-100 focus:outline-none focus:border-cyan-400"
                    />
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-sm font-mono tabular-nums border-collapse">
                      <thead>
                        <tr className="border-b border-slate-800 text-xs text-slate-400 text-left">
                          <th className="py-2.5 pr-3 font-medium">Substation</th>
                          <th className="py-2.5 pr-3 font-medium font-sans">Region</th>
                          <th className="py-2.5 pr-3 font-medium text-right">Load / Cap</th>
                          <th className="py-2.5 pr-3 font-medium text-right">Utilization</th>
                          <th className="py-2.5 pr-3 font-medium text-right">Temp</th>
                          <th className="py-2.5 pr-3 font-medium text-right">Overload Prob</th>
                          <th className="py-2.5 pr-3 font-medium text-right">3h Forecast</th>
                          <th className="py-2.5 font-medium text-right">Throttled</th>
                        </tr>
                      </thead>
                      <tbody>
                        {substationRows.map((row) => {
                          const isCrit = row.utilizationPct >= row.criticalThresholdPct;
                          const isWarn =
                            !isCrit && row.utilizationPct >= row.warningThresholdPct;
                          const isSelected = row.substationId === selectedSub.substationId;
                          return (
                            <tr
                              key={row.substationId}
                              onClick={() => setSelectedSubId(row.substationId)}
                              className={`border-b border-slate-800/70 cursor-pointer transition-colors ${
                                isSelected ? 'bg-[#142235]' : 'hover:bg-[#121b29]'
                              }`}
                            >
                              <td className="py-2.5 pr-3 font-medium text-slate-100">
                                {row.substationId}
                              </td>
                              <td className="py-2.5 pr-3 font-sans text-slate-300">
                                {row.region}
                              </td>
                              <td className="py-2.5 pr-3 text-right text-slate-200">
                                {row.currentLoadMw.toFixed(2)} / {row.ratedCapacityMw.toFixed(0)} MW
                              </td>
                              <td className="py-2.5 pr-3 text-right">
                                {isCrit ? (
                                  <span className="text-rose-400">
                                    ✖ {row.utilizationPct.toFixed(1)}% Critical
                                  </span>
                                ) : isWarn ? (
                                  <span className="text-amber-400">
                                    ▲ {row.utilizationPct.toFixed(1)}% Warning
                                  </span>
                                ) : (
                                  <span className="text-emerald-400">
                                    ● {row.utilizationPct.toFixed(1)}% Nominal
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 pr-3 text-right text-slate-300">
                                {row.transformerTempC.toFixed(1)} °C
                              </td>
                              <td className="py-2.5 pr-3 text-right text-slate-300">
                                {(row.overloadProb * 100).toFixed(1)}%
                              </td>
                              <td className="py-2.5 pr-3 text-right text-slate-300">
                                {row.forecast3hMw.toFixed(2)} MW
                              </td>
                              <td className="py-2.5 text-right text-slate-300">
                                {row.throttledCount} / {row.chargerCount}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}

            {activeView === 'quality' && (
              <div className="space-y-6">
                <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-5">
                  <h2 className="text-base font-semibold text-slate-100">
                    Telemetry Anomaly Detection &amp; Repair Summary
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5 mb-4">
                    Deterministic pipeline sanitizing raw charger heartbeats and charging sessions.
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 border-t border-slate-800 pt-4">
                    {[
                      ['Null Timestamps', qr.droppedNullTimestamps, 'Quarantined'],
                      ['Watts → kW', qr.repairedWattUnits, 'Normalized ÷1000'],
                      ['°F → °C', qr.repairedFahrenheitUnits, 'Converted'],
                      ['Duplicate Heartbeats', qr.deduplicatedHeartbeats, 'Deduplicated'],
                      ['SoC & kWh Bounds', qr.clampedSocValues + qr.repairedNegativeEnergySessions, 'Clamped'],
                    ].map(([title, count, note]) => (
                      <div key={String(title)}>
                        <div className="text-xs text-slate-400">{title}</div>
                        <div className="text-xl font-semibold font-mono tabular-nums text-slate-100 mt-1">
                          {count}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">{note}</div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-5">
                  <h3 className="text-sm font-semibold text-slate-100 mb-3">
                    Sample Remediated Telemetry Records
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs font-mono tabular-nums border-collapse">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-400 text-left">
                          <th className="py-2 pr-3 font-medium">Heartbeat</th>
                          <th className="py-2 pr-3 font-medium">Charger</th>
                          <th className="py-2 pr-3 font-medium font-sans">Trap Category</th>
                          <th className="py-2 pr-3 font-medium">Raw Input</th>
                          <th className="py-2 font-medium">Curated Output</th>
                        </tr>
                      </thead>
                      <tbody>
                        {qr.samples.map((s) => (
                          <tr key={s.heartbeatId + s.trapType} className="border-b border-slate-800/70">
                            <td className="py-2 pr-3 text-slate-200">{s.heartbeatId}</td>
                            <td className="py-2 pr-3 text-slate-300">{s.chargerId}</td>
                            <td className="py-2 pr-3 font-sans text-amber-400">{s.trapType}</td>
                            <td className="py-2 pr-3 text-rose-300">{s.rawValue}</td>
                            <td className="py-2 text-emerald-300">{s.repairedValue}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-5">
                  <h3 className="text-sm font-semibold text-slate-100 mb-3">
                    Curated Telemetry Aggregation by Substation
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm font-mono tabular-nums border-collapse">
                      <thead>
                        <tr className="border-b border-slate-800 text-xs text-slate-400 text-left">
                          <th className="py-2 pr-3 font-medium">Substation</th>
                          <th className="py-2 pr-3 font-medium text-right">Active Chargers</th>
                          <th className="py-2 pr-3 font-medium text-right">Sample Energy (MWh)</th>
                          <th className="py-2 pr-3 font-medium text-right">Peak Cabinet (°C)</th>
                          <th className="py-2 font-medium text-right">Avg LMP ($/MWh)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {base.telemetrySummary.map((row) => (
                          <tr key={row.substationId} className="border-b border-slate-800/70">
                            <td className="py-2 pr-3 text-slate-100">{row.substationId}</td>
                            <td className="py-2 pr-3 text-right text-slate-300">
                              {row.activeChargerCount}
                            </td>
                            <td className="py-2 pr-3 text-right text-slate-200">
                              {row.totalEvMwhSamples.toFixed(3)}
                            </td>
                            <td className="py-2 pr-3 text-right text-slate-300">
                              {row.peakCabinetTempC.toFixed(2)} °C
                            </td>
                            <td className="py-2 text-right text-slate-300">
                              ${row.avgLmpPriceMwh.toFixed(2)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {activeView === 'ml' && (
              <div className="space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-5">
                    <h2 className="text-base font-semibold text-slate-100 mb-1">
                      Standardized Feature Attribution
                    </h2>
                    <p className="text-xs text-slate-400 mb-4">
                      Class-balanced Logistic Regression weights on 7 telemetry &amp; lag features.
                    </p>
                    <div className="space-y-3">
                      {ev.featureImportance.map((item) => (
                        <div key={item.feature} className="space-y-1">
                          <div className="flex justify-between text-xs">
                            <span className="text-slate-300">{item.label}</span>
                            <span className="font-mono tabular-nums text-slate-400">
                              w = {item.weight >= 0 ? '+' : ''}
                              {item.weight.toFixed(3)}
                            </span>
                          </div>
                          <div className="h-2 bg-slate-800 rounded-sm overflow-hidden">
                            <div
                              className="h-full bg-cyan-400"
                              style={{width: `${item.normalizedImportance}%`}}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-5">
                    <h2 className="text-base font-semibold text-slate-100 mb-1">
                      Chronological Evaluation Matrix
                    </h2>
                    <p className="text-xs text-slate-400 mb-4">
                      80/20 temporal split ({ev.trainRows} train · {ev.testRows} eval samples)
                    </p>
                    <div className="grid grid-cols-2 gap-3 font-mono tabular-nums text-sm">
                      <div className="bg-[#131d2b] border border-slate-800 rounded-md p-3">
                        <div className="text-xs font-sans text-slate-400">True Positive</div>
                        <div className="text-xl font-semibold text-emerald-400 mt-1">
                          {ev.confusionMatrix.tp}
                        </div>
                      </div>
                      <div className="bg-[#131d2b] border border-slate-800 rounded-md p-3">
                        <div className="text-xs font-sans text-slate-400">False Positive</div>
                        <div className="text-xl font-semibold text-amber-400 mt-1">
                          {ev.confusionMatrix.fp}
                        </div>
                      </div>
                      <div className="bg-[#131d2b] border border-slate-800 rounded-md p-3">
                        <div className="text-xs font-sans text-slate-400">False Negative</div>
                        <div className="text-xl font-semibold text-rose-400 mt-1">
                          {ev.confusionMatrix.fn}
                        </div>
                      </div>
                      <div className="bg-[#131d2b] border border-slate-800 rounded-md p-3">
                        <div className="text-xs font-sans text-slate-400">True Negative</div>
                        <div className="text-xl font-semibold text-slate-200 mt-1">
                          {ev.confusionMatrix.tn}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-5">
                  <h3 className="text-sm font-semibold text-slate-100 mb-3">
                    3-Hour Exponential Smoothing Load Forecasts
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm font-mono tabular-nums border-collapse">
                      <thead>
                        <tr className="border-b border-slate-800 text-xs text-slate-400 text-left">
                          <th className="py-2 pr-3 font-medium">Substation</th>
                          <th className="py-2 pr-3 font-medium font-sans">Region</th>
                          <th className="py-2 pr-3 font-medium text-right">Current MW</th>
                          <th className="py-2 pr-3 font-medium text-right">3h Forecast MW</th>
                          <th className="py-2 font-medium text-right">Forecast Utilization</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ev.forecastsNext3h.map((f) => (
                          <tr key={f.substationId} className="border-b border-slate-800/70">
                            <td className="py-2 pr-3 text-slate-100">{f.substationId}</td>
                            <td className="py-2 pr-3 font-sans text-slate-300">{f.region}</td>
                            <td className="py-2 pr-3 text-right text-slate-300">
                              {f.currentLoadMw.toFixed(2)} MW
                            </td>
                            <td className="py-2 pr-3 text-right text-cyan-300">
                              {f.forecastLoadMw3h.toFixed(2)} MW
                            </td>
                            <td className="py-2 text-right text-slate-200">
                              {f.forecastUtilizationPct.toFixed(1)}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {activeView === 'sla' && (
              <div className="space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-5">
                    <h2 className="text-base font-semibold text-slate-100 mb-3">
                      Canonical Semantic Metrics
                    </h2>
                    <div className="space-y-3">
                      {SEMANTIC_METRICS.map((m) => (
                        <div
                          key={m.metricId}
                          className="border-b border-slate-800/70 pb-2.5 last:border-b-0 last:pb-0"
                        >
                          <div className="flex justify-between text-sm">
                            <span className="font-medium text-slate-100">{m.metricName}</span>
                            <span className="font-mono text-xs text-slate-400">
                              Warn {m.warningThreshold}
                              {m.unit} · Crit {m.criticalThreshold}
                              {m.unit}
                            </span>
                          </div>
                          <div className="font-mono text-xs text-cyan-300 mt-1">{m.formula}</div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-5">
                    <h2 className="text-base font-semibold text-slate-100 mb-3">
                      Hub Priority SLA Floors
                    </h2>
                    <div className="space-y-3">
                      {Object.values(REROUTING_POLICIES).map((pol) => (
                        <div
                          key={pol.policyId}
                          className="border-b border-slate-800/70 pb-2.5 last:border-b-0 last:pb-0"
                        >
                          <div className="flex justify-between text-sm">
                            <span className="font-mono text-slate-100">
                              {pol.policyId} · {pol.priorityTier}
                            </span>
                            <span className="font-mono text-xs text-amber-300">
                              Min {pol.minChargerCapKw} kW
                            </span>
                          </div>
                          <p className="text-xs text-slate-400 mt-1">{pol.rationale}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-5">
                  <h3 className="text-sm font-semibold text-slate-100 mb-3">
                    Idempotent Intervention Log
                  </h3>
                  {interventions.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      No policy actions executed yet. Inject a surge load on the left panel and
                      click Apply SLA Policy to verify corridor floors and idempotency guards.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs font-mono tabular-nums border-collapse">
                        <thead>
                          <tr className="border-b border-slate-800 text-slate-400 text-left">
                            <th className="py-2 pr-3 font-medium">ID</th>
                            <th className="py-2 pr-3 font-medium">Substation</th>
                            <th className="py-2 pr-3 font-medium">Action</th>
                            <th className="py-2 pr-3 font-medium">Status</th>
                            <th className="py-2 pr-3 font-medium text-right">Cap (kW)</th>
                            <th className="py-2 pr-3 font-medium text-right">Shed (MW)</th>
                            <th className="py-2 font-medium font-sans">Decision</th>
                          </tr>
                        </thead>
                        <tbody>
                          {interventions.map((item) => (
                            <tr
                              key={item.interventionId}
                              className="border-b border-slate-800/70"
                            >
                              <td className="py-2 pr-3 text-slate-200">{item.interventionId}</td>
                              <td className="py-2 pr-3 text-slate-200">{item.substationId}</td>
                              <td className="py-2 pr-3 text-slate-300">{item.actionType}</td>
                              <td className="py-2 pr-3">
                                {item.status === 'applied' ? (
                                  <span className="text-emerald-400">● applied</span>
                                ) : item.status === 'noop_duplicate' ? (
                                  <span className="text-cyan-400">● noop_duplicate</span>
                                ) : (
                                  <span className="text-rose-400">✖ rejected</span>
                                )}
                              </td>
                              <td className="py-2 pr-3 text-right text-slate-200">
                                {item.effectiveKwCap.toFixed(1)}
                              </td>
                              <td className="py-2 pr-3 text-right text-slate-200">
                                {item.estimatedShedMw.toFixed(3)}
                              </td>
                              <td className="py-2 font-sans text-slate-300">{item.reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
