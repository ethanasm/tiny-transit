// The corner line stays on screen because 511's terms (Data Disseminator Agreement, 5.b) want
// "Powered by 511.org", with a link, next to the data, and OpenStreetMap wants its name on the map. The rest are in the map menu.

export interface Credit {
  id: string;
  /** What the credit covers, as a short label. */
  what: string;
  /** The credit as it must read. */
  text: string;
  href: string;
}

export const CREDITS: readonly Credit[] = [
  { id: "511", what: "Routes, stops and positions", text: "Data provided by 511.org", href: "https://511.org" },
  { id: "bart", what: "BART arrivals", text: "Real-time data from BART", href: "https://www.bart.gov" },
  { id: "osm", what: "Lanes and stations", text: "© OpenStreetMap contributors", href: "https://www.openstreetmap.org/copyright" },
  { id: "lidar", what: "LiDAR buildings", text: "USGS 3DEP", href: "https://www.usgs.gov/3d-elevation-program" },
  { id: "city", what: "Streets, parks and parcels", text: "DataSF", href: "https://data.sf.gov/" },
  {
    id: "noaa", what: "Aerial imagery (2025)", text: "NOAA National Geodetic Survey",
    href: "https://www.fisheries.noaa.gov/inport/item/75476",
  },
  {
    id: "usda", what: "Aerial imagery (2022)", text: "USDA-FSA Aerial Photography Field Office",
    href: "https://www.fisheries.noaa.gov/inport/item/70527",
  },
  { id: "notice", what: "Sources and licenses", text: "Third-party notices", href: "https://github.com/ethanasm/tiny-transit/blob/main/NOTICE.md" },
];

export const SF_CREDITS: readonly Credit[] = [
  // The All SF map is painted from the 2022 photographs only (art/sf/photo.py).
  ...CREDITS.filter((c) => !["noaa", "notice"].includes(c.id)),
  { id: "sfmta", what: "Muni routes and stops", text: "SFMTA", href: "https://www.sfmta.com/reports/gtfs-transit-data" },
  { id: "caltrain", what: "Regional rail", text: "Caltrain", href: "https://www.caltrain.com/developer-resources" },
  { id: "ggt", what: "Regional bus routes", text: "Golden Gate Transit", href: "https://www.goldengate.org/bus/" },
  { id: "samtrans", what: "Regional bus routes", text: "SamTrans", href: "https://www.samtrans.com/developer" },
  { id: "census", what: "Regional boundaries", text: "U.S. Census Bureau", href: "https://www.census.gov/geographies/mapping-files.html" },
  { id: "terrain", what: "Elevation, from USGS and NOAA", text: "Mapzen Terrain Tiles on AWS", href: "https://registry.opendata.aws/terrain-tiles/" },
  ...CREDITS.filter((c) => c.id === "notice"),
];

/** The always-visible credit beside the map. */
export const CORNER_CREDIT = { text: "Powered by 511.org", href: "https://511.org" } as const;
/** OpenStreetMap wants its credit seen without a tap on a map drawn from its data, and both of ours are. */
export const CORNER_OSM = { text: "© OpenStreetMap", href: "https://www.openstreetmap.org/copyright" } as const;

export const NOT_AFFILIATED = "Tiny Transit is an independent project, not affiliated with BART, SFMTA, Caltrain, Golden Gate Transit, SamTrans or 511.org.";

/** The notice that SFMTA's Transit Data License Agreement wants. Our copy comes through 511, but the data is SFMTA's. Also in
 * NOTICE.md, and in the iPhone app's Credits. */
export const SFMTA_NOTICE = [
  "Reproduced with permission granted by the City and County of San Francisco. The information has been provided by means of a nonexclusive, limited, and revocable license granted by the City and County of San Francisco.",
  "The City and County of San Francisco does not guarantee the accuracy, adequacy, completeness or usefulness of any information. The City and County of San Francisco provides this information “as is,” without warranty of any kind, express or implied, including but not limited to warranties of merchantability or fitness for a particular purpose, and assumes no responsibility for anyone's use of the information.",
] as const;

function link(text: string, href: string): HTMLAnchorElement {
  const a = document.createElement("a");
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener";
  a.textContent = text;
  return a;
}

/** The credits that stay on screen, just above the open panel on both maps. */
export function credits(): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "attrib";
  const corner = link(CORNER_CREDIT.text, CORNER_CREDIT.href);
  corner.className = "attrib-511";
  const dot = document.createElement("span");
  dot.textContent = "·";
  dot.setAttribute("aria-hidden", "true");
  wrap.append(corner, dot, link(CORNER_OSM.text, CORNER_OSM.href));
  return wrap;
}

/** All of them, for the map on screen. */
export function creditList(city: boolean): HTMLElement[] {
  const list = document.createElement("ul");
  list.className = "credits-list";
  list.append(...(city ? SF_CREDITS : CREDITS).map((c) => {
    const li = document.createElement("li");
    li.className = "credits-row";
    li.dataset.credit = c.id;
    const what = document.createElement("span");
    what.className = "credits-what";
    what.textContent = c.what;
    li.append(what, link(c.text, c.href));
    return li;
  }));
  return [list, ...[NOT_AFFILIATED, ...SFMTA_NOTICE].map((text) => {
    const foot = document.createElement("p");
    foot.className = "credits-foot";
    foot.textContent = text;
    return foot;
  })];
}
