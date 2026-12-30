// All SF's vehicles as Market Street's card. Times are Muni's or BART's predictions for a train that
// has them, the timetable's for a Caltrain yet to leave, and otherwise worked out from where it is.
import { type LineSelection, MAX_NEXT_STOPS } from "@tms/shared";
import type { NextStop } from "@tms/shared/city-planner";
import { type RegionalAgency, agencies, cityFilter, iconURL } from "../map/agencies";
import { type Fix, modes, opacity } from "../map/sf";
import type { Service } from "../map/sf-fleet";
import type { Pt } from "../map/view";
import { ageText, clockTime } from "./format";
import { type CardModel, backTo } from "./vehicle-card";

export interface CityCardInput {
  fix: Fix;
  mode: Service;
  badge: { text: string; bg: string; fg: string; operator?: RegionalAgency };
  /** What a Muni bus route is called, e.g. "Hayes-Parnassus". */
  busName?: string;
  now: number;
  /** Its stops ahead, or undefined until they can be worked out. */
  next: NextStop[] | undefined;
  /** Its line, or undefined until the routes are in. */
  selection: LineSelection | undefined;
  /** The vehicle whose card was opened first, while it is still on the map. */
  opened?: string;
  following: boolean;
}

/** All SF's stops have no ids: a card names them by where they are. */
export const stopKey = ({ x, y }: Pt) => `${x},${y}`;
export function stopAt(key: string): Pt {
  const [x, y] = key.split(",").map(Number);
  return { x: x!, y: y! };
}

const kinds: Record<Service, string> = { metro: "train", bart: "train", train: "train", f: "streetcar", cable: "cable car", bus: "bus" };

export function cityCard({ fix, mode, badge, busName, now, next, selection, opened, following }: CityCardInput): CardModel {
  const { line, destination, service } = fix;
  const agency = cityFilter(mode, line);
  const operator = agency === "ggt" || agency === "samtrans" ? agency : undefined;
  const age = now - fix.time;
  const faded = opacity(age, line) < 1;
  const status = mode === "bart" ? "estimated" : faded ? "faded" : "live";
  // The city planner knows no buses, so only a train can be ridden.
  const bus = mode === "bus";
  const about = (s: NextStop) => ((s.predicted && mode !== "bart") || s.scheduled ? "" : "~");
  const more = (next?.length ?? 0) - MAX_NEXT_STOPS;
  return {
    vehicleId: fix.id,
    badge: badge.text,
    badgeName: mode === "bart" || mode === "train" ? undefined : operator ? line.slice(3) : line,
    icon: operator && iconURL(operator),
    color: badge.bg,
    textColor: badge.fg,
    title: operator ? agencies[operator] :
      mode === "train" && service ? `Caltrain ${service}` :
      mode === "bart" ? `BART ${line} Line` :
      bus ? busName ?? "Muni bus" : modes[mode],
    subtitle: !destination ? "" : /bound$/i.test(destination) ? destination : `To ${destination}`,
    status,
    statusText: status === "estimated" ? `Estimated · updated ${ageText(age)}` : faded ? `Last seen ${ageText(age)}` : `Live · position ${ageText(age)}`,
    statusNote: status === "estimated" ? "BART provides arrival predictions, not GPS positions." : faded ? "It may have moved on since." : next?.[0]?.scheduled ? "Waiting to leave. These are timetable times." : "",
    where: "",
    stops: (next ?? []).slice(0, MAX_NEXT_STOPS).map((s, i) => ({
      placeId: stopKey(s),
      name: s.name,
      minutes: s.minutes ? `${about(s)}${s.minutes} min` : "now",
      clock: about(s) + clockTime(s.at),
      rideable: !bus && i > 0 && !s.scheduled,
    })),
    findStops: bus,
    line: selection && {
      stops: selection.stops.map((s) => ({ placeId: stopKey(s), name: s.name })),
      ordered: selection.direction >= 0,
      ahead: selection.ahead,
      behind: selection.ids,
      back: backTo(opened, fix.id, kinds[mode], { ahead: selection.ahead, behind: selection.ids }),
    },
    footer: more > 0 ? `${more} more ${more === 1 ? "stop" : "stops"}, to ${next!.at(-1)!.name}` : "",
    // Without a list of stops there are no times either, and the card already says so.
    noStops: next && !next.length && selection?.stops.length ? "No stop times for this one right now." : "",
    yours: null,
    following,
  };
}
