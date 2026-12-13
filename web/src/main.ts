import type { MapManifest } from "@tms/shared";
import { MapView } from "./map/view";

async function start(): Promise<void> {
  const manifest = (await (await fetch(`${import.meta.env.BASE_URL}map/manifest.json`)).json()) as MapManifest;
  const canvas = document.getElementById("map") as HTMLCanvasElement;
  const view = new MapView(canvas, manifest);
  view.zoomAt(0.8 / view.scale, 0, 0);
  view.centreOn({ x: manifest.width / 3, y: manifest.height / 2 });
}

void start();
