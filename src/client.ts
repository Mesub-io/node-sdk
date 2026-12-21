import type { AccessAnswer, AccessList, AccessOptions, Customer } from './answer.js';
import { AccessCache } from './cache/access-cache.js';
import { MemoryStore } from './cache/memory-store.js';
import type { CacheStore } from './cache/store.js';
import { within } from './cache/within.js';
import { type Asked, customerOf } from './customer.js';
import { Accesses } from './accesses.js';
import { MesubError } from './errors.js';
import { Events } from './events.js';
import { Offers } from './offers.js';
import { Purchases } from './purchases.js';
import { apiKeyOf, baseUrlOf, headersOf, numberOf } from './options.js';
import { Plans } from './plans.js';
import { type ServerSubscription, Subscriptions } from './subscriptions.js';
import { type CallOptions, type RequestOptions, Transport } from './transport.js';
import {
    accessAnswerFrom,
    accessListFrom,
    isKnownEventType,
    projectFrom,
    subscriptionIn,
} from './validate.js';
import { type WebhookEvent, webhookSecretOf, Webhooks } from './webhooks.js';

/** The project your API key belongs to, from `mesub.project()`. */
export interface Project {
    id: string;
    /** Its name, as the checkout page shows it; null from a back older than the field. */
    name: string | null;
    /** The logo its plans carry, the newest plan's first; null with none, and from an older back. */
    logo_url: string | null;
}

/** What a guard decided, and on which answer. */
export interface Decision {
    access: boolean;
    answer: AccessAnswer | null;
    /** The answer came from the outage fallback, not from Mesub just now. */
    stale: boolean;
    /**
     * Mesub did not answer (an outage, a rate limit, or the guard's time
     * budget running out) and no answer was cached for that customer: nobody
     * knows yet, so the guards answer 503, not 402.
     */
    unavailable?: boolean;
    /**
     * With `unavailable`, the milliseconds Mesub's `Retry-After` asked for,
     * when it sent one: a guard's 503 hands it on (#132).
     */
    retryAfter?: number;
}

export interface MesubOptions {
    /** API key. Defaults to `process.env.MESUB_API_KEY`. */
    apiKey?: string;
    /**
     * Defaults to `process.env.MESUB_BASE_URL`, then `https://api.mesub.io`.
     * May carry a path, e.g. behind a proxy at
     * `https://proxy.example.com/mesub`: every call is made under it.
     */
    baseUrl?: string;
    /**
     * Extra headers sent with every call to Mesub: e.g. a Cloudflare Access
     * service token for the proxy in front. Cannot set Authorization,
     * User-Agent, Accept, Content-Type nor Mesub-Version.
     */
    headers?: Record<string, string>;
    /** A custom `fetch`, e.g. one bound to your own agent. Defaults to the global one. */
    fetch?: typeof fetch;
    /** Per attempt, in milliseconds. Defaults to 5000. */
    timeout?: number;
    /**
     * How many times a failed call to Mesub is sent again, after the first
     * attempt. Defaults to 2. HTTP retries only: nothing to do with a plan's
     * pull retries, which Mesub runs on its side (and a Free plan has none).
     */
    maxRetries?: number;
    /**
     * Where `/v1/access` answers are kept. Defaults to a memory store of
     * 10,000 entries, emptied on restart; a Redis store keeps the outage
     * fallback across restarts and servers.
     */
    cache?: CacheStore<AccessAnswer | AccessList>;
    /**
     * How long an answer is kept once stale, for the outage fallback of
     * `hasAccess` and the guards, in milliseconds. Defaults to 24 hours. 0
     * turns the fallback off: an outage then keeps everyone out.
     */
    maxStaleMs?: number;
    /**
     * How long the guards (`requirePlan`, `withMesub`, `RequirePlan`) give
     * Mesub to answer, retries and waits included, in milliseconds. Defaults
     * to 2000. The cache has the first quarter of it at most, Mesub the rest.
     * Once it runs out, or Mesub fails, the guard answers from the
     * cache, even stale, or 503 with Retry-After for a wallet it never saw. `access` and
     * `hasAccess`, called directly, are not bound by it.
     */
    guardTimeout?: number;
    /**
     * The webhook endpoint's signing secret, `whsec_...`, for
     * `webhooks.verify`. Defaults to `process.env.MESUB_WEBHOOK_SECRET`; none
     * is needed until a webhook is verified.
     */
    webhookSecret?: string;
}

