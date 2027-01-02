// A rider's saved commutes on the new home: the one that matters now above the nearby stops, the list, and saving,
// editing and deleting. They are kept in this browser only.
import type { Commute, CommuteNow, CommuteProblem, Place, Trip, Vehicle } from "@tms/shared/city-planner";
import { leaveAfter, LONGEST_NAME, minuteOf, MOST_COMMUTES, nearestFirst, reverseCommute, type Spot } from "../../../shared/src/commutes";
import type { CityPlanner } from "../data/city";
import type { tripSearch } from "../data/trip-search";
import { COMMUTES_KEY } from "../ui/account-key";
import { deleteCommute, loadCommutes, saveCommute } from "../ui/commutes";
import { esc, icon } from "./html";
import { danger, field, more, primary, toggle } from "./pieces";
import { clockAndHalf } from "./times";
import "./commutes.css";

/** What a trip is looked for with. "here" is wherever the rider is then, and `after` is in Unix seconds. */
export interface Ask { from: Place | "here"; to: Place; after?: number }

/** What the commutes need of the page around them. */
export interface Host {
  city: CityPlanner;
  search: ReturnType<typeof tripSearch>;
  store: Storage | null;
  now: () => number;
  /** The latest reports, and whether they are still coming in. */
  feed: () => { vehicles: Vehicle[]; stale?: { muni: boolean; bart: boolean }; down: boolean };
  /** Where the rider is, or why that isn't known. */
  here: () => { place: Place; spot: Spot } | "ask" | "finding" | "off" | "outside" | "unknown";
  locate: () => void;
  /** Asks for the reports again, and then plans. */
  retry: () => void;
  act: (id: string, press: () => void) => string;
  render: () => void;
  /** Opens the list, or the form with what `draft` holds. */
  open: (view: CommuteView, origin: string) => void;
  /** Leaves the form for the list. */
  leave: () => void;
  pop: (title: string, body: string) => HTMLDialogElement;
  /** The screens of other parts. What isn't there yet has no button. */
  plan?: (origin: string) => void;
  use?: (ask: Ask, origin: string, trip?: Trip) => void;
  start?: (trip: Trip, ask: Ask) => void;
}
export type CommuteView = { is: "commutes" } | { is: "commute"; id?: string };

type Draft = Omit<Commute, "id" | "after"> & { id?: string; after: number; later: boolean };
type Going = Extract<CommuteNow, { state: "trip" }>;

const PROBLEMS: Record<CommuteProblem, string> = {
  name: `Give it a name of up to ${LONGEST_NAME} letters.`,
  place: "These places can’t be saved. Choose them again in Plan a trip.",
  same: "It starts and ends at the same place.",
  full: `You have ${MOST_COMMUTES} saved commutes. Delete one to save another.`,
  storage: "This browser didn’t keep it. Check that it allows site data and has room.",
};

export const fromName = (c: Pick<Commute, "from">) => c.from === "here" ? "My location" : c.from.name;
const ends = (c: Pick<Commute, "from" | "to">) => `<span>${esc(fromName(c))}</span> <span aria-hidden="true">→</span><span class="c-to"> to </span> <span>${esc(c.to.name)}</span>`;
const head = (title: string, under: string, leave: string) =>
  `<header class="h-head"><div class="h-title"><h1 tabindex="-1">${esc(title)}</h1><p class="c-under">${esc(under)}</p></div>${leave}</header>`;
const rides = (trip: Trip) => trip.legs.filter((l) => l.kind === "ride");
const ago = (seconds: number) => seconds < 60 ? `${Math.max(0, Math.floor(seconds))}s ago` : `${Math.floor(seconds / 60)} min ago`;
const time = (minutes: number) => `${Math.floor(minutes / 60) % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${minutes < 720 ? "AM" : "PM"}`;

/** "22 → Yellow". */
export const linesOf = (trip: Trip) => rides(trip).map((l) => l.line).join(" → ") || "Walk";

/** When to board and when it gets there, each no surer than it is. Undefined once it has gone. */
export function timesOf({ trip, arriveAt, confidence, updated }: Going, now: number): string | undefined {
  const [ride] = rides(trip), clock = (t: number) => clockAndHalf(t).replace(/ [AP]M$/, "");
  const arrive = `Arrive ${confidence?.arrive === "live" || !ride ? "" : "~"}${clock(arriveAt)}`;
  if (!ride) return arrive;
  if (confidence?.leave === "guess") return `No vehicle in sight yet · ${arrive}`;
  if (ride.startAt! < now) return undefined;
  const board = ride.scheduled ? `Board ${clock(ride.startAt!)} scheduled` : `Board ${confidence?.leave === "live" ? "" : "~"}${clock(ride.startAt!)}`;
  return [board, arrive, ...(updated === undefined ? [] : [ago(now - updated)])].join(" · ");
}

export class Commutes {
  private list: Commute[];
  private draft: Draft | undefined;
  private problem: CommuteProblem | undefined;
  /** The one on Home, and what was last found out about it. */
  private shown: Commute | undefined;
  private answer: CommuteNow | undefined;
  private failed = false;
  private asks = 0;

