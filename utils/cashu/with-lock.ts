const running = new Map<string, Promise<unknown>>();

/**
 * Run `fn` while nobody else holds `name`, in any tab. Browsers only offer
 * locks on https and localhost, so elsewhere this covers a single tab.
 */
export async function withLock<T>(
  name: string,
  fn: () => T | Promise<T>
): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    return (await navigator.locks.request(name, async () => fn())) as T;
  }
  const previous = running.get(name) ?? Promise.resolve();
  const current = previous.then(fn, fn);
  running.set(name, current);
  try {
    return await current;
  } finally {
    if (running.get(name) === current) running.delete(name);
  }
}
