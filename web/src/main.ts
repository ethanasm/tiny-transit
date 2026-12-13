import type { LineInfo, MapManifest, Snapshot, StaticData } from "@tms/shared";
import staticSample from "@tms/shared/fixtures/static.sample.json";
import snapshotSample from "@tms/shared/fixtures/snapshot.sample.json";
import { MapView } from "./map/view";
import { freshness } from "./vehicles/freshness";
import { glide } from "./vehicles/glide";
import { type Placed, TunnelBand, drawPlaceLabels, drawVehicles } from "./vehicles/layer";
import { placeVehicle } from "./vehicles/place";
import { loadSprites } from "./vehicles/sprites";

async function start(): Promise<void> {
  const manifest = (await (await fetch(`${import.meta.env.BASE_URL}map/manifest.json`)).json()) as MapManifest;
  const staticData = staticSample as unknown as StaticData;
  const sprites = await loadSprites();
  const canvas = document.getElementById("map") as HTMLCanvasElement;
  const view = new MapView(canvas, manifest);
  view.zoomAt(0.8 / view.scale, 0, 0);
  view.centreOn({ x: 534, y: 908 });

  // Temporary until the data client (B4): the sample snapshot shifted to now.
  const raw = snapshotSample as unknown as Snapshot;
  const at = Number(new URLSearchParams(location.search).get("at") ?? 0); // seconds into the replay
  const shift = Math.floor(Date.now() / 1000) - raw.generatedAt - at;
  const snap: Snapshot = {
    ...raw,
    generatedAt: raw.generatedAt + shift,
    vehicles: raw.vehicles.map((v) => ({ ...v, fixTime: v.fixTime + shift })),
    trips: raw.trips.map((t) => ({ ...t, stops: t.stops.map((s) => ({ ...s, arrive: s.arrive + shift, depart: s.depart + shift })) })),
  };
  const now = () => Date.now() / 1000;

  const lines = new Map<string, LineInfo>(staticData.lines.map((l) => [`${l.agency}:${l.line}`, l]));
  const tunnel = new TunnelBand(manifest, staticData);
  view.onFrame((ctx) => tunnel.draw(ctx, view));
  view.onFrame((ctx) => {
    const t = now();
    const items: Placed[] = [];
    for (const v of snap.vehicles) {
      const trip = snap.trips.find((tr) => tr.tripId === v.tripId) ?? null;
      const moved = { ...v, ...glide(v, trip, staticData, manifest, t) };
      const placement = placeVehicle(moved, staticData, manifest);
      if (placement) items.push({ vehicle: v, placement, fresh: freshness(v, t), line: lines.get(`${v.agency}:${v.line}`) });
    }
    drawVehicles(ctx, view, items, "muni:2112", sprites, { vehicleId: "muni:2112", text: "Yours · 2 min" });
    drawPlaceLabels(ctx, view, staticData);
  });
}

void start();