  constructor(private readonly host: Host) {
    this.list = loadCommutes(host.store);
    [this.shown] = this.list;
    addEventListener("storage", ({ key }) => {
      if (key !== COMMUTES_KEY) return;
      this.reload();
      host.render();
    });
  }

  private reload() {
    this.list = loadCommutes(this.host.store);
    // What was edited or deleted doesn't show as it was while the new one is planned.
    if (!this.list.some((c) => JSON.stringify(c) === JSON.stringify(this.shown))) {
      [this.shown] = this.list;
      this.answer = undefined;
    }
    void this.refresh();
  }

  private ask(c: Pick<Commute, "from" | "to" | "after">): Ask {
    const { city, now } = this.host, after = leaveAfter(c, now());
    return { from: c.from === "here" ? "here" : city.commutePlace(c.from), to: city.commutePlace(c.to), ...(after !== undefined && { after }) };
  }

  // ---------- on Home ----------
  /** Plans again. With each answer of the feed, where the rider has moved, and when they come back. */
  async refresh(): Promise<void> {
    const own = ++this.asks, { host } = this, here = host.here(), at = typeof here === "string" ? undefined : here;
    const { vehicles, stale, down } = host.feed(), now = host.now();
    for (const commute of nearestFirst(this.list, at?.spot)) {
      const same = this.shown && JSON.stringify(this.shown) === JSON.stringify(commute);
      let answer: CommuteNow | undefined, failed = false;
      try {
        answer = await host.search.ask("commute", "commuteNow", commute, at?.place ?? null, vehicles, now,
          { known: host.city.working(vehicles, now, stale), down, buses: true, ...(same && this.answer && { before: this.answer }) });
      } catch {
        failed = true;
      }
      if (own !== this.asks) return;
      // At the end of this one already, so the next may be of use.
      if (answer?.state === "there") continue;
      this.shown = commute;
      this.failed = failed;
      if (answer || !same) this.answer = answer;
      return host.render();
    }
    if (own !== this.asks) return;
    this.shown = this.answer = undefined;
    host.render();
  }

  /** The feed is asked again after a while away, so nothing that was known still is. */
  private state(): { text: string; press: "use" | "retry" | "locate" | "none"; going?: Going } {
    const { host, answer } = this, { down } = host.feed(), now = host.now();
    if (answer?.state === "trip") {
      const text = timesOf(answer, now);
      if (text && !this.failed) return { text: down ? `Offline · ${text}` : text, press: "use", ...(!down && { going: answer }) };
    }
    if (down) return { text: "Offline · Tap to retry", press: "retry" };
    if (this.failed) return { text: "Couldn’t check · Tap to retry", press: "retry" };
    if (answer?.state === "none") return { text: "No trips found right now", press: "use" };
    if (answer?.state === "locate") {
      const here = host.here();
      if (here === "outside") return { text: "You’re outside San Francisco", press: "use" };
      if (here === "off") return { text: "Location is off · Tap to choose a start", press: "use" };
      if (here === "ask" || here === "unknown") return { text: "Tap to use your location", press: "locate" };
      return { text: "Finding your location…", press: "none" };
    }
    return { text: "Checking times…", press: "none" };
  }

  /** The row above the nearby stops, or nothing without a commute to show. `checking` is until the feed answers. */
  home(checking: boolean): string {
    const { shown, host } = this;
    if (!shown) return "";
    const { text, press, going } = checking ? { text: "Checking times…", press: "none" as const, going: undefined } : this.state();
    const trip = this.answer?.state === "trip" && !checking ? this.answer.trip : undefined, id = "h-commute";
    const title = trip && press === "use" ? `${shown.name} · ${linesOf(trip)}` : shown.name;
    const act = host.act(id, () => {
      if (press === "retry") host.retry();
      else if (press === "locate") host.locate();
      else if (host.use) host.use(this.ask(shown), id, trip);
      else this.all(id);
    });
    return `<div class="c-now"><button class="c-answer" ${act}>${icon("save", 21, 2.2)}<span><b>${esc(title)}</b><small>${esc(text)}</small></span></button>${
      going && rides(going.trip).length && host.start ? `<button class="c-start" ${host.act("h-commute-start", () => host.start!(going.trip, this.ask(shown)))} aria-label="${esc(`Start ${shown.name}`)}">Start</button>` : ""}</div>`;
  }

