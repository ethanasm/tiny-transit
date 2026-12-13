// Pushing strip tokens apart so none hides another. Pure, no DOM: the iPhone app's golden files use it.

/**
 * Push apart points closer than `gap`, keeping them inside [lo, hi] and in order. With `widths`,
 * each point is the centre of something that wide: neighbours keep `gap` of clear space between
 * their edges, and the edges stay inside [lo, hi].
 */
export function spread(xs: number[], gap: number, lo: number, hi: number, widths?: number[]): number[] {
  const order = xs.map((x, i) => ({ x, i, w: widths?.[i] ?? 0 })).sort((a, b) => a.x - b.x);
  const half = (k: number) => order[k]!.w / 2;
  const apart = (k: number) => half(k - 1) + half(k) + gap; // centre to centre, k-1 to k
  const out = order.map((o, k) => Math.max(lo + half(k), Math.min(hi - half(k), o.x)));
  for (let k = 1; k < out.length; k++) out[k] = Math.max(out[k]!, out[k - 1]! + apart(k));
  const last = out.length - 1;
  if (last >= 0 && out[last]! > hi - half(last)) {
    out[last] = hi - half(last);
    for (let k = last - 1; k >= 0; k--) out[k] = Math.min(out[k]!, out[k + 1]! - apart(k + 1));
  }
  const res = new Array<number>(xs.length);
  order.forEach((o, k) => (res[o.i] = out[k]!));
  return res;
}
