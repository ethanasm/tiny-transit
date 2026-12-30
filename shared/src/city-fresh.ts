/**
 * Seconds a vehicle's position counts as live. Caltrain, Golden Gate Transit and SamTrans are
 * fetched every three minutes, so theirs is older than the usual 180 just before each fetch.
 */
export const liveSeconds = (line: string) => /^(Caltrain$|GG:|SM:)/.test(line) ? 300 : 180;
