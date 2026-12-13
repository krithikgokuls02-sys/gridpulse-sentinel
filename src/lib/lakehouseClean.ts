import type {
  ChargingSessionRecord,
  RawTelemetryHeartbeat,
  WeatherGridInterval,
} from './gridData.ts';

export interface CuratedTelemetryHeartbeat {
  heartbeatId: string;
  eventTs: string;
  chargerId: string;
  hubId: string;
  substationId: string;
  powerKw: number;
  voltageV: number;
  cabinetTempC: number;
  socPct: number;
  isCharging: 0 | 1;
  remediationNote: string;
}

export interface RemediationSample {
  heartbeatId: string;
  chargerId: string;
  trapType: string;
  rawValue: string;
  repairedValue: string;
}

export interface TelemetryQualityReport {
  rawRows: number;
  curatedRows: number;
  droppedNullTimestamps: number;
  repairedWattUnits: number;
  repairedFahrenheitUnits: number;
  deduplicatedHeartbeats: number;
  clampedSocValues: number;
  repairedNegativeEnergySessions: number;
  samples: RemediationSample[];
}

export interface SubstationTelemetrySummary {
  substationId: string;
  activeChargerCount: number;
  totalEvMwhSamples: number;
  peakCabinetTempC: number;
  avgLmpPriceMwh: number;
}