const DEFAULT_BASE_URL = 'https://api.mesub.io';
const DEFAULT_GUARD_TIMEOUT = 2_000;
/**
 * How long `submit` and `verify` wait for the cached answers they drop, in
 * milliseconds. The customer has paid, and Mesub gives a webhook 10 s: a store
 * that is down must not hold either. The drop goes on after it.
 */
const DROP_TIME = 1_000;

export class Mesub {
    /** Subscribing from your server: create, submit, retrieve and list. */
    readonly subscriptions: Subscriptions;
    /**
     * The plans of your project, for a pricing page: `list` and `retrieve`;
     * the one-time offers a plan declines into: `offerVariants` and `createOffers`.
     */
    readonly plans: Plans;
    /** What you sell once: `list`, `create`, `retrieve`, `update`, `archive`, `activate`, and `checkout` links. */
    readonly offers: Offers;
    /** What your customers bought once: `list` and `retrieve`. */
    readonly purchases: Purchases;
    /** The slugs your customers get, and the plans and offers that grant each: `list` and `retrieve`. */
    readonly accesses: Accesses;
    /** Checking the webhooks Mesub sends: `verify`. */
    readonly webhooks: Webhooks;
    /** The events of the last 30 days, as their webhooks carried them: `list` and `retrieve`. */
    readonly events: Events;
    /** @internal */
    protected readonly transport: Transport;
    /** @internal */
    protected readonly cache: AccessCache<AccessAnswer>;
    /** The lists of `accessList`, in the same store, under their own keys. */
    private readonly lists: AccessCache<AccessList>;
    /** What the cache keys are scoped by: a hash of the API key, computed once. */
    private readonly cacheScope: () => Promise<string>;
    /** What hashes emails and external ids in the cache keys: the API key, imported once. */
    private readonly cacheSecret: () => Promise<HmacKey>;
    private readonly guardTimeout: number;
    /**
     * The `/v1/access` requests in flight, by cache key: a call for the same
     * answer waits for that one rather than send its own (#34).
     */
    private readonly flights = new Map<string, Promise<unknown>>();
    /**
     * The slugs this client answered for, from Mesub or from a store another
     * process filled. A guard may ask an access that
     * groups several plans, while a subscription names its own plan only: these
     * are the other names its answer may be cached under (`landed`). Bounded by
     * your project's slugs, since Mesub refuses one it does not know.
     */
    private readonly slugs = new Set<string>();

    constructor(options: MesubOptions = {}) {
        // Every option is checked here, before anything is built: a TypeError
        // now rather than a 401 or a 1 ms timeout on every call.
        const apiKey = apiKeyOf(options.apiKey);
        const baseUrl = baseUrlOf(options.baseUrl, DEFAULT_BASE_URL);
        const headers = headersOf(options.headers);
        const webhookSecret = webhookSecretOf(options.webhookSecret);
        if (options.fetch !== undefined && typeof options.fetch !== 'function') {
            throw new TypeError('fetch must be a function.');
        }
        // Resolved per call so a fetch patched after construction is still used.
        const fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
        // NaN or 0 would cut every call before it starts.
        this.guardTimeout = numberOf('guardTimeout', options.guardTimeout, DEFAULT_GUARD_TIMEOUT, {
            delay: true,
        });

        this.transport = new Transport({
            apiKey,
            baseUrl,
            headers,
            fetch,
            timeout: numberOf('timeout', options.timeout, 5_000, { delay: true }),
            maxRetries: numberOf('maxRetries', options.maxRetries, 2, {
                zero: true,
                integer: true,
            }),
        });
        this.subscriptions = new Subscriptions(
            this.transport,
            (subscription) => this.landed(subscription),
            (subscription) => this.landed(subscription, true),
        );
        this.plans = new Plans(this.transport);
        this.offers = new Offers(this.transport);
        this.purchases = new Purchases(this.transport);
        this.accesses = new Accesses(this.transport);
        this.events = new Events(this.transport);
        // Every answer cached for its customer goes, the yes too: `stopped` and
        // `ended` take access away, and `hasAccess` must say so at once.
        this.webhooks = new Webhooks(webhookSecret, (event) => this.received(event));
        const store = options.cache ?? new MemoryStore<AccessAnswer | AccessList>();
        const staleness =
            options.maxStaleMs === undefined
                ? {}
                : { maxStaleMs: numberOf('maxStaleMs', options.maxStaleMs, 0, { zero: true }) };
        // One store for both: their keys never meet (`mesub:access:` and
        // `mesub:access-list:`), so each reads back only what it wrote.
        this.cache = new AccessCache(store as CacheStore<AccessAnswer>, staleness);
        this.lists = new AccessCache(store as CacheStore<AccessList>, staleness);
        let cacheScope: Promise<string> | undefined;
        this.cacheScope = () => (cacheScope ??= hashScope(apiKey));
        let cacheSecret: Promise<HmacKey> | undefined;
        this.cacheSecret = () => (cacheSecret ??= importSecret(apiKey));
    }

