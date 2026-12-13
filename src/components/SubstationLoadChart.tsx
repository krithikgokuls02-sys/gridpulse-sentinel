import {useMemo, useState} from 'react';
import type {EngineeredFeatureRow, SubstationForecast} from '../lib/mlPipeline.ts';

interface SubstationLoadChartProps {
  substationId: string;
  region: string;
  ratedCapacityMw: number;
  warningThresholdPct: number;
  criticalThresholdPct: number;
  series: EngineeredFeatureRow[];
  forecast: SubstationForecast | undefined;
  liveLoadMw: number;
}

export function SubstationLoadChart({
  substationId,
  region,
  ratedCapacityMw,
  warningThresholdPct,
  criticalThresholdPct,
  series,
  forecast,
  liveLoadMw,
}: SubstationLoadChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 820;
  const height = 270;
  const pad = {top: 22, right: 20, bottom: 32, left: 48};
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const forecastPoints = forecast?.horizonSeriesMw ?? [];
  const totalSteps = Math.max(1, series.length + forecastPoints.length - 1);

  const maxY = useMemo(() => {
    const dataMax = Math.max(
      ratedCapacityMw * 1.05,
      liveLoadMw * 1.05,
      ...series.map((d) => d.loadMw),
      ...forecastPoints,
    );
    return Math.ceil(dataMax / 5) * 5;
  }, [ratedCapacityMw, liveLoadMw, series, forecastPoints]);

  const xFor = (idx: number) => pad.left + (idx / totalSteps) * plotW;
  const yFor = (mw: number) => pad.top + plotH - (mw / maxY) * plotH;

  const actualPath = useMemo(() => {
    if (series.length === 0) return '';
    return series
      .map((pt, i) => {
        const val = i === series.length - 1 ? liveLoadMw : pt.loadMw;
        return `${i === 0 ? 'M' : 'L'} ${xFor(i).toFixed(1)} ${yFor(val).toFixed(1)}`;
      })
      .join(' ');
  }, [series, liveLoadMw, totalSteps, maxY]);

  const forecastPath = useMemo(() => {
    if (series.length === 0 || forecastPoints.length === 0) return '';
    const startIdx = series.length - 1;
    const pts = [liveLoadMw, ...forecastPoints];
    return pts
      .map((val, offset) => `${offset === 0 ? 'M' : 'L'} ${xFor(startIdx + offset).toFixed(1)} ${yFor(val).toFixed(1)}`)
      .join(' ');
  }, [series.length, forecastPoints, liveLoadMw, totalSteps, maxY]);

  const warnMw = (ratedCapacityMw * warningThresholdPct) / 100;
  const critMw = (ratedCapacityMw * criticalThresholdPct) / 100;

  const activePoint =
    hoverIdx !== null && hoverIdx < series.length
      ? {
          label: series[hoverIdx].intervalTs.slice(11, 16) + ' UTC',
          loadMw: hoverIdx === series.length - 1 ? liveLoadMw : series[hoverIdx].loadMw,
          tempC: series[hoverIdx].transformerTempC,
          kind: 'Observed',
        }
      : hoverIdx !== null && hoverIdx >= series.length
        ? {
            label: `+${(hoverIdx - series.length + 1) * 15} min`,
            loadMw: forecastPoints[hoverIdx - series.length] ?? liveLoadMw,
            tempC: series[series.length - 1]?.transformerTempC ?? 0,
            kind: 'Forecast',
          }
        : null;

  return (
    <div className="bg-[#0e1520] border border-slate-800 rounded-lg p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-4 mb-4">
        <div>
          <h2 className="text-base font-semibold text-slate-100">
            {substationId} Load Profile &amp; 3-Hour Forecast
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {region} · Rated {ratedCapacityMw.toFixed(0)} MW · Warning {warningThresholdPct}% · Critical{' '}
            {criticalThresholdPct}%
          </p>
        </div>
        <div className="flex items-center gap-5 text-xs font-mono tabular-nums text-slate-300">
          <span className="flex items-center gap-2">
            <span className="inline-block w-4 h-0.5 bg-cyan-400" />
            Observed MW
          </span>
          <span className="flex items-center gap-2">
            <span className="inline-block w-4 border-t-2 border-dashed border-amber-400" />
            3h Forecast
          </span>
        </div>
      </div>

      <div className="relative">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto cursor-crosshair select-none"
          onMouseLeave={() => setHoverIdx(null)}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = ((e.clientX - rect.left) / rect.width) * width;
            const clamped = Math.max(pad.left, Math.min(pad.left + plotW, relX));
            const idx = Math.round(((clamped - pad.left) / plotW) * totalSteps);
            setHoverIdx(idx);
          }}
        >
          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const val = maxY * frac;
            const y = yFor(val);
            return (
              <g key={frac}>
                <line
                  x1={pad.left}
                  y1={y}
                  x2={width - pad.right}
                  y2={y}
                  stroke="#1e293b"
                  strokeWidth="1"
                />
                <text
                  x={pad.left - 8}
                  y={y + 4}
                  textAnchor="end"
                  className="fill-slate-500 text-[10px] font-mono tabular-nums"
                >
                  {val.toFixed(0)}
                </text>
              </g>
            );
          })}

          <line
            x1={pad.left}
            y1={yFor(warnMw)}
            x2={width - pad.right}
            y2={yFor(warnMw)}
            stroke="#d97706"
            strokeWidth="1"
            strokeDasharray="4 4"
            opacity="0.7"
          />
          <text
            x={width - pad.right - 4}
            y={yFor(warnMw) - 4}
            textAnchor="end"
            className="fill-amber-400 text-[10px] font-mono"
          >
            Warn {warnMw.toFixed(1)} MW
          </text>

          <line
            x1={pad.left}
            y1={yFor(critMw)}
            x2={width - pad.right}
            y2={yFor(critMw)}
            stroke="#ef4444"
            strokeWidth="1"
            strokeDasharray="4 4"
            opacity="0.7"
          />
          <text
            x={width - pad.right - 4}
            y={yFor(critMw) - 4}
            textAnchor="end"
            className="fill-rose-400 text-[10px] font-mono"
          >
            Crit {critMw.toFixed(1)} MW
          </text>

          {actualPath && (
            <path
              d={actualPath}
              fill="none"
              stroke="#06b6d4"
              strokeWidth="2"
              strokeLinejoin="round"
            />
          )}

          {forecastPath && (
            <path
              d={forecastPath}
              fill="none"
              stroke="#f59e0b"
              strokeWidth="2"
              strokeDasharray="5 4"
              strokeLinejoin="round"
            />
          )}

          {hoverIdx !== null && (
            <line
              x1={xFor(hoverIdx)}
              y1={pad.top}
              x2={xFor(hoverIdx)}
              y2={pad.top + plotH}
              stroke="#64748b"
              strokeWidth="1"
            />
          )}

          {['00:00', '12:00', '24:00', '36:00', '48:00', '+3h'].map((label, idx) => {
            const stepPos =
              idx < 5
                ? Math.round((idx / 4) * Math.max(1, series.length - 1))
                : series.length - 1 + forecastPoints.length;
            return (
              <text
                key={label}
                x={xFor(stepPos)}
                y={height - 8}
                textAnchor="middle"
                className="fill-slate-500 text-[10px] font-mono tabular-nums"
              >
                {label}
              </text>
            );
          })}
        </svg>

        {activePoint && (
          <div className="mt-2 flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums text-slate-300 border-t border-slate-800 pt-2">
            <span className="text-cyan-400">{activePoint.kind}</span>
            <span>Time: {activePoint.label}</span>
            <span>Load: {activePoint.loadMw.toFixed(2)} MW</span>
            <span>
              Utilization: {((activePoint.loadMw / ratedCapacityMw) * 100).toFixed(1)}%
            </span>
            <span>Transformer: {activePoint.tempC.toFixed(1)} °C</span>
          </div>
        )}
      </div>
    </div>
  );
}
