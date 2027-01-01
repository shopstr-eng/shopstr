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

export type NostrFetchOptions = {
  // Also wait for relays that are slow to connect. For reads where a missed
  // event does harm.
  waitForAllRelays?: boolean;
  // How long a connected relay gets to answer. Default: the whole timeout.
  answerTimeout?: number;
};

const DEFAULT_CONNECTION_TIMEOUT_MS = 4000;
const FETCH_TIMEOUT_MS = 60_000;
// For reading the newest version of an event before publishing over it.
export const LATEST_VERSION_TIMEOUT_MS = 10_000;
// How nostr-tools starts the result of a publish that couldn't connect.
const CONNECTION_FAILURE = "connection failure";
const DEFAULT_KEEP_ALIVE_MS = 1000 * 60 * 5;
const DEFAULT_GC_INTERVAL_MS = 1000 * 60 * 5;

export class NostrManager {
  private readonly pool: SimplePool;
  private readonly params: Required<NostrManagerParams>;
  private readonly relays: Array<NostrRelay> = [];
  // Relays that didn't connect within connectionTimeout and still haven't.
  private readonly slowRelays = new Set<string>();
  private gcTimeout?: ReturnType<typeof setTimeout>;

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
    timeout?: number,
    options?: NostrFetchOptions
  ): Promise<NostrEvent[]> {
    const result = await this.fetchWithStatus(
      filters,
      params,
      relayUrls,
      timeout,
      options
    );
    return result.events;
  }

  public async fetchWithStatus(
    filters: NostrFilter[],
    params?: SubscribeManyParams,
    relayUrls?: string[],
    timeout?: number,
    options?: NostrFetchOptions
  ): Promise<NostrFetchResult> {
    const result = await this.fetchWithRelayStatus(
      filters,
      params,
      relayUrls,
      timeout,
      options
    );
    return { events: result.events, complete: result.complete };
  }

  /**
   * Resolves once every relay has answered. After the first answer, relays get
   * connectionTimeout to connect, or no extra time if they were too slow
   * before. Without them the result is incomplete, but they keep connecting so
   * that later reads can use them.
   */
  public async fetchWithRelayStatus(
    filters: NostrFilter[],
    params?: SubscribeManyParams,
    relayUrls?: string[],
    timeout?: number,
    { waitForAllRelays = false, answerTimeout }: NostrFetchOptions = {}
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
        // nostr-tools would abort the connection that other reads share.
        const { abort, ...subscribeParams } = params ?? {};
        const onEvent = params?.onevent ?? (() => {});
        const onEose = params?.oneose ?? (() => {});
        const onClose = params?.onclose;
        const fetchedEvents: NostrEvent[] = [];
        const seen = new Set<string>();
        const connected = new Set<string>();
        const ended = new Set<string>();
        const succeededRelays = new Set<string>();
        const subscriptions: NostrSub[] = [];
        let resolved = false;
        // If every relay was slow before, the user's own connection may be.
        const overdue = new Set(
          urls.every((url) => this.slowRelays.has(url)) ? [] : this.slowRelays
        );
        let failed = false;
        let connectTimer: ReturnType<typeof setTimeout> | undefined;

        const closeSubscriptions = () => {
          Promise.all(subscriptions.map((subscription) => subscription.close()))
            .then(() => undefined)
            .catch(console.error);
        };

        const finish = (complete: boolean) => {
          if (resolved) return;
          resolved = true;
          clearTimeout(connectTimer);
          resolve({
            events: fetchedEvents,
            complete,
            respondedRelays: succeededRelays.size,
            totalRelays: urls.length,
          });
          closeSubscriptions();
        };

        const isWaitingFor = (url: string) =>
          !ended.has(url) &&
          (waitForAllRelays || connected.has(url) || !overdue.has(url));

        const finishIfDone = () => {
          if (resolved || urls.some(isWaitingFor)) return;
          if (ended.size === urls.length) {
            finish(!failed);
            if (!failed) onEose();
          } else if (connectTimer) {
            finish(false);
          }
        };

        const startConnectTimer = () => {
          connectTimer ??= setTimeout(() => {
            for (const url of urls) {
              if (connected.has(url) || ended.has(url)) continue;
              overdue.add(url);
              this.slowRelays.add(url);
            }
            finishIfDone();
          }, this.params.connectionTimeout);
        };

        // On timeout, preserve events already received from healthy relays.
        abortSignal.addEventListener("abort", () => finish(false));
        abort?.addEventListener("abort", () => finish(false), { once: true });

        const connectionTimeout = timeout ?? FETCH_TIMEOUT_MS;
        await Promise.all(
          urls.map(async (url) => {
            if (waitForAllRelays) {
              // A shorter attempt may already be running. Let it end first, so
              // that subscribe() starts one with the full time.
              await this.pool
                .ensureRelay(url, { connectionTimeout })
                .catch(() => undefined);
              if (resolved) return;
            }
            const sub = await this.subscribe(
              filters,
              {
                ...subscribeParams,
                // nostr-tools synthesizes EOSE when this timer fires. Keep it
                // beyond our aggregate deadline, which reports an incomplete read.
                maxWait: connectionTimeout + 1_000,
                onevent: (event) => {
                  if (resolved || seen.has(event.id)) return;
                  seen.add(event.id);
                  fetchedEvents.push(event);
                  onEvent(event);
                },
                oneose: () => {
                  // subscribeMap also synthesizes EOSE immediately BEFORE onclose
                  // on failure. One subscription per relay plus this microtask lets
                  // us observe that failure instead of certifying a complete read.
                  queueMicrotask(() => {
                    if (resolved || ended.has(url)) return;
                    succeededRelays.add(url);
                    ended.add(url);
                    startConnectTimer();
                    finishIfDone();
                  });
                },
                onclose: (reasons) => {
                  if (resolved || ended.has(url)) return;
                  failed = true;
                  ended.add(url);
                  onClose?.(reasons);
                  finishIfDone();
                },
              },
              [url]
            );
            // Joins the connection attempt that subscribe() started.
            this.pool.ensureRelay(url).then(
              (relay) => {
                // The manager was closed while this was still connecting.
                if (!this.relays.some((r) => r.url === url)) relay.close();
                connected.add(url);
                this.slowRelays.delete(url);
                if (answerTimeout === undefined) return;
                setTimeout(() => {
                  if (resolved || ended.has(url)) return;
                  failed = true;
                  ended.add(url);
                  startConnectTimer();
                  finishIfDone();
                }, answerTimeout);
              },
              (error) => {
                if (error === "connection timed out") this.slowRelays.add(url);
              }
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
    // Fire-and-forget: pool.publish() connects to each relay independently.
    this.keepAlive(relays).catch(console.error);
    const results = this.pool.publish(
      relays.map((r) => r.url),
      event
    );
    const accepted = Promise.any(
      results.map(async (result) => {
        const reason = await result;
        if (reason.startsWith(CONNECTION_FAILURE)) throw new Error(reason);
      })
    );
    accepted.catch(() => undefined);
    // Per-relay results are returned so callers that need verifiable
    // delivery can count how many relays accepted the event.
    return await Promise.allSettled(
      results.map((result, index) =>
        Promise.race([
          result,
          this.connectionFailure(relays[index]!.url, accepted),
        ])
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

  /**
   * Resolves like a failed pool.publish() if the relay doesn't connect within
   * connectionTimeout and another relay has accepted the event. Without it,
   * publishing would wait as long as the attempt it joins, which a read can
   * keep open for a minute.
   */
  private connectionFailure(
    url: string,
    accepted: Promise<void>
  ): Promise<string> {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        accepted.then(
          () => {
            if (!settled)
              resolve(`${CONNECTION_FAILURE}: connection timed out`);
          },
          () => undefined
        );
      }, this.params.connectionTimeout);
      const stop = () => {
        settled = true;
        clearTimeout(timer);
      };
      this.pool.ensureRelay(url).then(stop, stop);
    });
  }

  public close() {
    clearTimeout(this.gcTimeout);
    for (const relay of this.relays) {
      for (const sub of [...relay.activeSubs]) {
        sub.close();
      }
      relay.disconnect();
    }
    this.relays.length = 0;
  }
}
