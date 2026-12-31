// The front page's picture: San Francisco's trains and buses as lights, drawn over front/city.webp from
// a recorded weekday morning (tools/front/lights.py makes both files). The page works without it. It
// moves only while the picture is on screen, and not for people who ask for less motion or press Pause.
(() => {
  const KINDS = ["metro", "bart", "train", "cable", "f", "bus"];
  // The lines' colours on the map, brighter, to read as light on black.
  const LIGHT = {
    N: "#4fa8ff", T: "#ff5872", K: "#7fd0e8", L: "#d86bd0", M: "#3ddc91", J: "#ffa64a", F: "#ffb84d", CA: "#ffb84d", PH: "#ffb84d", PM: "#ffb84d",
    Red: "#ff4d3d", Yellow: "#ffe14a", Green: "#5ee06a", Blue: "#45c1ff", Caltrain: "#ff6a5c",
  };
  const BUS = "#ffdcb0";
  const EVERY = 15; // seconds between places in lights.json
  const SPEED = 14; // times as fast as it happened
  const FADE = 40; // recorded seconds in which a light comes and goes
  // How much of a trail each stroke covers, from the end to the head, and how bright it is.
  const TRAIL = [[1, 0.1], [0.72, 0.16], [0.46, 0.26], [0.24, 0.5], [0.09, 1]];
  const GLOW = [[12, 0.05], [7, 0.09], [4, 0.14]];

  const map = document.querySelector(".map");
  const canvas = map?.querySelector("canvas");
  const g = canvas?.getContext("2d");
  if (!g) return;
  const city = map.querySelector("img");
  const pause = document.querySelector(".pause");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let paths = [];
  let vehicles = [];
  let view = { ratio: 1, scale: 1, x: 0, y: 0 };
  let seconds = 6;
  let frame = 0;
  let drawn = 0;
  let paused = false;
  let onScreen = true;

  function read(data) {
    paths = data.paths.map((flat) => {
      const path = { x: [], y: [], along: [], end: 0 };
      for (let i = 0; i < flat.length; i += 2) {
        const [x, y] = [flat[i] / 10, flat[i + 1] / 10];
        if (i) path.end += Math.hypot(x - path.x.at(-1), y - path.y.at(-1));
        path.x.push(x);
        path.y.push(y);
        path.along.push(path.end);
      }
      return path;
    });
    vehicles = data.vehicles.map(([kind, path, ...steps], i) => {
      let at = 0;
      const places = steps.map((step) => (at += step) / 10);
      const bus = KINDS[kind] === "bus";
      return { bus, colour: bus ? BUS : LIGHT[data.lines[path]] ?? BUS, path: paths[path], places, last: (places.length - 1) * EVERY, offset: (i * 0.618034) % 1 };
    }).sort((a, b) => b.bus - a.bus); // trains on top
  }

  /** The city fills the picture: the middle of town on a narrow screen, all of it on a wide one. */
  function fit() {
    const { clientWidth: w, clientHeight: h } = map;
    const narrow = w < 900;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const scale = narrow ? Math.max(h / 1150, w / 560) : Math.max(w / 1380, h / 960);
    view = { ratio, scale, x: w / 2 - (narrow ? 900 : 740) * scale, y: h * (narrow ? 0.33 : 0.5) - 560 * scale };
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    Object.assign(city.style, { left: `${view.x}px`, top: `${view.y}px`, width: `${1500 * scale}px`, height: `${1080 * scale}px` });
    if (vehicles.length) draw();
  }

  function segment(path, d) {
    let [low, high] = [0, path.along.length - 1];
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (path.along[mid] <= d) low = mid;
      else high = mid;
    }
    return low;
  }
  function spot(path, d) {
    const i = segment(path, d);
    const f = Math.max(0, Math.min(1, (d - path.along[i]) / (path.along[i + 1] - path.along[i] || 1)));
    return [path.x[i] + (path.x[i + 1] - path.x[i]) * f, path.y[i] + (path.y[i + 1] - path.y[i]) * f];
  }
  function stroke(path, from, to, width, alpha) {
    g.globalAlpha = alpha;
    g.lineWidth = width / view.scale;
    g.beginPath();
    g.moveTo(...spot(path, from));
    for (let i = segment(path, from) + 1; path.along[i] < to; i++) g.lineTo(path.x[i], path.y[i]);
    g.lineTo(...spot(path, to));
    g.stroke();
  }

  function draw() {
    const { ratio, scale } = view;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * view.x, ratio * view.y);
    g.lineJoin = "round";
    g.globalCompositeOperation = "lighter";
    for (const { bus, colour, path, places, last, offset } of vehicles) {
      const t = (seconds * SPEED + offset * last) % last;
      const alpha = Math.min(1, t / FADE, (last - t) / FADE);
      const i = Math.min(places.length - 2, Math.floor(t / EVERY));
      const head = places[i] + (places[i + 1] - places[i]) * (t / EVERY - i);
      const tail = bus ? 46 : 95;
      const start = Math.max(0, places[0] - tail);
      g.strokeStyle = colour;
      g.lineCap = "butt";
      for (const [part, bright] of TRAIL) stroke(path, Math.max(start, head - tail * part), head, bus ? 1 : 1.9, alpha * bright * (bus ? 0.42 : 0.8));
      if (!bus) {
        g.lineCap = "round";
        for (const [width, bright] of GLOW) stroke(path, Math.max(start, head - tail * 0.3), head, width, alpha * bright);
      }
      g.fillStyle = "#fff";
      g.globalAlpha = alpha * (bus ? 0.75 : 1);
      g.beginPath();
      g.arc(...spot(path, head), (bus ? 1.1 : 2.2) / scale, 0, 2 * Math.PI);
      g.fill();
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  function tick(now) {
    frame = requestAnimationFrame(tick);
    const passed = now - drawn;
    // Half the frames on a phone, to spare its battery.
    if (passed < (innerWidth < 900 ? 30 : 14)) return;
    drawn = now;
    seconds += Math.min(passed, 60) / 1000;
    draw();
  }
  function run() {
    cancelAnimationFrame(frame);
    pause.hidden = still.matches;
    if (still.matches || paused || document.hidden || !onScreen) return;
    drawn = performance.now();
    frame = requestAnimationFrame(tick);
  }

  fit();
  addEventListener("resize", fit);
  fetch("/front/lights.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(`lights ${r.status}`)))).then((data) => {
    read(data);
    draw();
    pause.addEventListener("click", () => {
      paused = !paused;
      pause.textContent = paused ? "Play" : "Pause";
      run();
    });
    still.addEventListener("change", run);
    document.addEventListener("visibilitychange", run);
    new IntersectionObserver((entries) => {
      onScreen = entries.at(-1).isIntersecting;
      run();
    }).observe(map);
    canvas.classList.add("lit");
    run();
  }).catch((err) => console.warn("The front page's lights did not load", err));
})();
