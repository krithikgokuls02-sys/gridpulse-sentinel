export interface SubstationSpec {
  substationId: string;
  region: string;
  feederName: string;
  ratedCapacityMw: number;
  warningThresholdPct: number;
  criticalThresholdPct: number;
  baseAmbientLoadMw: number;
}

export type PriorityTier = 'critical_corridor' | 'fleet_depot' | 'urban_retail';

export interface ChargingHub {
  hubId: string;
  substationId: string;
  region: string;
  hubName: string;
  priorityTier: PriorityTier;
  maxHubKw: number;
}

export interface ChargerUnit {
  chargerId: string;
  hubId: string;
  substationId: string;
  connectorType: 'CCS1' | 'NACS' | 'CHAdeMO';
  ratedKw: number;
  currentKwCap: number;
  firmwareVersion: string;
  operationalStatus: 'online' | 'throttled' | 'rerouting' | 'maintenance';
}

export interface WeatherGridInterval {
  intervalTs: string;
  substationId: string;
  region: string;
  ambientTempC: number;
  gridCarbonGKwh: number;
  lmpPriceMwh: number;
  weatherStressIndex: number;
  tariffTier: 'standard' | 'peak' | 'peak_critical';
}

export interface SubstationLoadSnapshot {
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
  lmpPriceMwh: number;
  overloadRiskNext30m: 0 | 1;
}

export interface RawTelemetryHeartbeat {
  heartbeatId: string;
  eventTs: string;
  chargerId: string;
  hubId: string;
  substationId: string;
  firmwareVersion: string;
  powerKw: number;
  voltageV: number;
  cabinetTempC: number;
  socPct: number;
  isCharging: 0 | 1;
}

export interface ChargingSessionRecord {
  sessionId: string;
  chargerId: string;
  hubId: string;
  substationId: string;
  vehicleSegment: 'commuter_sedan' | 'fleet_van' | 'rideshare_suv' | 'heavy_delivery';
  startedTs: string;
  durationMin: number;
  energyDeliveredKwh: number;
  peakPowerKw: number;
  sessionStatus: 'active' | 'completed';
}

export interface TrapInjectionSummary {
  nullTimestamps: number;
  powerWattUnitMismatch: number;
  tempFahrenheitUnitMismatch: number;
  duplicateHeartbeats: number;
  negativeEnergyOrSocOob: number;
}

export interface GeneratedGridDataset {
  substations: SubstationSpec[];
  hubs: ChargingHub[];
  chargers: ChargerUnit[];
  weatherGridStress: WeatherGridInterval[];
  substationLoadSnapshots: SubstationLoadSnapshot[];
  chargerTelemetryRaw: RawTelemetryHeartbeat[];
  chargingSessions: ChargingSessionRecord[];
  trapsInjected: TrapInjectionSummary;
}

export const SUBSTATIONS: readonly SubstationSpec[] = [
  {
    substationId: 'SUB-BAY-01',
    region: 'SF-Bay-North',
    feederName: 'Embarcadero-115kV',
    ratedCapacityMw: 42.0,
    warningThresholdPct: 80.0,
    criticalThresholdPct: 90.0,
    baseAmbientLoadMw: 23.5,
  },
  {
    substationId: 'SUB-BAY-02',
    region: 'SF-Bay-South',
    feederName: 'Peninsula-230kV',
    ratedCapacityMw: 58.0,
    warningThresholdPct: 80.0,
    criticalThresholdPct: 90.0,
    baseAmbientLoadMw: 31.0,
  },
  {
    substationId: 'SUB-SJC-01',
    region: 'Silicon-Valley',
    feederName: 'NorthFirst-115kV',
    ratedCapacityMw: 50.0,
    warningThresholdPct: 80.0,
    criticalThresholdPct: 90.0,
    baseAmbientLoadMw: 29.0,
  },
  {
    substationId: 'SUB-VAL-01',
    region: 'Central-Valley',
    feederName: 'Tracy-230kV',
    ratedCapacityMw: 46.0,
    warningThresholdPct: 82.0,
    criticalThresholdPct: 92.0,
    baseAmbientLoadMw: 22.0,
  },
  {
    substationId: 'SUB-COA-01',
    region: 'Coastal-Corridor',
    feederName: 'Monterey-69kV',
    ratedCapacityMw: 28.0,
    warningThresholdPct: 78.0,
    criticalThresholdPct: 88.0,
    baseAmbientLoadMw: 15.0,
  },
  {
    substationId: 'SUB-CEN-01',
    region: 'Sacramento-Metro',
    feederName: 'Midtown-115kV',
    ratedCapacityMw: 48.0,
    warningThresholdPct: 80.0,
    criticalThresholdPct: 90.0,
    baseAmbientLoadMw: 25.5,
  },
];

