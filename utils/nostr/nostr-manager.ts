import {
  SimplePool,
  Filter as NToolFilter,
  Event as NToolEvent,
  EventTemplate as NToolEvenTemplate,
  verifyEvent,
} from "nostr-tools";
import { SubscribeManyParams, SubCloser } from "nostr-tools/abstract-pool";

import { NostrNIP46Signer } from "@/utils/nostr/signers/nostr-nip46-signer";
import {
  ChallengeHandler,
  NostrSigner,
} from "@/utils/nostr/signers/nostr-signer";
import { NostrNSecSigner } from "@/utils/nostr/signers/nostr-nsec-signer";
import { NostrNIP07Signer } from "@/utils/nostr/signers/nostr-nip07-signer";
import {
  isAuthRequired,
  RelayAuthIdentity,
  RelayAuthSession,
} from "@/utils/nostr/relay-auth";
import { newPromiseWithTimeout } from "../timeout";
export { hasRelayQuorum } from "./relay-config";

export type NostrRelay = {
  url: string;
  disconnect: () => Promise<void>;
  connect: () => Promise<void>;
  activeSubs: Array<NostrSub>;
  sleeping: boolean;
  lastActive: number;
};

export type NostrSub = {
  _sub: SubCloser;
  close: () => Promise<void>;
};

export type NostrFilter = NToolFilter;
export type NostrEvent = NToolEvent;
export type NostrEventTemplate = NToolEvenTemplate;
export type NostrFetchResult = {
  events: NostrEvent[];
  complete: boolean;
};
export type NostrRelayFetchResult = NostrFetchResult & {
  respondedRelays: number;
  totalRelays: number;
};
export type NostrManagerParams = {
  connectionTimeout?: number;
  keepAliveTime?: number;
  gcInterval?: number;
  readable?: boolean;
  writable?: boolean;
};

const DEFAULT_CONNECTION_TIMEOUT_MS = 4000;
const DEFAULT_KEEP_ALIVE_MS = 1000 * 60 * 5;
const DEFAULT_GC_INTERVAL_MS = 1000 * 60 * 5;

export class NostrManager {
  private readonly pool: SimplePool;
  private readonly params: Required<NostrManagerParams>;
  private readonly relays: Array<NostrRelay> = [];
  private gcTimeout?: ReturnType<typeof setTimeout>;
  private authSession?: RelayAuthSession;

  constructor(relays: Array<string> = [], params: NostrManagerParams = {}) {
    const {
      keepAliveTime = DEFAULT_KEEP_ALIVE_MS,
      gcInterval = DEFAULT_GC_INTERVAL_MS,
      connectionTimeout = DEFAULT_CONNECTION_TIMEOUT_MS,
      readable = true,
      writable = true,
    } = params;

    this.pool = new SimplePool();
    this.params = {
      keepAliveTime,
      gcInterval,
      connectionTimeout,
      readable,
      writable,
    };
    for (const relay of relays) {
      this.addRelay(relay, { connectionTimeout: connectionTimeout });
    }
    this.gc().catch(console.error);
  }

  public static signerFrom(
    args: { [key: string]: string },
    challengeHandler: ChallengeHandler
  ): NostrSigner {
    const signer =
      NostrNIP07Signer.fromJSON(args, challengeHandler) ??
      NostrNSecSigner.fromJSON(args, challengeHandler) ??
      NostrNIP46Signer.fromJSON(args, challengeHandler);
    if (!signer) throw new Error("Invalid signer type " + JSON.stringify(args));
    return signer;
  }

  /**
   * Sets the account used for NIP-42 AUTH, or clears it on sign-out. Relays
   * authenticated for the previous account are disconnected.
   */
  public setAuthIdentity(identity?: RelayAuthIdentity): void {
    this.authSession?.close();
    this.authSession = identity ? new RelayAuthSession(identity) : undefined;
  }

  private async keepAlive(relays: NostrRelay[]) {
    await Promise.all(
      relays.map(async (relay) => {
        if (relay.sleeping) {
          try {
            await relay.connect();
            relay.sleeping = false;
          } catch (e) {
            console.error(e);
          }
        }
        relay.lastActive = Date.now();
      })
    );
  }

  private async gc() {
    try {
      for (const relay of this.relays) {
        if (
          !relay.sleeping &&
          relay.activeSubs.length === 0 &&
          Date.now() - relay.lastActive > this.params.keepAliveTime
        ) {
          try {
            await relay.disconnect();
          } catch (e) {
            console.error(e);
          }
          relay.sleeping = true;
        }
      }
      this.authSession?.prune(this.params.keepAliveTime);
    } catch (e) {
      console.error(e);
    }
    this.gcTimeout = setTimeout(() => {
      this.gc();
    }, this.params.keepAliveTime);
  }

