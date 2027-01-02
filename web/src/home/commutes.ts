// A rider's saved commutes on the new home: the one that matters now above the nearby stops, the list, and saving,
// editing and deleting. They are kept in this browser only.
import type { Commute, CommuteNow, CommuteProblem, Place, Trip, Vehicle } from "@tms/shared/city-planner";
import { leaveAfter, LONGEST_NAME, minuteOf, MOST_COMMUTES, nearestFirst, reverseCommute, type Spot } from "../../../shared/src/commutes";
import type { CityPlanner } from "../data/city";
import { COMMUTES_KEY } from "../ui/account-key";
import { deleteCommute, loadCommutes, sameCommute, saveCommute } from "../ui/commutes";
import { esc, icon } from "./html";
import { danger, field, more, primary, toggle } from "./pieces";
import { NOTHING, type Scene } from "./map";
import type { Ask, Host as PlanHost } from "./plan";
import type { Screen, View, ViewName } from "./screens";
import { clockAndHalf } from "./times";
import "./commutes.css";

/** What the commutes need of the page around them. */
export interface Host {
  city: CityPlanner;
  /** Started only once there is a commute to plan. */
  search: PlanHost["search"];
  store: Storage | null;
  now: () => number;
  /** The latest reports, and whether they are still coming in. */
  feed: () => { vehicles: Vehicle[]; stale?: { muni: boolean; bart: boolean }; down: boolean };
  /** Where the rider is, or why that isn't known. */
  here: () => { place: Place; /** Not for a point chosen on the map. */ spot?: Spot } | "ask" | "finding" | "off" | "outside" | "unknown";
  locate: () => void;
  /** Asks for the reports again, and then plans. */
  retry: () => void;
  act: (id: string, press: () => void) => string;
  render: () => void;
  /** Opens the list, or the form with what `draft` holds. */
  open: (view: CommuteView, origin: string) => void;
  view: () => View;
  back: () => void;
  /** What was open before this. */
  before: () => ViewName | undefined;
  /** Leaves the form for the list. */
  leave: () => void;
  pop: (title: string, body: string) => HTMLElement;
  plan: (origin: string) => void;
  use: (ask: Ask, origin: string, trip?: Trip) => void;
  start: (trip: Trip, ask: { from: Place; to: Place; after?: number }, origin: string) => void;
}
export type CommuteView = View<"commutes" | "commute">;

/** `was` is the commute as it was when the rider opened it, for one that is saved already. */
type Draft = Omit<Commute, "id" | "after"> & { id?: string; after: number; later: boolean; blank?: boolean; was?: Commute };
type Problem = CommuteProblem | "time";
type Going = Extract<CommuteNow, { state: "trip" }>;

const PROBLEMS: Record<Problem, string> = {
  time: "Choose a time to leave after, or turn it off.",
  name: `Give it a name of up to ${LONGEST_NAME} letters.`,
  place: "These places can’t be saved. Choose them again in Plan a trip.",
  same: "It starts and ends at the same place.",
  full: `You have ${MOST_COMMUTES} saved commutes. Delete one to save another.`,
  storage: "This browser didn’t keep it. Check that it allows site data and has room.",
};

export const fromName = (c: Pick<Commute, "from">) => c.from === "here" ? "My location" : c.from.name;
const ends = (c: Pick<Commute, "from" | "to">) => `<span>${esc(fromName(c))}</span> <span aria-hidden="true">→</span><span class="c-to"> to </span> <span>${esc(c.to.name)}</span>`;
const rides = (trip: Trip) => trip.legs.filter((l) => l.kind === "ride");
const ago = (seconds: number) => seconds < 60 ? `${Math.max(0, Math.floor(seconds))}s ago` : `${Math.floor(seconds / 60)} min ago`;
const time = (minutes: number) => `${Math.floor(minutes / 60) % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${minutes < 720 ? "AM" : "PM"}`;

/** "22 → Yellow". */
export const linesOf = (trip: Trip) => rides(trip).map((l) => l.line).join(" → ") || "Walk";

