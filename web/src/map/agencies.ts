import type { Mode } from "@tms/shared";
import type { Service } from "./sf-fleet";

export const agencies = {
  muni: "Muni",
  bart: "BART",
  caltrain: "Caltrain",
  ggt: "Golden Gate Transit",
  samtrans: "SamTrans",
} as const;
export type MapAgency = keyof typeof agencies;

export const muniModes = {
  metro: "Metro",
  bus: "Buses",
  cablecar: "Cable cars",
  streetcar: "Streetcar",
} as const satisfies Record<Exclude<Mode, "bart">, string>;
export const muniTypes = Object.keys(muniModes) as (keyof typeof muniModes)[];
// Only leaf choices are stored. Muni's checkbox is derived from these
// same four modes on both maps, including when all four are off.
export type MapFilter = Exclude<MapAgency, "muni"> | keyof typeof muniModes;

export const regional = {
  ggt: { sprite: "gg", color: "#165c43" },
  samtrans: { sprite: "sm", color: "#114d91" },
} as const;
export type RegionalAgency = keyof typeof regional;

export function iconURL(agency: RegionalAgency) {
  return import.meta.env.BASE_URL + "sprites/" + regional[agency].sprite + "_icon.svg";
}

// Route numbers can belong to multiple agencies. Only the explicit
// regional namespace distinguishes those reports from Muni.
export function busAgency(line: string) {
  return line.startsWith("GG:") ? "ggt" : line.startsWith("SM:") ? "samtrans" : "muni";
}

export function cityFilter(mode: Service, line: string): MapFilter {
  switch (mode) {
    case "bus": {
      const agency = busAgency(line);
      return agency === "muni" ? "bus" : agency;
    }
    case "train": return "caltrain";
    case "cable": return "cablecar";
    case "f": return "streetcar";
    default: return mode;
  }
}

// Remember only opt-outs. New agencies start visible and a blocked store
// should never stop either map from opening.
export const hiddenAgenciesKey = "hiddenMapAgencies";
export function readHiddenAgencies(store: Pick<Storage, "getItem"> | null): Set<MapFilter> {
  const hidden = new Set<MapFilter>();
  try {
    const saved: unknown = JSON.parse(store?.getItem(hiddenAgenciesKey) ?? "[]");
    if (Array.isArray(saved)) {
      for (const id of saved) {
        // Older versions had only one Muni switch.
        if (id === "muni") for (const mode of muniTypes) hidden.add(mode);
        else if (typeof id === "string" && (Object.hasOwn(agencies, id) || Object.hasOwn(muniModes, id))) {
          hidden.add(id as MapFilter);
        }
      }
    }
  } catch { /* Malformed preference or unavailable storage. */ }
  return hidden;
}

/** Which of the agencies shown have old data, or "" when none do. */
export function behindNote(stale: { muni: boolean; bart: boolean }, hidden: ReadonlySet<MapFilter>): string {
  const names = [
    ...(stale.muni && muniTypes.some(mode => !hidden.has(mode)) ? ["Muni"] : []),
    ...(stale.bart && !hidden.has("bart") ? ["BART"] : []),
  ];
  return names.length ? `${names.join(" and ")} data ${names.length > 1 ? "are" : "is"} behind` : "";
}
