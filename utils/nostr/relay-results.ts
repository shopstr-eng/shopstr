// nostr-tools does not reject a publish when it cannot connect to a relay. It
// fulfils the promise with a string that starts with this instead.
const CONNECTION_FAILURE_PREFIX = "connection failure:";

/**
 * How many relays accepted an event, given what NostrManager.publish resolved
 * with. publish itself does not reject when every relay fails.
 */
export function countAcceptingRelays(
  results: PromiseSettledResult<string>[]
): number {
  return results.filter(
    (result) =>
      result.status === "fulfilled" &&
      !String(result.value).startsWith(CONNECTION_FAILURE_PREFIX)
  ).length;
}