function roundTo(val: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

export function cleanAndDeduplicateTelemetry(
  rawRows: RawTelemetryHeartbeat[],
  rawSessions: ChargingSessionRecord[],
): {
  curatedTelemetry: CuratedTelemetryHeartbeat[];
  curatedSessions: ChargingSessionRecord[];
  qualityReport: TelemetryQualityReport;
} {
  let droppedNullTimestamps = 0;
  let repairedWattUnits = 0;
  let repairedFahrenheitUnits = 0;
  let deduplicatedHeartbeats = 0;
  let clampedSocValues = 0;
  const samples: RemediationSample[] = [];
  const seenKeys = new Map<string, CuratedTelemetryHeartbeat>();

  for (const row of rawRows) {
    const eventTs = row.eventTs.trim();
    if (!eventTs) {
      droppedNullTimestamps += 1;
      if (samples.length < 8) {
        samples.push({
          heartbeatId: row.heartbeatId,
          chargerId: row.chargerId,
          trapType: 'Null Timestamp',
          rawValue: 'event_ts=""',
          repairedValue: 'Quarantined / dropped',
        });
      }
      continue;
    }

    const dedupKey = `${row.chargerId}::${eventTs}`;
    if (seenKeys.has(dedupKey)) {
      deduplicatedHeartbeats += 1;
      if (samples.length < 8) {
        samples.push({
          heartbeatId: row.heartbeatId,
          chargerId: row.chargerId,
          trapType: 'Duplicate Heartbeat',
          rawValue: `${row.chargerId} @ ${eventTs}`,
          repairedValue: 'Deduplicated canonical row kept',
        });
      }
      continue;
    }

    const notes: string[] = [];
    let powerKw = row.powerKw;
    if (row.firmwareVersion === 'fw-2.1-raw-w' || powerKw > 1000) {
      const orig = powerKw;
      powerKw = roundTo(powerKw / 1000, 2);
      repairedWattUnits += 1;
      notes.push('W->kW');
      if (samples.length < 8) {
        samples.push({
          heartbeatId: row.heartbeatId,
          chargerId: row.chargerId,
          trapType: 'Watts Unit Mismatch',
          rawValue: `${orig} W`,
          repairedValue: `${powerKw} kW`,
        });
      }
    } else {
      powerKw = roundTo(powerKw, 2);
    }

    let cabinetTempC = row.cabinetTempC;
    if (row.firmwareVersion === 'fw-legacy-f' || cabinetTempC > 75) {
      const orig = cabinetTempC;
      cabinetTempC = roundTo(((cabinetTempC - 32) * 5) / 9, 2);
      repairedFahrenheitUnits += 1;
      notes.push('F->C');
      if (samples.length < 8) {
        samples.push({
          heartbeatId: row.heartbeatId,
          chargerId: row.chargerId,
          trapType: 'Fahrenheit Mismatch',
          rawValue: `${orig} °F`,
          repairedValue: `${cabinetTempC} °C`,
        });
      }
    } else {
      cabinetTempC = roundTo(cabinetTempC, 2);
    }

    let socPct = row.socPct;
    if (socPct > 100 || socPct < 0) {
      const orig = socPct;
      socPct = Math.min(100, Math.max(0, socPct));
      clampedSocValues += 1;
      notes.push('SoC clamped');
      if (samples.length < 8) {
        samples.push({
          heartbeatId: row.heartbeatId,
          chargerId: row.chargerId,
          trapType: 'SoC Out of Bounds',
          rawValue: `${orig}%`,
          repairedValue: `${roundTo(socPct, 1)}%`,
        });
      }
    }

    seenKeys.set(dedupKey, {
      heartbeatId: row.heartbeatId,
      eventTs,
      chargerId: row.chargerId,
      hubId: row.hubId,
      substationId: row.substationId,
      powerKw,
      voltageV: row.voltageV,
      cabinetTempC,
      socPct: roundTo(socPct, 1),
      isCharging: row.isCharging,
      remediationNote: notes.join('; '),
    });
  }

  let repairedNegativeEnergySessions = 0;
  const curatedSessions = rawSessions.map((ses) => {
    if (ses.energyDeliveredKwh < 0) {
      repairedNegativeEnergySessions += 1;
      return {...ses, energyDeliveredKwh: roundTo(Math.abs(ses.energyDeliveredKwh), 2)};
    }
    return {...ses};
  });

  const curatedTelemetry = Array.from(seenKeys.values());
  return {
    curatedTelemetry,
    curatedSessions,
    qualityReport: {
      rawRows: rawRows.length,
      curatedRows: curatedTelemetry.length,
      droppedNullTimestamps,
      repairedWattUnits,
      repairedFahrenheitUnits,
      deduplicatedHeartbeats,
      clampedSocValues,
      repairedNegativeEnergySessions,
      samples,
    },
  };
}

export function aggregateTelemetryBySubstation(
  curatedTelemetry: CuratedTelemetryHeartbeat[],
  weatherRows: WeatherGridInterval[],
): SubstationTelemetrySummary[] {
  const weatherIdx = new Map<string, WeatherGridInterval>();
  for (const w of weatherRows) {
    weatherIdx.set(`${w.substationId}::${w.intervalTs}`, w);
  }

  const buckets = new Map<
    string,
    {chargers: Set<string>; totalKw: number; peakTemp: number; lmps: number[]}
  >();

  for (const row of curatedTelemetry) {
    if (row.isCharging !== 1) continue;
    let bucket = buckets.get(row.substationId);
    if (!bucket) {
      bucket = {chargers: new Set(), totalKw: 0, peakTemp: 0, lmps: []};
      buckets.set(row.substationId, bucket);
    }
    bucket.chargers.add(row.chargerId);
    bucket.totalKw += row.powerKw;
    bucket.peakTemp = Math.max(bucket.peakTemp, row.cabinetTempC);
    const w = weatherIdx.get(`${row.substationId}::${row.eventTs}`);
    if (w) bucket.lmps.push(w.lmpPriceMwh);
  }

  return Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([substationId, b]) => ({
      substationId,
      activeChargerCount: b.chargers.size,
      totalEvMwhSamples: roundTo(b.totalKw / 1000, 3),
      peakCabinetTempC: roundTo(b.peakTemp, 2),
      avgLmpPriceMwh:
        b.lmps.length > 0 ? roundTo(b.lmps.reduce((s, v) => s + v, 0) / b.lmps.length, 2) : 0,
    }));
}