  public async subscribe(
    filters: NostrFilter[],
    params: SubscribeManyParams,
    relayUrls?: string[]
  ): Promise<NostrSub> {
    if (!this.params.readable) throw new Error("not readable");

    if (params?.onevent) {
      const onevent = params.onevent;
      params.onevent = (event: NostrEvent) => {
        if (verifyEvent(event)) {
          onevent(event);
        }
      };
    }
    if (relayUrls) {
      for (const relayUrl of relayUrls) {
        this.addRelay(relayUrl, {
          connectionTimeout: this.params.connectionTimeout,
        });
      }
    }

    const relays = relayUrls
      ? this.relays.filter((r) => relayUrls.includes(r.url))
      : this.relays;
    const requests = relays.flatMap((r) =>
      filters.map((f) => ({ url: r.url, filter: f }))
    );
    const sub: NostrSub = {
      _sub: this.pool.subscribeMap(requests, params ?? {}),
      close: async () => {
        sub._sub.close();
        for (const relay of relays) {
          const activeSubs = relay.activeSubs;
          const i = activeSubs.indexOf(sub);
          if (i !== -1) activeSubs.splice(i, 1);
        }
      },
    };
    for (const relay of relays) {
      relay.activeSubs.push(sub);
    }
    // Fire-and-forget: subscribeMap() above already connects to each relay
    // independently and in parallel, so reconnecting sleeping relays must not
    // delay issuing REQs to healthy relays.
    this.keepAlive(relays).catch(console.error);
    return sub;
  }

  public async fetch(
    filters: NostrFilter[],
    params?: SubscribeManyParams,
    relayUrls?: string[],
    timeout?: number
  ): Promise<NostrEvent[]> {
    const result = await this.fetchWithStatus(
      filters,
      params,
      relayUrls,
      timeout
    );
    return result.events;
  }

  public async fetchWithStatus(
    filters: NostrFilter[],
    params?: SubscribeManyParams,
    relayUrls?: string[],
    timeout?: number
  ): Promise<NostrFetchResult> {
    const result = await this.fetchWithRelayStatus(
      filters,
      params,
      relayUrls,
      timeout
    );
    return { events: result.events, complete: result.complete };
  }

  public async fetchWithRelayStatus(
    filters: NostrFilter[],
    params?: SubscribeManyParams,
    relayUrls?: string[],
    timeout?: number
  ): Promise<NostrRelayFetchResult> {
    const urls = [
      ...new Set(relayUrls ?? this.relays.map((relay) => relay.url)),
    ];
    if (urls.length === 0) {
      return {
        events: [],
        complete: false,
        respondedRelays: 0,
        totalRelays: 0,
      };
    }
    return await newPromiseWithTimeout(
      async (resolve, _reject, abortSignal) => {
        const onEvent = params?.onevent ?? (() => {});
        const onEose = params?.oneose ?? (() => {});
        const onClose = params?.onclose;
        const fetchedEvents: NostrEvent[] = [];
        const seen = new Set<string>();
        const ended = new Set<string>();
        const succeededRelays = new Set<string>();
        const failedRelays = new Set<string>();
        const awaitingAuth = new Set<string>();
        const subscriptions: Pick<NostrSub, "close">[] = [];
        // nostr-tools synthesizes EOSE when this timer fires. Keep it
        // beyond our aggregate deadline, which reports an incomplete read.
        const maxWait = (timeout ?? 60_000) + 1_000;
        let resolved = false;
        let failed = false;

        const closeSubscriptions = () => {
          Promise.all(subscriptions.map((subscription) => subscription.close()))
            .then(() => undefined)
            .catch(console.error);
        };

        const finish = (complete: boolean) => {
          if (resolved) return;
          resolved = true;
          resolve({
            events: fetchedEvents,
            complete,
            respondedRelays: succeededRelays.size,
            totalRelays: urls.length,
          });
          closeSubscriptions();
        };

        // On timeout, preserve events already received from healthy relays.
        abortSignal.addEventListener("abort", () => finish(false));

        const receive = (event: NostrEvent) => {
          if (resolved || seen.has(event.id)) return;
          seen.add(event.id);
          fetchedEvents.push(event);
          onEvent(event);
        };

        const endRelay = (url: string) => {
          if (resolved) return;
          if (!failedRelays.has(url)) {
            succeededRelays.add(url);
          }
          ended.add(url);
          if (ended.size === urls.length) {
            finish(!failed);
            if (!failed) onEose();
          }
        };

        const failRelay = (url: string, reasons: string[]) => {
          if (resolved || ended.has(url)) return;
          failed = true;
          failedRelays.add(url);
          succeededRelays.delete(url);
          ended.add(url);
          onClose?.(reasons);
          if (ended.size === urls.length) finish(false);
        };

        await Promise.all(
          urls.map(async (url) => {
            const sub = await this.subscribe(
              filters,
              {
                ...params,
                maxWait,
                onevent: receive,
                oneose: () => {
                  // subscribeMap also synthesizes EOSE immediately BEFORE onclose
                  // on failure. One subscription per relay plus this microtask lets
                  // us observe that failure instead of certifying a complete read.
                  queueMicrotask(() => {
                    if (!awaitingAuth.has(url)) endRelay(url);
                  });
                },
                onclose: (reasons) => {
                  if (resolved || ended.has(url)) return;
                  const session = this.authSession;
                  if (!isAuthRequired(reasons[0]) || !session?.canRead(filters))
                    return failRelay(url, reasons);
                  awaitingAuth.add(url);
                  subscriptions.push(
                    session.read(
                      url,
                      filters,
                      {
                        onevent: receive,
                        oneose: () => endRelay(url),
                        onclose: (reason) => failRelay(url, [reason]),
                      },
                      {
                        connectionTimeout: this.params.connectionTimeout,
                        eoseTimeout: maxWait,
                      }
                    )
                  );
                },
              },
              [url]
            );
            if (resolved) await sub.close();
            else subscriptions.push(sub);
          })
        );
      },
      { timeout }
    );
  }