    /**
     * The project your API key belongs to: the quickest way to check that a
     * key works. A wrong key throws `invalid_api_key`. Never cached.
     */
    async project(options: RequestOptions = {}): Promise<Project> {
        return projectFrom(await this.transport.get('/v1/project', {}, options));
    }

    /**
     * Everything Mesub knows about that customer on that plan: whether they
     * have access, their status, their dates. Served from the cache while fresh.
     *
     * The customer is `{ wallet }`, `{ external_id }` or `{ email }`, or a
     * wallet as a string. Asked by external id or email, the answer is about
     * the wallet that grants access, if any: `wallet` is null when they have
     * nothing on that plan.
     *
     * Throws a `MesubError` whenever Mesub cannot answer: it is for screens.
     * A guard calls `hasAccess`, which falls back instead.
     */
    async access(
        customer: Customer | string,
        plan: string,
        options: AccessOptions = {},
    ): Promise<AccessAnswer> {
        const asked = customerOf(customer);
        const slug = planOf(plan);

        // Attempts skip the cache both ways: no key to compute.
        if (options.attempts === true) return this.ask(asked, slug, null, boundOf(options));

        const slot = await this.slotOf(asked);
        const cached = await this.held(slot, slug);

        if (cached?.fresh) return cached.value;

        return this.ask(asked, slug, slot);
    }

    /**
     * Every plan of the project that customer has anything on, each answered
     * like `access`, for a page listing their entitlements in one call. Cached
     * apart from the answers by plan, for its own `revalidate_after`.
     *
     * Throws a `MesubError` whenever Mesub cannot answer, like `access`.
     */
    async accessList(
        customer: Customer | string,
        options: AccessOptions = {},
    ): Promise<AccessList> {
        const asked = customerOf(customer);
        const attempts = options.attempts === true;
        // Attempts skip the cache both ways, as with `access`.
        const slot = attempts ? null : await this.slotOf(asked);

        if (slot) {
            const cached = await this.lists.read(slot.who, null, slot.scope);

            if (cached?.fresh) return cached.value;
        }

        // Checked like `access`'s answer, before it reaches the cache.
        const request = async () =>
            accessListFrom(
                await this.transport.get('/v1/access', {
                    [asked.kind]: asked.value,
                    attempts: attempts || undefined,
                }),
            );

        if (!slot) return request();

        return this.shared(flightKey('call', slot, null), request, (list) =>
            this.lists.write(slot.who, null, list, slot.scope),
        );
    }

    /**
     * What the cache holds of that customer on that slug. The slug is kept
     * from here too: behind a shared store, a process may serve one it never
     * asked Mesub about, and must drop it when the subscription moves. An
     * entry exists only for a slug Mesub answered.
     */
    private async held(slot: Slot, slug: string, deadline?: number) {
        const cached = await this.cache.read(slot.who, slug, slot.scope, deadline);

        if (cached !== undefined) this.slugs.add(slug);
        return cached;
    }

