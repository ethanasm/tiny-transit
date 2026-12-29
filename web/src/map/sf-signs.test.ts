import { describe, expect, it } from "vitest";
import type { Box } from "./sf-draw";
import { SignMotion, type Spot } from "./sf-signs";

const head = { x: 100, y: 100 };
const spot = (key: string, dx: number, dy: number, id = "a"): Spot => {
  const at = { x: head.x + dx, y: head.y + dy };
  return { id, key, at, head, box: { x: at.x - 10, y: at.y - 10, w: 20, h: 20 } };
};
const nose = spot("0:0", 0, -30), side = spot("0:1", 30, 0), far = spot("1:1", 30, 120);
const on = ({ box }: Spot): Box => ({ ...box });

function badge(spots: Spot[] = [nose, side, far]) {
  const motion = new SignMotion();
  return (ms: number, taken: Box[] = [], scale = 8, reduced = false) => {
    const { signs, moving } = motion.step(spots, new Map([["a", head]]), [...taken], ms, scale, reduced);
    return { sign: signs[0], moving };
  };
}

describe("street badges", () => {
  it("starts in the best place and stays until that is covered", () => {
    const draw = badge();
    expect(draw(0)).toMatchObject({ sign: { at: nose.at, alpha: 1 }, moving: false });
    // Closer than a new badge may go, but not touching.
    expect(draw(33, [{ x: 111, y: 60, w: 9, h: 20 }]).sign!.spot.key).toBe("0:0");
    expect(draw(66, [on(nose)]).sign!.spot.key).toBe("0:1");
    // And it doesn't hurry back.
    expect(draw(99).sign!.spot.key).toBe("0:1");
  });

  it("slides to a place nearby and fades across to one further off", () => {
    const draw = badge();
    draw(0);
    const slid = draw(33, [on(nose)]);
    expect(slid.moving).toBe(true);
    expect(slid.sign!.alpha).toBe(1);
    expect(Math.hypot(slid.sign!.at.x - nose.at.x, slid.sign!.at.y - nose.at.y)).toBeLessThan(6);
    for (let ms = 66; ms < 900; ms += 33) draw(ms, [on(nose)]);
    expect(draw(900, [on(nose)])).toMatchObject({ sign: { at: side.at }, moving: false });
    const faded = draw(933, [on(nose), on(side)]);
    expect(faded.sign).toMatchObject({ at: far.at });
    expect(faded.sign!.alpha).toBeLessThan(.2);
  });

  it("fades out with no place left, and back in once there is room to spare", () => {
    const draw = badge([nose]);
    draw(0);
    expect(draw(100, [on(nose)])).toMatchObject({ sign: { at: nose.at, alpha: .5, placed: false }, moving: true });
    expect(draw(400, [on(nose)])).toEqual({ sign: undefined, moving: false });
    expect(draw(433, [{ x: 115, y: 60, w: 9, h: 20 }]).sign).toBeUndefined();
    expect(draw(533)).toMatchObject({ sign: { alpha: .5, placed: true }, moving: true });
  });

  it("changes at once with reduced motion", () => {
    const draw = badge();
    draw(0, [], 8, true);
    expect(draw(33, [on(nose)], 8, true)).toMatchObject({ sign: { at: side.at, alpha: 1 }, moving: false });
  });
});