  // ---------- the list and the form ----------
  /** What a saved trip starts with. Where its ends can't be kept, saving says so. */
  save(ask: Ask, trip: Trip | undefined, origin: string) {
    const { city, now } = this.host, from = ask.from === "here" ? "here" : city.commuteEnd(ask.from), to = city.commuteEnd(ask.to);
    // The end can't be wherever the rider is, which is what this name stands for.
    if (to === "here") return;
    this.problem = undefined;
    this.draft = {
      name: to.name.slice(0, LONGEST_NAME), from, to, avoid: [], ...(trip && rides(trip).length === 1 && { direct: true as const }),
      // Without a time of its own, one to begin from: the next full hour.
      after: ask.after === undefined ? (Math.floor(minuteOf(now()) / 60) + 1) % 24 * 60 : minuteOf(ask.after), later: ask.after !== undefined,
    };
    this.host.open({ is: "commute" }, origin);
  }
  /** Every saved commute. */
  all(origin: string) {
    this.host.open({ is: "commutes" }, origin);
  }
  private edit(commute: Commute, origin: string) {
    this.problem = undefined;
    this.draft = this.drafted(commute);
    this.host.open({ is: "commute", id: commute.id }, origin);
  }
  private drafted(c: Commute): Draft {
    return { ...c, after: c.after ?? (Math.floor(minuteOf(this.host.now()) / 60) + 1) % 24 * 60, later: c.after !== undefined };
  }

  /** Whether the form has anything to show, as a page that was loaded again has nothing but the commute's id. */
  has(view: CommuteView): boolean {
    if (view.is === "commutes") return true;
    if (this.draft && this.draft.id === view.id) return true;
    const saved = this.list.find((c) => c.id === view.id);
    this.draft = saved && this.drafted(saved);
    return !!saved;
  }

  page(view: CommuteView, leave: string): string {
    return `<div class="c-page">${view.is === "commutes" ? this.every(leave) : this.form(leave)}</div>`;
  }

  private every(leave: string): string {
    const { host, list } = this;
    const rows = list.map((c) => {
      const use = `h-use-${c.id}`, edit = `h-edit-${c.id}`, under = `${fromName(c)} → ${c.to.name}`;
      return (host.use ? more(host.act, use, c.name, "save", () => host.use!(this.ask(c), use), under) : "")
        + more(host.act, edit, `Edit ${c.name}`, "change", () => this.edit(c, edit), host.use ? "" : under);
    });
    return `${head("Saved commutes", "On this device", leave)}${rows.join("") || '<p class="c-body">Save a trip to see it on Home.</p>'}${
      host.plan ? primary(host.act, "h-plan", "Plan a trip", () => host.plan!("h-plan")) : ""}`;
  }

  private form(leave: string): string {
    const { host, draft: d, problem } = this;
    if (!d) return "";
    const back = d.from !== "here" && more(host.act, "h-turn", "Reverse direction", "change", () => {
      Object.assign(d, reverseCommute(d as Commute));
      this.problem = undefined;
      host.render();
    });
    return `${head(d.id ? "Edit commute" : "Save commute", "Kept on this device until you sign out.", leave)}
      ${field("h-name", "Name", "", { hint: "done", value: d.name, more: `maxlength="${LONGEST_NAME}"` })}
      <p class="c-body">${ends(d)}</p>${back || ""}
      ${toggle("h-direct", "Prefer no transfers", !!d.direct)}
      ${toggle("h-later", `Leave after ${time(d.after)}`, d.later)}
      ${d.later ? field("h-after", "Time", "", { type: "time", hint: "done", value: `${String(Math.floor(d.after / 60)).padStart(2, "0")}:${String(d.after % 60).padStart(2, "0")}`, more: "required" }) : ""}
      ${problem ? `<p class="c-why" role="alert">${esc(PROBLEMS[problem])}</p>` : ""}
      ${primary(host.act, "h-save", "Save commute", () => this.keep())}
      ${d.id ? danger(host.act("h-delete", () => this.confirm()), "Delete commute") : ""}`;
  }

  /** Something in the form was typed or switched. */
  typed(input: HTMLInputElement) {
    const d = this.draft;
    if (!d) return;
    if (input.id === "h-name") d.name = input.value;
    else if (input.id === "h-direct") {
      if (input.checked) d.direct = true;
      else delete d.direct;
    } else if (input.id === "h-later") d.later = input.checked;
    else if (input.id === "h-after" && /^\d\d:\d\d/.test(input.value)) d.after = Number(input.value.slice(0, 2)) * 60 + Number(input.value.slice(3, 5));
    else return;
    this.host.render();
  }

  /** Saves what the form holds, and goes to the list. */
  keep() {
    const { draft: d, host } = this;
    if (!d) return;
    const { id, name, from, to, avoid, direct, after, later } = d;
    const saved = saveCommute(host.store, {
      id: id ?? crypto.randomUUID(), name: name.trim() || "My trip", from, to, avoid, ...(direct && { direct }), ...(later && { after }),
    });
    if ("problem" in saved) {
      this.problem = saved.problem;
      return host.render();
    }
    this.done();
  }
  private confirm() {
    const { draft: d, host } = this;
    if (!d?.id) return;
    const dialog = host.pop("Delete commute?", `<p>Remove ${esc(d.name.trim() || "this journey")} from this device?</p>${danger('type="button" data-delete', "Delete commute")}`);
    dialog.querySelector<HTMLElement>("[data-delete]")!.onclick = () => {
      dialog.close();
      const saved = deleteCommute(host.store, d.id!);
      if ("problem" in saved) {
        this.problem = saved.problem;
        return host.render();
      }
      this.done();
    };
  }
  private done() {
    this.draft = this.problem = undefined;
    this.reload();
    this.host.leave();
  }
}
