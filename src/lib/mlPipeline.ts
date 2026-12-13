import type {SubstationLoadSnapshot, WeatherGridInterval} from './gridData.ts';

export interface EngineeredFeatureRow {
  intervalTs: string;
  substationId: string;
  region: string;
  ratedCapacityMw: number;
  loadMw: number;
  evLoadMw: number;
  utilizationPct: number;
  transformerTempC: number;
  activeEvSessions: number;
  ambientTempC: number;
  weatherStressIndex: number;
  lmpPriceMwh: number;
  prev15mUtilizationPct: number;
  overloadRiskNext30m: 0 | 1;
}

export interface FeatureImportanceItem {
  feature: string;
  label: string;
  weight: number;
  normalizedImportance: number;
}

export interface SubstationPrediction {
  substationId: string;
  region: string;
  intervalTs: string;
  utilizationPct: number;
  transformerTempC: number;
  predictedOverloadRisk: 0 | 1;
  overloadProbability: number;
}

export interface SubstationForecast {
  substationId: string;
  region: string;
  currentLoadMw: number;
  forecastLoadMw3h: number;
  ratedCapacityMw: number;
  forecastUtilizationPct: number;
  horizonSeriesMw: number[];
}

export interface ModelEvaluationSummary {
  trainRows: number;
  testRows: number;
  accuracy: number;
  precision: number;
  recall: number;
  f1Score: number;
  rocAuc: number;
  confusionMatrix: {tp: number; fp: number; fn: number; tn: number};
  featureImportance: FeatureImportanceItem[];
  latestPredictions: SubstationPrediction[];
  forecastsNext3h: SubstationForecast[];
}

const FEATURE_META: readonly {key: keyof EngineeredFeatureRow; label: string}[] = [
  {key: 'utilizationPct', label: 'Substation Utilization (%)'},
  {key: 'transformerTempC', label: 'Transformer Temp (°C)'},
  {key: 'activeEvSessions', label: 'Active EV Sessions'},
  {key: 'ambientTempC', label: 'Ambient Temp (°C)'},
  {key: 'weatherStressIndex', label: 'Weather Stress Index'},
  {key: 'lmpPriceMwh', label: 'LMP Price ($/MWh)'},
  {key: 'prev15mUtilizationPct', label: '15m Lag Utilization (%)'},
];

