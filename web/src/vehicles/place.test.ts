import { describe, expect, it } from "vitest";
import { CX, manifest, staticData, vehicleAt } from "../test/fixtures";
import { placeVehicle } from "./place";

const across = manifest.pxPerMetre; // Market runs up the screen, so across it is the unforeshortened axis

describe("placeVehicle", () => {
  it("snaps a Metro train 10 m off its shape onto the shape, then into the inbound Metro lane", () => {
    const p = placeVehicle(vehicleAt(CX + 10 * across, 900, { line: "N", direction: "inbound" }), staticData, manifest)!;
    expect(p.level).toBe("metro");
    expect(p.lane).toBe(10.5);
    // Inbound Metro sits 10.5 m left of the centreline when facing outbound, which is screen-left here.
    expect(p.x).toBeCloseTo(CX - 10.5 * across, 1);
    expect(p.y).toBeCloseTo(900, 1);
  });

  it("puts the outbound BART lane 1.5 m left of the centreline", () => {
    const p = placeVehicle(vehicleAt(CX, 900, { agency: "bart", line: "Yellow", direction: "outbound", source: "estimated" }), staticData, manifest)!;
    expect(p.level).toBe("bart");
    expect(p.x).toBeCloseTo(CX - 1.5 * across, 1);
  });

  it("leaves a bus 10 m off its shape where its GPS put it", () => {
    const p = placeVehicle(vehicleAt(CX + 10 * across, 900, { line: "5", direction: "outbound", cars: 1 }), staticData, manifest)!;
    expect(p.level).toBe("street");
    expect(p.lane).toBe(0);
    expect(p.x).toBeCloseTo(CX + 10 * across, 1);
    expect(p.y).toBeCloseTo(900, 1);
  });

  it("takes the direction of travel from the shape, not the feed bearing", () => {
    const p = placeVehicle(vehicleAt(CX + 20, 900, { line: "5", direction: "outbound", bearing: 45 }), staticData, manifest)!;
    expect(p.view).toBe("tail"); // outbound runs up the screen, away from the camera
  });

  describe("with no shape within 40 m, it uses the bearing", () => {
    const far = (bearing: number) => placeVehicle(vehicleAt(1300, 1800, { line: "5", bearing }), staticData, manifest)!;
    it("heading 045 (toward the camera) shows the front", () => expect(far(45).view).toBe("front"));
    it("heading 225 (away from the camera) shows the tail", () => expect(far(225).view).toBe("tail"));
    it("heading 315 shows the right side", () => expect(far(315).view).toBe("side-right"));
    it("heading 135 shows the left side", () => expect(far(135).view).toBe("side-left"));
    it("reports the screen angle clockwise from up", () => expect(far(315).screenAngle).toBeCloseTo(90, 6));
  });

  it("returns null for a position outside the image", () => {
    expect(placeVehicle(vehicleAt(-200, 900, { line: "5" }), staticData, manifest)).toBeNull();
    expect(placeVehicle(vehicleAt(700, 2300, { line: "5" }), staticData, manifest)).toBeNull();
  });

  it("copes with a line the static data does not know", () => {
    const p = placeVehicle(vehicleAt(700, 900, { line: "NX", bearing: null }), staticData, manifest);
    expect(p).not.toBeNull();
    expect(p!.level).toBe("street");
  });
});
