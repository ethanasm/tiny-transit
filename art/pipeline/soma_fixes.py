"""Two hand fixes in the SoMa frame SA0 (4th & King), made after its first heal. Run from the work folder.

  python soma_fixes.py tiles side/SA0     redraw tiles 04 and 23 with seed 7 and drop the heal windows over them;
                                          then re-heal the frame: SIDE_WATER=1 DRAW_PROMPT=p_waterfront.txt
                                          SIDE_CAPS=side/captures_soma.json run_side.py SA0
  python soma_fixes.py paste side/SA0     the yard and the street below the tower, onto the re-healed frame

The Caltrain yard at 4th & King came out smeared: the first draw of tile 04 stood the parked trains up as towers.
A seed-7 redraw lays them flat, and the yard is then drawn again from the photo with p_railyard.txt (two windows,
the second down to the station building's roofline) for distinct tracks, parked trains and platform canopies.

The street below the curved tower at King and 4th is in the tower's deep shadow in the photo, with a Google Earth
pin label burned into it. From that the model drew a plaza, trees, a pink lane and a translucent grey wedge. The
fix lifts the shadow in the prepped photo (its core and penumbra matched to the sunlit asphalt beside it), blanks
the pin, and redraws the street with p_street_tracks.txt in two windows from the King St crosswalk to the next one.
That gives the street but leaves the T's trackway grey between the red curves above and the red bands below, so
the two red bands are painted in along smooth curves (paint_bands), the model redraws the painted patch once
more with p_red_median.txt for crisp lanes and curbs, and the bands are painted again on top so their geometry is
exact. The patch's asphalt gets one gain per channel to match the same street south of the lower crosswalk.

Every draw is cached in FRAME/fixes/, and paste always starts from FRAME/art_healed_rehealed.png, which it
keeps the first time it runs, so it can be run again. Numbers are SA0 frame px (3136 x 3032)."""
import os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy.ndimage import binary_closing, binary_dilation, binary_opening, distance_transform_edt, gaussian_filter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import heal  # noqa: E402

T = 896


def load(path):
    return np.asarray(Image.open(path).convert("RGB"), np.float32)


def save(arr, path):
    Image.fromarray((np.clip(arr, 0, 255) + 0.5).astype(np.uint8)).save(path)


def drawn(inp, out, prompt, seed):
    heal.draw(os.path.abspath(inp), os.path.abspath(out), prompt, seed=seed)
    return np.asarray(Image.open(out).convert("RGB").resize((T, T)), np.float32)


def ramp(v, a, b):
    return np.clip((v - a) / (b - a), 0, 1)


# The T's two red trackway bands down 4th St: each leaves the end of its curve in the King St intersection and
# settles where the bands run below the lower crosswalk (x 2168-2190 and 2225-2250).
def bez(p0, p1, p2, p3, n=200):
    t = np.linspace(0, 1, n)[:, None]
    return (1 - t) ** 3 * np.array(p0) + 3 * (1 - t) ** 2 * t * np.array(p1) + 3 * (1 - t) * t ** 2 * np.array(p2) + t ** 3 * np.array(p3)


RIGHT = np.vstack([bez((2210, 1622), (2210, 1700), (2237, 1730), (2237, 1830)), [(2237, 2500)]])
LEFT = np.vstack([bez((2115, 1586), (2163, 1650), (2179, 1720), (2179, 1860)), [(2179, 2500)]])
RED, CURVE, EDGE = np.array([206, 36, 40], np.float32), np.array([230, 76, 74], np.float32), np.array([60, 40, 42], np.float32)
HALF = 11.0


def _dist(lines, W, H, x0, y0, k=4):
    img = Image.new("L", (W * k, H * k), 0)
    d = ImageDraw.Draw(img)
    for line in lines:
        d.line([((x - x0) * k, (y - y0) * k) for x, y in line], fill=255, width=1)
    return (distance_transform_edt(~(np.asarray(img) > 0)) / k).reshape(H, k, W, k).mean((1, 3))


