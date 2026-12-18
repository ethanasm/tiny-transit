import type { Service } from "./sf-fleet";

export const agencies = {
  muni: "Muni",
  bart: "BART",
  caltrain: "Caltrain",
  ggt: "Golden Gate Transit",
  samtrans: "SamTrans",
} as const;
export type MapAgency = keyof typeof agencies;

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

export function agencyOf(mode: Service, line: string): MapAgency {
  if (mode === "bus") return busAgency(line);
  return mode === "train" ? "caltrain" : mode === "bart" ? "bart" : "muni";
}

// Remember only opt-outs. New agencies start visible and a blocked store
// should never stop either map from opening.
export const hiddenAgenciesKey = "hiddenMapAgencies";
export function readHiddenAgencies(store: Pick<Storage, "getItem"> | null): Set<MapAgency> {
  try {
    const saved: unknown = JSON.parse(store?.getItem(hiddenAgenciesKey) ?? "[]");
    if (Array.isArray(saved)) {
      return new Set(saved.filter((id): id is MapAgency => typeof id === "string" && Object.hasOwn(agencies, id)));
    }
  } catch { /* Malformed preference or unavailable storage. */ }
  return new Set();
}