const CONNECTORS: readonly ChargerUnit['connectorType'][] = ['CCS1', 'NACS', 'CHAdeMO'];
const SEGMENTS: readonly ChargingSessionRecord['vehicleSegment'][] = [
  'commuter_sedan',
  'fleet_van',
  'rideshare_suv',
  'heavy_delivery',
];

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function roundTo(val: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function formatUtcIso(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

export function generateGridDatasets(seed = 42, intervals = 192): GeneratedGridDataset {
  const rand = createMulberry32(seed);
  const randRange = (min: number, max: number) => min + rand() * (max - min);
  const baseMs = Date.UTC(2026, 11, 12, 0, 0, 0);

  const substations = SUBSTATIONS.map((s) => ({...s}));
  const hubs: ChargingHub[] = [];
  const chargers: ChargerUnit[] = [];

  substations.forEach((sub, subIdx) => {
    for (let hOffset = 0; hOffset < 3; hOffset++) {
      const hubNum = subIdx * 3 + hOffset + 1;
      const hubId = `HUB-${String(hubNum).padStart(3, '0')}`;
      const priorityTier: PriorityTier =
        hOffset === 0 ? 'critical_corridor' : hOffset === 1 ? 'fleet_depot' : 'urban_retail';

      hubs.push({
        hubId,
        substationId: sub.substationId,
        region: sub.region,
        hubName: `${sub.region} FastCharge #${hOffset + 1}`,
        priorityTier,
        maxHubKw: hOffset === 0 ? 1050 : 750,
      });

      for (let cOffset = 0; cOffset < 3; cOffset++) {
        const chgNum = (hubNum - 1) * 3 + cOffset + 1;
        const chargerId = `CHG-${String(chgNum).padStart(3, '0')}`;
        const ratedKw = cOffset === 0 ? 350 : 150;
        const firmwareVersion =
          chgNum % 17 === 0 ? 'fw-2.1-raw-w' : chgNum % 19 === 0 ? 'fw-legacy-f' : 'fw-3.4-std';
        chargers.push({
          chargerId,
          hubId,
          substationId: sub.substationId,
          connectorType: CONNECTORS[(chgNum - 1) % CONNECTORS.length],
          ratedKw,
          currentKwCap: ratedKw,
          firmwareVersion,
          operationalStatus: 'online',
        });
      }
    }
  });

  const weatherGridStress: WeatherGridInterval[] = [];
  const substationLoadSnapshots: SubstationLoadSnapshot[] = [];
  const chargerTelemetryRaw: RawTelemetryHeartbeat[] = [];
  const chargingSessions: ChargingSessionRecord[] = [];

  const trapsInjected: TrapInjectionSummary = {
    nullTimestamps: 0,
    powerWattUnitMismatch: 0,
    tempFahrenheitUnitMismatch: 0,
    duplicateHeartbeats: 0,
    negativeEnergyOrSocOob: 0,
  };

  let sessionCounter = 1;

  for (let step = 0; step < intervals; step++) {
    const tsMs = baseMs + step * 15 * 60 * 1000;
    const tsIso = formatUtcIso(tsMs);
    const dt = new Date(tsMs);
    const hourOfDay = dt.getUTCHours() + dt.getUTCMinutes() / 60;

    const commuterWave = Math.exp(-((hourOfDay - 17.5) ** 2) / 14.0);
    const morningWave = 0.55 * Math.exp(-((hourOfDay - 9.0) ** 2) / 8.0);
    const solarDip = 0.2 * Math.exp(-((hourOfDay - 13.0) ** 2) / 6.0);
    const demandFactor = 0.38 + 0.52 * commuterWave + morningWave - solarDip;

    substations.forEach((sub, subIdx) => {
      const ambientTempC = roundTo(
        21.0 +
          11.5 * Math.exp(-((hourOfDay - 15.5) ** 2) / 22.0) +
          subIdx * 1.1 +
          randRange(-0.8, 0.8),
        2,
      );
      const gridCarbonGKwh = roundTo(210 + 140 * commuterWave + randRange(-15, 15), 1);
      const lmpPriceMwh = roundTo(42 + 95 * commuterWave ** 1.4 + randRange(-4, 6), 2);
      const weatherStressIndex = roundTo(
        Math.min(1, Math.max(0.05, 0.25 + 0.45 * commuterWave + Math.max(0, (ambientTempC - 28) / 22))),
        3,
      );

      weatherGridStress.push({
        intervalTs: tsIso,
        substationId: sub.substationId,
        region: sub.region,
        ambientTempC,
        gridCarbonGKwh,
        lmpPriceMwh,
        weatherStressIndex,
        tariffTier:
          weatherStressIndex >= 0.75
            ? 'peak_critical'
            : weatherStressIndex >= 0.52
              ? 'peak'
              : 'standard',
      });

      const subChargers = chargers.filter((c) => c.substationId === sub.substationId);
      let evLoadMw = 0;
      let activeSessionsCount = 0;

      for (const chg of subChargers) {
        const chgNum = Number(chg.chargerId.split('-')[1]);
        const isActive =
          rand() < Math.min(0.95, Math.max(0.18, demandFactor + (subIdx === 0 || subIdx === 2 ? 0.08 : 0)));
        const powerKw = isActive
          ? roundTo(chg.ratedKw * randRange(0.55, 0.96), 2)
          : roundTo(randRange(0.2, 1.4), 2);
        if (isActive) {
          activeSessionsCount += 1;
          evLoadMw += powerKw / 1000.0;
        }

        const cabinetTempC = roundTo(ambientTempC + (isActive ? 14.5 : 3.0) + randRange(-1, 1.5), 2);
        const voltageV = roundTo(
          chg.ratedKw >= 300 ? randRange(765, 825) : randRange(390, 460),
          1,
        );
        const socPct = isActive ? roundTo(randRange(18, 88), 1) : 0;

        let rawTs = tsIso;
        let rawPower = powerKw;
        let rawTemp = cabinetTempC;
        let rawSoc = socPct;

        if ((step * 13 + chgNum) % 47 === 0) {
          rawTs = '';
          trapsInjected.nullTimestamps += 1;
        }
        if (chg.firmwareVersion === 'fw-2.1-raw-w' && step % 4 === 0) {
          rawPower = roundTo(powerKw * 1000, 1);
          trapsInjected.powerWattUnitMismatch += 1;
        }
        if (chg.firmwareVersion === 'fw-legacy-f' && step % 5 === 0) {
          rawTemp = roundTo((cabinetTempC * 9) / 5 + 32, 2);
          trapsInjected.tempFahrenheitUnitMismatch += 1;
        }
        if ((step + chgNum) % 113 === 0 && isActive) {
          rawSoc = roundTo(socPct + 100, 1);
          trapsInjected.negativeEnergyOrSocOob += 1;
        }

        const hb: RawTelemetryHeartbeat = {
          heartbeatId: `HB-${String(step).padStart(3, '0')}-${chg.chargerId}`,
          eventTs: rawTs,
          chargerId: chg.chargerId,
          hubId: chg.hubId,
          substationId: sub.substationId,
          firmwareVersion: chg.firmwareVersion,
          powerKw: rawPower,
          voltageV,
          cabinetTempC: rawTemp,
          socPct: rawSoc,
          isCharging: isActive ? 1 : 0,
        };
        chargerTelemetryRaw.push(hb);

        if (rawTs !== '' && (step * 7 + chgNum) % 61 === 0) {
          chargerTelemetryRaw.push({
            ...hb,
            heartbeatId: `${hb.heartbeatId}-DUP`,
          });
          trapsInjected.duplicateHeartbeats += 1;
        }

        if (isActive && step % 2 === 0) {
          const durationMin = Math.floor(randRange(14, 49));
          let energyDeliveredKwh = roundTo(powerKw * (durationMin / 60) * 0.92, 2);
          if (sessionCounter % 97 === 0) {
            energyDeliveredKwh = -Math.abs(energyDeliveredKwh);
            trapsInjected.negativeEnergyOrSocOob += 1;
          }
          chargingSessions.push({
            sessionId: `SES-${String(sessionCounter).padStart(6, '0')}`,
            chargerId: chg.chargerId,
            hubId: chg.hubId,
            substationId: sub.substationId,
            vehicleSegment: SEGMENTS[sessionCounter % SEGMENTS.length],
            startedTs: tsIso,
            durationMin,
            energyDeliveredKwh,
            peakPowerKw: powerKw,
            sessionStatus: step >= intervals - 2 ? 'active' : 'completed',
          });
          sessionCounter += 1;
        }
      }

      const feederAmbientMw = sub.baseAmbientLoadMw * (0.72 + 0.52 * commuterWave + 0.18 * morningWave);
      const scaledEvMw = evLoadMw * 3.8;
      const loadMw = roundTo(feederAmbientMw + scaledEvMw + randRange(-0.7, 0.9), 3);
      const utilizationPct = roundTo((loadMw / sub.ratedCapacityMw) * 100, 2);
      const transformerTempC = roundTo(
        44 + 0.42 * utilizationPct + Math.max(0, ambientTempC - 22) * 0.65 + randRange(-0.8, 0.8),
        2,
      );
      const overloadRiskNext30m: 0 | 1 =
        utilizationPct >= sub.warningThresholdPct || transformerTempC >= 82.0 ? 1 : 0;

      substationLoadSnapshots.push({
        intervalTs: tsIso,
        substationId: sub.substationId,
        region: sub.region,
        ratedCapacityMw: sub.ratedCapacityMw,
        loadMw,
        evLoadMw: roundTo(scaledEvMw, 3),
        utilizationPct,
        transformerTempC,
        activeEvSessions: activeSessionsCount,
        ambientTempC,
        lmpPriceMwh,
        overloadRiskNext30m,
      });
    });
  }

  return {
    substations,
    hubs,
    chargers,
    weatherGridStress,
    substationLoadSnapshots,
    chargerTelemetryRaw,
    chargingSessions,
    trapsInjected,
  };
}
