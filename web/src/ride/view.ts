// What someone with a link to a shared ride sees, as text for the page. "Watch without login" in the design notes.
import { colorFor } from "@tms/shared";
import type { Watching } from "../data/ride-link";
import { esc } from "../home/html";
import { COLORS } from "../home/colors";
import { badgeLabel, badgeShape } from "../ui/format";
import { shortSign } from "../ui/departures";

const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const ago = (seconds: number) => seconds < 60 ? `${Math.max(0, Math.floor(seconds))}s ago` : `${Math.floor(seconds / 60)} min ago`;
const ends = (until: number) => `Ends on arrival or by ${clock.format(until * 1000)}.`;
const OVER = "<p>This ride is no longer being shared.</p>";

/** As on the home's map (`badgeOf` in home/map.ts), which is too much to load for one badge. */
const badge = (line: string, agency: "bart" | "muni") => ({
  text: badgeLabel({ agency, line }),
  bg: COLORS[line] ?? (/^(CA|PH|PM)$/.test(line) ? "#794796" : colorFor(agency, line)),
  fg: agency === "bart" || line === "F" ? "#10131b" : "#fff",
});

/** The heading, and what goes under it. `checking`: someone pressed Retry, and the answer isn't there yet. */
export function rideView(seen: Watching, now: number, checking = false): { title: string; body: string } {
  if (seen.state === "waiting") return { title: "Finding this ride…", body: "" };
  // Who ended it, and whether it got there, isn't known later: nothing is kept of a ride that is over.
  if (seen.state === "ended") return { title: seen.why === "arrived" ? "Ride complete" : seen.why === "expired" ? "Link expired" : "Link ended", body: OVER };
  if (seen.state === "coming") {
    return { title: "On the way", body: `<div class="ends"><span>Sharing to ${esc(seen.known.stop)}</span></div>
      <p>This train isn’t on the map yet. Its position will show here once it is.</p>
      <p>${ends(seen.known.until)}</p>` };
  }
  if (seen.state !== "live") {
    return {
      title: seen.state === "offline" ? "Tracking offline" : "Trip match lost",
      body: `<p>Updates paused. We’ll only resume if we can confirm the same trip.</p>
        <button type="button" id="retry"${checking ? ' aria-disabled="true"' : ""}>${checking ? "Checking…" : "Retry"}</button>`,
    };
  }
  const { line, stop, vehicle, way, until } = seen.known, bart = vehicle.id.startsWith("bart:");
  const { text, bg, fg } = badge(line, bart ? "bart" : "muni"), sign = shortSign(vehicle.destination ?? "");
  // BART's trains can have only "inbound" for a sign.
  const toward = sign && !/^(in|out)bound$/.test(sign) ? `Toward ${sign}` : bart ? `BART ${line} Line` : `To ${stop}`;
  return {
    title: "On the way",
    body: `<div class="identity"><span class="badge" data-shape="${badgeShape(text)}" style="background:${esc(bg)};color:${esc(fg)}"><span class="unseen">${bart ? "BART " : "Muni "}</span>${esc(text)}</span><b>${esc(toward)}</b></div>
      ${way ? `<div class="trace" aria-hidden="true"><i style="left:${Math.round(way.done * 1000) / 10}%"></i></div>
      <div class="ends"><span><span class="unseen">From </span>${esc(way.from)}</span><span><span class="unseen">to </span>${esc(stop)}</span></div>` : `<div class="ends"><span>Sharing to ${esc(stop)}</span></div>`}
      <p>${bart ? "Estimated" : "Vehicle"} position · ${ago(now - vehicle.time)}</p>
      <p>${ends(until)}</p>`,
  };
}
