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
        expect(badgeShape(text)).toBe(line.mode === "metro" ? "circle" : line.mode === "streetcar" ? "soft" : "wide");
      }
    }
  });

  it("tells Caltrain from the buses, whichever stops it makes", () => {
    for (const text of ["CT", "CT•", "CT›", "CT»"]) expect(badgeShape(text)).toBe("pill");
    for (const text of ["38R", "NBUS", "5", "PH"]) expect(badgeShape(text)).toBe("wide");
  });
});
