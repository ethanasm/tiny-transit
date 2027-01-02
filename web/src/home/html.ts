// The home's markup as text, and putting it on the page without disturbing what is there already.
const marks: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Everything from a feed or a file goes through this. */
export const esc = (s: string | number) => String(s).replace(/[&<>"']/g, (c) => marks[c]!);

const paths = {
  plus: "M5 12H19M12 5V19",
  minus: "M5 12H19",
  find: "M17 17l5 5M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  person: "M16 7.6a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4.5 21v-1.6c0-6.3 15-6.3 15 0V21z",
  layers: "M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  locate: "M3 10l18-7-7 18-2.5-8.5z",
  close: "M6 6l12 12M6 18L18 6",
  back: "M15.5 4.5L8 12l7.5 7.5",
  chevron: "M9 5l7 7-7 7",
  west: "M20 12H4l7-7M4 12l7 7",
  east: "M4 12h16l-7-7M20 12l-7 7",
  north: "M12 20V4l-7 7M12 4l7 7",
  south: "M12 4v16l-7-7M12 20l7-7",
  both: "M4 8h16l-4-4M20 16H4l4 4",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v5M12 7.5v.1",
  check: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7.6 12l3.1 3.2 5.8-6.2",
  warn: "M12 3L2 20.5h20zM12 9.5v5M12 17.3v.1",
  route: "M8 19a3 3 0 1 1-6 0 3 3 0 0 1 6 0M22 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0M8 19h6.5a3.5 3.5 0 0 0 0-7h-5a3.5 3.5 0 0 1 0-7H16",
  walk: "M15.6 3.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M5 13l1.5-4 5.7-2 3.2 4.5 3.6.9M12.2 7l-2 7 4 3 1.5 5M9 17l-3 5",
  compass: "M12 2L20 21L12 17L4 21Z",
  eye: "M2 12Q12 -2 22 12Q12 26 2 12zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  share: "M12 15V2M8 6l4-4 4 4M7 10H4v11h16V10h-3",
  signal: "M5 5A10 10 0 0 0 5 19M19 5a10 10 0 0 1 0 14M8 8a5.8 5.8 0 0 0 0 8M16 8a5.8 5.8 0 0 1 0 8M13 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0",
  board: "M3 5h18v12H3zM8 21h8M12 17v4M7 9h6M7 13h3M16 9h1M16 13h1",
  save: "M6 3h12v18l-6-4.5L6 21z",
  train: "M5 17V5Q5 2.5 12 2.5T19 5V17H5ZM5 11H19M12 4V11M8 14H8.1M16 14H16.1M8 17L5 21M16 17L19 21",
  lift: "M4 3H20V21H4ZM8.5 16V8M6 10.5L8.5 8L11 10.5M15.5 8V16M13 13.5L15.5 16L18 13.5",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6.5V12l3.7 2.3",
  phone: "M6 2h12v20H6zM10.5 18.5h3",
  refresh: "M21 4v6h-6M20 10a8 8 0 1 0-1 7",
  change: "M4 8h16l-4-4M20 16H4l4 4",
  mail: "M3 5h18v14H3zM3.5 6L12 13l8.5-7",
  card: "M3 5h18v14H3zM3 10h18M7 15h4",
} as const;
export type Icon = keyof typeof paths;
export const icon = (name: Icon, size = 22, width = 2) =>
  `<svg aria-hidden="true" class="h-i-${name}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${name === "locate" ? "currentColor" : "none"}" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"></path></svg>`;

function match(now: Element, next: Element) {
  for (const { name } of [...now.attributes]) if (!next.hasAttribute(name)) now.removeAttribute(name);
  for (const { name, value } of next.attributes) if (now.getAttribute(name) !== value) now.setAttribute(name, value);
  children(now, next);
}
const idOf = (n: Node) => (n instanceof Element && n.id) || undefined;
function children(now: Element, next: Element | DocumentFragment) {
  const wanted = [...next.childNodes], ids = new Set(wanted.map(idOf));
  for (const c of [...now.children]) if (c.id && !ids.has(c.id)) c.remove();
  wanted.forEach((to, i) => {
    const from = now.childNodes[i] ?? null, id = idOf(to);
    const own = id ? [...now.children].find((c) => c.id === id) : from && !idOf(from) ? from : undefined;
    if (!own || own.nodeName !== to.nodeName) return void now.insertBefore(to, from);
    if (own !== from) now.insertBefore(own, from);
    if (own instanceof Element) match(own, to as Element);
    else if (own.nodeValue !== to.nodeValue) own.nodeValue = to.nodeValue;
  });
  while (now.childNodes.length > wanted.length) now.lastChild!.remove();
}

/** Makes `root` hold this markup, and keeps the elements that are in both: their focus, scroll and presses go on. */
export function put(root: Element, html: string): void {
  const next = document.createElement("template"), focused = document.activeElement;
  next.innerHTML = html;
  children(root, next.content);
  // One that changed places has lost it.
  if (focused instanceof HTMLElement && focused !== document.activeElement && root.contains(focused)) focused.focus({ preventScroll: true });
}
