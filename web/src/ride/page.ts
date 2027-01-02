// A shared ride's page, /r#<link>. It is apart from the map, so that it opens fast for someone who never saw the app.
import { linkIn, watchRide, type Watching } from "../data/ride-link";
import { put } from "../home/html";
import { rideView } from "./view";

const title = document.querySelector("h1")!, body = document.getElementById("ride")!;
const link = linkIn(location.hash);
const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format());
if (hour >= 7 && hour < 18) document.documentElement.dataset.light = "day";
let seen: Watching = link ? { state: "waiting" } : { state: "ended" }, checking = false;

function draw() {
  const { title: words, body: html } = rideView(seen, Date.now() / 1000, checking);
  // Only a change is read out, and not each second of the position's age.
  if (title.textContent !== words) title.textContent = words;
  // Retry goes away with the answer. Whoever pressed it goes on from the heading.
  const pressed = document.activeElement?.id === "retry";
  put(body, html);
  if (pressed && !document.getElementById("retry")) title.focus();
}
draw();
if (link) {
  const watch = watchRide(link, (now) => {
    seen = now;
    checking = false;
    draw();
    if (now.state === "ended") clearInterval(timer);
  });
  const timer = setInterval(draw, 1000);
  body.addEventListener("click", (e) => {
    if (checking || !(e.target as Element).closest("#retry")) return;
    checking = true;
    draw();
    watch.again();
  });
}
// Another link opened in this tab changes only what is after the #.
addEventListener("hashchange", () => location.reload());
