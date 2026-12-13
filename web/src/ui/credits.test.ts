import { describe, expect, it } from "vitest";
import { CORNER_CREDIT, CREDITS } from "./credits";

// The wording here is required by the data and art licences; these keep an edit from dropping it.
describe("credits", () => {
  const byId = (id: string) => CREDITS.find((c) => c.id === id);

  it("credits 511.org as its terms ask, with a link, in the list and in the corner", () => {
    expect(byId("511")).toMatchObject({ text: "Data provided by 511.org", href: "https://511.org" });
    expect(CORNER_CREDIT).toEqual({ text: "Powered by 511.org", href: "https://511.org" });
  });

  it("credits OpenStreetMap under the ODbL, linking to its copyright page", () => {
    expect(byId("osm")).toMatchObject({ text: "© OpenStreetMap contributors", href: "https://www.openstreetmap.org/copyright" });
  });

  it("links back to BART and names the source of the map imagery", () => {
    expect(byId("bart")?.href).toBe("https://www.bart.gov");
    expect(byId("imagery")?.text).toMatch(/Google Earth/);
  });

  it("links only over https", () => {
    for (const c of CREDITS) if (c.href) expect(c.href).toMatch(/^https:\/\//);
  });
});