function roundTo(val: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

export function buildFeatureRecords(
  loads: SubstationLoadSnapshot[],
  weather: WeatherGridInterval[],
): EngineeredFeatureRow[] {
  const weatherIdx = new Map<string, WeatherGridInterval>();
  for (const w of weather) {
    weatherIdx.set(`${w.substationId}::${w.intervalTs}`, w);
  }

  const bySub = new Map<string, SubstationLoadSnapshot[]>();
  for (const row of loads) {
    const arr = bySub.get(row.substationId) ?? [];
    arr.push(row);
    bySub.set(row.substationId, arr);
  }

  const features: EngineeredFeatureRow[] = [];
  for (const [subId, rows] of Array.from(bySub.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    rows.sort((a, b) => a.intervalTs.localeCompare(b.intervalTs));
    let prevUtil: number | null = null;
    for (const r of rows) {
      const w = weatherIdx.get(`${subId}::${r.intervalTs}`);
      features.push({
        intervalTs: r.intervalTs,
        substationId: subId,
        region: r.region,
        ratedCapacityMw: r.ratedCapacityMw,
        loadMw: r.loadMw,
        evLoadMw: r.evLoadMw,
        utilizationPct: r.utilizationPct,
        transformerTempC: r.transformerTempC,
        activeEvSessions: r.activeEvSessions,
        ambientTempC: w?.ambientTempC ?? r.ambientTempC,
        weatherStressIndex: w?.weatherStressIndex ?? 0.35,
        lmpPriceMwh: w?.lmpPriceMwh ?? r.lmpPriceMwh,
        prev15mUtilizationPct: prevUtil ?? r.utilizationPct,
        overloadRiskNext30m: r.overloadRiskNext30m,
      });
      prevUtil = r.utilizationPct;
    }
  }

  features.sort((a, b) =>
    a.intervalTs === b.intervalTs
      ? a.substationId.localeCompare(b.substationId)
      : a.intervalTs.localeCompare(b.intervalTs),
  );
  return features;
}

export function trainAndEvaluateOverloadModel(
  loads: SubstationLoadSnapshot[],
  weather: WeatherGridInterval[],
): {features: EngineeredFeatureRow[]; evaluation: ModelEvaluationSummary} {
  const features = buildFeatureRecords(loads, weather);
  const splitIdx = Math.floor(features.length * 0.8);
  const trainRows = features.slice(0, splitIdx);
  const testRows = features.slice(splitIdx);

  const means: number[] = [];
  const stds: number[] = [];
  for (const f of FEATURE_META) {
    const vals = trainRows.map((r) => Number(r[f.key]));
    const mean = vals.reduce((s, v) => s + v, 0) / Math.max(1, vals.length);
    const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, vals.length);
    means.push(mean);
    stds.push(Math.sqrt(variance) || 1);
  }

  const transform = (rows: EngineeredFeatureRow[]): number[][] =>
    rows.map((r) => FEATURE_META.map((f, i) => (Number(r[f.key]) - means[i]) / stds[i]));

  const xTrain = transform(trainRows);
  const yTrain = trainRows.map((r) => r.overloadRiskNext30m);

  // Class-balanced sample weights matching scikit-learn class_weight='balanced'
  const posCount = yTrain.filter((y) => y === 1).length || 1;
  const negCount = yTrain.length - posCount || 1;
  const posWeight = yTrain.length / (2 * posCount);
  const negWeight = yTrain.length / (2 * negCount);

  const weights = new Array<number>(FEATURE_META.length).fill(0);
  let bias = 0;
  const lr = 0.25;

  for (let epoch = 0; epoch < 220; epoch++) {
    const gradW = new Array<number>(FEATURE_META.length).fill(0);
    let gradB = 0;
    let weightSum = 0;
    for (let i = 0; i < xTrain.length; i++) {
      const xi = xTrain[i];
      const yi = yTrain[i];
      const sw = yi === 1 ? posWeight : negWeight;
      weightSum += sw;
      let z = bias;
      for (let j = 0; j < weights.length; j++) z += weights[j] * xi[j];
      z = Math.max(-30, Math.min(30, z));
      const prob = 1 / (1 + Math.exp(-z));
      const err = (prob - yi) * sw;
      gradB += err;
      for (let j = 0; j < xi.length; j++) gradW[j] += err * xi[j];
    }
    bias -= lr * (gradB / weightSum);
    for (let j = 0; j < weights.length; j++) {
      weights[j] -= lr * (gradW[j] / weightSum + 0.01 * weights[j]);
    }
  }

  const xTest = transform(testRows);
  const yTest = testRows.map((r) => r.overloadRiskNext30m);
  const yProb: number[] = [];
  const yPred: (0 | 1)[] = [];

  for (const xi of xTest) {
    let z = bias;
    for (let j = 0; j < weights.length; j++) z += weights[j] * xi[j];
    z = Math.max(-30, Math.min(30, z));
    const p = 1 / (1 + Math.exp(-z));
    yProb.push(roundTo(p, 4));
    yPred.push(p >= 0.5 ? 1 : 0);
  }

  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  for (let i = 0; i < yTest.length; i++) {
    if (yTest[i] === 1 && yPred[i] === 1) tp++;
    else if (yTest[i] === 0 && yPred[i] === 1) fp++;
    else if (yTest[i] === 1 && yPred[i] === 0) fn++;
    else tn++;
  }

  const accuracy = yTest.length > 0 ? roundTo((tp + tn) / yTest.length, 4) : 0;
  const precision = tp + fp > 0 ? roundTo(tp / (tp + fp), 4) : 0;
  const recall = tp + fn > 0 ? roundTo(tp / (tp + fn), 4) : 0;
  const f1Score = precision + recall > 0 ? roundTo((2 * precision * recall) / (precision + recall), 4) : 0;

  const posProbs = yProb.filter((_, i) => yTest[i] === 1);
  const negProbs = yProb.filter((_, i) => yTest[i] === 0);
  let rocAuc = 0.5;
  if (posProbs.length > 0 && negProbs.length > 0) {
    let wins = 0;
    for (const pPos of posProbs) {
      for (const pNeg of negProbs) {
        if (pPos > pNeg) wins += 1;
        else if (pPos === pNeg) wins += 0.5;
      }
    }
    rocAuc = roundTo(wins / (posProbs.length * negProbs.length), 4);
  }

  const maxAbsW = Math.max(0.0001, ...weights.map((w) => Math.abs(w)));
  const featureImportance: FeatureImportanceItem[] = FEATURE_META.map((f, idx) => ({
    feature: String(f.key),
    label: f.label,
    weight: roundTo(weights[idx], 3),
    normalizedImportance: roundTo((Math.abs(weights[idx]) / maxAbsW) * 100, 1),
  })).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));

  const latestMap = new Map<string, SubstationPrediction>();
  testRows.forEach((row, idx) => {
    latestMap.set(row.substationId, {
      substationId: row.substationId,
      region: row.region,
      intervalTs: row.intervalTs,
      utilizationPct: row.utilizationPct,
      transformerTempC: row.transformerTempC,
      predictedOverloadRisk: yPred[idx],
      overloadProbability: yProb[idx],
    });
  });

  const bySub = new Map<string, EngineeredFeatureRow[]>();
  for (const row of features) {
    const arr = bySub.get(row.substationId) ?? [];
    arr.push(row);
    bySub.set(row.substationId, arr);
  }

  const forecastsNext3h: SubstationForecast[] = Array.from(bySub.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([subId, rows]) => {
      rows.sort((a, b) => a.intervalTs.localeCompare(b.intervalTs));
      const recent = rows.slice(-6);
      const recentLoads = recent.map((r) => r.loadMw);
      const alpha = 0.45;
      let level = recentLoads[0];
      for (let i = 1; i < recentLoads.length; i++) {
        level = alpha * recentLoads[i] + (1 - alpha) * level;
      }
      const slope = (recentLoads[recentLoads.length - 1] - recentLoads[0]) / Math.max(1, recentLoads.length - 1);
      const horizonSeriesMw = Array.from({length: 12}, (_, h) =>
        roundTo(Math.max(0, level + slope * ((h + 1) * 0.25)), 2),
      );
      const rated = rows[rows.length - 1].ratedCapacityMw;
      const forecastMw = horizonSeriesMw[horizonSeriesMw.length - 1];
      return {
        substationId: subId,
        region: rows[rows.length - 1].region,
        currentLoadMw: roundTo(recentLoads[recentLoads.length - 1], 2),
        forecastLoadMw3h: forecastMw,
        ratedCapacityMw: rated,
        forecastUtilizationPct: roundTo((forecastMw / rated) * 100, 2),
        horizonSeriesMw,
      };
    });

  return {
    features,
    evaluation: {
      trainRows: trainRows.length,
      testRows: testRows.length,
      accuracy,
      precision,
      recall,
      f1Score,
      rocAuc,
      confusionMatrix: {tp, fp, fn, tn},
      featureImportance,
      latestPredictions: Array.from(latestMap.values()).sort(
        (a, b) => b.overloadProbability - a.overloadProbability,
      ),
      forecastsNext3h,
    },
  };
}
