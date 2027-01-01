// The script that the iPhone's widget runs. build-ios.mjs bundles it, and gives it each Muni bus line as JSON.
import { setBuses } from "../../shared/src/city-bus";
import { stopDepartures as atStop } from "../../shared/src/stop-departures";
import lines from "bus-lines";

/** Only the lines that call at the stop are read, as all of them take most of the memory that this needs. */
export function stopDepartures(text, stop, now) {
  const name = JSON.stringify(stop.name);
  setBuses(lines.filter(line => line.includes(name)).map(line => JSON.parse(line)));
  return atStop(text, stop, now);
}
