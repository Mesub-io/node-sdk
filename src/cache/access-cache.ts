import type { CacheEntry, CacheStore } from './store.js';
import { within } from './within.js';

/** How long a stale answer is kept for the outage fallback, then dropped. */
export const DEFAULT_MAX_STALE_MS = 24 * 60 * 60 * 1000;

/**
 * How long a read may take when no guard is waiting, in milliseconds. A store
 * in health answers in a few; one that is down should cost less than the call
 * to Mesub that follows.
 */
const READ_TIME = 500;

/**
 * What a guard gives its store of the time it has left, the rest being for
 * Mesub: 500 ms of the default 2 s, which leaves Mesub the 1.5 s it needs.
 */
const GUARD_SHARE = 1 / 4;

/** The one field the cache reads from an answer: seconds it stays true. */
export interface Revalidating {
    revalidate_after: number;
}

export interface AccessCacheOptions {
    maxStaleMs?: number;
    now?: () => number;
}

/** What a read found: the answer, and whether it can be served without calling Mesub. */
export interface CachedAnswer<T> {
    value: T;
    fresh: boolean;
}

/**
 * The `/v1/access` answers, by customer and plan, over any store.
 *
 * A store that fails never breaks a request: a read that throws is a miss,
 * a write that throws is dropped. A merchant whose Redis is down still gets
 * answers, straight from Mesub. So does one whose store hangs, as a Redis
 * client that queues its commands while it reconnects (#132): a read not
 * answered in time is a miss too.
 */
export class AccessCache<T extends Revalidating> {
    private readonly maxStaleMs: number;
    private readonly now: () => number;

    constructor(
        private readonly store: CacheStore<T>,
        options: AccessCacheOptions = {},
    ) {
        this.maxStaleMs = options.maxStaleMs ?? DEFAULT_MAX_STALE_MS;
        this.now = options.now ?? Date.now;
    }

    /**
     * `mesub:access:<scope>:<plan>:<who>`, prefixed so it can share a Redis
     * with anything. The scope (the client passes a hash of its API key) keeps
     * two projects sharing one store apart; without one, `mesub:access:<plan>:<who>`.
     *
     * `who` is whatever names the customer, the client's being
     * `<kind>:<wallet or hash>`. A null plan is the list of every plan they
     * have, under its own prefix, `mesub:access-list:`: no plan slug can reach it.
     */
    static key(who: string, plan: string | null, scope?: string): string {
        const prefix = plan === null ? 'mesub:access-list' : 'mesub:access';
        const path = plan === null ? who : `${plan}:${who}`;

        return scope === undefined ? `${prefix}:${path}` : `${prefix}:${scope}:${path}`;
    }

    /**
     * With a guard's `deadline` (epoch ms), a store that has not answered in
     * its share of the time left is a miss; without one, in `READ_TIME`.
     */
    async read(
        who: string,
        plan: string | null,
        scope?: string,
        deadline?: number,
    ): Promise<CachedAnswer<T> | undefined> {
        let entry: CacheEntry<T> | undefined;

        try {
            const pending = this.store.get(AccessCache.key(who, plan, scope));

            entry = await within(
                pending,
                deadline === undefined ? READ_TIME : (deadline - this.now()) * GUARD_SHARE,
            );
        } catch {
            return undefined;
        }

        const now = this.now();

        // Checked here too: a store like Redis may keep a key a little longer.
        if (!entry || now > entry.keepUntil) return undefined;

        return { value: entry.value, fresh: now < entry.freshUntil };
    }

    async write(who: string, plan: string | null, value: T, scope?: string): Promise<void> {
        // NaN or Infinity would make an entry that never goes stale, and a TTL
        // Redis refuses. The client checks every answer first; this is the floor.
        if (!Number.isFinite(value.revalidate_after)) return;

        const now = this.now();
        const freshUntil = now + Math.max(0, value.revalidate_after) * 1000;
        const keepUntil = freshUntil + this.maxStaleMs;

        try {
            await this.store.set(
                AccessCache.key(who, plan, scope),
                { value, freshUntil, keepUntil },
                keepUntil - now,
            );
        } catch {
            // A store that cannot write costs a cached answer, never the request.
        }
    }

    /**
     * Drops the cached answer when `outdated` says it no longer holds, so the
     * next call asks Mesub. A store without `delete` gets it back as stale
     * instead: never served as is again, only as the outage fallback.
     */
    async forget(
        who: string,
        plan: string | null,
        scope: string | undefined,
        outdated: (value: T) => boolean,
    ): Promise<void> {
        const key = AccessCache.key(who, plan, scope);

        try {
            const entry = await this.store.get(key);

            if (!entry || !outdated(entry.value)) return;
            if (this.store.delete) {
                await this.store.delete(key);
                return;
            }

            const now = this.now();

            if (now < entry.keepUntil) {
                await this.store.set(key, { ...entry, freshUntil: now }, entry.keepUntil - now);
            }
        } catch {
            // A store that fails costs a fresh answer, never the request.
        }
    }
}
