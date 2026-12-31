import { type Coordinates, haversineKm } from "../_shared/geo.ts";
import { buildCard, type DepartureCard, type StopResolutionTarget } from "./cards.ts";
import type { ParsedDeparture } from "./prim.ts";

export const LINE_R_REF = "STIF:Line::C01731:";
export const LINE_R_CODE = "R";
export const LINE_R_COLOR = "#FF82B4";

export const LINE_34_REF = "STIF:Line::C00815:";
export const LINE_34_CODE = "34";
export const LINE_34_COLOR = "#3C91DC";

export const BOURRON_STOP_REF = "STIF:StopArea:SP:47124:";
export const GDL_STOP_REF = "STIF:StopArea:SP:470195:";
export const MONTARGIS_DEST_REF = "STIF:StopArea:SP:411482:";

export const MELUN_STOP_REF = "STIF:StopArea:SP:426229:";
export const MELUN_LAT = 48.5262;
export const MELUN_LON = 2.6558;
export const MELUN_RADIUS_KM = 5;
const CHATEAU_LANDON_DEST_REF = "STIF:StopPoint:Q:34048:";

export function isNearMelun(coords: Coordinates): boolean {
  return haversineKm(coords.lat, coords.lon, MELUN_LAT, MELUN_LON) <= MELUN_RADIUS_KM;
}

function isMontargis(departure: ParsedDeparture): boolean {
  return departure.destRef === MONTARGIS_DEST_REF ||
    departure.destName.toLowerCase().includes("montargis");
}

function buildBourronCards(
  departures: ParsedDeparture[],
  now: Date,
): DepartureCard[] {
  const toParis = departures.filter(
    (d) => d.dirRef === "Retour" || d.destRef === GDL_STOP_REF,
  );
  const toMontargis = departures.filter(
    (d) => d.dirRef === "Aller" && d.destRef !== GDL_STOP_REF,
  );

  return [
    buildCard("Bourron → Paris GdL", toParis, now, LINE_R_CODE, LINE_R_COLOR),
    buildCard("Bourron → Montargis", toMontargis, now, LINE_R_CODE, LINE_R_COLOR),
  ];
}

function buildGdlCards(
  departures: ParsedDeparture[],
  now: Date,
): DepartureCard[] {
  const outbound = departures.filter(
    (d) => d.dirRef !== "Retour" && d.destRef !== GDL_STOP_REF,
  );

  const toMontargis = outbound.filter(isMontargis);
  const otherGroups = new Map<string, ParsedDeparture[]>();

  for (const dep of outbound) {
    if (isMontargis(dep)) {
      continue;
    }
    const label = dep.destName || "Other";
    const group = otherGroups.get(label) ?? [];
    group.push(dep);
    otherGroups.set(label, group);
  }

  // Keep GDL → Montargis first; include other Line R branches sorted by next departure.
  const sortedOthers = [...otherGroups.entries()].sort(
    ([, a], [, b]) => a[0].depDate.getTime() - b[0].depDate.getTime(),
  );

  return [
    buildCard("GDL → Montargis", toMontargis, now, LINE_R_CODE, LINE_R_COLOR),
    ...sortedOthers.map(([label, deps]) =>
      buildCard(`GDL → ${label}`, deps, now, LINE_R_CODE, LINE_R_COLOR)
    ),
  ];
}

function melunDestinationLabel(dep: ParsedDeparture): string {
  if (
    dep.destRef === CHATEAU_LANDON_DEST_REF ||
    dep.destName.toLowerCase().includes("verdun")
  ) {
    return "Château-Landon";
  }
  return dep.destName || "South";
}

function buildMelunCards(
  departures: ParsedDeparture[],
  now: Date,
): DepartureCard[] {
  if (departures.length === 0) {
    return [buildCard("Melun → Château-Landon", [], now, LINE_34_CODE, LINE_34_COLOR)];
  }

  const groups = new Map<string, ParsedDeparture[]>();
  for (const dep of departures) {
    const label = melunDestinationLabel(dep);
    const group = groups.get(label) ?? [];
    group.push(dep);
    groups.set(label, group);
  }

  const sortedGroups = [...groups.entries()].sort(
    ([, a], [, b]) => a[0].depDate.getTime() - b[0].depDate.getTime(),
  );

  return sortedGroups.map(([label, deps]) =>
    buildCard(`Melun → ${label}`, deps, now, LINE_34_CODE, LINE_34_COLOR)
  );
}

export function buildDefaultTargets(
  coords: Coordinates | null,
  showOptional: boolean,
): StopResolutionTarget[] {
  const targets: StopResolutionTarget[] = [
    {
      id: "bourron",
      name: "Bourron",
      lat: 48.3422,
      lon: 2.7106,
      monitoring_ref: BOURRON_STOP_REF,
      line_ref: LINE_R_REF,
      buildCards: (departures, currentNow) => buildBourronCards(departures, currentNow),
    },
    {
      id: "gdl",
      name: "Gare de Lyon",
      lat: 48.8448,
      lon: 2.3735,
      monitoring_ref: GDL_STOP_REF,
      line_ref: LINE_R_REF,
      buildCards: (departures, currentNow) => buildGdlCards(departures, currentNow),
    },
  ];

  if (showOptional || (coords !== null && isNearMelun(coords))) {
    targets.push({
      id: "melun",
      name: "Melun",
      lat: MELUN_LAT,
      lon: MELUN_LON,
      monitoring_ref: MELUN_STOP_REF,
      line_ref: LINE_34_REF,
      buildCards: (departures, currentNow) => buildMelunCards(departures, currentNow),
    });
  }

  return targets;
}