/** When to board and when it gets there, each no surer than it is. Undefined once it has gone. */
export function timesOf({ commute, trip, arriveAt, confidence, updated }: Going, now: number): string | undefined {
  const [ride] = rides(trip), later = leaveAfter(commute, now), clock = (t: number) => clockAndHalf(t).replace(/ [AP]M$/, "");
  const arrive = `Arrive ${confidence?.arrive === "live" || !ride ? "" : "~"}${clock(arriveAt)}`;
  // For a later time of day, that comes first, as the rest is about then.
  const then = later === undefined ? "" : `After ${clockAndHalf(later)} · `;
  if (!ride) return then + arrive;
  if (confidence?.leave === "guess") return then ? then + arrive : `No vehicle in sight yet · ${arrive}`;
  if (ride.startAt! < now) return undefined;
  const board = ride.scheduled ? `Board ${clock(ride.startAt!)} scheduled` : `Board ${confidence?.leave === "live" ? "" : "~"}${clock(ride.startAt!)}`;
  return then + [board, arrive, ...(updated === undefined || then ? [] : [ago(now - updated)])].join(" · ");
}

export class Commutes {
  private list: Commute[];
  private draft: Draft | undefined;
  private problem: Problem | undefined;
  /** Why the rider is back at the list. */
  private note = "";
  /** What the open question to delete one is in. */
  private question: HTMLElement | undefined;
  /** The one on Home, and what was last found out about it. */
  private shown: Commute | undefined;
  private answer: CommuteNow | undefined;
  private failed = false;
  private asks = 0;

  constructor(private readonly host: Host) {
    this.list = loadCommutes(host.store);
    [this.shown] = this.list;
    addEventListener("storage", ({ key, newValue }) => {
      if (key !== COMMUTES_KEY && key !== null) return;
      this.reload();
      const was = this.draft?.was;
      // A sign-out takes the whole list away, and this page with it: going back would get in its way.
      if (was && newValue !== null && !this.list.some((c) => sameCommute(c, was))) this.changed(was);
      host.render();
    });
  }

  private reload() {
    this.list = loadCommutes(this.host.store);
    // What was edited or deleted doesn't show as it was while the new one is planned.
    if (!this.list.some((c) => this.shown && sameCommute(c, this.shown))) {
      [this.shown] = this.list;
      this.answer = undefined;
    }
    void this.refresh();
  }

  private ask(c: Pick<Commute, "from" | "to" | "after" | "direct">): Ask {
    const { city, now } = this.host, after = leaveAfter(c, now());
    return { from: c.from === "here" ? "here" : city.commutePlace(c.from), to: city.commutePlace(c.to), ...(after !== undefined && { after }), ...(c.direct && { direct: true as const }) };
  }