def paint_bands(arr, x0, y0, ymin=0, ymax=10 ** 9, taper=True):
    """Paints both bands on arr, whose pixel (0, 0) is frame (x0, y0), between frame rows ymin and ymax.
    taper: each band starts as narrow as the curve it leaves (16 px) and in its lighter red, and widens to 22 px
    and the trackway's red over the first 80-120 rows. taper=False is the plain first version, which the input of
    the red-median redraw was painted with."""
    H, W = arr.shape[:2]
    rows = np.arange(y0, y0 + H)[:, None]
    keep = ((rows >= ymin) & (rows < ymax)).astype(np.float32)
    if not taper:
        dist = _dist((LEFT, RIGHT), W, H, x0, y0)
        band = np.clip(HALF + 0.5 - dist, 0, 1) * keep
        edge = np.clip(1.2 - np.abs(dist - HALF), 0, 1) * 0.75 * keep
        arr[:] = arr * (1 - band[..., None]) + RED * band[..., None]
        arr[:] = arr * (1 - edge[..., None]) + EDGE * edge[..., None]
        return arr
    for line in (LEFT, RIGHT):
        dist = _dist((line,), W, H, x0, y0)
        half = 8.0 + (HALF - 8.0) * np.clip((rows - line[0][1]) / 80, 0, 1)
        t = np.clip((rows - line[0][1]) / 120, 0, 1)
        band = np.clip(half + 0.5 - dist, 0, 1) * keep
        edge = np.clip(1.2 - np.abs(dist - half), 0, 1) * 0.75 * keep * np.clip((rows - line[0][1] - 20) / 40, 0, 1)
        colour = CURVE * (1 - t[..., None]) + RED * t[..., None]
        arr[:] = arr * (1 - band[..., None]) + colour * band[..., None]
        arr[:] = arr * (1 - edge[..., None]) + EDGE * edge[..., None]
    return arr


