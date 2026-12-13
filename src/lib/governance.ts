import type {PriorityTier} from './gridData.ts';

export interface SemanticMetricSpec {
  metricId: string;
  metricName: string;
  unit: string;
  formula: string;
  warningThreshold: number;
  criticalThreshold: number;
}

export interface ReroutingPolicySpec {
  policyId: string;
  priorityTier: PriorityTier;
  minChargerCapKw: number;
  maxShedFraction: number;
  maxConsecutiveThrottleMin: number;
  rationale: string;
}

export const SEMANTIC_METRICS: readonly SemanticMetricSpec[] = [
  {
    metricId: 'substation_utilization_pct',
    metricName: 'Substation Utilization',
    unit: '%',
    formula: '(load_mw / rated_capacity_mw) * 100',
    warningThreshold: 80,
    criticalThreshold: 90,
  },
  {
    metricId: 'ev_load_share_pct',
    metricName: 'EV Charging Load Share',
    unit: '%',
    formula: '(ev_load_mw / load_mw) * 100',
    warningThreshold: 35,
    criticalThreshold: 50,
  },
  {
    metricId: 'thermal_headroom_c',
    metricName: 'Transformer Thermal Headroom',
    unit: '°C',
    formula: '95.0 - transformer_temp_c',
    warningThreshold: 13,
    criticalThreshold: 5,
  },
];

export const REROUTING_POLICIES: Record<PriorityTier, ReroutingPolicySpec> = {
  critical_corridor: {
    policyId: 'POL-CORRIDOR-01',
    priorityTier: 'critical_corridor',
    minChargerCapKw: 100,
    maxShedFraction: 0.35,
    maxConsecutiveThrottleMin: 45,
    rationale: 'Interstate corridors never throttle below 100 kW per stall to protect driver SLAs.',
  },
  fleet_depot: {
    policyId: 'POL-FLEET-02',
    priorityTier: 'fleet_depot',
    minChargerCapKw: 75,
    maxShedFraction: 0.5,
    maxConsecutiveThrottleMin: 90,
    rationale: 'Commercial fleet depots allow automated throttling down to 75 kW during feeder peaks.',
  },
  urban_retail: {
    policyId: 'POL-RETAIL-03',
    priorityTier: 'urban_retail',
    minChargerCapKw: 50,
    maxShedFraction: 0.65,
    maxConsecutiveThrottleMin: 120,
    rationale: 'Urban retail hubs absorb first-wave load shedding down to 50 kW and reroute arrivals.',
  },
};

function roundTo(val: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

export function computeSubstationMetrics(
  loadMw: number,
  ratedCapacityMw: number,
  evLoadMw: number,
  transformerTempC: number,
) {
  const utilizationPct = roundTo((loadMw / ratedCapacityMw) * 100, 2);
  const evLoadSharePct = loadMw > 0 ? roundTo((evLoadMw / loadMw) * 100, 2) : 0;
  const thermalHeadroomC = roundTo(95 - transformerTempC, 2);
  return {utilizationPct, evLoadSharePct, thermalHeadroomC};
}

export function evaluateInterventionPolicy(
  priorityTier: PriorityTier,
  requestedCapKw: number,
  utilizationPct: number,
  transformerTempC: number,
) {
  const policy = REROUTING_POLICIES[priorityTier];
  if (requestedCapKw < 0) {
    return {
      allowed: false,
      policyId: policy.policyId,
      effectiveCapKw: policy.minChargerCapKw,
      clampedToSlaFloor: false,
      reason: 'Target kW cap cannot be negative.',
    };
  }

  const effectiveCapKw = Math.max(requestedCapKw, policy.minChargerCapKw);
  const clampedToSlaFloor = effectiveCapKw !== requestedCapKw;
  const stressActive = utilizationPct >= 78 || transformerTempC >= 80;

  if (!stressActive && effectiveCapKw < 150) {
    return {
      allowed: false,
      policyId: policy.policyId,
      effectiveCapKw: 150,
      clampedToSlaFloor: false,
      reason: `Utilization (${utilizationPct.toFixed(1)}%) and temperature (${transformerTempC.toFixed(1)}°C) are below stress trigger thresholds.`,
    };
  }

  return {
    allowed: true,
    policyId: policy.policyId,
    effectiveCapKw: roundTo(effectiveCapKw, 1),
    clampedToSlaFloor,
    reason:
      `Approved under ${policy.policyId}; effective cap ${effectiveCapKw.toFixed(1)} kW` +
      (clampedToSlaFloor ? ' (raised to SLA floor).' : '.'),
  };
}
