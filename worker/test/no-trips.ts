import type { TripData } from "../src/trip-push";

/** For tests of anything but the updates of a trip under way. */
const never = () => Promise.reject(new Error("no trips here"));
export const noTrips: TripData = { trackTrip: never, dropTrip: never, dropTripsOf: never };
