import { describe, expect, it } from "vitest";
import data from "../../../shared/data/static.json";
import { badgeLabel, badgeShape } from "./format";

describe("route symbols", () => {
  it("uses a distinct BART square for each color", () => {
    for (const [line, letter] of Object.entries({ Yellow: "Y", Blue: "B", Red: "R", Green: "G" })) {
      expect(badgeLabel({ agency: "bart", line })).toBe(letter);
      expect(badgeShape(letter)).toBe("square");
    }
    expect(badgeLabel({ agency: "bart", line: "Unknown" })).toBe("BART");
  });

  it("keeps every corridor service distinct by agency and shape", () => {
    for (const line of data.lines) {
      const text = badgeLabel(line);
      if (line.agency === "bart") expect(badgeShape(text)).toBe("square");
      else {
        expect(text).toBe(line.line);
        expect(badgeShape(text)).toBe(line.mode === "metro" ? "circle" : line.mode === "streetcar" ? "diamond" : line.mode === "cablecar" ? "dome" : "wide");
      }
    }
  });

  it("tells Caltrain from the buses, whichever stops it makes", () => {
    for (const text of ["CT", "CT•", "CT›", "CT»", "Caltrain"]) expect(badgeShape(text)).toBe("pill");
    for (const text of ["38R", "NBUS", "5"]) expect(badgeShape(text)).toBe("wide");
  });

  it("gives streetcars and cable cars shapes of their own", () => {
    expect(badgeShape("F")).toBe("diamond");
    for (const text of ["PH", "PM", "CA"]) expect(badgeShape(text)).toBe("dome");
  });
});
