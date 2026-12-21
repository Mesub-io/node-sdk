/** One cached answer, with the two moments that decide what it is still good for. */
export interface CacheEntry<T> {
    value: T;
    /** Epoch ms. Before it, the answer is served without calling Mesub. */
    freshUntil: number;
    /** Epoch ms. Until then a stale answer is kept for the outage fallback, then dropped. */
    keepUntil: number;
}

/**
 * Where answers are kept. The memory store is the default; a merchant plugs
 * Redis or anything else by implementing `get` and `set`, and `delete` if it
 * can. Each may be sync or async.
 *
 * A store that throws or rejects costs a cached answer, never the request. One
 * that hangs without failing, as a saturated Redis or a client that queues
 * its commands while Redis is down, costs a short wait and no more (#132): a
 * `get` too long is read as a miss, and Mesub is asked; an answer never waits
 * for its `set`; and `submit` or a verified webhook waits a second at most
 * for the answers it drops.
 */
export interface CacheStore<T = unknown> {
    /**
     * Read as a miss when it has not answered in time: a quarter of a
     * guard's `guardTimeout`, which leaves the rest to ask Mesub, and 500 ms
     * anywhere else. A guard loses only the outage fallback: with the store
     * and Mesub both down, it answers a 503.
     */
    get(key: string): CacheEntry<T> | undefined | Promise<CacheEntry<T> | undefined>;
    /**
     * `ttlMs` is how long until `keepUntil`, for a store that expires keys
     * itself. Not awaited: the answer is handed back while it runs, so a read
     * right after may not find it yet.
     */
    set(key: string, entry: CacheEntry<T>, ttlMs: number): void | Promise<void>;
    /**
     * Drops a key, when a subscription that grants access lands and the
     * answer cached says no. Optional: without it, that answer is rewritten
     * as stale instead, which also makes the next call ask Mesub.
     */
    delete?(key: string): void | Promise<void>;
}
