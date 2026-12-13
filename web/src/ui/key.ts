// The map key: a small "i" button over the map that opens a short card explaining how vehicles
// are drawn. It replaces a legend that sat on the map all the time: the key is needed once, and
// the trip rows and the selected vehicle's label already say live, estimated or how old.

const ROWS: { icon: string; title: string; text: string }[] = [
  { icon: "live", title: "Live", text: "Position reported in the last 3 minutes." },
  { icon: "faded", title: "Faded", text: "No report for over 3 minutes, so it may have moved on." },
  { icon: "estimated", title: "Dashed outline", text: "BART doesn't share train locations. Its position is worked out from arrival predictions." },
  { icon: "tunnel", title: "Dark band", text: "Underground: Muni Metro and BART run beneath Market Street." },
];

export function mapKey(app: HTMLElement): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "key";

  const button = document.createElement("button");
  button.type = "button";
  button.className = "key-btn";
  button.setAttribute("aria-label", "How to read the map");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "map-key");
  button.textContent = "i";

  const card = document.createElement("div");
  card.id = "map-key";
  card.className = "key-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "How to read the map");
  card.hidden = true;
  const h = document.createElement("h2");
  h.textContent = "Reading the map";
  card.append(h);
  for (const r of ROWS) {
    const row = document.createElement("div");
    row.className = "key-row";
    const icon = document.createElement("span");
    icon.className = `key-icon ${r.icon}`;
    icon.setAttribute("aria-hidden", "true");
    if (r.icon !== "tunnel") {
      const img = document.createElement("img");
      img.src = `${import.meta.env.BASE_URL}sprites/${r.icon === "estimated" ? "bart_lead" : "lrv"}.svg`;
      img.alt = "";
      icon.append(img);
    }
    const words = document.createElement("span");
    const b = document.createElement("strong");
    b.textContent = r.title;
    words.append(b, document.createTextNode(` ${r.text}`));
    row.append(icon, words);
    card.append(row);
  }

  const setOpen = (open: boolean) => {
    card.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  };
  button.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(card.hidden === true);
  });
  // Any tap outside the card, or Escape, closes it; taps inside it do not.
  card.addEventListener("pointerdown", (e) => e.stopPropagation());
  app.addEventListener("pointerdown", () => { if (card.hidden !== true) setOpen(false); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !card.hidden) {
      setOpen(false);
      button.focus();
    }
  });

  const credit = document.createElement("p");
  credit.className = "key-credit";
  credit.textContent = "Map art derived from Google Earth imagery. Live data: 511.org and BART.";
  card.append(credit);

  wrap.append(button, card);
  return wrap;
}
