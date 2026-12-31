import { type Coordinates, haversineKm } from "../_shared/geo.ts";
import type { ProfileStopConfig } from "../_shared/profiles.ts";
import type { ParsedDeparture, StopError } from "./prim.ts";

export interface DepartureCard {
  title: string;
  line: string;
  color: string;
  next: number[];
  time: string;
  platform: string | null;
}

export interface StopSchedule {
  id: string;
  name: string;
  lat: number;
  lon: number;
  cards: DepartureCard[];
  error?: StopError;
}

export interface NextTrainResponse {
  updated_at: string;
  stops: StopSchedule[];
}

export interface StopResolutionTarget {
  id: string;
  name: string;
  lat: number;
  lon: number;
  monitoring_ref: string;
  line_ref: string;
  buildCards: (departures: ParsedDeparture[], now: Date) => DepartureCard[];
}

export const MAX_CARDS_PER_STOP = 6;

const PARIS_TIME_FORMATTER = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function formatParisTime(date: Date): string {
  return PARIS_TIME_FORMATTER.format(date);
}

export function computeRemainingMinutes(departure: Date, now: Date): number {
  return Math.max(0, Math.floor((departure.getTime() - now.getTime()) / 60_000));
}

export function buildCard(
  title: string,
  departures: ParsedDeparture[],
  now: Date,
  line: string,
  color: string,
): DepartureCard {
  const top = departures.slice(0, 2);
  const first = top[0];
  return {
    title,
    line,
    color,
    next: top.map((d) => computeRemainingMinutes(d.depDate, now)),
    time: first ? formatParisTime(first.depDate) : "",
    platform: first ? first.platform : null,
  };
}

export function buildGenericStopCards(
  stopName: string,
  departures: ParsedDeparture[],
  now: Date,
  line: string,
  color: string,
  maxCards: number = MAX_CARDS_PER_STOP,
): DepartureCard[] {
  if (departures.length === 0) {
    return [buildCard(`${stopName} → No departures`, [], now, line, color)];
  }

  const groups = new Map<string, ParsedDeparture[]>();
  for (const dep of departures) {
    const label = dep.destName || "Other";
    const group = groups.get(label) ?? [];
    group.push(dep);
    groups.set(label, group);
  }

  const sortedGroups = [...groups.entries()]
    .sort(([, a], [, b]) => a[0].depDate.getTime() - b[0].depDate.getTime())
    .slice(0, maxCards);

  return sortedGroups.map(([destName, deps]) =>
    buildCard(`${stopName} → ${destName}`, deps, now, line, color)
  );
}

export function selectProfileStops(
  stops: ProfileStopConfig[],
  coords: Coordinates | null,
  showOptional: boolean,
): ProfileStopConfig[] {
  return stops.filter((stop) => {
    if (stop.priority === "primary") {
      return true;
    }
    if (showOptional) {
      return true;
    }
    if (coords !== null && typeof stop.radius_m === "number") {
      return haversineKm(coords.lat, coords.lon, stop.lat, stop.lon) * 1000 <= stop.radius_m;
    }
    return false;
  });
}

export function sortStopsByDistance<T extends { lat: number; lon: number }>(
  stops: T[],
  coords: Coordinates | null,
): T[] {
  if (!coords || stops.length <= 1) {
    return stops;
  }
  return [...stops].sort(
    (a, b) =>
      haversineKm(coords.lat, coords.lon, a.lat, a.lon) -
      haversineKm(coords.lat, coords.lon, b.lat, b.lon),
  );
}