    /**
     * `access` from Mesub, cached in the slot its caller computed once and
     * already read, or without the cache at all (`null`) for an answer with
     * its attempts.
     */
    private async ask(
        asked: Asked,
        plan: string,
        slot: Slot | null,
        call: CallOptions = {},
    ): Promise<AccessAnswer> {
        const attempts = slot === null;

        // Throws a MesubError on any failure, which goes straight to the caller;
        // an answer of the wrong shape too, before it reaches the cache.
        const request = async () => {
            const answer = accessAnswerFrom(
                await this.transport.get(
                    '/v1/access',
                    {
                        [asked.kind]: asked.value,
                        plan,
                        // Left out when not asked: the transport drops undefined values.
                        attempts: attempts || undefined,
                    },
                    call,
                ),
            );

            this.slugs.add(plan);
            return answer;
        };

        // A heavy answer must not replace the light one a guard reads.
        if (!slot) return request();

        // A guard's request is cut at its deadline and never retries a 429:
        // shared between guards only, so a call from your code keeps its
        // retries, and a guard never waits past its budget behind one.
        const mode = call.deadline === undefined ? 'call' : 'guard';

        return this.shared(flightKey(mode, slot, plan), request, (answer) =>
            this.cache.write(slot.who, plan, answer, slot.scope),
        );
    }

    /**
     * One request in flight per key (#34): fifty calls for a customer not in
     * the cache made fifty requests to Mesub, and as many 429s to retry. The
     * first sends it, the others wait for its answer or its error. Its answer
     * is cached once, unless a subscription that landed dropped the flight
     * meanwhile: then it is answered, not cached.
     */
    private shared<T>(
        key: string,
        request: () => Promise<T>,
        keep: (value: T) => Promise<void>,
    ): Promise<T> {
        const pending = this.flights.get(key);

        if (pending) return pending as Promise<T>;

        // Not awaited: a store slow to write never holds the answer (#132).
        // `keep` never throws, a store that fails being dropped.
        const flight: Promise<T> = request().then((value) => {
            if (this.flights.get(key) === flight) void keep(value);
            return value;
        });
        const land = () => {
            if (this.flights.get(key) === flight) this.flights.delete(key);
        };

        this.flights.set(key, flight);
        void flight.then(land, land);

        return flight;
    }

    /**
     * Where a customer's answers are cached: the project's scope, and who
     * they are as the key reads it. A wallet is public on chain and stays
     * readable; an email or an external id is never written in clear, only
     * as an HMAC under the API key, which a leaked Redis alone cannot reverse
     * by guessing.
     */
    private async slotOf(asked: Asked): Promise<Slot> {
        const scope = await this.cacheScope();

        if (asked.kind === 'wallet') return { scope, who: `wallet:${asked.value}` };

        const mac = await crypto.subtle.sign(
            'HMAC',
            await this.cacheSecret(),
            new TextEncoder().encode(`${asked.kind}:${asked.value}`),
        );

        return { scope, who: `${asked.kind}:${hex(mac)}` };
    }

    /**
     * A subscription `submit`, `retrieve` or `list` answered (#33): once it
     * grants access (`active`, or `cancelled` before its end), the answers
     * cached for its customer that say no are dropped, by wallet, external
     * id and email, for its plan and in the list of every plan. Without it, a
     * `hasAccess` right after a submit kept answering the cached no until
     * `revalidate_after` ran out. A store that fails costs nothing more than
     * that: it never throws, and is waited for `DROP_TIME` at most.
     *
     * With `moved`, one a confirm just cancelled, resumed or closed, or one a
     * verified webhook carried: every answer cached for its customer is
     * dropped, the yes too, since its status and dates changed whatever its
     * access. A `stopped` or `ended` event must not leave a yes behind.
     *
     * Its plan may stand in an access other slugs name, which Mesub answers
     * for all its plans: under the other slugs this client asked about, a yes
     * goes when this subscription granted it, and a no when it now grants. A
     * yes another subscription holds stays. A process that has not answered for
     * a slug yet, one that only takes webhooks or just started, knows its
     * plan's slug alone.
     */
    private async landed(subscription: Landed, moved = false): Promise<void> {
        if (moved || subscription.access) await within(this.drop(subscription, moved), DROP_TIME);
    }