  public async fetchTransientWithStatus(
    filters: NostrFilter[],
    params: SubscribeManyParams | undefined,
    relayUrls: string[],
    timeout?: number
  ): Promise<NostrFetchResult> {
    const transientManager = new NostrManager(relayUrls, {
      connectionTimeout: this.params.connectionTimeout,
      keepAliveTime: this.params.keepAliveTime,
      gcInterval: this.params.gcInterval,
      readable: this.params.readable,
      writable: false,
    });

    try {
      return await transientManager.fetchWithStatus(
        filters,
        params,
        relayUrls,
        timeout
      );
    } finally {
      transientManager.close();
    }
  }

  public async publish(
    event: NostrEvent,
    relayUrls?: string[]
  ): Promise<PromiseSettledResult<string>[]> {
    if (!this.params.writable) throw new Error("not writable");
    if (relayUrls) {
      for (const relayUrl of relayUrls) {
        this.addRelay(relayUrl);
      }
    }

    const relays = relayUrls
      ? this.relays.filter((r) => relayUrls.includes(r.url))
      : this.relays;
    // Fire-and-forget: pool.publish() connects to each relay independently
    // with its own bounded connection timeout.
    this.keepAlive(relays).catch(console.error);
    const urls = relays.map((r) => r.url);
    // Per-relay results are returned so callers that need verifiable
    // delivery can count how many relays accepted the event.
    return await Promise.allSettled(
      this.pool.publish(urls, event).map((result, i) =>
        result.catch((error) => {
          const session = this.authSession;
          if (!isAuthRequired(error) || !session?.canPublish(event))
            throw error;
          return session.publish(
            urls[i]!,
            event,
            this.params.connectionTimeout
          );
        })
      )
    );
  }

  public addRelay(
    relayUrl: string,
    params?: {
      connectionTimeout?: number;
    }
  ): void {
    if (this.relays.find((r) => r.url === relayUrl)) return;
    const relayParams = {
      connectionTimeout:
        params?.connectionTimeout ??
        this.params.connectionTimeout ??
        DEFAULT_CONNECTION_TIMEOUT_MS,
    };

    const watchRelayPromise = (
      relayPromise: ReturnType<SimplePool["ensureRelay"]>
    ) => {
      relayPromise.catch(() => undefined);
      return relayPromise;
    };
    watchRelayPromise(this.pool.ensureRelay(relayUrl, relayParams));

    const relay: NostrRelay = {
      url: relayUrl,
      connect: async () => {
        await this.pool.ensureRelay(relayUrl, relayParams);
      },
      disconnect: async () => {
        this.pool.close([relayUrl]);
      },
      activeSubs: [],
      sleeping: true,
      lastActive: Date.now(),
    };
    this.relays.push(relay);
  }

  public addRelays(
    relayUrls: string[],
    params?: {
      connectionTimeout?: number;
    }
  ): void {
    for (const relayUrl of relayUrls) {
      this.addRelay(relayUrl, params);
    }
  }

  public close() {
    clearTimeout(this.gcTimeout);
    this.setAuthIdentity(undefined);
    for (const relay of this.relays) {
      for (const sub of [...relay.activeSubs]) {
        sub.close();
      }
      relay.disconnect();
    }
    this.relays.length = 0;
  }
}
