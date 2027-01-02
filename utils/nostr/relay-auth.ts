import { SimplePool } from "nostr-tools";
import type { Event, EventTemplate, Filter, VerifiedEvent } from "nostr-tools";

type Relay = Awaited<ReturnType<SimplePool["ensureRelay"]>>;

export type RelayAuthIdentity = {
  pubkey: string;
  sign: (template: EventTemplate) => Promise<Event>;
};

type ReadHandlers = {
  onevent: (event: Event) => void;
  oneose: () => void;
  onclose: (reason: string) => void;
};

type ReadOptions = {
  connectionTimeout: number;
  eoseTimeout: number;
};

// How long a request waits for the user or a remote signer. The signature can
// still arrive later; the next request then uses the authenticated connection.
const AUTH_WAIT_MS = 10_000;

export function isAuthRequired(reason: unknown): boolean {
  const message = reason instanceof Error ? reason.message : reason;
  return typeof message === "string" && message.startsWith("auth-required:");
}

function namesOnly(values: string[] | undefined, pubkey: string): boolean {
  return !!values?.length && values.every((value) => value === pubkey);
}

/**
 * NIP-42 authentication for one signed-in user.
 *
 * AUTH ties a whole connection to a pubkey, so it never happens on the
 * connections NostrManager shares between all requests: a gift wrap sent over
 * an authenticated one would tell the relay who wrote it. Requests that need
 * AUTH are repeated here on separate connections, and only when they already
 * name the user, so the relay learns nothing new from them.
 */
export class RelayAuthSession {
  private readonly pool = new SimplePool();
  private readonly pending = new WeakMap<Relay, Promise<void>>();
  // Relays where the user declined to sign or the relay rejected the AUTH.
  // They are not asked again in this session, so prompts don't repeat.
  private readonly refused = new Set<string>();

  constructor(
    private readonly identity: RelayAuthIdentity,
    private readonly authWaitMs = AUTH_WAIT_MS
  ) {}

  public canRead(filters: Filter[]): boolean {
    const { pubkey } = this.identity;
    return (
      filters.length > 0 &&
      filters.every(
        (filter) =>
          namesOnly(filter.authors, pubkey) || namesOnly(filter["#p"], pubkey)
      )
    );
  }

  public canPublish(event: Event): boolean {
    return event.pubkey === this.identity.pubkey;
  }

  public read(
    url: string,
    filters: Filter[],
    handlers: ReadHandlers,
    { connectionTimeout, eoseTimeout }: ReadOptions
  ): { close: () => Promise<void> } {
    let closed = false;
    let subscription: ReturnType<Relay["subscribe"]> | undefined;

    const fail = (reason: unknown) => {
      if (closed) return;
      closed = true;
      handlers.onclose(
        reason instanceof Error ? reason.message : String(reason)
      );
    };

    const open = async (authenticated: boolean) => {
      const relay = await this.pool.ensureRelay(url, { connectionTimeout });
      if (closed) return;
      subscription = relay.subscribe(filters, {
        eoseTimeout,
        onevent: handlers.onevent,
        oneose: () => {
          if (!closed) handlers.oneose();
        },
        onclose: (reason) => {
          if (closed) return;
          if (authenticated || !isAuthRequired(reason)) return fail(reason);
          this.authenticate(relay)
            .then(() => (closed ? undefined : open(true)))
            .catch(fail);
        },
      });
    };
    open(false).catch(fail);

    return {
      close: async () => {
        closed = true;
        subscription?.close();
      },
    };
  }

  public async publish(
    url: string,
    event: Event,
    connectionTimeout: number
  ): Promise<string> {
    const relay = await this.pool.ensureRelay(url, { connectionTimeout });
    try {
      return await relay.publish(event);
    } catch (error) {
      if (!isAuthRequired(error)) throw error;
      await this.authenticate(relay);
      return await relay.publish(event);
    }
  }

  public prune(idleMs: number): void {
    this.pool.pruneIdleRelays(idleMs);
  }

  public close(): void {
    this.pool.destroy();
  }

  private async authenticate(relay: Relay): Promise<void> {
    if (this.refused.has(relay.url)) {
      throw new Error(`auth-required: not authenticated to ${relay.url}`);
    }

    let pending = this.pending.get(relay);
    if (!pending) {
      pending = this.signAndSend(relay);
      // It may settle after every request stopped waiting for it.
      pending.catch(() => undefined);
      this.pending.set(relay, pending);
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(`auth-required: no signature yet for ${relay.url}`)
              ),
            this.authWaitMs
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async signAndSend(relay: Relay): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const sign = async (template: EventTemplate) => {
        try {
          const event = await this.identity.sign(template);
          if (event.pubkey !== this.identity.pubkey) {
            throw new Error("The signer is using a different account");
          }
          return event as VerifiedEvent;
        } catch (error) {
          // relay.auth() never settles when signing fails, so reject here.
          this.refused.add(relay.url);
          reject(error);
          throw error;
        }
      };

      relay.auth(sign).then(
        () => resolve(),
        (error) => {
          // A lost connection can be retried; a rejected AUTH would only
          // prompt the user again for the same answer.
          if (relay.connected && !/timed out/.test(String(error))) {
            this.refused.add(relay.url);
          }
          reject(error);
        }
      );
    });
  }
}