def tiles(d):
    """Tiles 04 (the yard) and 23 (the street below the tower) drawn again with seed 7, and the heal windows that
    overlap them deleted so the re-heal draws them anew."""
    os.makedirs(f"{d}/fixes", exist_ok=True)
    for t in ("04", "23"):
        if not os.path.exists(f"{d}/fixes/tile_{t}_s42.png"):
            os.replace(f"{d}/tile_{t}.png", f"{d}/fixes/tile_{t}_s42.png")
        heal.draw(os.path.abspath(f"{d}/base_{t}.png"), os.path.abspath(f"{d}/tile_{t}.png"), "p_corridor_empty.txt", seed=7)
    W, H = Image.open(f"{d}/art3.png").size
    boxes = [(2240, 0, 3136, 896), (1680, 1068, 2576, 1964)]
    for i, (cx, cy) in enumerate(heal.centres(W, H, False)):
        x0 = min(max(cx - T // 2, 0), W - T); y0 = min(max(cy - T // 2, 0), H - T)
        if any(x0 < bx1 and x0 + T > bx0 and y0 < by1 and y0 + T > by0 for bx0, by0, bx1, by1 in boxes):
            for f in (f"{d}/heal/in_{i:02d}.png", f"{d}/heal/out_{i:02d}.png"):
                if os.path.exists(f): os.remove(f)
    for f in ("art_healed.png", "art_healed_model.png"):
        if os.path.exists(f"{d}/{f}"): os.remove(f"{d}/{f}")


def lift_shadow(prep):
    """The street window under the tower, from the prepped photo, with the tower's shadow matched to the sunlit
    asphalt beside it and the burned-in pin label covered with the asphalt above it."""
    p = prep[1560:1560 + T, 1840:1840 + T].copy()
    lum = gaussian_filter(p.mean(2), 2)
    street = np.zeros((T, T), bool); street[80:510, 95:420] = True
    core = binary_closing(binary_opening((lum < 70) & street, iterations=2), iterations=4)
    pen = binary_dilation(core, iterations=8) & street & (lum < 110)
    sun = np.zeros((T, T), bool); sun[150:450, 440:500] = True
    mu_u, sd_u = p[sun].mean(0), p[sun].std(0)
    out = p.copy()
    for m in (pen, core):
        mu_s, sd_s = p[m].mean(0), p[m].std(0)
        out[m] = np.clip((p[m] - mu_s) / sd_s * sd_u + mu_u, 0, 255)
    a = gaussian_filter(pen.astype(np.float32), 2)[..., None]
    p = p * (1 - a) + out * a
    p[560:650, 160:380] = p[470:560, 160:380]
    return p.astype(np.uint8)


def two_windows(n1, n2, y0=1560, y1=2996):
    """One layer from the two street windows (frame x 1840, y 1560 and 2100), crossfaded over y 2300-2380."""
    yy = np.arange(y0, y1, dtype=np.float32)[:, None, None]
    r = np.clip((yy - 2300) / 80, 0, 1)
    f1 = np.zeros((y1 - y0, T, 3), np.float32); f1[:T] = n1
    f2 = np.zeros_like(f1); f2[2100 - y0:] = n2[:y1 - 2100]
    return f1 * (1 - r) + f2 * r


def paste(d):
    fx = f"{d}/fixes"; os.makedirs(fx, exist_ok=True)
    if not os.path.exists(f"{d}/art_healed_rehealed.png"):
        Image.open(f"{d}/art_healed.png").save(f"{d}/art_healed_rehealed.png")
    raw = Image.open(f"{d}/raw.png").convert("RGB")
    art = load(f"{d}/art_healed_rehealed.png")

    # The yard, redrawn from the photo: its top 860 rows, then from row 180 of a window 412 lower to the roofline.
    raw.crop((2150, 0, 3046, 896)).save(f"{fx}/yard_in.png")
    new = drawn(f"{fx}/yard_in.png", f"{fx}/yard_s42.png", "p_railyard.txt", 42)
    ref = art[0:T, 2150:2150 + T]
    new = heal.broad_match(new, ref)
    m = np.zeros((T, T), bool); m[:, 230:860] = True; m[860:, :] = False
    a = np.clip(distance_transform_edt(np.pad(m, ((40, 0), (0, 0)), constant_values=True)[40:]) / 40, 0, 1)[..., None]
    art[0:T, 2150:2150 + T] = ref * (1 - a) + new * a
    art = np.asarray(np.clip(art, 0, 255) + 0.5, np.uint8).astype(np.float32)
    raw.crop((2150, 412, 3046, 1308)).save(f"{fx}/yard_low_in.png")
    new = drawn(f"{fx}/yard_low_in.png", f"{fx}/yard_low_s42.png", "p_railyard.txt", 42)
    ref = art[412:412 + T, 2150:2150 + T]
    new = heal.broad_match(new, ref)
    m = np.zeros((T, T), bool); m[180:1125 - 412, 230:860] = True
    a = np.clip(distance_transform_edt(np.pad(m, ((0, 1), (0, 0)), constant_values=True)[:-1]) / 50, 0, 1)[..., None]
    art[412:412 + T, 2150:2150 + T] = ref * (1 - a) + new * a
    yard = np.asarray(np.clip(art, 0, 255) + 0.5, np.uint8).astype(np.float32)
    save(yard, f"{fx}/after_yard.png")

    # The street below the tower: from the lifted photo, then with the red trackway painted in and drawn again.
    prep = np.asarray(Image.open(f"{d}/prep.png").convert("RGB")).copy()
    lift = lift_shadow(prep.astype(np.float32))
    Image.fromarray(lift).save(f"{fx}/street_in.png")
    prep[1560:1560 + T, 1840:1840 + T] = lift
    Image.fromarray(prep[2100:2100 + T, 1840:1840 + T]).save(f"{fx}/street2_in.png")
    n1 = drawn(f"{fx}/street_in.png", f"{fx}/street_s7.png", "p_street_tracks.txt", 7)
    n2 = drawn(f"{fx}/street2_in.png", f"{fx}/street2_s7.png", "p_street_tracks.txt", 7)
    yy = np.arange(1560, 2996, dtype=np.float32)[:, None, None]; xx = np.arange(1840, 1840 + T, dtype=np.float32)[None, :, None]
    A = ramp(xx, 2005, 2030) * (1 - ramp(xx, 2355, 2380)) * ramp(yy, 1660, 1690) * (1 - ramp(yy, 2482, 2494))
    street = yard.copy()
    street[1560:2996, 1840:1840 + T] = street[1560:2996, 1840:1840 + T] * (1 - A) + two_windows(n1, n2) * A
    street = np.asarray(np.clip(street, 0, 255) + 0.5, np.uint8).astype(np.float32)
    for y0, name in ((1560, "median"), (2100, "median2")):
        w = street[y0:y0 + T, 1840:1840 + T].copy(); paint_bands(w, 1840, y0, taper=False)
        save(w, f"{fx}/{name}_in.png")
    n1 = drawn(f"{fx}/median_in.png", f"{fx}/median_s11.png", "p_red_median.txt", 11)
    n2 = drawn(f"{fx}/median2_in.png", f"{fx}/median2_s11.png", "p_red_median.txt", 11)
    sharpen = lambda x: np.asarray(Image.fromarray((np.clip(x, 0, 255) + 0.5).astype(np.uint8)).filter(
        ImageFilter.UnsharpMask(radius=1.5, percent=50, threshold=2)), np.float32)
    layer = two_windows(sharpen(n1), sharpen(n2))
    art = yard.copy()

    def greys(a):
        a = a.reshape(-1, 3); s = a.max(1) - a.min(1); lum = a.mean(1)
        return a[(s < 14) & (lum > 110) & (lum < 215)]
    south = greys(art[2510:2800, 2000:2380])
    layer = np.clip(layer * (np.median(south, 0) / np.median(greys(layer[120:920, 160:530]), 0)), 0, 255)
    Lx = np.interp(np.arange(1560, 2996), LEFT[:, 1], LEFT[:, 0]); Rx = np.interp(np.arange(1560, 2996), RIGHT[:, 1], RIGHT[:, 0])
    cols = np.arange(1840, 1840 + T)[None, :]; rows = np.arange(1560, 2996)[:, None]
    # left of the left band the model kept its own grey trackway (paler, a cross line, stray rails): flat asphalt
    corr = ((cols > 2097) & (cols < Lx[:, None] - 10) & (rows > 1700) & (rows < 2490)).astype(np.float32)
    corr = np.minimum(corr, np.clip((rows - 1700) / 30, 0, 1))[..., None]
    layer = layer * (1 - corr) + np.median(south, 0) * corr
    gap = art[2540:2600, 2196:2220].reshape(-1, 3).mean(0)   # between the bands: the trackway grey below the crosswalk
    between = ((cols > Lx[:, None]) & (cols < Rx[:, None]) & (rows > 1690) & (rows < 2492)).astype(np.float32)[..., None]
    layer = layer * (1 - between) + gap * between
    paint_bands(layer, 1840, 1560, ymin=1600, ymax=2492)
    A = ramp(xx, 1998, 2004) * (1 - ramp(xx, 2355, 2380)) * ramp(yy, 1645, 1665) * (1 - ramp(yy, 2486, 2492))
    art[1560:2996, 1840:1840 + T] = art[1560:2996, 1840:1840 + T] * (1 - A) + layer * A
    top = art[1570:1670, 2050:2300].copy(); paint_bands(top, 2050, 1570, ymin=1580, ymax=1665); art[1570:1670, 2050:2300] = top
    save(art, f"{d}/art_healed.png")


if __name__ == "__main__":
    {"tiles": tiles, "paste": paste}[sys.argv[1]](sys.argv[2].rstrip("/"))
