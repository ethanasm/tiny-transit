import { expect, test } from "vitest";
import { RECENTS_KEY } from "../ui/account-key";
import { keepRecent, recentPlaces } from "./recents";

function shelf(value?: string) {
  const kept = new Map(value === undefined ? [] : [[RECENTS_KEY, value]]);
  return { kept, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
}
const place = (name: string, x = 1) => ({ name, detail: "Landmark", x, y: 2 });

test("the newest place comes first, once, and only a few are shown", () => {
  const store = shelf();
  for (const name of ["Zoo", "Ferry Building", "City Hall", "Coit Tower", "Ferry Building"]) keepRecent(store, [place(name)]);
  expect(recentPlaces(store).map((p) => p.name)).toEqual(["Ferry Building", "Coit Tower", "City Hall"]);
});

test("Market Street's own places stay for that map", () => {
  const store = shelf(JSON.stringify(["powell", place("Zoo")]));
  expect(recentPlaces(store).map((p) => p.name)).toEqual(["Zoo"]);
  keepRecent(store, [place("City Hall")]);
  expect(JSON.parse(store.kept.get(RECENTS_KEY)!)).toEqual([place("City Hall"), "powell", place("Zoo")]);
});

test("what can't be read counts as nothing", () => {
  for (const bad of ["{", "null", "7"]) expect(recentPlaces(shelf(bad))).toEqual([]);
  expect(recentPlaces(null)).toEqual([]);
});