    /** What `landed` waits for: drops what that subscription outdates, and never throws. */
    private async drop(subscription: Landed, moved: boolean): Promise<void> {
        const { plan, id } = subscription;
        const slugs = new Set(plan === null ? this.slugs : [plan, ...this.slugs]);
        const outdated = (slug: string) => (answer: AccessAnswer) => {
            if (slug === plan) return moved || !answer.access;
            if (!answer.access) return subscription.access;

            return moved && id !== undefined && answer.subscription_id === id;
        };

        try {
            const slots = await Promise.all(
                customersOf(subscription).map((asked) => this.slotOf(asked)),
            );

            // A request sent before it landed may answer the old no: its
            // callers get it, the cache does not, and the next call asks again.
            for (const slot of slots) {
                for (const mode of ['call', 'guard'] as const) {
                    for (const slug of slugs) this.flights.delete(flightKey(mode, slot, slug));
                    this.flights.delete(flightKey(mode, slot, null));
                }
            }

            // All at once: a store far away answers each in its own time.
            await Promise.all(
                slots.flatMap((slot) => [
                    ...[...slugs].map((slug) =>
                        this.cache.forget(slot.who, slug, slot.scope, outdated(slug)),
                    ),
                    this.lists.forget(
                        slot.who,
                        null,
                        slot.scope,
                        (list) =>
                            moved ||
                            !list.plans.some((answer) => answer.plan === plan && answer.access),
                    ),
                ]),
            );
        } catch {
            // The answers stay cached until their revalidate_after, as before.
        }
    }

    /**
     * A verified webhook: a subscription event drops every answer cached for
     * its customer on its plan, a purchase event every one on the slug of
     * its access (a `purchase.paid` grants it). A type newer than this
     * release carries a `data` nobody checked: it drops answers only when
     * its type starts with `subscription.` and its `data` names a plan and a
     * customer as a subscription does, and nothing otherwise.
     */
    private async received(event: WebhookEvent): Promise<void> {
        if (event.type === 'purchase.paid') {
            const { slug, wallet, external_id, email, status } = event.data;

            return this.landed(
                { plan: slug, wallet, external_id, email, access: status === 'paid' },
                true,
            );
        }
        if (isKnownEventType(event.type)) {
            return this.landed(event.data as ServerSubscription, true);
        }

        const subscription = event.type.startsWith('subscription.')
            ? subscriptionIn(event.data)
            : null;

        if (subscription !== null) return this.landed(subscription, true);
    }

    /**
     * Whether that customer has access to that plan, for a guard. The
     * customer is the same as for `access`, a wallet string included.
     *
     * When Mesub is unavailable after the retries (`unavailable` or
     * `rate_limited`), it answers the last answer it knew, even stale, and
     * `false` for a customer it never saw. Any other error is thrown, never
     * turned into `false`: a bad key or an unknown plan is a broken
     * integration, not a denial.
     *
     * No time budget: it waits out the client's timeout and retries, and a
     * 429's `Retry-After`. A guard answers within `guardTimeout` instead.
     */
    async hasAccess(customer: Customer | string, plan: string): Promise<boolean> {
        return (await this.decideBy(customer, plan)).access;
    }

    /**
     * `hasAccess`, with the answer it decided on, within `guardTimeout`: what
     * the middlewares hand the route. `answer` is null only for a customer
     * never seen during an outage, which is then `unavailable`; `stale` is
     * true when the answer came from the fallback.
     *
     * @internal
     */
    async decide(customer: Customer | string, plan: string): Promise<Decision> {
        return this.decideBy(customer, plan, Date.now() + this.guardTimeout);
    }

    /**
     * The decision itself. With a deadline (the guards), every call to Mesub
     * fits before it: attempts are cut at it and a Retry-After that would
     * outlast it is not waited. Without one (`hasAccess` called directly),
     * the client's timeout and retries, as configured.
     */
    private async decideBy(
        customer: Customer | string,
        plan: string,
        deadline?: number,
    ): Promise<Decision> {
        // A guard does not wait out a rate limit: it falls back at once.
        const call: CallOptions =
            deadline === undefined ? {} : { deadline, retryRateLimited: false };
        // A malformed customer or a missing plan is thrown before anything is asked.
        const asked = customerOf(customer);
        const slug = planOf(plan);
        const slot = await this.slotOf(asked);
        // Read once, for both: a fresh answer is served as is, a stale one is
        // the fallback. A guard's store that has not answered in its share of
        // the time is a miss, as is one that fails (#132): Mesub is asked with
        // the rest. Not read again after Mesub fails: its call runs to the
        // deadline, so a second read would always be a miss. An answer a webhook drops during that call can still be
        // the fallback, at most `guardTimeout` after it was dropped: the same
        // window as a request in flight when it landed (`landed`).
        const cached = await this.held(slot, slug, deadline);

        if (cached?.fresh) {
            return { access: cached.value.access, answer: cached.value, stale: false };
        }

        try {
            const answer = await this.ask(asked, slug, slot, call);

            return { access: answer.access, answer, stale: false };
        } catch (error) {
            const unreachable =
                error instanceof MesubError &&
                (error.code === 'unavailable' || error.code === 'rate_limited');

            // A broken integration is thrown, never read as "no access".
            if (!unreachable) throw error;

            // The last answer known, even stale; a customer never seen stays out.
            if (cached) {
                return { access: stillGrants(cached.value), answer: cached.value, stale: true };
            }

            // Not Mesub saying no: nobody knows, so a guard asks for a retry
            // later, when Mesub said when.
            return {
                access: false,
                answer: null,
                stale: true,
                unavailable: true,
                ...(error.retryAfter !== null && { retryAfter: error.retryAfter }),
            };
        }
    }
}

type HmacKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

/**
 * The deadline and the 429 rule the widget routes pass with `attempts`, as a
 * guard's call: read here, never named by `AccessOptions`.
 */
function boundOf(options: AccessOptions): CallOptions {
    const { deadline, retryRateLimited } = options as CallOptions;

    return {
        ...(deadline !== undefined && { deadline }),
        ...(retryRateLimited !== undefined && { retryRateLimited }),
    };
}

/** Where a customer's answers are cached: see `slotOf`. */
interface Slot {
    scope: string;
    who: string;
}

/**
 * What a request in flight is shared under: its cache key, and whether a
 * guard sent it. The key holds the project's scope, the kind of identifier
 * and the plan, or the list's own prefix, so two of them never meet.
 */
function flightKey(mode: 'call' | 'guard', slot: Slot, plan: string | null): string {
    return `${mode}|${AccessCache.key(slot.who, plan, slot.scope)}`;
}

/**
 * What `landed` reads of what moved: a subscription, or a purchase, its
 * access's slug as `plan`, its wallet null until paid, and no `id`.
 */
type Landed = Pick<ServerSubscription, 'plan' | 'access' | 'external_id' | 'email'> & {
    id?: string;
    wallet: string | null;
};

/** Every way a customer can be asked about: its wallet, external id and email. */
function customersOf(subscription: Landed): Asked[] {
    const { wallet, external_id, email } = subscription;
    const customers: Customer[] = [];

    if (wallet) customers.push({ wallet });
    if (external_id) customers.push({ external_id });
    if (email) customers.push({ email });

    return customers.map(customerOf);
}

/**
 * The plan, which `access`, `hasAccess` and the guards cannot do without.
 * Without it Mesub answers the list of every plan instead: read as one
 * answer, it would be cached under `undefined` and its missing `access` taken
 * for a no. The list is `accessList`.
 */
function planOf(plan: unknown): string {
    if (typeof plan !== 'string' || plan === '') {
        throw new TypeError('A plan is needed: accessList(customer) lists every plan instead.');
    }

    return plan;
}

/**
 * `key-` and 16 hex characters of the API key's SHA-256: a scope, not a way
 * back to the key. Two projects sharing one store never share a key, and it
 * needs no call to Mesub, so it is the same after a restart in an outage. A
 * rotated key starts a new scope; the old entries expire on their TTL.
 */
async function hashScope(apiKey: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(apiKey));

    return `key-${hex(digest).slice(0, 16)}`;
}

/** The API key as an HMAC key, for the hashes of emails and external ids. */
function importSecret(apiKey: string): Promise<HmacKey> {
    return crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(apiKey),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
    );
}

function hex(bytes: ArrayBuffer): string {
    return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * A stale answer's access, past what it paid for (#35): an answer with no
 * charge or retry ahead (cancelled, parked) ends at `access_until`. One with a
 * renewal ahead keeps the fallback: it was likely paid while Mesub was down.
 * A blocked one (`blocked_since`) ends there too, whatever is ahead: Mesub
 * keeps retrying it, which says nothing of a payment, and never grants it
 * past `access_until` (#132).
 */
function stillGrants(answer: AccessAnswer, now: number = Date.now()): boolean {
    if (!answer.access || !answer.access_until) return answer.access;

    // Truthy, not non-null: an entry an older release wrote to a shared store may lack them.
    const renewing = Boolean(answer.next_charge_at || answer.next_retry_at);

    if (renewing && !answer.blocked_since) return true;
    return Date.parse(answer.access_until) > now;
}
