// The weather by neighborhood, as /api/city-context sends it (worker/src/context.ts). These are forecasts for a
// square about 2.5 km wide, never readings, so a screen has to call them forecasts.

/** One hour of the forecast. Null is something the forecast doesn't say, which isn't the same as none. */
export interface WeatherHour {
  /** Unix seconds. It holds from `from` until just before `to`. */
  from: number;
  to: number;
  /** °F. */
  temperature: number | null;
  /** mph. */
  wind: number | null;
  /** Degrees clockwise from north that the wind comes from. */
  windFrom: number | null;
  /** % of the sky under cloud. */
  sky: number | null;
  /** %. */
  humidity: number | null;
  /** Miles. */
  visibility: number | null;
  /** Whether any fog is forecast, however patchy. */
  fog: boolean | null;
}

export interface NeighborhoodWeather {
  id: string;
  name: string;
  /** Where its label goes. */
  lat: number;
  lon: number;
  /** When the Weather Service made the forecast, and when we last checked that it still stands. Null if we never could. */
  issued: number | null;
  checked: number | null;
  /** When to stop showing it, unless a newer answer says otherwise. */
  expires: number | null;
  /** This hour and the next ones. Empty when there is no forecast we can stand by. */
  hours: WeatherHour[];
}

export interface CityContext {
  generatedAt: number;
  /** Whom to credit. */
  source: string;
  neighborhoods: NeighborhoodWeather[];
}

/** Metres beyond which a neighborhood's forecast says nothing of a place. Every bus route in San Francisco stays nearer to one, but for Treasure Island and the bridges. */
const REACH = 3_000;

/** The forecast for one neighborhood at `at`, as known at `now`. */
export const forecastAt = (n: NeighborhoodWeather, at: number, now: number): WeatherHour | null =>
  n.expires === null || now >= n.expires ? null : (n.hours.find((h) => h.from <= at && at < h.to) ?? null);

/** The nearest neighborhood to a place. One without a forecast isn't swapped for the next one, which can be 15° warmer. */
export function neighborhoodOf(context: CityContext, lat: number, lon: number): NeighborhoodWeather | null {
  let best: NeighborhoodWeather | null = null, least = REACH;
  for (const n of context.neighborhoods) {
    const away = Math.hypot((n.lat - lat) * 111_000, (n.lon - lon) * 87_800);
    if (away <= least) [best, least] = [n, away];
  }
  return best;
}