  // ---------- on Home ----------
  /** Plans again. With each answer of the feed, where the rider has moved, and when they come back. */
  async refresh(): Promise<void> {
    const own = ++this.asks, { host } = this, here = host.here(), at = typeof here === "string" ? undefined : here;
    const { vehicles, stale, down } = host.feed(), now = host.now();
    for (const commute of nearestFirst(this.list, at?.spot)) {
      const same = this.shown && sameCommute(this.shown, commute);
      let answer: CommuteNow | undefined, failed = false;
      try {
        answer = await (await host.search()).ask("commute", "commuteNow", commute, at?.place ?? null, vehicles, now,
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
    // The rider has left the list.
    this.note = "";
    const { shown, host } = this;
    if (!shown) return "";
    const { text, press, going } = checking ? { text: "Checking times…", press: "none" as const, going: undefined } : this.state();
    const trip = this.answer?.state === "trip" && !checking ? this.answer.trip : undefined, id = "h-commute";
    const title = trip && press === "use" ? `${shown.name} · ${linesOf(trip)}` : shown.name;
    const act = host.act(id, () => {
      if (press === "retry") host.retry();
      else if (press === "locate") host.locate();
      else host.use(this.ask(shown), id, trip);
    });
    // A trip starts from a place, so "here" is where the rider is now.
    const { direct: _, ...asked } = this.ask(shown), here = host.here(), from = asked.from !== "here" ? asked.from : typeof here === "string" ? undefined : here.place;
    return `<div class="c-now"><button class="c-answer" ${act}>${icon("save", 21, 2.2)}<span><b>${esc(title)}</b><small>${esc(text)}</small></span></button>${
      going && from && rides(going.trip).length ? `<button class="c-start" ${host.act("h-commute-start", () => host.start(going.trip, { ...asked, from, to: asked.to as Place }, "h-commute-start"))} aria-label="${esc(`Start ${shown.name}`)}">Start</button>` : ""}</div>`;
  }

  // ---------- the list and the form ----------
  /** What a saved trip starts with. Where its ends can't be kept, saving says so. */
  save(ask: Ask, trip: Trip | undefined, origin: string) {
    if (ask.to === "here") return void this.host.pop("Choose where it goes", "<p>A commute can start at your location, but has to end at a place. Reverse the trip, or choose a place to go.</p>");
    const { city, now } = this.host, from = ask.from === "here" ? "here" : city.commuteEnd(ask.from), to = city.commuteEnd(ask.to);
    if (to === "here") return;
    this.problem = undefined;
    this.draft = {
      name: to.name.slice(0, LONGEST_NAME), from, to, avoid: [], ...((ask.direct || (trip && rides(trip).length === 1)) && { direct: true as const }),
      // Without a time of its own, one to begin from: the next full hour.
      after: ask.after === undefined ? (Math.floor(minuteOf(now()) / 60) + 1) % 24 * 60 : minuteOf(ask.after), later: ask.after !== undefined,
    };
    this.host.open({ is: "commute" }, origin);
  }
  /** Every saved commute. */
  all(origin: string) {
    this.note = "";
    this.host.open({ is: "commutes" }, origin);
  }
  private edit(commute: Commute, origin: string) {
    this.problem = undefined;
    this.note = "";
    this.draft = this.drafted(commute);
    this.host.open({ is: "commute", id: commute.id }, origin);
  }
  private drafted(c: Commute): Draft {
    return { ...c, was: c, after: c.after ?? (Math.floor(minuteOf(this.host.now()) / 60) + 1) % 24 * 60, later: c.after !== undefined };
  }

  /** Whether the form has anything to show, as a page that was loaded again has nothing but the commute's id. */
  private has(view: View<"commute">): boolean {
    if (this.draft && this.draft.id === view.id) return true;
    const saved = this.list.find((c) => c.id === view.id);
    this.draft = saved && this.drafted(saved);
    return !!saved;
  }

  /** What the home opens for each of its views. */
  readonly screens: { commutes: Screen<View<"commutes">>; commute: Screen<View<"commute">> } = {
    commutes: { html: () => this.every(), scene: () => this.scene() },
    commute: { html: (view) => this.has(view) ? this.form() : this.every(), scene: () => this.scene() },
  };
  private scene(): Scene {
    const here = this.host.here();
    return { ...NOTHING, ...(typeof here !== "string" && { me: { at: here.place, label: "You are here" } }) };
  }
  private page(title: string, under: string, body: string): string {
    const { host } = this, close = (host.before() ?? "home") === "home";
    return `<div class="c-page"><header class="h-head"><div class="h-title"><h1 tabindex="-1">${esc(title)}</h1><p class="c-under">${esc(under)}</p></div>
      <button class="h-round" ${host.act("h-back", host.back)} aria-label="${close ? "Close" : "Back"}">${icon(close ? "close" : "back")}</button></header>${body}</div>`;
  }

  private every(): string {
    const { host, list } = this;
    const rows = list.map((c) => {
      const use = `h-use-${c.id}`, edit = `h-edit-${c.id}`, under = `${fromName(c)} → ${c.to.name}`;
      return more(host.act, use, c.name, "save", () => host.use(this.ask(c), use), under)
        + more(host.act, edit, `Edit ${c.name}`, "change", () => this.edit(c, edit));
    });
    return this.page("Saved commutes", "On this device", `${this.note && `<p class="c-why" role="alert">${esc(this.note)}</p>`}${rows.join("") || '<p class="c-body">Save a trip to see it on Home.</p>'}${
      primary(host.act, "h-plan", "Plan a trip", () => host.plan("h-plan"))}`);
  }

  private form(): string {
    const { host, draft: d, problem } = this;
    if (!d) return "";
    const back = d.from !== "here" && more(host.act, "h-turn", "Reverse direction", "change", () => {
      Object.assign(d, reverseCommute(d as Commute));
      this.problem = undefined;
      host.render();
    });
    return this.page(d.id ? "Edit commute" : "Save commute", "Kept on this device until you sign out.", `${field("h-name", "Name", "", { hint: "done", value: d.name, more: `maxlength="${LONGEST_NAME}"` })}
      <p class="c-body">${ends(d)}</p>${back || ""}
      ${toggle("h-direct", "Prefer no transfers", !!d.direct)}
      ${toggle("h-later", `Leave after ${time(d.after)}`, d.later)}
      ${d.later ? field("h-after", "Time", "", { type: "time", hint: "done", value: d.blank ? "" : `${String(Math.floor(d.after / 60)).padStart(2, "0")}:${String(d.after % 60).padStart(2, "0")}`, more: "required" }) : ""}
      ${problem ? `<p class="c-why" role="alert">${esc(PROBLEMS[problem])}</p>` : ""}
      ${primary(host.act, "h-save", "Save commute", () => this.keep())}
      ${d.id ? danger(host.act("h-delete", () => this.confirm()), "Delete commute") : ""}`);
  }

  /** Something in the form was typed or switched. */
  typed(input: HTMLInputElement) {
    const d = this.draft;
    if (!d) return;
    if (input.id === "h-name") d.name = input.value;
    else if (input.id === "h-direct") {
      if (input.checked) d.direct = true;
      else delete d.direct;
    } else if (input.id === "h-later") {
      d.later = input.checked;
      // The field comes back with the last time in it.
      d.blank = false;
    }
    else if (input.id === "h-after") {
      d.blank = !/^\d\d:\d\d/.test(input.value);
      if (!d.blank) d.after = Number(input.value.slice(0, 2)) * 60 + Number(input.value.slice(3, 5));
    }
    else return;
    this.host.render();
  }

  /** Saves what the form holds, and goes to the list. */
  keep() {
    const { draft: d, host } = this;
    if (!d) return;
    const { id, name, from, to, avoid, direct, after, later, was } = d;
    if (later && d.blank) {
      this.problem = "time";
      return host.render();
    }
    const saved = saveCommute(host.store, {
      id: id ?? crypto.randomUUID(), name: name.trim() || "My trip", from, to, avoid, ...(direct && { direct }), ...(later && { after }),
    }, was);
    this.settle(saved, was);
  }
  /** What was kept shows in the list. What wasn't says why. */
  private settle(saved: ReturnType<typeof saveCommute>, was: Commute | undefined) {
    if (!("problem" in saved)) return this.done();
    if (saved.problem === "changed") {
      this.reload();
      return this.changed(was!);
    }
    this.problem = saved.problem;
    this.host.render();
  }
  /** Another tab has edited or deleted the one that is open, so what the rider decided was about something else. */
  private changed({ id, name }: Commute) {
    const { host, question } = this, view = host.view();
    this.draft = this.problem = undefined;
    if (view.is !== "commute") return;
    if (question?.isConnected) question.closest("dialog")!.close();
    this.note = this.list.some((c) => c.id === id) ? `“${name}” was changed in another tab. Open it again to edit it.` : `“${name}” was deleted in another tab.`;
    host.leave();
  }
  private confirm() {
    const { draft: d, host } = this;
    if (!d?.was) return;
    const { was } = d, body = this.question = host.pop("Delete commute?", `<p>Remove ${esc(d.name.trim() || "this journey")} from this device?</p>${danger('type="button" data-delete', "Delete commute")}`);
    body.querySelector<HTMLElement>("[data-delete]")!.onclick = () => {
      body.closest("dialog")!.close();
      this.settle(deleteCommute(host.store, was), was);
    };
  }
  private done() {
    this.draft = this.problem = undefined;
    this.note = "";
    this.reload();
    this.host.leave();
  }
}
