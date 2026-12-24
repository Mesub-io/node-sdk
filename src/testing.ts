/**
 * `@mesub/node/testing`: a fake Mesub, for a merchant's own tests. It answers
 * what the SDK calls (`/v1/project`, `/v1/access`, `/v1/plans`,
 * `/v1/subscriptions`, its fresh transaction, its attempts and its cancel,
 * resume and close, `/v1/events`, `/v1/offers` and their checkouts,
 * `/v1/purchases`, a plan's offer variants, and `/v1/accesses`) from what the test sets, through a
 * `fetch` handed to the client: no network, no backend, no test framework of
 * its own.
 *
 * ```ts
 * import { FakeMesub } from '@mesub/node/testing';
 *
 * const fake = new FakeMesub();
 * fake.grant(wallet, 'pro');
 * const mesub = fake.client();
 * await mesub.hasAccess(wallet, 'pro'); // true
 *
 * const { body, headers } = await fake.webhook('subscription.renewed');
 * await mesub.webhooks.verify(body, headers); // the event
 * ```
 */
import type { AccessAnswer, Customer, PaymentStatus, ServedAttempt } from './answer.js';
import { Mesub, type MesubOptions } from './client.js';
import { type Asked, customerOf } from './customer.js';
import type { EventList } from './events.js';
import type { Access } from './accesses.js';
import type { AccessKind, Checkout, Offer, OfferToken, Purchase } from './offers.js';
import type { OfferVariant, OfferVariants, Plan, PlanToken } from './plans.js';
import type { PurchaseList, PurchaseRecord } from './purchases.js';
import type {
    Deposit,
    ServerSubscription,
    ServerSubscriptionList,
    SponsorDeclined,
    SponsorDeclinedReason,
    ReopenResult,
    StopResult,
    SubscribeTransaction,
    SubscriptionAttempt,
    SubscriptionAttemptList,
    WalletTransaction,
} from './subscriptions.js';
import { API_VERSION, API_VERSION_HEADER, CLIENT_FEATURES_HEADER } from './version.js';
import {
    type EventType,
    type MesubEvent,
    signedHeaders,
    type WebhookEventType,
} from './webhooks.js';

export interface FakeMesubOptions {
    /** Where the fake answers. Defaults to `https://api.mesub.test`. */
    baseUrl?: string;
    /** The only key it accepts; any other is answered 401. Defaults to `SUB_test_fake`. */
    apiKey?: string;
    /**
     * The plans that exist: any other slug is answered 404 `plan_not_found`.
     * By default every slug exists. A slug alone, or the fields `plans.list`
     * and `plans.retrieve` should answer for it: the rest is filled in.
     * Name them to test the widget routes, which read `plans.list`: left
     * out, the list is empty. A plan given an `ends_at` is served as Mesub
     * serves one: no `access_until` later than it, no pull dated from it
     * on, and no access once it has passed. A plan's token is USDC, verified,
     * and its `amount_usd` its `amount_display`: give a `token` (some of its
     * fields are enough) and an `amount_usd` for any other, such as an
     * unverified one with a null `symbol`. A plan given `trial_days` starts
     * its new subscribers `trialing`, as a Mesub that serves free trials.
     */
    plans?: Array<string | FakePlanFields>;
    /** What `webhook()` signs with, and `client()` verifies with. Defaults to a fixed `whsec_` secret. */
    webhookSecret?: string;
    /**
     * False to act as a Mesub that predates
     * `GET /v1/subscriptions/:id/attempts`: it answers Nest's 404 for a route
     * it does not have, and attempts are only served through `/v1/access`.
     */
    attemptsRoute?: boolean;
    /**
     * True to act as a Mesub that paid the deposit, and pays the network fee
     * of cancels, resumes and closes (Mesub-io/backend#742): their builds
     * answer `signs_first: 'wallet'`, `fee_paid_by: 'mesub'` and the deposit
     * Mesub paid, a resume its `token_fee` too, and `.../submit` takes the
     * transaction the wallet signed, settling it as `.../confirm` does. False
     * by default: the wallet sends its own, and `.../submit` is refused with
     * `transaction_not_built`. A subscription that began with a free trial
     * is the wallet's to pay for whatever this says, as on Mesub.
     */
    signsFirst?: boolean;
    /**
     * Mesub's `available_since`: events created before it are not served on
     * `/v1/events`. Defaults to 30 days before the fake was made, so every
     * event of the window is.
     */
    eventsSince?: string | Date;
    /**
     * The `revalidate_after` of every `/v1/access` answer, in seconds: 0 for
     * a test that wants each change seen on the next call of the same
     * client. Left out, Mesub's own: 10 for a no, and for a yes the time to
     * its next charge, retry or end, from 10 to 300, so a client keeps a yes
     * up to five minutes. One set on an answer with `setAccess` wins.
     */
    revalidateAfter?: number;
    /**
     * True to raise `subscription.access_granted` and
     * `subscription.access_revoked` (Mesub-io/backend#507) when a change the
     * fake makes flips access, right after the event that says why, one
     * `sequence` later: a submit grants. False by default, as on Mesub until
     * it turns them on. The fake moves no clock, so a date
     * passing revokes nothing: record that with `addEvent`, which, like
     * `webhook`, makes either type whatever this says.
     */
    accessEvents?: boolean;
    /**
     * The project's tier, `dev` by default. It decides what Pay now
     * (`subscriptions.retry`) refuses, as on Mesub: on `free` a wait of 10
     * minutes after each hand retry, three per missed period, none past
     * `retry_deadline`; on `dev` and `business` none for the first, then a
     * wait of 20 minutes doubling after each. And what `addSubscription`
     * gives a late row: no access on `free`, access through its retries
     * otherwise.
     */
    tier?: FakeTier;
    /**
     * How many active offers the project holds at most, as a tier caps them:
     * an `offers.create`, `plans.createOffers` or `offers.activate` past it
     * is refused 403 `offer_cap_reached`. No cap when left out. `addOffer`
     * ignores it.
     */
    offerCap?: number;
    /**
     * How many paid one-time purchases the project takes at most, as a tier
     * caps them (Mesub-io/backend#813): a checkout once that many are paid is
     * refused 409 `purchase_cap_reached`. No cap when left out. `pay` ignores it.
     */
    purchaseCap?: number;
    /**
     * The `url` a checkout answers for its purchase, such as your own page
     * that plays the payment and calls `pay(purchase.id)`. Defaults to a
     * made-up `https://checkout.mesub.test/pay/chk_fake_...`.
     */
    checkoutUrl?: (purchase: Purchase) => string;
}

/**
 * An offer as `addOffer` seeds it: any field of an `Offer`, its access by
 * slug or in full. A lifetime of 200 USDC granting `pro`, active, unless
 * told otherwise; a pass lasts 30 days unless `access_days` says otherwise.
 */
export type FakeOfferFields = Partial<Omit<Offer, 'access'>> & {
    access?: string | Partial<Offer['access']>;
};

/** What `FakeMesub.pay` sets on the purchase it marks paid. */
export interface FakePayFields {
    /** The wallet that paid. Defaults to a made-up one. */
    wallet?: string;
    /** The transaction that paid it. Defaults to a new `fake_purchase_...`. */
    tx_id?: string;
    /** When it was paid, and a pass's days count from. Defaults to now. */
    paid_at?: string | Date;
}

/** A project's tier, as Mesub names them. */
export type FakeTier = 'free' | 'dev' | 'business';

/** A plan as declared to the fake: its slug, and any field to set, a token's included. */
export type FakePlanFields = Partial<Omit<Plan, 'token'>> & {
    slug: string;
    token?: Partial<PlanToken>;
};

/** How many attempts `/v1/access` serves at most. */
const ACCESS_ATTEMPTS = 5;

/** A webhook as Mesub posts it: the exact body, and the three headers that sign it. */
export interface SignedWebhook {
    body: string;
    headers: Record<string, string>;
}

export interface SignWebhookOptions {
    /** The endpoint's secret, `whsec_...`. */
    secret: string;
    /**
     * `webhook-id`. Defaults to a new `msg_signed_...` each time, never one
     * a fake's `webhook()` gives.
     */
    id?: string;
    /** `webhook-timestamp`, Unix seconds. Defaults to now. */
    timestamp?: number;
}

/** What `FakeMesub.addEvent` records, on top of a made-up event of that type. */
export interface FakeEventFields {
    /**
     * Fields of the subscription it carries, on top of the one the fake
     * holds under that `id`, else of an active, paid one on `pro`.
     */
    subscription?: Partial<ServerSubscription>;
    /**
     * On a purchase event, fields of the purchase it carries, on top of the
     * one the fake holds under that `id` (a checkout's), else of a made-up
     * lifetime one of `pro`, paid.
     */
    purchase?: Partial<Purchase>;
    /** The event's detail. Defaults to a plausible one for the type. */
    detail?: Record<string, unknown>;
    /** When the event happened. Defaults to now. */
    created_at?: string;
    /** The event's id. Defaults to a new `evt_fake_...`. */
    id?: string;
    /**
     * Its place among its subscription's events. Defaults to the next one
     * for that subscription; null leaves it out, as on an event Mesub could
     * not number.
     */
    sequence?: number | null;
}

/** What `FakeMesub.webhook` sends, on top of a made-up event of that type. */
export interface FakeWebhookFields {
    /**
     * Fields of the subscription it carries, on top of the one the fake
     * holds under that `id`, else of an active, paid one on `pro`. The
     * `test` event carries Mesub's sample one (`sub_test`, `user_123`).
     */
    subscription?: Partial<ServerSubscription>;
    /**
     * On a purchase event, fields of the purchase it carries, on top of the
     * one the fake holds under that `id` (a checkout's), else of a made-up
     * lifetime one of `pro`, paid.
     */
    purchase?: Partial<Purchase>;
    /** The event's detail. Defaults to a plausible one for the type. */
    detail?: Record<string, unknown>;
    /** When the event happened. Defaults to now. */
    created_at?: string;
    /**
     * The event's id. Defaults to a new `evt_fake_...`, and to `evt_test` for
     * the `test` event, as Mesub's test deliveries carry.
     */
    id?: string;
    /**
     * Its place among its subscription's events. Defaults to the next one
     * for that subscription, and to 1 on the `test` event, as Mesub's test
     * deliveries carry; null leaves it out, as on an event Mesub could not
     * number.
     */
    sequence?: number | null;
    /**
     * The delivery's id, the `webhook-id` header. Defaults to the fake's
     * next `msg_fake_...`, from `msg_fake_1`, and again after `reset()`.
     */
    delivery_id?: string;
    /** `webhook-timestamp`, Unix seconds. Defaults to now. */
    timestamp?: number;
}

/** One call the fake received. */
export interface FakeRequest {
    method: string;
    /** Under the base URL, e.g. `/v1/access`. */
    path: string;
    query: Record<string, string>;
    headers: Headers;
    /** The parsed JSON body of a POST, undefined otherwise. */
    body: unknown;
}

/** An error the fake answers instead, as Mesub would send it. */
export interface FakeFailure {
    status: number;
    /** Mesub's own code, e.g. `network_unavailable`. */
    code: string;
    message?: string;
    /**
     * Defaults to what Mesub says of the code, e.g. true for
     * `subscription_changed`; for a code Mesub does not have, to what the
     * status says: true for 408, 429 and 5xx.
     */
    retryable?: boolean;
    /**
     * Seconds, sent as `Retry-After`. A 503 on a route that builds, sends or
     * queues (every POST under `/v1/subscriptions`) defaults to Mesub's own:
     * 2 for `unavailable` on submit (too many submits waiting), 20 for
     * `unavailable` on retry (the charge could not be queued), 10 otherwise.
     * `retry_too_soon` defaults to the first wait of the fake's `tier`: 600
     * on `free`, 1200 on `dev` and `business`.
     */
    retryAfter?: number;
    /**
     * Fields the body carries beside the standard ones, as Mesub adds to a
     * `subscription_cancelled` refusal of a subscribe (Mesub-io/backend#690):
     * `{ subscription_id: 'sub_1', can_resume: false, closable_from: '2026-12-11T14:00:00.000Z' }`.
     * Or the `sponsor_declined` Mesub adds to a 409 refusing a subscribe it
     * would have paid the fee of (Mesub-io/backend#742), beside
     * `insufficient_sol`, `sponsor_in_flight` or `sponsor_cap_reached`:
     * `{ sponsor_declined: { reason: 'org_failed', message: '...' } }`.
     * They never replace `statusCode`, `message`, `error`, `code` nor `retryable`.
     */
    details?: FakeFailureDetails;
}

/** What Mesub may add to an error's body. */
export interface FakeFailureDetails extends FakeCancelledDetails {
    /** On `trial_length_unavailable`: the nearest lengths Mesub takes, in days. */
    shorter_trial_days?: number | null;
    longer_trial_days?: number | null;
    /** Why Mesub does not pay the fee of the subscribe it refuses. */
    sponsor_declined?: SponsorDeclined;
}

/** What Mesub adds to a `subscription_cancelled` refusal of a subscribe. */
export interface FakeCancelledDetails {
    /** The cancelled subscription that blocks, null when it is another customer's. */
    subscription_id?: string | null;
    /** True while it still runs: resume it instead. */
    can_resume?: boolean;
    /** When it can be closed, while that is ahead; null otherwise. */
    closable_from?: string | null;
}

/** What a test may set of an access answer: all but the plan, named apart. */
export type FakeAccess = Partial<Omit<AccessAnswer, 'plan'>>;

/**
 * An access answer as the fake holds it: `revalidate_after`, `closable` and
 * `closable_from` only when a test set them, worked out when served otherwise.
 */
type Held = Omit<AccessAnswer, 'revalidate_after' | 'closable' | 'closable_from'> &
    Partial<Pick<AccessAnswer, 'revalidate_after' | 'closable' | 'closable_from'>>;

/** What Mesub answers a customer with nothing on a plan. */
const NOTHING: Omit<Held, 'wallet' | 'plan'> = {
    subscription_id: null,
    access: false,
    status: 'none',
    paused: false,
    end_reason: null,
    late_reason: null,
    stop_reason: null,
    payment_status: 'none',
    blocked_since: null,
    blocked_reason: null,
    subscribed_since: null,
    first_subscribed_at: null,
    trial_ends_at: null,
    trial_days: null,
    current_period_end: null,
    cancelled_at: null,
    access_until: null,
    next_charge_at: null,
    next_retry_at: null,
    retry_deadline: null,
};

/** The statuses of a subscription that runs, which an open checkout never stands in for. */
const RUNNING = new Set<string>(['active', 'trialing', 'unpaid', 'cancelled']);

/** The freshest and the stalest Mesub serves an answer, in seconds (the back's `AccessService`). */
const REVALIDATE_MIN_S = 10;
const REVALIDATE_MAX_S = 300;

const OUTAGE: FakeFailure = {
    status: 503,
    code: 'unavailable',
    message: 'Mesub is unavailable.',
};

/** 24 bytes, as Mesub's secrets are. Only ever a test's. */
const FAKE_WEBHOOK_SECRET = 'whsec_bWVzdWItZmFrZS13ZWJob29rLWtleS0x';
const FAKE_WALLET = '11111111111111111111111111111111';
/** The id every test delivery carries, as Mesub's: no event stands behind it. */
const TEST_EVENT_ID = 'evt_test';
/** How far back `/v1/events` reaches, as on Mesub. */
const EVENTS_WINDOW_MS = 30 * 24 * 3600 * 1000;
/** What `/v1/events` serves per page, by default and at most. */
const EVENTS_LIMIT = 25;
const EVENTS_LIMIT_MAX = 100;
/** The v1 event types, as Mesub names them and `type` is checked against. */
const EVENT_TYPES: readonly EventType[] = [
    'subscription.created',
    'subscription.renewal_upcoming',
    'subscription.renewed',
    'subscription.payment_failed',
    'subscription.stopped',
    'subscription.cancelled',
    'subscription.resumed',
    'subscription.ended',
    'subscription.expired',
    'subscription.access_granted',
    'subscription.access_revoked',
    'subscription.paused',
    'subscription.unpaused',
    'subscription.trial_ending',
    'subscription.trial_converted',
    'subscription.trial_not_converted',
    'purchase.paid',
];
/** An id as Mesub's DTOs take one. */
const RESOURCE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** What `GET /v1/purchases` takes as `status`. */
const PURCHASE_FILTERS = ['paid', 'open', 'expired', 'all'];
/** The header Mesub names every request in (Mesub-io/backend#472). */
const REQUEST_ID_HEADER = 'Mesub-Request-Id';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const PERIOD_MS = 30 * 24 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
/** How long a seeded `trialing` row's trial runs, unless told otherwise. */
const TRIAL_DAYS = 7;
/** The id and the made-up subscription of every test delivery, as Mesub's (`TEST_SUBSCRIPTION`). */
const TEST_SUBSCRIPTION: ServerSubscription = {
    id: 'sub_test',
    status: 'active',
    paused: false,
    end_reason: null,
    late_reason: null,
    stop_reason: null,
    reopened_at: null,
    access: true,
    payment_status: 'paid',
    blocked_since: null,
    blocked_reason: null,
    plan: 'pro',
    wallet: FAKE_WALLET,
    email: 'subscriber@example.com',
    external_id: 'user_123',
    trial_ends_at: null,
    trial_days: null,
    current_period_start: '2026-01-01T00:00:00.000Z',
    current_period_end: '2026-01-31T00:00:00.000Z',
    next_charge_at: '2026-01-31T00:00:00.000Z',
    next_retry_at: null,
    retry_deadline: null,
    next_retry_number: null,
    retries_allowed: null,
    access_until: '2026-01-31T00:00:00.000Z',
    closable: false,
    closable_from: null,
    created_at: '2026-01-01T00:00:00.000Z',
    confirmed_at: '2026-01-01T00:00:00.000Z',
    deposit: { paid_by: 'wallet', comes_back_to: 'wallet' },
};
/** Free: the wait after each hand retry (`MANUAL_RETRY_COOLDOWN_MS`), and how many a missed period gets. */
const FREE_RETRY_WAIT_MS = 10 * 60 * 1000;
const FREE_HAND_RETRIES = 3;
/** Dev and Business: the wait after the first hand retry, doubling after each (`PAID_HAND_RETRY_WAIT_MS`). */
const PAID_RETRY_WAIT_MS = 20 * 60 * 1000;
/** Two minutes before the end of the missed period, where Free's hand retries close (`retryClosesAt`). */
const CLOCK_MARGIN_MS = 2 * 60 * 1000;
/** About 150 blocks of 200 ms: how long Mesub says a transaction it built lives. */
const TRANSACTION_LIFE_MS = 30_000;
const REASONS: Record<number, string> = {
    400: 'Bad Request',
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    409: 'Conflict',
    429: 'Too Many Requests',
    500: 'Internal Server Error',
    503: 'Service Unavailable',
};

/**
 * A fake Mesub API. Each test sets what a customer has with `grant`, `deny`
 * or `setAccess`, gets a client wired to it with `client()`, and makes it
 * fail with `fail()`. A plan with an end is `grantLastPeriod`, `endPlan`, or
 * an `ends_at` in `plans`.
 *
 * It answers and refuses as Mesub does, `revalidate_after` included: a
 * client keeps a yes up to five minutes and a no 10 seconds, so a change
 * made after a client asked shows to a new client, or to every client with
 * `revalidateAfter: 0`. Every answer carries a `Mesub-Request-Id`, and every
 * error body its `request_id`.
 *
 * `closable` and `closable_from` are worked out from what the fake's close
 * would take, unless a test set them on an answer. A subscription it moves
 * raises the event Mesub raises (`subscription.created` on a submit,
 * `cancelled`, `resumed` and `ended` on a confirm), which `/v1/events`
 * serves; `addEvent` records any other.
 */
export class FakeMesub {
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly webhookSecret: string;
    /** What `project()` answers: the id of the project the key belongs to. */
    readonly projectId = 'proj_fake';
    /** Every call received, oldest first. */
    readonly requests: FakeRequest[] = [];
    /** Hand it to `new Mesub({ fetch })`, or use `client()`. */
    readonly fetch: typeof globalThis.fetch;

    readonly #plans: Set<string> | null;
    readonly #planList: Plan[];
    readonly #answers = new Map<string, Held>();
    /** The ends `grantLastPeriod` and `endPlan` gave a plan, by slug: they win over `plans`. */
    readonly #ends = new Map<string, string>();
    #subscriptions: ServerSubscription[] = [];
    /** What each customer was answered before an open checkout took the answer's place, by key. */
    readonly #beforeCheckout = new Map<string, Held | undefined>();
    /**
     * From when a cancelled subscription can be closed, by id, set by its
     * cancel. Nothing Mesub serves dates it but `closable_from`.
     */
    readonly #expiries = new Map<string, string>();
    /** When the merchant's stop ended each access, by id: what `cut` is counted from. */
    readonly #stops = new Map<string, string>();
    /** The checkouts opened with `reopen: true`, by id: a submit of one lifts the stops of its customer. */
    readonly #reopened = new Set<string>();
    /**
     * The subscriptions whose merchant's stop was lifted and whose customer
     * came back since, by id: they keep nobody out. One lifted that nobody
     * came back over yet has its `reopened_at`.
     */
    readonly #letBack = new Set<string>();
    /** The wallets `setTokenAccount` left with no account for any plan's token. */
    readonly #noTokenAccount = new Set<string>();
    /** The subscriptions a cancel, resume or close transaction was built for, by id. */
    readonly #built = new Map<string, Set<FakeAction>>();
    /** The rows ended with their plan whose close landed: nothing of them is left on chain. */
    readonly #gone = new Set<string>();
    /** The builds that answered `signs_first`, as `${id} ${action}`: only they are submitted. */
    readonly #signedFirst = new Set<string>();
    /** The attempts `setAttempts` gave each subscription, newest first, by id. */
    readonly #attempts = new Map<string, SubscriptionAttempt[]>();
    readonly #attemptsRoute: boolean;
    readonly #signsFirst: boolean;
    readonly #revalidateAfter: number | undefined;
    #attemptIds = 0;
    #eventIds = 0;
    /** The last `sequence` given to each subscription's events, by id. */
    readonly #sequences = new Map<string, number>();
    readonly #accessEvents: boolean;
    #requestIds = 0;
    /** Every event raised or added, as `/v1/events` serves it. */
    #events: MesubEvent[] = [];
    readonly #eventsSince: string;
    #failure: FakeFailure | null = null;
    /** What `declineSponsor` set: carried by every subscribe build until cleared. */
    #sponsorDeclined: SponsorDeclined | null = null;
    #ids = 0;
    /** The made-up subscriptions of `webhook` and `addEvent`, apart: they take no `sub_fake_` id. */
    #madeUpIds = 0;
    #deliveryIds = 0;
    readonly #tier: FakeTier;
    /** The hand retries fired on each late subscription, and when the last one was, by id. */
    readonly #handRetries = new Map<string, { count: number; at: number }>();
    readonly #offerCap: number | null;
    readonly #purchaseCap: number | null;
    readonly #checkoutUrl: ((purchase: Purchase) => string) | null;
    /** When the fake was made: the date the plans given to it serve as accesses. */
    readonly #bornAt = new Date().toISOString();
    /** The accesses offers made or joined, by slug, oldest first. A plan's own is not held here. */
    readonly #accesses = new Map<string, HeldAccess>();
    /** Every offer, oldest first. */
    #offers: Offer[] = [];
    /** Every purchase a checkout opened, oldest first, with the URLs it was opened with. */
    #purchases: HeldPurchase[] = [];
    #offerIds = 0;
    #purchaseIds = 0;
    #checkoutIds = 0;

    constructor(options: FakeMesubOptions = {}) {
        this.baseUrl = (options.baseUrl ?? 'https://api.mesub.test').replace(/\/+$/, '');
        this.apiKey = options.apiKey ?? 'SUB_test_fake';
        const plans = options.plans?.map((plan) =>
            typeof plan === 'string' ? fakePlan(plan) : fakePlan(plan.slug, plan),
        );
        this.#plans = plans ? new Set(plans.map((plan) => plan.slug)) : null;
        this.#planList = (plans ?? []).sort((a, b) => a.slug.localeCompare(b.slug));
        this.webhookSecret = options.webhookSecret ?? FAKE_WEBHOOK_SECRET;
        this.#attemptsRoute = options.attemptsRoute ?? true;
        this.#signsFirst = options.signsFirst ?? false;
        this.#revalidateAfter = options.revalidateAfter;
        this.#accessEvents = options.accessEvents ?? false;
        this.#tier = options.tier ?? 'dev';
        this.#offerCap = options.offerCap ?? null;
        this.#purchaseCap = options.purchaseCap ?? null;
        this.#checkoutUrl = options.checkoutUrl ?? null;
        this.#eventsSince = new Date(
            options.eventsSince ?? Date.now() - EVENTS_WINDOW_MS,
        ).toISOString();
        this.fetch = (input, init) => this.#handle(input, init);
    }

    /**
     * A client wired to this fake: its key, base URL and fetch, and no retry
     * unless asked, so a failure shows at once. Any other option is passed on.
     */
    client(
        options: Omit<MesubOptions, 'apiKey' | 'baseUrl' | 'fetch' | 'webhookSecret'> = {},
    ): Mesub {
        return new Mesub({
            maxRetries: 0,
            ...options,
            apiKey: this.apiKey,
            baseUrl: this.baseUrl,
            fetch: this.fetch,
            webhookSecret: this.webhookSecret,
        });
    }

    /**
     * That customer has access to that plan: active and paid, unless `fields`
     * say otherwise; with `source: 'purchase'`, bought once, with no
     * subscription (`status` `none`). The customer is named as `access` names them, and only
     * that way answers: a wallet granted is not found by its external id.
     */
    grant(customer: Customer | string, plan: string, fields: FakeAccess = {}): AccessAnswer {
        // What was bought once is no subscription: Mesub answers `none` beside it.
        const running =
            fields.source === 'purchase'
                ? {}
                : ({ status: 'active', payment_status: 'paid' } as const);

        return this.setAccess(customer, plan, { access: true, ...running, ...fields });
    }

    /** That customer has no access to that plan: `status` says why, `none` by default. */
    deny(customer: Customer | string, plan: string, fields: FakeAccess = {}): AccessAnswer {
        return this.setAccess(customer, plan, { ...fields, access: false });
    }

    /**
     * That customer is in the last period of a plan that ends at `endsAt`:
     * active and paid, access until the end and no charge ahead, unless
     * `fields` say otherwise. The plan gets that `ends_at`, and from then on
     * the fake refuses everyone on it, as Mesub does, whatever `status` reads.
     */
    grantLastPeriod(
        customer: Customer | string,
        plan: string,
        endsAt: string | Date,
        fields: FakeAccess = {},
    ): AccessAnswer {
        const end = new Date(endsAt).toISOString();

        this.#ends.set(plan, end);
        return this.grant(customer, plan, { access_until: end, ...fields });
    }

    /**
     * That plan reached its end, at `at` or now: it takes nobody new, and
     * what the fake holds on it is ended as Mesub ends it, `plan_ended` for a
     * running or late one, `cancelled` for one that had cancelled. Before
     * this is called, a plan past its `ends_at` already refuses everyone,
     * with `status` unchanged: the minutes Mesub takes to end the rows.
     */
    endPlan(plan: string, at: string | Date = new Date()): void {
        this.#ends.set(plan, new Date(at).toISOString());

        for (const [key, answer] of this.#answers) {
            if (answer.plan !== plan) continue;
            const ended = { ...answer, ...endedBy(answer) };
            this.#answers.set(key, this.#withPurchase(key, answer, ended));
        }
        for (const subscription of this.#subscriptions) {
            if (subscription.plan !== plan) continue;
            const ended = endedBy(subscription);
            Object.assign(subscription, ended, 'status' in ended && NO_RETRY);
            // No period on chain outlives its plan: it closes from now on.
            this.#expiries.delete(subscription.id);
        }
    }

    /**
     * Parks that subscription's seat, as Mesub does when a project holds more
     * subscribers than its tier allows: `paused`, no next charge,
     * `payment_status` `none`, access and status unchanged (the fake moves no clock, so the paid period never
     * runs out). With `accessEvents`, raises `subscription.paused`
     * (Mesub-io/backend#509), sent behind the same flag. Throws for an id the
     * fake does not hold.
     */
    park(id: string): ServerSubscription {
        return this.#seat(id, true);
    }

    /**
     * Brings a parked seat back: not `paused`, charged again at the end of
     * its period. With `accessEvents`, raises `subscription.unpaused`.
     */
    unpark(id: string): ServerSubscription {
        return this.#seat(id, false);
    }

    #seat(id: string, paused: boolean): ServerSubscription {
        const subscription = this.#subscriptions.find((each) => each.id === id);
        if (!subscription) throw new Error(`The fake holds no subscription ${id}.`);
        if (subscription.paused === paused) return this.#view(subscription);

        const before = this.#view(subscription).access;
        const runs = subscription.status === 'active' || subscription.status === 'trialing';
        const next_charge_at = !paused && runs ? dueAt(subscription) : null;
        // Nothing is billed on a parked seat, so nothing is paid nor late.
        const payment_status = paused ? 'none' : paymentOf(subscription);
        Object.assign(subscription, { paused, next_charge_at, payment_status });
        this.#answer(subscription, { paused, next_charge_at, payment_status });
        if (this.#accessEvents) {
            this.#raise(
                paused ? 'subscription.paused' : 'subscription.unpaused',
                subscription,
                before,
            );
        }
        return this.#view(subscription);
    }

    /**
     * What `/v1/access` answers that customer on that plan, on top of the
     * answer for a customer with nothing. `wallet` defaults to the wallet
     * asked about, and to null for an external id or an email.
     */
    setAccess(customer: Customer | string, plan: string, fields: FakeAccess): AccessAnswer {
        const asked = customerOf(customer);
        const answer: Held = { ...nothing(asked, plan), ...fields, plan };

        this.#answers.set(keyOf(asked, plan), answer);
        return this.#fresh(answer);
    }

    /**
     * A subscription `retrieve` and `list` answer, active by default, dated
     * as Mesub dates a row of that `status` unless `fields` say otherwise:
     * active, paid for a period ending in 30 days and charged then; unpaid,
     * that period over, late, with access and a retry tomorrow, or on `free`
     * no access and hand retries until `retry_deadline`; cancelled, access to
     * the end of the period and `resume_until` with it; trialing, access for 7 days and the first charge
     * then; stopped (`out_of_retries`) or ended (`closed`), no access. Its access answer is left as it is: set it with `grant`.
     * Throws for a wallet Mesub would refuse. Its plan may be one `plans`
     * leaves out: Mesub serves the rows of a plan it no longer has.
     */
    addSubscription(
        fields: Partial<ServerSubscription> & { wallet: string; plan: string },
    ): ServerSubscription {
        if (!BASE58_ADDRESS.test(fields.wallet)) {
            throw new Error(`${fields.wallet} is not a wallet: a base58 Solana address.`);
        }
        const subscription = this.#subscription(fields);

        // Cancelled now, or at the end of its access when that is behind.
        if (subscription.status === 'cancelled' && subscription.trial_ends_at !== null) {
            const { access_until, current_period_end, trial_ends_at } = subscription;
            const over = Date.parse(access_until ?? current_period_end ?? trial_ends_at);
            const closes = closesAfter(subscription, Math.min(Date.now(), over - 1));
            if (closes !== null) this.#expiries.set(subscription.id, closes);
        }
        this.#subscriptions.push(subscription);
        return subscription;
    }

    /**
     * The pull attempts of that subscription, every one it ever had: what
     * `subscriptions.attempts` answers for it, with their `paid` total, and
     * the five newest through `/v1/access` with `attempts`, whose answer
     * becomes about that subscription. Each is a paid one of 9.99 USDC now,
     * priced 9.99 dollars, not a retry, unless told otherwise; one given
     * another `amount` and no `amount_usd` is not priced. Newest first.
     * Throws for an id the fake does not hold.
     */
    setAttempts(id: string, attempts: Array<Partial<SubscriptionAttempt>>): SubscriptionAttempt[] {
        const subscription = this.#subscriptions.find((each) => each.id === id);
        if (!subscription) throw new Error(`The fake holds no subscription ${id}.`);

        const now = new Date().toISOString();
        const filled = attempts
            .map((attempt): SubscriptionAttempt => ({
                id: `att_fake_${(this.#attemptIds += 1)}`,
                attempted_at: now,
                outcome: 'paid',
                reason: null,
                amount: '9990000',
                // The default amount's worth only: no price is guessed for another.
                amount_usd: attempt.amount === undefined ? '9.99' : null,
                // A mint that withholds nothing: the receiver got it all.
                amount_received: attempt.amount ?? '9990000',
                signature: 'fake_signature',
                retry: false,
                retry_number: null,
                retries_allowed: null,
                period_start: null,
                ...attempt,
            }))
            // Newest first, as Mesub serves them; as handed within one instant.
            .sort((a, b) => Date.parse(b.attempted_at) - Date.parse(a.attempted_at));

        this.#attempts.set(id, filled);
        this.#answer(subscription, {
            subscribed_since: subscription.confirmed_at,
            attempts: filled
                .slice(0, ACCESS_ATTEMPTS)
                .map(({ outcome, reason, amount, attempted_at, signature }): ServedAttempt => ({
                    outcome,
                    reason,
                    amount,
                    attempted_at,
                    signature,
                })),
        });
        return filled;
    }

    /**
     * A webhook of that type, as Mesub posts it to an endpoint: the event's
     * body (Mesub-io/backend#482), on a made-up subscription and detail
     * unless `fields` say otherwise, the subscription the fake holds under
     * `fields.subscription.id` when it holds one, signed with
     * `webhookSecret`. The `test` event is Mesub's test delivery: `test:
     * true`, `evt_test`, on its sample subscription (`sub_test`,
     * `user_123`). Post it to your own handler, or hand it to
     * `webhooks.verify` of a `client()`. Nothing is added to the fake.
     */
    async webhook(type: WebhookEventType, fields: FakeWebhookFields = {}): Promise<SignedWebhook> {
        const now = new Date();
        const test = type === 'test';

        if (isPurchaseType(type)) {
            // A purchase event carries no sequence, unless a test asks for one.
            const payload = {
                id: fields.id ?? this.#nextEventId(),
                object: 'event',
                type,
                created_at: fields.created_at ?? now.toISOString(),
                network: 'mainnet-beta',
                api_version: API_VERSION,
                ...(fields.sequence != null && { sequence: fields.sequence }),
                data: this.#madeUpPurchase(now, fields.purchase),
                detail: fields.detail ?? {},
            };

            return signWebhook(payload, {
                secret: this.webhookSecret,
                id: fields.delivery_id ?? `msg_fake_${(this.#deliveryIds += 1)}`,
                ...(fields.timestamp !== undefined && { timestamp: fields.timestamp }),
            });
        }

        // A test delivery carries Mesub's sample subscription, the same every time.
        const data = test
            ? { ...TEST_SUBSCRIPTION, ...fields.subscription }
            : withClosing(this.#madeUp(type, fields.subscription));
        const sequence =
            fields.sequence === undefined
                ? test
                    ? 1
                    : this.#nextSequence(data.id)
                : fields.sequence;
        const payload = {
            id: fields.id ?? (test ? TEST_EVENT_ID : this.#nextEventId()),
            object: 'event',
            type,
            created_at: fields.created_at ?? now.toISOString(),
            network: 'mainnet-beta',
            api_version: API_VERSION,
            ...(sequence !== null && { sequence }),
            data,
            detail: fields.detail ?? detailOf(type, now, data),
            ...(test && { test: true }),
        };

        return signWebhook(payload, {
            secret: this.webhookSecret,
            id: fields.delivery_id ?? `msg_fake_${(this.#deliveryIds += 1)}`,
            ...(fields.timestamp !== undefined && { timestamp: fields.timestamp }),
        });
    }

    /**
     * The subscription an event carries: the one the fake holds under
     * `fields.id` when it holds one, else a made-up one, active and paid on
     * `pro` unless the type says otherwise; `fields` on top.
     */
    #madeUp(type: WebhookEventType, fields: Partial<ServerSubscription> = {}): ServerSubscription {
        const held = this.#subscriptions.find((each) => each.id === fields.id);
        const base = held
            ? this.#view(held)
            : {
                  id: fields.id ?? `sub_fake_event_${(this.#madeUpIds += 1)}`,
                  wallet: FAKE_WALLET,
                  plan: 'pro',
                  ...subscriptionOf(type, Date.now()),
              };

        return this.#subscription({ ...base, ...fields });
    }

    /**
     * The purchase a purchase event carries: the one the fake holds under
     * `fields.id` when it holds one, else a made-up lifetime one of `pro`;
     * `fields` on top.
     */
    #madeUpPurchase(now: Date, fields: Partial<Purchase> = {}): Purchase {
        const held = this.#purchases.find((each) => each.purchase.id === fields.id);
        if (held) return { ...structuredClone(held.purchase), ...fields };

        const opened = new Date(now.getTime() - 60_000).toISOString();

        return {
            id: `pur_fake_event_${(this.#madeUpIds += 1)}`,
            status: 'paid',
            offer_id: 'offer_fake',
            slug: 'pro',
            external_id: 'user_123',
            email: 'buyer@example.com',
            wallet: FAKE_WALLET,
            chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
            asset: `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:${USDC}`,
            decimals: 6,
            amount: '200000000',
            amount_to_merchant: '200000000',
            tx_id: 'fake_signature',
            access_kind: 'lifetime',
            access_until: null,
            paid_at: now.toISOString(),
            created_at: opened,
            ...fields,
        };
    }

    /**
     * An event `/v1/events` serves from now on, as Mesub would have raised
     * it: a made-up subscription and detail unless `fields` say otherwise,
     * the subscription the fake holds under `fields.subscription.id` when it
     * holds one. Nothing else changes: what it says happened is not done.
     */
    addEvent(type: EventType, fields: FakeEventFields = {}): MesubEvent {
        const now = new Date();

        if (isPurchaseType(type)) {
            const event = {
                id: fields.id ?? this.#nextEventId(),
                object: 'event',
                type,
                created_at: fields.created_at ?? now.toISOString(),
                network: 'mainnet-beta',
                api_version: API_VERSION,
                ...(fields.sequence != null && { sequence: fields.sequence }),
                data: this.#madeUpPurchase(now, fields.purchase),
                detail: fields.detail ?? {},
            } as MesubEvent;

            this.#events.push(event);
            return structuredClone(event);
        }

        const data = withClosing(this.#madeUp(type, fields.subscription));
        const sequence =
            fields.sequence === undefined ? this.#nextSequence(data.id) : fields.sequence;
        const event: MesubEvent = {
            id: fields.id ?? this.#nextEventId(),
            object: 'event',
            type,
            created_at: fields.created_at ?? now.toISOString(),
            network: 'mainnet-beta',
            api_version: API_VERSION,
            ...(sequence !== null && { sequence }),
            data,
            detail: (fields.detail ?? detailOf(type, now, data)) as never,
        } as MesubEvent;

        this.#events.push(event);
        return structuredClone(event);
    }

    /**
     * An offer the fake sells from now on, as `offers.create` would have made
     * it: a lifetime of 200 USDC granting `pro`, active, unless `fields` say
     * otherwise; a pass lasts 30 days unless `access_days` says otherwise. Its
     * access is held from then on, made when new. Seeded past `offerCap`.
     */
    addOffer(fields: FakeOfferFields = {}): Offer {
        const { access: ref, ...over } = fields;
        const slug = typeof ref === 'string' ? ref : (ref?.slug ?? 'pro');
        const access = this.#accessFor(slug, typeof ref === 'object' ? ref.name : undefined);
        const kind = over.access_kind ?? 'lifetime';
        const days = kind === 'pass' ? (over.access_days ?? 30) : null;
        const terms =
            (over.token ? termsOf(over.token, undefined) : null) ??
            (over.mint ? termsOf(undefined, over.mint) : null) ??
            termsOf('USDC', undefined)!;
        const amount = over.amount ?? '200000000';
        const now = new Date().toISOString();
        const offer: Offer = {
            id: this.#nextOfferId(),
            access: { slug: access.slug, name: access.name },
            name: variantName(access.name, days),
            description: null,
            status: 'active',
            ...terms,
            amount,
            amount_usd: usdOf(amount, terms),
            access_kind: kind,
            access_days: days,
            payout_address: FAKE_PAYOUT,
            stops_with_plans: true,
            created_at: now,
            updated_at: now,
            ...over,
        };

        this.#offers.push(offer);
        return structuredClone(this.#servedOffer(offer));
    }

    /**
     * Marks paid an open purchase a checkout made, as Mesub does once its
     * transaction is final: the customer's `external_id` gets access to the
     * offer's slug, `source: 'purchase'`, for life or, on a pass, until
     * `access_until` (a pass bought again runs after the one still running).
     * A subscription that reaches further keeps the answer. Raises
     * `purchase.paid`, which `/v1/events` serves and `webhook` signs:
     * `fake.webhook('purchase.paid', { purchase: { id } })`. Throws for a
     * purchase the fake does not hold, or one not open.
     */
    pay(id: string, fields: FakePayFields = {}): Purchase {
        const held = this.#heldPurchase(id);
        const { purchase } = held;
        const paidAt = new Date(fields.paid_at ?? Date.now());

        Object.assign(purchase, {
            status: 'paid',
            wallet: fields.wallet ?? FAKE_WALLET,
            amount_to_merchant: purchase.amount,
            tx_id: fields.tx_id ?? `fake_purchase_${purchase.id}`,
            access_until: held.days === null ? null : this.#passEnd(purchase, held.days, paidAt),
            paid_at: paidAt.toISOString(),
        } satisfies Partial<Purchase>);
        this.#grantPurchase(purchase);
        this.#purchaseEvent('purchase.paid', purchase);
        return structuredClone(purchase);
    }

    /** Every purchase a checkout opened, oldest first, as it stands now: copies. */
    get purchases(): Purchase[] {
        return this.#purchases.map((each) => structuredClone(each.purchase));
    }

    #heldPurchase(id: string): HeldPurchase {
        const held = this.#purchases.find((each) => each.purchase.id === id);
        if (!held) throw new Error(`The fake holds no purchase ${id}.`);
        if (held.purchase.status !== 'open') {
            throw new Error(`Purchase ${id} is ${held.purchase.status}, not open.`);
        }
        return held;
    }

    /**
     * A pass's end, stacked as Mesub-io/backend#805 serves it: its days from
     * the payment, or from the end of the customer's pass of the same access
     * still running.
     */
    #passEnd(purchase: Purchase, days: number, paidAt: Date): string {
        const from = this.#purchases
            .map((each) => each.purchase)
            .filter(
                (each) =>
                    each.status === 'paid' &&
                    each.slug === purchase.slug &&
                    sameCustomer(each, purchase) &&
                    each.access_until !== null,
            )
            .reduce((latest, each) => Math.max(latest, Date.parse(each.access_until!)), +paidAt);

        return new Date(from + days * DAY_MS).toISOString();
    }

    /** The access a paid purchase grants its customer, unless what they hold reaches further. */
    #grantPurchase(purchase: Purchase): void {
        const asked =
            purchase.external_id !== null
                ? customerOf({ external_id: purchase.external_id })
                : purchase.email !== null
                  ? customerOf({ email: purchase.email })
                  : null;
        if (asked === null) return;

        const key = keyOf(asked, purchase.slug);
        const held = this.#answers.get(key) ?? nothing(asked, purchase.slug);
        // A lifetime purchase reaches furthest; a subscription without an end date is not one.
        const reach = (answer: { source?: string | null; access_until: string | null }) =>
            answer.access_until === null
                ? answer.source === 'purchase'
                    ? Infinity
                    : 0
                : Date.parse(answer.access_until);
        const granted = { source: 'purchase' as const, access_until: purchase.access_until };

        if (held.access && reach(held) >= reach(granted)) return;
        this.#answers.set(key, { ...held, ...granted, access: true });
    }

    /** Records the purchase event Mesub raises: no sequence, an empty detail. */
    #purchaseEvent(type: 'purchase.paid', purchase: Purchase): void {
        this.#events.push({
            id: this.#nextEventId(),
            object: 'event',
            type,
            created_at: new Date().toISOString(),
            network: 'mainnet-beta',
            api_version: API_VERSION,
            data: structuredClone(purchase),
            detail: {},
        } as MesubEvent);
    }

    /**
     * Every call answers that error from now on, `'outage'` a 503, until
     * `fail(null)`.
     */
    fail(failure: FakeFailure | 'outage' | null): void {
        this.#failure = failure === 'outage' ? OUTAGE : failure;
    }

    /**
     * From now on, `create` and `transaction` answer as a Mesub that would
     * have paid the network fee and does not (Mesub-io/backend#742): with
     * `sponsor_declined`, the transaction built for the wallet to pay. A
     * reason alone takes Mesub's own message for it. Until
     * `declineSponsor(null)` or `reset()`. For a 409 that carries it, use
     * `fail` with `details: { sponsor_declined }`.
     */
    declineSponsor(declined: SponsorDeclined | SponsorDeclinedReason | null): void {
        this.#sponsorDeclined =
            typeof declined === 'string'
                ? {
                      reason: declined,
                      message:
                          SPONSOR_DECLINED_MESSAGES[declined] ??
                          'Mesub does not pay the network fee of this subscription.',
                  }
                : declined;
    }

    /**
     * Whether that wallet has an account for the tokens of your plans: every
     * wallet does, funded, until told `false`. Without one, `create` and
     * `transaction` refuse it with `insufficient_balance`, a free trial
     * included, as Mesub does: the network would refuse the transaction. Any
     * other balance is not modelled: answer it with `fail()`.
     */
    setTokenAccount(wallet: string, exists: boolean): void {
        if (exists) this.#noTokenAccount.delete(wallet);
        else this.#noTokenAccount.add(wallet);
    }

    /**
     * Forgets every answer, subscription, offer, purchase, failure, declined
     * sponsor and request, and starts
     * every id over: the same test makes the same ids, whatever ran before.
     */
    reset(): void {
        this.#answers.clear();
        this.#beforeCheckout.clear();
        this.#expiries.clear();
        this.#stops.clear();
        this.#reopened.clear();
        this.#letBack.clear();
        this.#noTokenAccount.clear();
        this.#ends.clear();
        this.#subscriptions = [];
        this.#built.clear();
        this.#gone.clear();
        this.#attempts.clear();
        this.#events = [];
        this.#sequences.clear();
        this.#handRetries.clear();
        this.#accesses.clear();
        this.#offers = [];
        this.#purchases = [];
        this.#failure = null;
        this.#sponsorDeclined = null;
        this.requests.length = 0;
        this.#ids = 0;
        this.#madeUpIds = 0;
        this.#eventIds = 0;
        this.#attemptIds = 0;
        this.#requestIds = 0;
        this.#deliveryIds = 0;
        this.#offerIds = 0;
        this.#purchaseIds = 0;
        this.#checkoutIds = 0;
    }

    /** A subscription with every field, dated as Mesub dates one of its `status`. */
    #subscription(
        fields: Partial<ServerSubscription> & Pick<ServerSubscription, 'wallet' | 'plan'>,
    ): ServerSubscription {
        const now = Date.now();
        const iso = (ms: number) => new Date(ms).toISOString();

        const made: ServerSubscription = {
            id: fields.id ?? this.#nextId(),
            status: 'active',
            paused: false,
            end_reason: null,
            late_reason: null,
            stop_reason: null,
            reopened_at: null,
            blocked_since: null,
            blocked_reason: null,
            email: null,
            external_id: null,
            trial_ends_at: null,
            trial_days: null,
            next_retry_at: null,
            retry_deadline: null,
            next_retry_number: null,
            retries_allowed: null,
            closable: false,
            closable_from: null,
            created_at: iso(now),
            confirmed_at: iso(now),
            ...datesOf(fields.status ?? 'active', this.#tier, now, fields.trial_ends_at),
            ...fields,
        };

        // As Mesub (Mesub-io/backend#828): always served, null before the confirmation.
        return {
            ...made,
            ...(made.status === 'cancelled' &&
                !('resume_until' in made) && { resume_until: resumeLimit(made, now) }),
            deposit: made.deposit === undefined ? this.#depositOf(made) : made.deposit,
        };
    }

    /** Why Mesub does not pay that subscribe: what `declineSponsor` set, else its free trial. */
    #declinedOf({ trial_days }: ServerSubscription): SponsorDeclined | null {
        if (this.#sponsorDeclined !== null || !this.#signsFirst || trial_days === null) {
            return this.#sponsorDeclined;
        }
        return { reason: 'trial', message: SPONSOR_DECLINED_MESSAGES['trial']! };
    }

    /** Who paid a subscription's deposit: nobody before it is confirmed, else the wallet or, with `signsFirst`, Mesub. */
    #depositOf(
        subscription: Pick<ServerSubscription, 'confirmed_at' | 'trial_days' | 'trial_ends_at'>,
    ): Deposit | null {
        if (subscription.confirmed_at === null) return null;
        const holder = this.#signsFirst && !hadTrial(subscription) ? 'mesub' : 'wallet';
        return { paid_by: holder, comes_back_to: holder };
    }

    /**
     * An answer as `/v1/access` serves it now: bounded by its plan's end, and
     * fresh for as long as Mesub keeps it, unless a test said otherwise.
     */
    #fresh(answer: Held): AccessAnswer {
        // A purchase's access is not a plan's: the plan's end bounds it not.
        const end = answer.source === 'purchase' ? null : this.#endOf(answer.plan);
        const served = withResume(bounded(answer, end));
        const closes = closingOf(served, false, this.#expiries.get(answer.subscription_id ?? ''));
        const closed = {
            ...served,
            closable: served.closable ?? closes.closable,
            closable_from:
                served.closable_from === undefined ? closes.closable_from : served.closable_from,
        };

        return {
            ...closed,
            // As Mesub: always served, a subscription's when nothing else grants it.
            source:
                served.source === undefined
                    ? served.access
                        ? 'subscription'
                        : null
                    : served.source,
            revalidate_after:
                served.revalidate_after ?? this.#revalidateAfter ?? revalidateAfter(closed, end),
        };
    }

    /**
     * A subscription as Mesub serves it now: bounded by its plan's end, and
     * `closable` as the fake's close would take it.
     */
    #view(subscription: ServerSubscription): ServerSubscription {
        const served = withResume(bounded(subscription, this.#endOf(subscription.plan)));

        return {
            ...served,
            ...closingOf(
                served,
                this.#gone.has(subscription.id),
                this.#expiries.get(subscription.id),
            ),
        };
    }

    /**
     * Records the event Mesub raises for a change to that subscription, as
     * it stands now, then, with `accessEvents`, the access event of the same
     * change when access flipped from `before`: the same `data`, one
     * `sequence` later. `type` null: no event of its own, that one alone.
     */
    #raise(
        type: EventType | null,
        subscription: ServerSubscription,
        before: boolean,
        detail: object = {},
        created_at = new Date().toISOString(),
    ): void {
        const data = this.#view(subscription);
        const push = (each: EventType, eachDetail: object) =>
            this.#events.push({
                id: this.#nextEventId(),
                object: 'event',
                type: each,
                created_at,
                network: 'mainnet-beta',
                api_version: API_VERSION,
                sequence: this.#nextSequence(subscription.id),
                data: structuredClone(data),
                detail: eachDetail,
            } as MesubEvent);

        if (type !== null) push(type, detail);
        if (this.#accessEvents && data.access !== before) {
            const flip = data.access
                ? 'subscription.access_granted'
                : 'subscription.access_revoked';
            push(
                flip,
                accessDetailOf(
                    data,
                    created_at,
                    !data.access && this.#purchaseHolds(data, created_at),
                ),
            );
        }
    }

    /**
     * Whether a paid purchase of the subscription's plan slug, a lifetime or a
     * pass not ended at `at`, still grants its customer access: matched on
     * `external_id`, else `email`, never the wallet.
     */
    #purchaseHolds(data: ServerSubscription, at: string): boolean {
        const customer = { external_id: data.external_id, email: data.email };
        if (customer.external_id === null && customer.email === null) return false;

        return this.#purchases.some(
            ({ purchase }) =>
                holdsAt(purchase, at) &&
                purchase.slug === data.plan &&
                sameCustomer(purchase, customer),
        );
    }

    /** The next `sequence` of that subscription's events: 1, 2, 3... */
    #nextSequence(id: string): number {
        const next = (this.#sequences.get(id) ?? 0) + 1;
        this.#sequences.set(id, next);
        return next;
    }

    /** A plan's end: the one a test gave it, else its `ends_at` in `plans`. */
    #endOf(slug: string | null): string | null {
        if (slug === null) return null;

        return (
            this.#ends.get(slug) ??
            this.#planList.find((each) => each.slug === slug)?.ends_at ??
            null
        );
    }

    /** Whether that plan is past its end, where it takes nobody new. */
    #over(slug: string | null): boolean {
        const end = this.#endOf(slug);

        return end !== null && Date.parse(end) <= Date.now();
    }

    /** A plan as served: with its end, and taking nobody new once past it. */
    #served(plan: Plan): Plan {
        const ends_at = this.#endOf(plan.slug);

        return { ...plan, ends_at, available: plan.available && !this.#over(plan.slug) };
    }

    #nextId(): string {
        this.#ids += 1;
        return `sub_fake_${this.#ids}`;
    }

    #nextEventId(): string {
        this.#eventIds += 1;
        return `evt_fake_${this.#eventIds}`;
    }

    async #handle(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const base = new URL(this.baseUrl);
        const prefix = base.pathname.replace(/\/+$/, '');

        // Anything else is not this fake: a 404 that is not Mesub's, as a wrong baseUrl gets.
        if (url.origin !== base.origin || !url.pathname.startsWith(`${prefix}/`)) {
            return new Response('Not Found', { status: 404 });
        }

        this.#requestIds += 1;
        const id = `req_fake${String(this.#requestIds).padStart(20, '0')}`;

        return stamped(await this.#route(url, url.pathname.slice(prefix.length), init), id);
    }

    async #route(url: URL, path: string, init: RequestInit): Promise<Response> {
        const method = (init.method ?? 'GET').toUpperCase();
        const headers = new Headers(init.headers);
        const query = Object.fromEntries(url.searchParams);
        const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
        this.requests.push({ method, path, query, headers, body });

        // As Mesub's ApiKeyGuard, which tells a missing key from a wrong one.
        const [scheme, key] = (headers.get('authorization') ?? '').split(' ');
        if (scheme?.toLowerCase() !== 'bearer' || !key) {
            return error(401, 'missing_api_key', 'Send your API key as a bearer token.');
        }
        if (key !== this.apiKey) {
            return error(401, 'invalid_api_key', 'That API key is not valid.');
        }
        // After the key, as Mesub's ApiVersionInterceptor: absent is the first
        // version; anything not, to the letter, a version served is refused.
        const version = headers.get(API_VERSION_HEADER);
        if (version !== null && version !== API_VERSION) {
            return error(
                400,
                'unsupported_version',
                `${API_VERSION_HEADER} must be one of the versions this API serves: ${API_VERSION}.`,
            );
        }
        if (this.#failure) {
            const { status, code, message, retryable, details } = this.#failure;
            const retryAfter =
                this.#failure.retryAfter ?? waitOf(method, path, status, code, this.#tier);
            return error(status, code, message ?? `Mesub answered ${status}.`, {
                ...(retryable !== undefined && { retryable }),
                ...(retryAfter !== undefined && { retryAfter }),
                ...(details !== undefined && { details }),
            });
        }

        if (method === 'GET' && path === '/v1/project')
            return Response.json({ id: this.projectId, name: 'Test project', logo_url: null });
        if (method === 'GET' && path === '/v1/plans') {
            return Response.json({ plans: this.#planList.map((plan) => this.#served(plan)) });
        }
        const slug = /^\/v1\/plans\/([^/]+)$/.exec(path)?.[1];
        if (method === 'GET' && slug !== undefined) {
            // No list given: every slug exists, as for access.
            const plan = this.#planOf(slug);

            return plan
                ? Response.json(this.#served(plan))
                : error(404, 'plan_not_found', `No plan under slug ${slug}`);
        }

        if (method === 'GET' && path === '/v1/access') return this.#access(query);
        if (method === 'GET' && path === '/v1/events') return this.#eventList(query);
        const eventId = /^\/v1\/events\/([^/]+)$/.exec(path)?.[1];
        if (method === 'GET' && eventId !== undefined) {
            const event = this.#servedEvents().find(
                (each) => each.id === decodeURIComponent(eventId),
            );

            return event
                ? Response.json(event)
                : error(
                      404,
                      'event_not_found',
                      'No event of yours under that id in the last 30 days.',
                  );
        }
        if (path === '/v1/offers' || path.startsWith('/v1/offers/')) {
            return this.#offerRoute(method, path, query, body);
        }
        if (method === 'GET' && path === '/v1/purchases') return this.#purchaseList(query);
        const purchaseId = /^\/v1\/purchases\/([^/]+)$/.exec(path)?.[1];
        if (method === 'GET' && purchaseId !== undefined) {
            const held = this.#purchases.find(
                (each) => each.purchase.id === decodeURIComponent(purchaseId),
            );

            return held
                ? Response.json(this.#purchaseRecord(held))
                : error(404, 'purchase_not_found', 'No purchase of yours under that id.');
        }
        if (path === '/v1/accesses' || path.startsWith('/v1/accesses/')) {
            return this.#accessesRoute(method, path);
        }
        const [, planSlug, ladder] =
            /^\/v1\/plans\/([^/]+)\/(offer-variants|offers)$/.exec(path) ?? [];
        if (planSlug !== undefined && method === 'GET' && ladder === 'offer-variants') {
            return this.#offerVariants(planSlug);
        }
        if (planSlug !== undefined && method === 'POST' && ladder === 'offers') {
            return this.#createPlanOffers(planSlug, body);
        }
        if (method === 'GET' && path === '/v1/subscriptions') return this.#list(query);
        if (method === 'POST' && path === '/v1/subscriptions') return this.#create(body, headers);

        const [, id, step, confirm] =
            /^\/v1\/subscriptions\/([^/]+)(?:\/(submit|transaction|cancel|resume|close|stop|reopen|attempts|retry)(\/confirm|\/submit)?)?$/.exec(
                path,
            ) ?? [];
        // A Mesub without the route knows no such path, whatever the id.
        if (step === 'attempts' && (confirm || !this.#attemptsRoute)) {
            return error(404, 'not_found', `Cannot ${method} ${path}`);
        }
        // Mesub's DTO, before any lookup.
        if (method === 'POST' && step === 'submit' && !confirm) {
            const invalid = invalidSubmit(body);
            if (invalid) return invalid;
        }
        if (id !== undefined) {
            const subscription = this.#subscriptions.find((s) => s.id === decodeURIComponent(id));
            if (!subscription) {
                return error(404, 'subscription_not_found', 'No subscription under that id.');
            }
            if (method === 'GET' && !step) return Response.json(this.#view(subscription));
            if (step === 'attempts') {
                return method === 'GET'
                    ? this.#attemptsOf(subscription, query)
                    : error(404, 'not_found', `Cannot ${method} ${path}`);
            }
            if (method === 'POST' && step === 'submit' && !confirm) {
                return this.#submit(subscription);
            }
            // A fresh transaction (Mesub-io/backend#427): for a pending one only.
            if (step === 'transaction') {
                return method === 'POST' && !confirm
                    ? this.#transaction(subscription, headers)
                    : error(404, 'not_found', `Cannot ${method} ${path}`);
            }
            // Pay now (Mesub-io/backend#354): taken for a late one, nothing pulled here.
            if (step === 'retry') {
                return method === 'POST' && !confirm
                    ? this.#retry(subscription)
                    : error(404, 'not_found', `Cannot ${method} ${path}`);
            }
            if (step === 'stop') {
                return method === 'POST' && !confirm
                    ? this.#stop(subscription, body)
                    : error(404, 'not_found', `Cannot ${method} ${path}`);
            }
            if (step === 'reopen') {
                return method === 'POST' && !confirm
                    ? this.#reopen(subscription)
                    : error(404, 'not_found', `Cannot ${method} ${path}`);
            }
            if (method === 'POST' && step && step !== 'submit') {
                if (confirm === '/submit') {
                    return this.#submitSigned(step as FakeAction, subscription, body);
                }
                return confirm
                    ? this.#confirm(step as FakeAction, subscription, body)
                    : this.#build(step as FakeAction, subscription);
            }
        }

        return error(404, 'not_found', `Cannot ${method} ${path}`);
    }

    /** A plan as `GET /v1/plans/:slug` finds it: one of `plans`, or any slug when none was given. */
    #planOf(slug: string): Plan | undefined {
        return (
            this.#planList.find((each) => each.slug === slug) ??
            (this.#plans === null ? fakePlan(slug) : undefined)
        );
    }

    /** The access held under that slug, made when new: a plan's wears the plan's name, and holds it. */
    #accessFor(slug: string, name?: string): HeldAccess {
        const held = this.#accesses.get(slug);
        if (held) return held;

        const plan = this.#planOf(slug);
        const declared = this.#planList.some((each) => each.slug === slug);
        const access: HeldAccess = {
            slug,
            name: name ?? plan?.name ?? slug,
            plans: new Set(plan ? [slug] : []),
            created_at: declared ? this.#bornAt : new Date().toISOString(),
        };
        this.#accesses.set(slug, access);
        return access;
    }

    /** A new access named so, under a slug of its own drawn from the name. */
    #newAccess(name: string): HeldAccess {
        // One namespace with the plans: a slug taken draws the next free one.
        const taken = (slug: string) =>
            this.#accesses.has(slug) || this.#planList.some((plan) => plan.slug === slug);
        const base = slugFrom(name);
        let slug = base;
        for (let n = 2; taken(slug); n += 1) slug = `${base}-${n}`;
        const access: HeldAccess = {
            slug,
            name,
            plans: new Set(),
            created_at: new Date().toISOString(),
        };
        this.#accesses.set(slug, access);
        return access;
    }

    /** Every access, oldest first: those offers made or joined, and each plan of `plans`. */
    #accessList(): Access[] {
        const held = [...this.#accesses.values()];
        const plans = this.#planList
            .filter((plan) => !this.#accesses.has(plan.slug))
            .map((plan): HeldAccess => ({
                slug: plan.slug,
                name: plan.name,
                plans: new Set([plan.slug]),
                created_at: this.#bornAt,
            }));

        return [...plans, ...held]
            .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
            .map((access) => this.#servedAccess(access));
    }

    /** Whether a slug names an access: one held or a plan's, or any slug when no `plans` were given. */
    #knowsAccess(slug: string): boolean {
        return (
            this.#plans === null ||
            this.#accesses.has(slug) ||
            this.#planList.some((plan) => plan.slug === slug)
        );
    }

    #servedAccess(access: HeldAccess): Access {
        const offers = this.#offers.filter((offer) => offer.access.slug === access.slug);
        const updated = [access.created_at, ...offers.map((offer) => offer.updated_at)].sort();

        return {
            slug: access.slug,
            name: access.name,
            // The fake merges no access, so none wears another's slug.
            aliases: [],
            plans: [...access.plans].sort().map((slug) => ({
                slug,
                status: this.#planOf(slug)?.status ?? 'active',
            })),
            offers: offers.map(({ id, name, status }) => ({ id, name, status })),
            created_at: access.created_at,
            updated_at: updated[updated.length - 1]!,
        };
    }

    /** The active offers held, against `offerCap`: a 403 when `adding` more would pass it. */
    #capRefusal(adding: number): Response | null {
        if (this.#offerCap === null) return null;
        const active = this.#offers.filter((offer) => offer.status === 'active').length;
        if (active + adding <= this.#offerCap) return null;

        return error(
            403,
            'offer_cap_reached',
            `Test project is on the ${this.#tier.toUpperCase()} tier, which carries ${this.#offerCap} active offer${this.#offerCap === 1 ? '' : 's'} at a time. Archive one, or move the project up.`,
        );
    }

    #nextOfferId(): string {
        this.#offerIds += 1;
        return `offer_fake_${this.#offerIds}`;
    }

    /** `/v1/offers`, one offer, its archive, its activation and its checkouts. */
    #offerRoute(method: string, path: string, query: Record<string, string>, body: unknown) {
        if (path === '/v1/offers') {
            if (method === 'GET') return this.#offerList(query);
            if (method === 'POST') return this.#createOffer(body);
            return error(404, 'not_found', `Cannot ${method} ${path}`);
        }
        const [, id, step] =
            /^\/v1\/offers\/([^/]+)(?:\/(archive|activate|checkouts))?$/.exec(path) ?? [];
        const known =
            id !== undefined &&
            (step === undefined ? method === 'GET' || method === 'PATCH' : method === 'POST');
        if (!known) return error(404, 'not_found', `Cannot ${method} ${path}`);

        // Mesub's DTO, before any lookup.
        const invalid =
            method === 'PATCH'
                ? invalidOfferUpdate(body)
                : step === 'checkouts'
                  ? invalidCheckout(body)
                  : null;
        if (invalid) return invalid;

        const offer = this.#offers.find((each) => each.id === decodeURIComponent(id!));
        if (!offer) return error(404, 'offer_not_found', 'No offer of yours under that id.');

        if (method === 'GET') return Response.json(this.#servedOffer(offer));
        if (method === 'PATCH') return this.#updateOffer(offer, body as Record<string, unknown>);
        if (step === 'archive') {
            if (offer.status !== 'archived') {
                Object.assign(offer, { status: 'archived', updated_at: new Date().toISOString() });
            }
            return Response.json(this.#servedOffer(offer));
        }
        if (step === 'activate') return this.#activateOffer(offer);
        return this.#checkout(offer, body as Record<string, unknown>);
    }

    /**
     * A stopped or archived offer on sale again, under `offerCap`. A stopped
     * one that stops with its plans is refused: the fake brings no plan back.
     */
    #activateOffer(offer: Offer): Response {
        if (offer.status === 'active') return Response.json(this.#servedOffer(offer));
        if (offer.status === 'stopped' && offer.stops_with_plans) {
            return error(
                409,
                'offer_plans_stopped',
                'This offer stops with the plans of its access, and none of them is live. Turn off "stops with its plans" (stopsWithPlans: false), or add a live plan to its access.',
            );
        }
        const full = this.#capRefusal(1);
        if (full) return full;

        Object.assign(offer, { status: 'active', updated_at: new Date().toISOString() });
        return Response.json(this.#servedOffer(offer));
    }

    #offerList(query: Record<string, string>): Response {
        const { access } = query;
        if (access !== undefined && !this.#knowsAccess(access)) {
            return error(400, 'invalid_request', [
                'access must be the slug of an access of the project',
            ]);
        }
        const offers = this.#offers
            .filter((offer) => access === undefined || offer.access.slug === access)
            .reverse()
            .map((offer) => this.#servedOffer(offer));

        return Response.json({ offers });
    }

    #createOffer(body: unknown): Response {
        const invalid = invalidOffer(body);
        if (invalid) return invalid;
        const params = body as Record<string, unknown>;
        const terms = termsOf(params['token'] as string, params['mint'] as string);
        if (!terms) return tokenNotOffered();

        const slug = params['access'] as string | undefined;
        if (slug !== undefined && !this.#knowsAccess(slug)) {
            return error(404, 'access_not_found', `No access of yours under the slug ${slug}.`);
        }
        const refused = this.#capRefusal(1);
        if (refused) return refused;

        const name = params['name'] as string;
        const newAccess = params['new_access'] as { name: string } | undefined;
        const access =
            slug !== undefined ? this.#accessFor(slug) : this.#newAccess(newAccess?.name ?? name);

        return Response.json(this.#servedOffer(this.#offer(access, terms, params)), {
            status: 201,
        });
    }

    /**
     * An offer as Mesub serves it (Mesub-io/backend#853): `available` while
     * active and the project under `purchaseCap`.
     */
    #servedOffer(offer: Offer): Offer {
        return { ...offer, available: offer.status === 'active' && !this.#purchaseCapReached() };
    }

    /** Whether the project took the paid purchases `purchaseCap` allows (Mesub-io/backend#813). */
    #purchaseCapReached(): boolean {
        return (
            this.#purchaseCap !== null &&
            this.#purchases.filter(({ purchase }) => purchase.status === 'paid').length >=
                this.#purchaseCap
        );
    }

    /** A new offer of that access, active, as `params` set it, held from now on. */
    #offer(access: HeldAccess, terms: TokenTerms, params: Record<string, unknown>): Offer {
        const now = new Date().toISOString();
        const amount = params['amount'] as string;
        const kind = params['access_kind'] as AccessKind;
        const offer: Offer = {
            id: this.#nextOfferId(),
            access: { slug: access.slug, name: access.name },
            name: params['name'] as string,
            description: (params['description'] as string | undefined) ?? null,
            status: 'active',
            ...terms,
            amount,
            amount_usd: usdOf(amount, terms),
            access_kind: kind,
            access_days: kind === 'pass' ? (params['access_days'] as number) : null,
            payout_address: (params['payout_address'] as string | undefined) ?? FAKE_PAYOUT,
            stops_with_plans: (params['stops_with_plans'] as boolean | undefined) ?? true,
            created_at: now,
            updated_at: now,
        };

        this.#offers.push(offer);
        return offer;
    }

    #updateOffer(offer: Offer, params: Record<string, unknown>): Response {
        if (offer.status === 'archived') {
            return error(
                409,
                'offer_archived',
                'This offer is archived: it sells nothing and changes no more.',
            );
        }
        const { token, mint, amount, access_kind, access_days } = params;
        const retokened = token !== undefined || mint !== undefined;
        if (retokened && amount === undefined) {
            return error(
                400,
                'offer_amount_required',
                'A new token takes an amount with it: the old one counts in the old token’s units.',
            );
        }
        const terms = retokened ? termsOf(token as string, mint as string) : null;
        if (retokened && !terms) return tokenNotOffered();

        const kind = (access_kind as AccessKind | undefined) ?? offer.access_kind;
        if (kind === 'lifetime' && access_days !== undefined && access_days !== null) {
            return error(400, 'invalid_request', ['access_days is refused on a lifetime']);
        }
        const days =
            kind === 'lifetime'
                ? null
                : access_days !== undefined
                  ? (access_days as number | null)
                  : offer.access_kind === 'pass'
                    ? offer.access_days
                    : null;
        if (kind === 'pass' && days === null) {
            return error(400, 'invalid_request', ['access_days is required on a pass']);
        }
        const termsChanged = kind !== offer.access_kind || days !== offer.access_days;
        if (termsChanged && this.#purchases.some((each) => each.purchase.offer_id === offer.id)) {
            return error(
                409,
                'offer_terms_fixed',
                'This offer has purchases: its access kind and days stay. Archive it and create another.',
            );
        }

        // Mesub-io/backend#810: another access, while nobody paid the offer.
        const slug = params['access'] as string | undefined;
        const moved = slug !== undefined && slug !== offer.access.slug;
        if (moved && !this.#knowsAccess(slug)) {
            return error(404, 'access_not_found', `No access of yours under the slug ${slug}.`);
        }
        if (
            moved &&
            this.#purchases.some(
                ({ purchase }) => purchase.offer_id === offer.id && purchase.status === 'paid',
            )
        ) {
            return error(
                409,
                'offer_access_fixed',
                'Someone paid this offer: its buyers hold its slug. Merge the accesses instead.',
            );
        }
        const left = offer.access.slug;
        if (moved) {
            const access = this.#accessFor(slug);
            offer.access = { slug: access.slug, name: access.name };
            // The access it leaves goes when nothing else holds it.
            const held = this.#accesses.get(left);
            if (
                held &&
                held.plans.size === 0 &&
                !this.#offers.some((each) => each.access.slug === left)
            ) {
                this.#accesses.delete(left);
            }
        }

        const price = (amount as string | undefined) ?? offer.amount;
        const tokenTerms = terms ?? pickTerms(offer);
        Object.assign(offer, {
            ...(params['name'] !== undefined && { name: params['name'] as string }),
            ...(params['description'] !== undefined && {
                description: params['description'] as string | null,
            }),
            ...(params['stops_with_plans'] !== undefined && {
                stops_with_plans: params['stops_with_plans'] as boolean,
            }),
            ...tokenTerms,
            amount: price,
            amount_usd: usdOf(price, tokenTerms),
            access_kind: kind,
            access_days: days,
            updated_at: new Date().toISOString(),
        } satisfies Partial<Offer>);
        return Response.json(this.#servedOffer(offer));
    }

    #checkout(offer: Offer, params: Record<string, unknown>): Response {
        if (offer.status === 'archived') {
            return error(409, 'offer_archived', 'This offer is archived: it sells nothing more.');
        }
        if (offer.status === 'stopped') {
            return error(
                409,
                'offer_stopped',
                'This offer stopped with the plans of its access: it sells nothing more.',
            );
        }
        // Mesub-io/backend#813: the tier's paid purchases, every offer together.
        if (this.#purchaseCapReached()) {
            return error(
                409,
                'purchase_cap_reached',
                `This project took the ${this.#purchaseCap} paid purchases its tier allows. Nothing was opened, signed or sent.`,
            );
        }
        // Trimmed and lowercased, as Mesub's DTO reads them.
        const external_id = (params['external_id'] as string | undefined)?.trim() ?? null;
        const email = (params['email'] as string | undefined)?.trim().toLowerCase() ?? null;
        const success_url = (params['success_url'] as string | undefined) ?? null;
        const cancel_url = (params['cancel_url'] as string | undefined) ?? null;
        const customer = { external_id, email };
        const mine = this.#purchases.filter(
            (each) => each.purchase.offer_id === offer.id && sameCustomer(each.purchase, customer),
        );
        if (
            offer.access_kind === 'lifetime' &&
            mine.some((each) => each.purchase.status === 'paid')
        ) {
            return error(409, 'offer_already_paid', 'This customer already paid for this offer.');
        }
        // Mesub-io/backend#805, #818: no offer sells a customer the access they hold for life.
        if (
            this.#purchases.some(
                ({ purchase }) =>
                    purchase.status === 'paid' &&
                    purchase.access_kind === 'lifetime' &&
                    purchase.slug === offer.access.slug &&
                    sameCustomer(purchase, customer),
            )
        ) {
            return error(
                409,
                'lifetime_already_held',
                `This customer holds lifetime access to what this ${offer.access_kind === 'pass' ? 'pass' : 'offer'} grants. There is nothing to buy.`,
            );
        }
        const open = mine.find(
            (each) =>
                each.purchase.status === 'open' &&
                each.purchase.email === email &&
                each.success_url === success_url &&
                each.cancel_url === cancel_url &&
                // Mesub-io/backend#817: one opened before an edit of the offer keeps its terms.
                each.purchase.chain === offer.chain &&
                each.purchase.asset === offer.asset_id &&
                each.purchase.decimals === offer.decimals &&
                each.purchase.amount === offer.amount,
        );
        const held = open ?? this.#openPurchase(offer, external_id, email, success_url, cancel_url);
        this.#checkoutIds += 1;
        const checkout: Checkout = {
            url:
                this.#checkoutUrl?.(structuredClone(held.purchase)) ??
                `${CHECKOUT_BASE}/pay/chk_fake_${this.#checkoutIds}`,
            purchase: held.purchase,
        };

        return Response.json(checkout, { status: 201 });
    }

    #openPurchase(
        offer: Offer,
        external_id: string | null,
        email: string | null,
        success_url: string | null,
        cancel_url: string | null,
    ): HeldPurchase {
        this.#purchaseIds += 1;
        const held: HeldPurchase = {
            purchase: {
                id: `pur_fake_${this.#purchaseIds}`,
                status: 'open',
                offer_id: offer.id,
                slug: offer.access.slug,
                external_id,
                email,
                wallet: null,
                chain: offer.chain,
                asset: offer.asset_id,
                decimals: offer.decimals,
                amount: offer.amount,
                amount_to_merchant: null,
                tx_id: null,
                access_kind: offer.access_kind,
                access_until: null,
                paid_at: null,
                created_at: new Date().toISOString(),
            },
            days: offer.access_kind === 'pass' ? offer.access_days : null,
            success_url,
            cancel_url,
        };

        this.#purchases.push(held);
        return held;
    }

    /**
     * `GET /v1/purchases`, as Mesub-io/backend#800 serves it: paid ones by
     * default, newest first (a paid one by when it was paid, any other by
     * when it was opened), filtered and paged as Mesub's DTO reads them.
     */
    #purchaseList(query: Record<string, string>): Response {
        const { status = 'paid', offer, access, external_id, from, to } = query;
        const email = query['email']?.trim().toLowerCase();
        const after = query['starting_after'];
        const limit = query['limit'] === undefined ? 20 : limitOf(query['limit']);
        const problem =
            limit === null
                ? LIMIT_MESSAGE
                : !PURCHASE_FILTERS.includes(status)
                  ? `status is one of ${PURCHASE_FILTERS.join(', ')}`
                  : offer !== undefined && !RESOURCE_ID.test(offer)
                    ? 'offer must be an offer id'
                    : external_id !== undefined &&
                        (external_id.length < 1 || external_id.length > 255)
                      ? 'external_id must be between 1 and 255 characters'
                      : email !== undefined && (!EMAIL.test(email) || email.length > 254)
                        ? 'email must be an email address'
                        : from !== undefined && !isIsoDate(from)
                          ? 'from must be an ISO 8601 date'
                          : to !== undefined && !isIsoDate(to)
                            ? 'to must be an ISO 8601 date'
                            : after !== undefined && !RESOURCE_ID.test(after)
                              ? 'starting_after must be a purchase id'
                              : null;
        if (problem !== null) return error(400, 'invalid_request', [problem]);
        if (from !== undefined && to !== undefined && Date.parse(from) >= Date.parse(to)) {
            return error(400, 'invalid_request', 'from must be before to.');
        }

        const dateOf = (purchase: Purchase) =>
            status === 'paid' ? purchase.paid_at! : (purchase.paid_at ?? purchase.created_at);
        const all = this.#purchases
            .filter(({ purchase }) => status === 'all' || purchase.status === status)
            .filter(
                ({ purchase }) =>
                    (offer === undefined || purchase.offer_id === offer) &&
                    (access === undefined || purchase.slug === access) &&
                    (external_id === undefined || purchase.external_id === external_id) &&
                    (email === undefined || purchase.email === email) &&
                    (from === undefined || Date.parse(dateOf(purchase)) >= Date.parse(from)) &&
                    (to === undefined || Date.parse(dateOf(purchase)) < Date.parse(to)),
            )
            // Newest first; the later opened first on a tie.
            .map((held, index) => ({ held, index }))
            .sort(
                (a, b) =>
                    Date.parse(dateOf(b.held.purchase)) - Date.parse(dateOf(a.held.purchase)) ||
                    b.index - a.index,
            )
            .map(({ held }) => held);
        const start =
            after === undefined ? 0 : all.findIndex((each) => each.purchase.id === after) + 1;
        if (after !== undefined && start === 0) {
            return error(
                400,
                'invalid_request',
                'starting_after is not a purchase of yours in this list.',
            );
        }
        const rest = all.slice(start);
        const page: PurchaseList = {
            data: rest.slice(0, limit!).map((held) => this.#purchaseRecord(held)),
            has_more: rest.length > limit!,
        };

        return Response.json(page);
    }

    /** A purchase as `/v1/purchases` serves it, with its offer's name and token as they are now. */
    #purchaseRecord({ purchase }: HeldPurchase): PurchaseRecord {
        const offer = this.#offers.find((each) => each.id === purchase.offer_id);
        const token = offer?.token ?? null;
        const amountUsd =
            purchase.status === 'paid'
                ? usdOf(purchase.amount, { token, decimals: purchase.decimals })
                : null;

        return {
            ...structuredClone(purchase),
            offer_name: offer?.name ?? '',
            token,
            mint: offer?.mint ?? null,
            amount_usd: amountUsd,
            price_usd: amountUsd === null ? null : '1',
            priced_at: amountUsd === null ? null : purchase.paid_at,
            expires_at: new Date(Date.parse(purchase.created_at) + DAY_MS).toISOString(),
        };
    }

    /** `/v1/accesses` and one access by its slug. */
    #accessesRoute(method: string, path: string): Response {
        if (method === 'GET' && path === '/v1/accesses') {
            return Response.json({ accesses: this.#accessList() });
        }
        const slug = /^\/v1\/accesses\/([^/]+)$/.exec(path)?.[1];
        if (method !== 'GET' || slug === undefined) {
            return error(404, 'not_found', `Cannot ${method} ${path}`);
        }
        const found = this.#accessList().find((each) => each.slug === slug);
        if (found) return Response.json(found);
        // No `plans` given: every slug exists, as for a plan.
        if (this.#plans === null) {
            return Response.json(
                this.#servedAccess({
                    slug,
                    name: slug,
                    plans: new Set([slug]),
                    created_at: this.#bornAt,
                }),
            );
        }
        return error(404, 'access_not_found', `No access of yours under the slug ${slug}.`);
    }

    /** A plan's ladder, `GET /v1/plans/:slug/offer-variants`. */
    #offerVariants(slug: string): Response {
        const plan = this.#planOf(slug);
        if (!plan) return error(404, 'plan_not_found', `No plan of yours is named ${slug}.`);

        const access = [...this.#accesses.values()].find((each) => each.plans.has(slug)) ?? null;
        const variants = ladderOf(plan.period_hours).map((rung): OfferVariant => ({
            access_kind: rung.days === null ? 'lifetime' : 'pass',
            access_days: rung.days,
            name: variantName(plan.name, rung.days),
            amount:
                rung.periods === null
                    ? null
                    : (BigInt(plan.amount) * BigInt(rung.periods)).toString(),
            taken: access !== null && this.#sells(access.slug, rung.days),
        }));
        const answer: OfferVariants = {
            plan: plan.slug,
            period_hours: plan.period_hours,
            access: access && { slug: access.slug, name: access.name },
            token: termsOf(undefined, plan.mint)?.token ?? null,
            mint: plan.mint,
            decimals: plan.decimals,
            variants,
        };
        return Response.json(answer);
    }

    /** Whether that access already sells that rung: an offer of it not archived. */
    #sells(slug: string, days: number | null): boolean {
        return this.#offers.some(
            (offer) =>
                offer.access.slug === slug &&
                offer.status !== 'archived' &&
                (days === null
                    ? offer.access_kind === 'lifetime'
                    : offer.access_kind === 'pass' && offer.access_days === days),
        );
    }

    /** `POST /v1/plans/:slug/offers`: the variants, all or none. */
    #createPlanOffers(slug: string, body: unknown): Response {
        const invalid = invalidVariants(body);
        if (invalid) return invalid;
        const plan = this.#planOf(slug);
        if (!plan) return error(404, 'plan_not_found', `No plan of yours is named ${slug}.`);

        const { variants, payout_address } = body as {
            variants: Array<Record<string, unknown>>;
            payout_address?: string;
        };
        const ladder = ladderOf(plan.period_hours);
        const rungs = variants.map((variant) =>
            ladder.find(
                (rung) =>
                    (rung.days === null) === (variant['access_kind'] === 'lifetime') &&
                    rung.days === ((variant['access_days'] as number | undefined) ?? null),
            ),
        );
        if (rungs.some((rung) => rung === undefined)) {
            return error(
                400,
                'variant_not_on_ladder',
                `A plan billed every ${plan.period_hours} hours offers ${ladder.map((rung) => rungText(rung.days)).join(', ')}.`,
            );
        }
        if (new Set(rungs).size !== rungs.length) {
            return error(
                400,
                'invalid_request',
                'Each variant is a different rung: one appears twice.',
            );
        }
        const terms = variants.map((variant) =>
            variant['token'] === undefined && variant['mint'] === undefined
                ? termsOf(undefined, plan.mint)
                : termsOf(variant['token'] as string, variant['mint'] as string),
        );
        if (terms.some((each) => each === null)) return tokenNotOffered();
        const refused = this.#capRefusal(variants.length);
        if (refused) return refused;

        const access = [...this.#accesses.values()].find((each) => each.plans.has(slug)) ?? null;
        const taken = access && rungs.find((rung) => this.#sells(access.slug, rung!.days));
        if (access && taken) {
            return error(
                409,
                'variant_taken',
                `${access.name} already sells ${rungText(taken.days)}: archive that offer first, or edit it.`,
            );
        }

        // A plan in no access gets one, named after it and wearing its slug.
        const into = access ?? this.#accessFor(slug);
        into.plans.add(slug);
        const offers = variants.map((variant, at) =>
            this.#offer(into, terms[at]!, {
                ...variant,
                name: variant['name'] ?? variantName(plan.name, rungs[at]!.days),
                payout_address,
            }),
        );
        return Response.json(
            { offers: offers.map((offer) => this.#servedOffer(offer)) },
            { status: 201 },
        );
    }

    #access(query: Record<string, string>): Response {
        const invalid = invalidContact(query);
        if (invalid) return invalid;
        const asked = askedIn(query);
        if (!asked)
            return error(400, 'invalid_request', 'Name one of wallet, external_id or email.');

        const { plan } = query;
        const attempts = query['attempts'] === 'true';

        if (plan === undefined) {
            const plans = [...this.#answers.entries()]
                .filter(([key]) => key.startsWith(keyOf(asked, '')))
                .map(([, answer]) => withAttempts(this.#fresh(answer), attempts));
            // As Mesub: stale with the first yes that changes; a no would hold
            // the whole list to 10, so with no yes it is the list's own 10.
            const granted = plans.filter((answer) => answer.access);

            return Response.json({
                plans,
                revalidate_after: granted.length
                    ? Math.min(...granted.map((answer) => answer.revalidate_after))
                    : (this.#revalidateAfter ?? REVALIDATE_MIN_S),
            });
        }
        const held = this.#answers.get(keyOf(asked, plan));
        // An access's slug answers as a plan's, and so does one granted by a purchase.
        if (
            this.#plans &&
            !this.#plans.has(plan) &&
            !this.#accesses.has(plan) &&
            held?.source !== 'purchase'
        ) {
            return error(404, 'plan_not_found', `No plan under slug ${plan}`);
        }

        const answer = held ?? nothing(asked, plan);
        return Response.json(withAttempts(this.#fresh(answer), attempts));
    }

    #list(query: Record<string, string>): Response {
        const invalid = invalidContact(query);
        if (invalid) return invalid;
        const asked = askedIn(query);
        if (!asked)
            return error(400, 'invalid_request', 'Name one of wallet, external_id or email.');

        const limit = query['limit'] === undefined ? 20 : limitOf(query['limit']);
        if (limit === null) return error(400, 'invalid_request', [LIMIT_MESSAGE]);
        // About the slug, never the customer: a typo is no empty page.
        const { plan } = query;
        const known =
            plan === undefined ||
            !this.#plans ||
            this.#plans.has(plan) ||
            this.#subscriptions.some((s) => s.plan === plan);
        if (!known) return error(404, 'plan_not_found', `No plan of yours is named ${plan}.`);
        // Newest first. The cursor is a position among every subscription
        // held, whoever it is for, and one not held is a 400, as on Mesub.
        const all = [...this.#subscriptions].reverse();
        const after = query['starting_after'];
        const from = after === undefined ? 0 : all.findIndex((s) => s.id === after) + 1;
        if (after !== undefined && from === 0) {
            return error(400, 'invalid_request', 'starting_after is not a subscription of yours.');
        }
        const data = all
            .slice(from)
            // The comeback that replaced it stands for the customer (Mesub-io/backend#254).
            .filter((s) => s.status !== 'superseded')
            .filter((s) => s[asked.kind] === asked.value)
            .filter((s) => query['plan'] === undefined || s.plan === query['plan']);

        const page: ServerSubscriptionList = {
            data: data.slice(0, limit).map((s) => this.#view(s)),
            has_more: data.length > limit,
        };
        return Response.json(page);
    }

    /** The events Mesub serves now: within the window and from `available_since`, newest first. */
    #servedEvents(): MesubEvent[] {
        const floor = Math.max(Date.now() - EVENTS_WINDOW_MS, Date.parse(this.#eventsSince));

        return this.#events
            .filter((event) => Date.parse(event.created_at) >= floor)
            .sort(
                (a, b) =>
                    Date.parse(b.created_at) - Date.parse(a.created_at) ||
                    // Within a millisecond, by `sequence`, highest first, as Mesub.
                    (b.sequence ?? 0) - (a.sequence ?? 0) ||
                    (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
            );
    }

    #eventList(query: Record<string, string>): Response {
        const { type, subscription, starting_after: after } = query;
        const limit = Number(query['limit'] ?? EVENTS_LIMIT);
        const reasons = [
            !Number.isInteger(limit) || limit < 1 || limit > EVENTS_LIMIT_MAX
                ? `limit must be a whole number from 1 to ${EVENTS_LIMIT_MAX}`
                : null,
            type !== undefined && !EVENT_TYPES.includes(type as EventType)
                ? `type is one of ${EVENT_TYPES.join(', ')}`
                : null,
            subscription !== undefined && !RESOURCE_ID.test(subscription)
                ? 'subscription must be a subscription id'
                : null,
            after !== undefined && !RESOURCE_ID.test(after)
                ? 'starting_after must be an event id'
                : null,
        ].filter((reason): reason is string => reason !== null);
        if (reasons.length) return error(400, 'invalid_request', reasons);

        // The cursor is a position among every event served, whatever the filters.
        const all = this.#servedEvents();
        const from = after === undefined ? 0 : all.findIndex((each) => each.id === after) + 1;
        if (after !== undefined && from === 0) {
            return error(400, 'invalid_request', 'starting_after is not an event of yours.');
        }
        const data = all
            .slice(from)
            .filter((each) => type === undefined || each.type === type)
            .filter((each) => subscription === undefined || each.data.id === subscription);

        const page: EventList = {
            data: data.slice(0, limit),
            has_more: data.length > limit,
            available_since: this.#eventsSince,
        };
        return Response.json(page);
    }

    #attemptsOf(subscription: ServerSubscription, query: Record<string, string>): Response {
        const all = this.#attempts.get(subscription.id) ?? [];
        const limit = Number(query['limit'] ?? 20);
        const after = query['starting_after'];
        const from = after === undefined ? 0 : all.findIndex((each) => each.id === after) + 1;

        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
            return error(400, 'invalid_request', 'limit must be a whole number from 1 to 100');
        }
        if (after !== undefined && from === 0) {
            return error(
                400,
                'invalid_request',
                'starting_after is not an attempt of this subscription.',
            );
        }

        const paid = all.filter((each) => each.outcome === 'paid');
        const page: SubscriptionAttemptList = {
            data: all.slice(from, from + limit),
            has_more: all.length > from + limit,
            // Over every attempt, not the page; an amount that is no whole number counts for 0.
            paid: {
                count: paid.length,
                amount: paid
                    .reduce(
                        (sum, each) => sum + (/^\d+$/.test(each.amount) ? BigInt(each.amount) : 0n),
                        0n,
                    )
                    .toString(),
            },
        };
        return Response.json(page);
    }

    /** Mesub's 409 for a plan that takes nobody new: closed to newcomers, or past its end. */
    #planRefusal(slug: string | null): Response | null {
        if (this.#planList.find((each) => each.slug === slug)?.status === 'sunset') {
            return error(409, 'plan_sunset', 'This plan no longer takes new subscribers.');
        }

        return this.#over(slug) ? error(409, 'plan_ended', 'This plan has ended.') : null;
    }

    /**
     * Mesub's 409 for a customer who bought that access for life: a
     * subscription would sell them what they own. Known by `external_id` only.
     */
    #lifetimeRefusal(slug: string | null, externalId: string | null): Response | null {
        const held =
            externalId !== null &&
            this.#purchases.some(
                ({ purchase }) =>
                    purchase.status === 'paid' &&
                    purchase.access_kind === 'lifetime' &&
                    purchase.slug === slug &&
                    purchase.external_id === externalId,
            );

        return held
            ? error(
                  409,
                  'lifetime_access_held',
                  'This customer holds lifetime access to what this plan grants. There is nothing to subscribe to.',
              )
            : null;
    }

    /**
     * The free trial a subscribe to that plan from that wallet gets, in days:
     * the one asked for (0 for none), else the plan's, but none for a customer
     * who had a subscription to it before, closed since or not, on this wallet
     * or on another of the same `external_id`. None either over a subscription
     * the wallet comes back over, which `#create` refuses to one that asks.
     */
    #trialOf(
        customer: Pick<ServerSubscription, 'plan' | 'wallet' | 'external_id'>,
        asked: number | undefined,
    ): number | null {
        if (asked !== undefined) return asked || null;
        const days = this.#planList.find((each) => each.slug === customer.plan)?.trial_days ?? null;
        const comesBack = this.#ofCustomer(customer).some((s) => s.confirmed_at !== null);

        return days === 0 || comesBack ? null : days;
    }

    /** Whether the merchant's stop of that subscription still keeps its customer out. */
    #keepsOut(row: ServerSubscription): boolean {
        return byMerchant(row) && !row.reopened_at && !this.#letBack.has(row.id);
    }

    /** The subscriptions of that customer to that plan: this wallet's, and the same `external_id`'s. */
    #ofCustomer({
        plan,
        wallet,
        external_id,
    }: Pick<ServerSubscription, 'plan' | 'wallet' | 'external_id'>): ServerSubscription[] {
        return this.#subscriptions.filter(
            (s) =>
                s.plan === plan &&
                (s.wallet === wallet || (external_id !== null && s.external_id === external_id)),
        );
    }

    /**
     * What a wallet let back goes on with, over the subscription its merchant
     * stopped: the end of the period it paid for or of its free trial, when
     * that is ahead. Null when coming back is paid for, and while the stop
     * stands, unless this checkout lifts it (`reopened`).
     */
    #heldUntil(
        checkout: Pick<ServerSubscription, 'plan' | 'wallet'>,
        reopened: boolean,
    ): string | null {
        const previous = this.#comebackOver(checkout);
        if (!previous || !byMerchant(previous)) return null;
        if (!reopened && this.#keepsOut(previous)) return null;
        const until = dueAt(previous);

        return isPast(until) ? null : until;
    }

    /** The subscription a checkout from that wallet replaces, if any. */
    #comebackOver({ plan, wallet }: Pick<ServerSubscription, 'plan' | 'wallet'>) {
        return this.#subscriptions.find(
            (s) => s.plan === plan && s.wallet === wallet && isComebackOver(this.#view(s)),
        );
    }

    /** Mesub's 409 for a wallet with no account for the plan's token, whether it pays now or not. */
    #balanceRefusal({ plan, wallet }: Pick<ServerSubscription, 'plan' | 'wallet'>, free: boolean) {
        if (!this.#noTokenAccount.has(wallet)) return null;
        const price = this.#planOf(plan ?? '')?.amount_display ?? '9.99';

        return error(
            409,
            'insufficient_balance',
            free
                ? "This wallet has no account for this plan's token yet, so its free trial cannot start. Receive any amount of that token in this wallet, then try again."
                : `You need ${price} to pay the first period, and this wallet holds 0.`,
        );
    }

    /** What `create` and `transaction` hand out for that checkout. */
    #handOut(checkout: ServerSubscription): Response {
        return Response.json(
            handedOut(
                checkout,
                this.#declinedOf(checkout),
                this.#heldUntil(checkout, this.#reopened.has(checkout.id)),
            ),
            { status: 201 },
        );
    }

    #create(body: unknown, headers: Headers): Response {
        const { plan, wallet, email, external_id, trial_days, reopen } = (body ?? {}) as Record<
            string,
            unknown
        >;

        if (typeof plan !== 'string' || typeof wallet !== 'string') {
            return error(400, 'invalid_request', 'plan and wallet are required.');
        }
        const invalid = invalidContact({ wallet, email }) ?? invalidDecision(trial_days, reopen);
        if (invalid) return invalid;
        const asked = trial_days as number | undefined;
        if (this.#plans && !this.#plans.has(plan)) {
            return error(404, 'plan_not_found', `No plan under slug ${plan}`);
        }

        const closed = this.#planRefusal(plan);
        if (closed) return closed;

        const given = {
            email: typeof email === 'string' ? email.trim().toLowerCase() : null,
            external_id: typeof external_id === 'string' ? external_id.trim() : null,
        };
        const held = this.#subscriptions.filter((s) => s.plan === plan && s.wallet === wallet);
        // A wallet coming back is the same customer: what the call leaves out
        // is kept from the subscription it comes back over.
        const previous = this.#comebackOver({ plan, wallet });
        const contact = {
            email: given.email ?? previous?.email ?? null,
            external_id: given.external_id ?? previous?.external_id ?? null,
        };
        const trialDays = previous
            ? null
            : this.#trialOf({ plan, wallet, external_id: contact.external_id }, asked);
        const keepsOut = (s: ServerSubscription) => reopen !== true && this.#keepsOut(s);
        // The merchant's stop holds for the wallet, and for the same `external_id` on another one.
        const stopped = this.#subscriptions.some(
            (s) =>
                s.plan === plan &&
                contact.external_id !== null &&
                s.external_id === contact.external_id &&
                keepsOut(s),
        );
        const refusal =
            liveRefusal(
                held.map((s) => this.#view(s)),
                holderOf(given),
                keepsOut,
            ) ??
            (stopped ? stoppedByMerchant() : null) ??
            (previous ? null : paidAhead(held)) ??
            this.#lifetimeRefusal(plan, contact.external_id) ??
            (previous && asked ? trialNotAvailable() : null) ??
            trialTooLong(trialDays) ??
            trialRefusal(trialDays, headers) ??
            this.#balanceRefusal(
                { plan, wallet },
                trialDays !== null || this.#heldUntil({ plan, wallet }, reopen === true) !== null,
            );
        if (refusal) return refusal;

        // One checkout per customer on a wallet, as Mesub keeps them: the same
        // customer gets its own back, another one never does.
        const waiting = held.find(
            (s) => s.status === 'pending' && holderOf(s) === holderOf(contact),
        );
        if (waiting && contact.email !== null) waiting.email = contact.email;
        if (waiting) waiting.trial_days = trialDays;

        const subscription =
            waiting ??
            this.addSubscription({
                plan,
                wallet,
                ...contact,
                status: 'pending',
                access: false,
                payment_status: 'none',
                current_period_start: null,
                confirmed_at: null,
                trial_days: trialDays,
            });
        if (reopen === true) this.#reopened.add(subscription.id);
        this.#answerCheckout(subscription);

        return this.#handOut(subscription);
    }

    /**
     * A fresh transaction for a subscription still pending, with the same
     * terms message as `create` gave it: a signature held stays good. Refused
     * as Mesub refuses it otherwise.
     */
    #transaction(subscription: ServerSubscription, headers: Headers): Response {
        if (subscription.status !== 'pending') {
            return error(409, 'not_awaiting_signature', 'That subscription awaits no signature.');
        }
        const refusal =
            this.#planRefusal(subscription.plan) ??
            this.#lifetimeRefusal(subscription.plan, subscription.external_id) ??
            liveRefusal(
                this.#subscriptions
                    .filter((s) => s.plan === subscription.plan && s.wallet === subscription.wallet)
                    .map((s) => this.#view(s)),
                holderOf(subscription),
                (s) => !this.#reopened.has(subscription.id) && this.#keepsOut(s),
            ) ??
            trialRefusal(subscription.trial_days, headers) ??
            this.#balanceRefusal(
                subscription,
                subscription.trial_days !== null ||
                    this.#heldUntil(subscription, this.#reopened.has(subscription.id)) !== null,
            );
        if (refusal) return refusal;

        return this.#handOut(subscription);
    }

    /**
     * Lands at once: the subscription turns active, or `trialing` on a plan
     * with `trial_days`, nothing being paid then, replacing the one its
     * wallet comes back over (`superseded`), and its customer is granted
     * the plan. The other checkouts waiting on that wallet expire, as on Mesub.
     * One opened with `reopen: true` lifts the merchant's stops of its
     * customer. Let back by it or by `reopen(id)`, they go on with what they
     * held, nothing paid, while that is not over.
     */
    #submit(subscription: ServerSubscription): Response {
        if (subscription.status !== 'pending') {
            return error(409, 'not_awaiting_signature', 'That subscription awaits no signature.');
        }
        // Read again at the submit: the plan may have closed, or the customer
        // bought it for life, since the create.
        const refusal =
            this.#planRefusal(subscription.plan) ??
            this.#lifetimeRefusal(subscription.plan, subscription.external_id);
        if (refusal) return refusal;
        for (const other of this.#subscriptions) {
            const beside = other.plan === subscription.plan && other.wallet === subscription.wallet;
            if (beside && other !== subscription && other.status === 'pending') {
                other.status = 'expired';
                this.#forgetCheckout(other);
            }
        }

        const previous = this.#comebackOver(subscription);
        // Read before the row it is read off is replaced.
        const goesOn = this.#heldUntil(subscription, this.#reopened.has(subscription.id));
        const kept = goesOn === null ? null : { ...previous! };
        // They are back: every stop that let them is used.
        this.#reopened.delete(subscription.id);
        for (const each of this.#ofCustomer(subscription)) {
            if (!byMerchant(each)) continue;
            each.reopened_at = null;
            this.#letBack.add(each.id);
        }
        const now = new Date();
        if (previous) {
            const { access } = this.#view(previous);
            const over = {
                status: 'superseded',
                stop_reason: null,
                closable: false,
                closable_from: null,
            } as const;
            Object.assign(previous, over);
            this.#answer(previous, over);
            // The access goes from one to the other: an event for each, on one date.
            Object.assign(previous, { access: false, access_until: null });
            this.#raise(null, previous, access, {}, now.toISOString());
        }

        const trialDays = kept && trialUnpaid(kept) ? kept.trial_days : subscription.trial_days;
        const trialing = kept ? trialUnpaid(kept) : trialDays !== null;
        const end =
            goesOn ??
            new Date(
                now.getTime() + (trialing ? (trialDays ?? 0) * DAY_MS : PERIOD_MS),
            ).toISOString();
        const state = {
            status: trialing ? 'trialing' : 'active',
            payment_status: trialing ? 'none' : 'paid',
            trial_ends_at: trialing ? end : null,
            trial_days: trialDays,
            // The period paid for: none until the trial's first payment.
            current_period_end: trialing ? null : end,
        } as const;
        // A plan that ends inside the period: access to its end, and no second charge.
        const dates = bounded(
            { access: true, access_until: end, next_charge_at: end, next_retry_at: null },
            this.#endOf(subscription.plan),
        );
        Object.assign(subscription, {
            ...state,
            current_period_start: trialing
                ? null
                : (kept?.current_period_start ?? now.toISOString()),
            confirmed_at: now.toISOString(),
            deposit: this.#depositOf({ ...state, confirmed_at: now.toISOString() }),
            ...dates,
        } satisfies Partial<ServerSubscription>);

        const plan = subscription.plan ?? '';
        const fields: FakeAccess = {
            ...state,
            wallet: subscription.wallet,
            subscription_id: subscription.id,
            subscribed_since: now.toISOString(),
            first_subscribed_at: now.toISOString(),
            access_until: dates.access_until,
            next_charge_at: dates.next_charge_at,
        };
        this.grant({ wallet: subscription.wallet }, plan, fields);
        if (subscription.external_id) {
            this.grant({ external_id: subscription.external_id }, plan, fields);
        }
        if (subscription.email) this.grant({ email: subscription.email }, plan, fields);
        // Pending, it granted nothing. What it paid, as Mesub-io/backend#509 tells it.
        const terms = this.#planList.find((each) => each.slug === subscription.plan);
        const first_payment = {
            amount: terms?.amount ?? '9990000',
            mint: terms?.mint ?? USDC,
            signature: 'fake_signature',
        };
        const created = {
            ...(previous && { previous_id: previous.id }),
            first_payment: trialing || kept ? null : first_payment,
            ...(trialing && { trial_ends_at: end }),
        };
        this.#raise('subscription.created', subscription, false, created, now.toISOString());

        return Response.json({ subscription: this.#view(subscription) }, { status: 201 });
    }

    /**
     * A hand retry, refused as Mesub's `RetryNowService` refuses it from what
     * the fake holds, in its order: a parked late seat, a row not late, a
     * plan past its end, the wait since the last one (by `tier`, with
     * `Retry-After`), and on Free a `retry_deadline` passed or the three
     * retries spent. Taken, it pulls nothing and the row stays `unpaid`: the
     * fake counts it as one more that failed. What only the chain or a race
     * decides (`insufficient_balance`, `retry_cannot_succeed`,
     * `pull_running`, `subscription_changed`) is answered with `fail()`.
     */
    #retry(subscription: ServerSubscription): Response {
        if (subscription.status === 'unpaid' && subscription.paused) {
            return error(
                409,
                'subscription_paused',
                "This subscription is paused over the merchant's tier limit, so it cannot be retried.",
            );
        }
        if (subscription.status !== 'unpaid') {
            return error(
                409,
                'subscription_not_late',
                'This subscription is not behind on its payment.',
            );
        }
        if (this.#over(subscription.plan)) {
            return error(
                409,
                'plan_ended',
                'This plan has ended, so this payment can no longer be collected.',
            );
        }

        const now = Date.now();
        const free = this.#tier === 'free';
        const fired = this.#handRetries.get(subscription.id) ?? { count: 0, at: 0 };
        const openAt =
            fired.count === 0
                ? 0
                : fired.at +
                  (free ? FREE_RETRY_WAIT_MS : PAID_RETRY_WAIT_MS * 2 ** (fired.count - 1));
        if (openAt > now) {
            const minutes = Math.ceil((openAt - now) / 60_000);
            return error(
                409,
                'retry_too_soon',
                `Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
                { retryAfter: Math.ceil((openAt - now) / 1000) },
            );
        }
        if (free) {
            const deadline = subscription.retry_deadline;
            if (deadline !== null && Date.parse(deadline) <= now) {
                return error(
                    409,
                    'retry_deadline_passed',
                    'The missed period ends too soon to retry.',
                );
            }
            if (fired.count >= FREE_HAND_RETRIES) {
                return error(409, 'retries_spent', 'This subscription has no retries left.');
            }
        }

        this.#handRetries.set(subscription.id, { count: fired.count + 1, at: now });
        return Response.json(this.#view(subscription), { status: 202 });
    }

    /**
     * The merchant stops that subscriber: `stopped`, or still `cancelled`,
     * with the access ended at once or left to the end of what they hold, and
     * their open checkouts of the plan expired. Asked again, it only brings
     * that end forward. What a charge under way
     * decides (`pull_running`) is answered with `fail()`.
     */
    #stop(subscription: ServerSubscription, body: unknown): Response {
        const { access: asked } = (body ?? {}) as Record<string, unknown>;
        if (asked !== 'now' && asked !== 'period_end') {
            return error(400, 'invalid_request', ['access must be one of now, period_end']);
        }
        const before = this.#view(subscription);
        const refusal = stopRefusal(before, this.#over(subscription.plan));
        // Over, but its customer was let back: that alone is taken back.
        if (refusal && !(byMerchant(subscription) && subscription.reopened_at)) return refusal;
        // Let back before, and not back yet: kept out again, this one and theirs.
        for (const each of this.#ofCustomer(subscription)) each.reopened_at = null;
        if (refusal) return Response.json({ subscription: this.#view(subscription), cut: null });

        const now = new Date().toISOString();
        const again = subscription.stop_reason === 'merchant';
        const cancelled = subscription.status === 'cancelled';
        const left = before.access ? before.access_until : now;
        const held = again
            ? (this.#stops.get(subscription.id) ?? left)
            : cancelled
              ? left
              : dueAt(subscription);
        const until = asked === 'now' || held === null || isPast(held) ? now : held;
        const ended = soonest(until, again ? held : null)!;
        this.#stops.set(subscription.id, ended);
        this.#letBack.delete(subscription.id);

        const access = !isPast(ended);
        const trial = trialUnpaid(subscription);
        const state = {
            stop_reason: 'merchant',
            access,
            access_until: access ? ended : null,
            ...(cancelled
                ? { resume_until: null }
                : { status: 'stopped' as const, paused: false, payment_status: 'none' as const }),
            ...NO_BLOCK,
            next_charge_at: null,
            next_retry_at: null,
            retry_deadline: null,
        } as const;
        Object.assign(subscription, {
            ...state,
            ...NO_RETRY,
        } satisfies Partial<ServerSubscription>);
        this.#answer(subscription, state);
        if (!again) {
            this.#raise('subscription.stopped', subscription, before.access, {
                reason: 'merchant',
            });
            if (trial && !cancelled) {
                const reason = { reason: 'merchant' };
                this.#raise('subscription.trial_not_converted', subscription, access, reason);
            }
        }
        this.#expireCheckoutsOf(subscription);

        const end = soonest(dueAt(subscription), this.#endOf(subscription.plan));
        const cut: StopResult['cut'] =
            end !== null && Date.parse(end) > Date.parse(ended)
                ? { kind: trial ? 'trial' : 'paid', from: ended, until: end }
                : null;
        return Response.json({ subscription: this.#view(subscription), cut });
    }

    /**
     * The merchant lets the customer of a subscription they stopped come back:
     * every stop that keeps them out of the plan is lifted, and nothing else
     * moves. Asked again, the same answer.
     */
    #reopen(subscription: ServerSubscription): Response {
        if (!byMerchant(subscription)) {
            return error(409, 'subscription_not_stopped', notStopped(subscription));
        }
        const theirs = this.#ofCustomer(subscription);
        const now = new Date().toISOString();
        for (const each of theirs) if (this.#keepsOut(each)) each.reopened_at = now;

        const result: ReopenResult = {
            subscription: this.#view(subscription),
            reopened: theirs.filter((each) => byMerchant(each) && each.reopened_at).length,
        };
        return Response.json(result);
    }

    /** Ends the checkouts open on that plan for that wallet, or that `external_id` on any. */
    #expireCheckoutsOf(subscription: ServerSubscription): void {
        for (const each of this.#ofCustomer(subscription)) {
            if (each.status !== 'pending') continue;
            each.status = 'expired';
            this.#forgetCheckout(each);
            this.#raise('subscription.expired', each, false);
        }
    }

    /** The transaction of a cancel, resume or close, or Mesub's refusal of it. */
    #build(action: FakeAction, subscription: ServerSubscription): Response {
        if (
            action === 'resume' &&
            subscription.status === 'cancelled' &&
            byMerchant(subscription) &&
            !this.#keepsOut(subscription)
        ) {
            return error(
                409,
                'subscription_stopped',
                'The merchant lets you come back to this plan. Choose Subscribe: this subscription was stopped, so it cannot be resumed.',
            );
        }
        const refusal = refusalOf(
            action,
            subscription,
            this.#gone.has(subscription.id),
            this.#expiries.get(subscription.id),
        );
        if (refusal) return refusal;

        const built = this.#built.get(subscription.id) ?? new Set();
        this.#built.set(subscription.id, built.add(action));

        // Mesub-io/backend#742: what Mesub answers when it paid the deposit and pays the fee.
        // Otherwise the wallet pays both, as on a free trial, and Mesub still says so.
        const signsFirst = this.#signsFirst && !hadTrial(subscription);
        const answer: WalletTransaction = {
            transaction: btoa(`fake ${action} transaction`),
            last_valid_block_height: '0',
            transaction_expires_at: expiresAt(),
            fee_paid_by: signsFirst ? 'mesub' : 'wallet',
            deposit: signsFirst
                ? { paid_by: 'mesub', comes_back_to: 'mesub' }
                : (subscription.deposit ?? { paid_by: 'wallet', comes_back_to: 'wallet' }),
            ...(signsFirst && { signs_first: 'wallet' as const }),
            ...(signsFirst &&
                action === 'resume' && {
                    token_fee: {
                        amount: '10000',
                        mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
                        symbol: 'USDC',
                        decimals: 6,
                    },
                }),
        };
        if (signsFirst) this.#signedFirst.add(`${subscription.id} ${action}`);
        return Response.json(answer, { status: 201 });
    }

    /**
     * The transaction the wallet signed first, sent by Mesub: settled as a
     * confirm, and only for a build that answered `signs_first`.
     */
    #submitSigned(action: FakeAction, subscription: ServerSubscription, body: unknown): Response {
        const { transaction } = (body ?? {}) as Record<string, unknown>;

        if (typeof transaction !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(transaction)) {
            return error(400, 'invalid_request', ['transaction must be base64']);
        }
        if (!this.#signedFirst.has(`${subscription.id} ${action}`)) {
            return error(
                409,
                'transaction_not_built',
                `No ${action} transaction was built to be signed first. Ask for a new one.`,
            );
        }
        // Settled as its confirm settles it, under the id Mesub's fee payer gives it.
        return this.#confirm(action, subscription, { signature: `fake-${action}-submit` });
    }

    /** Lands at once: the subscription moves, and so do its customer's access answers. */
    #confirm(action: FakeAction, subscription: ServerSubscription, body: unknown): Response {
        const { signature } = (body ?? {}) as Record<string, unknown>;

        if (typeof signature !== 'string' || signature === '') {
            return error(400, 'invalid_request', 'signature must be a transaction signature.');
        }
        const gone = this.#gone.has(subscription.id);
        // One ended with its plan is ended before its close and after it (#344).
        const done =
            (subscription.status === DONE[action] && !(endedWithPlan(subscription) && !gone)) ||
            (action === 'resume' && subscription.status === 'trialing');
        const expiry = this.#expiries.get(subscription.id);
        const refusal = done ? null : refusalOf(action, subscription, gone, expiry);
        if (refusal) return refusal;
        if (!this.#built.get(subscription.id)?.has(action)) {
            return error(400, 'nothing_to_confirm', 'There is no transaction to confirm yet.');
        }
        // Confirmed already: answered with the row, as Mesub does.
        if (done) return Response.json({ subscription: this.#view(subscription) }, { status: 201 });
        // What was built for another action is spent.
        this.#built.set(subscription.id, new Set([action]));
        const before = this.#view(subscription).access;

        const now = new Date().toISOString();
        const end = subscription.current_period_end;
        // The merchant's stop outlives a cancel and a close: no way back over it.
        const stop_reason = subscription.stop_reason === 'merchant' ? 'merchant' : null;

        if (action === 'close' && endedWithPlan(subscription)) {
            // As Mesub's confirmClose: its account is gone, and the row stays
            // ended with the reason it ended for. Nothing ends twice.
            this.#gone.add(subscription.id);
            this.#answer(subscription, {});
            return Response.json({ subscription: this.#view(subscription) }, { status: 201 });
        }
        if (action === 'cancel') {
            // Behind on a payment, it keeps no access, and the missed period is
            // never collected: it closes once the period on chain is over.
            const behind =
                stop_reason === null && ['unpaid', 'stopped'].includes(subscription.status);
            if (behind) {
                Object.assign(subscription, {
                    access: false,
                    payment_status: 'none',
                    access_until: null,
                } satisfies Partial<ServerSubscription>);
            }
            // Paid up, it keeps its access to the end of the period.
            Object.assign(subscription, {
                status: 'cancelled',
                stop_reason,
                ...NO_BLOCK,
                next_charge_at: null,
                next_retry_at: null,
                retry_deadline: null,
                next_retry_number: null,
                retries_allowed: null,
                access_until: subscription.access ? (subscription.access_until ?? end) : null,
            } satisfies Partial<ServerSubscription>);
            const closes = behind
                ? periodEndAfter(subscription, Date.now())
                : closesAfter(subscription, Date.now());
            if (closes !== null) this.#expiries.set(subscription.id, closes);
            const resume_until = resumeLimit(subscription, Date.now());
            subscription.resume_until = resume_until;
            this.#answer(subscription, {
                status: 'cancelled',
                stop_reason,
                ...NO_BLOCK,
                ...(behind && { access: false, payment_status: 'none' as const }),
                // The access a cancellation keeps, also where no grant dated it.
                access_until: subscription.access_until,
                resume_until,
                cancelled_at: now,
                next_charge_at: null,
                next_retry_at: null,
                retry_deadline: null,
            });
        } else if (action === 'resume') {
            const status = trialUnpaid(subscription) ? 'trialing' : 'active';
            // None on a parked seat, which comes back with the tier, not with this.
            const next_charge_at = subscription.paused ? null : dueAt(subscription);
            Object.assign(subscription, {
                status,
                next_charge_at,
            } satisfies Partial<ServerSubscription>);
            delete subscription.resume_until;
            this.#expiries.delete(subscription.id);
            this.#answer(subscription, { status, cancelled_at: null, next_charge_at });
        } else {
            Object.assign(subscription, {
                status: 'ended',
                end_reason: 'closed',
                stop_reason,
                ...NO_BLOCK,
                access: false,
                payment_status: 'none',
                access_until: null,
                next_charge_at: null,
                next_retry_at: null,
                retry_deadline: null,
                next_retry_number: null,
                retries_allowed: null,
            } satisfies Partial<ServerSubscription>);
            this.#answer(subscription, {
                access: false,
                status: 'ended',
                end_reason: 'closed',
                stop_reason,
                ...NO_BLOCK,
                payment_status: 'none',
                access_until: null,
                next_charge_at: null,
                next_retry_at: null,
                retry_deadline: null,
            });
        }
        this.#raise(EVENT_OF[action], subscription, before);

        return Response.json({ subscription: this.#view(subscription) }, { status: 201 });
    }

    /** Each way `/v1/access` is asked about a subscription's customer. */
    #customersOf(subscription: ServerSubscription): Customer[] {
        const { wallet, external_id, email } = subscription;

        return [
            { wallet },
            ...(external_id ? [{ external_id }] : []),
            ...(email ? [{ email }] : []),
        ];
    }

    /**
     * An open checkout answers for its customer, `pending`, over anything but
     * a subscription that runs. What a purchase grants stays.
     */
    #answerCheckout(subscription: ServerSubscription): void {
        const plan = subscription.plan ?? '';

        for (const customer of this.#customersOf(subscription)) {
            const asked = customerOf(customer);
            const key = keyOf(asked, plan);
            const before = this.#answers.get(key);
            if (before && RUNNING.has(before.status)) continue;

            if (before?.status !== 'pending') this.#beforeCheckout.set(key, before);
            this.setAccess(customer, plan, {
                ...nothing(asked, plan),
                wallet: subscription.wallet,
                subscription_id: subscription.id,
                status: 'pending',
                trial_days: subscription.trial_days,
                ...(before && purchasedOf(before)),
            });
        }
    }

    /** An expired checkout answers for nobody: each customer is answered as before it. */
    #forgetCheckout(subscription: ServerSubscription): void {
        const plan = subscription.plan ?? '';

        for (const customer of this.#customersOf(subscription)) {
            const asked = customerOf(customer);
            const key = keyOf(asked, plan);
            const answer = this.#answers.get(key);
            if (answer?.subscription_id !== subscription.id) continue;

            const before = this.#beforeCheckout.get(key) ?? nothing(asked, plan);
            this.#answers.set(key, { ...before, ...purchasedOf(answer) });
        }
    }

    /**
     * Changes what `/v1/access` answers a subscription's customer, by wallet,
     * external id and email, on top of what each was answered before. What
     * they bought stays, whatever becomes of the subscription.
     */
    #answer(subscription: ServerSubscription, fields: FakeAccess): void {
        const plan = subscription.plan ?? '';

        for (const customer of this.#customersOf(subscription)) {
            const key = keyOf(customerOf(customer), plan);
            const before = this.#answers.get(key);

            this.setAccess(customer, plan, {
                wallet: subscription.wallet,
                access: subscription.access,
                payment_status: subscription.payment_status,
                ...before,
                subscription_id: subscription.id,
                // A row whose close landed has nothing left to close; any
                // other is worked out when served.
                ...(this.#gone.has(subscription.id) && { closable: false, closable_from: null }),
                ...fields,
            });
            const after = this.#answers.get(key)!;
            this.#answers.set(key, this.#withPurchase(key, before, after));
        }
    }

    /**
     * `after`, what a change to a subscription leaves of the answer `before`
     * under that key, with the access its customer bought: the one `before`
     * was answered on, else a paid purchase that reaches further.
     */
    #withPurchase(key: string, before: Held | undefined, after: Held): Held {
        // No access before, as a test may have said with `deny`: none comes back.
        if (!before?.access) return after;
        if (before.source === 'purchase') return { ...after, ...purchasedOf(before) };
        const now = new Date().toISOString();
        const bought = this.#purchases
            .map(({ purchase }) => purchase)
            .filter((purchase) => holdsAt(purchase, now) && keyOfBuyer(purchase) === key)
            .map(({ access_until }) => access_until);
        if (bought.length === 0) return after;

        const until = bought.includes(null)
            ? null
            : bought.reduce((last, each) => (Date.parse(each!) > Date.parse(last!) ? each : last));
        const further =
            after.access &&
            until !== null &&
            (after.access_until === null || Date.parse(after.access_until) >= Date.parse(until));

        return further
            ? after
            : { ...after, access: true, source: 'purchase', access_until: until };
    }
}

/**
 * How long Mesub keeps an answer fresh, as the back's `AccessService` works
 * it out: 10 s for a no, which a subscribe may lift any second; for a yes,
 * until the first moment it changes on its own (the next retry, else the
 * next charge, else a cancellation's or a parked period's end; the plan's
 * end; a blocked row's `access_until`), from 10 s to 300 s, and 300 with
 * none ahead.
 */
function revalidateAfter(answer: Omit<AccessAnswer, 'revalidate_after'>, planEnd: string | null) {
    if (!answer.access) return REVALIDATE_MIN_S;

    const next = soonest(
        answer.next_retry_at ??
            answer.next_charge_at ??
            soonest(
                answer.paused ? answer.current_period_end : null,
                answer.status === 'cancelled' ? answer.access_until : null,
                answer.source === 'purchase' ? answer.access_until : null,
            ),
        planEnd,
        answer.blocked_since === null ? null : answer.access_until,
    );
    if (next === null) return REVALIDATE_MAX_S;

    const seconds = Math.floor((Date.parse(next) - Date.now()) / 1000);
    return Math.min(REVALIDATE_MAX_S, Math.max(REVALIDATE_MIN_S, seconds));
}

/** The earliest of these dates, null when none is given. */
function soonest(...dates: Array<string | null>): string | null {
    return dates.reduce<string | null>(
        (first, date) =>
            date === null || (first !== null && Date.parse(first) <= Date.parse(date))
                ? first
                : date,
        null,
    );
}

/** What an access answer and a subscription both say of access and of the pulls ahead. */
type Dated = Pick<AccessAnswer, 'access' | 'access_until' | 'next_charge_at' | 'next_retry_at'>;

/**
 * A row as Mesub serves it on a plan that ends at `end`: no access from the
 * end on, whatever its status, and before it no `access_until` later than
 * the end and no pull dated at or after it. The real margin (a pull due in
 * the two minutes before the end is not served either) is left out.
 */
function bounded<T extends Dated>(row: T, end: string | null): T {
    if (end === null || !row.access) return row;

    const at = Date.parse(end);
    const none = { next_charge_at: null, next_retry_at: null };
    if (at <= Date.now()) return { ...row, ...none, access: false, access_until: null };

    const ahead = (date: string | null) => (date !== null && Date.parse(date) < at ? date : null);

    return {
        ...row,
        access_until:
            row.access_until !== null && Date.parse(row.access_until) > at ? end : row.access_until,
        next_charge_at: ahead(row.next_charge_at),
        next_retry_at: ahead(row.next_retry_at),
    };
}

/** What a row of that status reads as on Mesub, dated from `now`, ms. */
type StatusDates = Pick<
    ServerSubscription,
    | 'access'
    | 'payment_status'
    | 'current_period_start'
    | 'current_period_end'
    | 'next_charge_at'
    | 'access_until'
> &
    Partial<ServerSubscription>;

/**
 * The fields Mesub serves a row of that status with: a period that runs 30
 * days from now on a running or cancelled one, a period just over on a late,
 * stopped or ended one, and none on a checkout. Late, it keeps access to its
 * one retry, tomorrow, except on Free, which grants none to a late row and
 * dates the close of its hand retries instead (`billingDatesOf`).
 */
function datesOf(
    status: ServerSubscription['status'],
    tier: FakeTier,
    now: number,
    trialEndsAt?: string | null,
): StatusDates {
    const iso = (ms: number) => new Date(ms).toISOString();
    const running = { current_period_start: iso(now), current_period_end: iso(now + PERIOD_MS) };
    // The period that went unpaid, or the last one before the row stopped.
    const behind = { current_period_start: iso(now - PERIOD_MS), current_period_end: iso(now) };
    const nothing = {
        access: false,
        payment_status: 'none',
        next_charge_at: null,
        access_until: null,
    } as const;

    switch (status) {
        case 'active':
            return {
                ...running,
                access: true,
                payment_status: 'paid',
                next_charge_at: running.current_period_end,
                access_until: running.current_period_end,
            };
        case 'trialing': {
            const end = trialEndsAt ?? iso(now + TRIAL_DAYS * DAY_MS);
            return {
                access: true,
                payment_status: 'none',
                trial_ends_at: end,
                trial_days: TRIAL_DAYS,
                current_period_start: null,
                current_period_end: null,
                next_charge_at: end,
                access_until: end,
            };
        }
        case 'cancelled':
            return {
                ...running,
                access: true,
                payment_status: 'paid',
                next_charge_at: null,
                access_until: running.current_period_end,
            };
        case 'unpaid': {
            const late = {
                ...behind,
                late_reason: 'insufficient_balance',
                payment_status: 'late',
                next_charge_at: null,
            } as const;
            if (tier === 'free') {
                // The close of hand retries: two minutes before the missed period ends.
                const deadline = iso(now + PERIOD_MS - CLOCK_MARGIN_MS);
                return { ...late, access: false, access_until: null, retry_deadline: deadline };
            }
            const retry = iso(now + DAY_MS);
            return {
                ...late,
                access: true,
                // Its last retry: access stops there if that one fails too.
                access_until: retry,
                next_retry_at: retry,
                next_retry_number: 1,
                retries_allowed: 1,
            };
        }
        case 'stopped':
            return { ...behind, ...nothing, stop_reason: 'out_of_retries' };
        case 'ended':
            return { ...behind, ...nothing, end_reason: 'closed' };
        case 'superseded':
            return { ...behind, ...nothing };
        default:
            // pending, expired, failed: a checkout nothing landed for.
            return {
                ...nothing,
                current_period_start: null,
                current_period_end: null,
                confirmed_at: null,
            };
    }
}

/** About half a minute from now, as Mesub dates a transaction's `last_valid_block_height`. */
function expiresAt(): string {
    return new Date(Date.now() + TRANSACTION_LIFE_MS).toISOString();
}

/**
 * What `create` and `transaction` hand out for a pending subscription: nothing
 * a chain would take. Built for the wallet to pay, with why Mesub does not
 * when `declineSponsor` said so.
 */
function handedOut(
    subscription: ServerSubscription,
    declined: SponsorDeclined | null,
    noChargeUntil: string | null,
): SubscribeTransaction {
    const zero = '0';

    return {
        subscription: { id: subscription.id, status: 'pending' },
        transaction: btoa('fake transaction'),
        last_valid_block_height: zero,
        transaction_expires_at: expiresAt(),
        costs: {
            rent: { subscription: zero, authority: null, total: zero },
            fee: { signatures: 2, per_signature: zero, priority: zero, total: zero },
            total: zero,
        },
        terms: {
            message: `Fake Mesub terms: ${subscription.wallet} subscribes to ${subscription.plan}.`,
            expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
        },
        trial_days: subscription.trial_days,
        no_charge_until: noChargeUntil,
        ...(declined !== null && { sponsor_declined: { ...declined } }),
    };
}

/** Mesub's words for each reason it declines to pay a subscribe's fee (the back's `SPONSOR_REFUSALS`). */
const SPONSOR_DECLINED_MESSAGES: Partial<Record<string, string>> = {
    rent: 'Mesub cannot pay the Solana deposit of another subscription in this project right now. Nothing was signed or sent.',
    wallet_failed:
        'Mesub cannot pay the network fee of another attempt from this wallet today: too many of its transactions failed. Nothing was signed or sent.',
    wallet_expired:
        'Mesub cannot pay the network fee of another attempt from this wallet today: too many of its transactions never landed. Nothing was signed or sent.',
    trial: 'Mesub does not pay the network fee of a subscription that starts with a free trial.',
    plan_ending:
        'Mesub does not pay the network fee of a subscription to a plan that ends within minutes. Nothing was signed or sent.',
    customer_failed:
        'Mesub cannot pay the network fee of another attempt for this customer today: too many of their transactions failed. Nothing was signed or sent.',
    org_failed:
        'Mesub cannot pay the network fee of more subscriptions for this merchant today: too many of their transactions failed. Nothing was signed or sent.',
    org_failed_in_flight:
        "This merchant's transactions that Mesub paid for and that have not landed yet could still fail, and too many of their transactions failed today already. Nothing was signed or sent: try again in a moment.",
    global_failed:
        'Mesub cannot pay the network fee of more subscriptions today. Nothing was signed or sent.',
};

/** A block is only ever on a running row: gone once it is cancelled or over. */
const NO_BLOCK = { blocked_since: null, blocked_reason: null } as const;

/** What only a subscription carries of a retry, gone with the retry. */
const NO_RETRY = { next_retry_number: null, retries_allowed: null } as const;

/** What a plan's end makes of a row held on it; nothing of one that was over already. */
function endedBy(row: {
    status: ServerSubscription['status'] | AccessAnswer['status'];
}): Partial<Omit<AccessAnswer, 'status'>> & { status?: 'ended' } {
    const running = ['active', 'trialing', 'unpaid'].includes(row.status);
    if (!running && row.status !== 'cancelled') return {};

    return {
        status: 'ended',
        end_reason: running ? 'plan_ended' : 'cancelled',
        late_reason: null,
        ...NO_BLOCK,
        paused: false,
        access: false,
        payment_status: 'none',
        access_until: null,
        next_charge_at: null,
        next_retry_at: null,
        retry_deadline: null,
    };
}

/** What stops, takes back or closes a subscription in the fake. */
type FakeAction = 'cancel' | 'resume' | 'close';

/** The event each confirmed action raises. */
const EVENT_OF: Record<FakeAction, EventType> = {
    cancel: 'subscription.cancelled',
    resume: 'subscription.resumed',
    close: 'subscription.ended',
};

/** What decides a close, on a subscription and on an access answer alike. */
type Closing = Pick<ServerSubscription, 'access_until' | 'end_reason' | 'stop_reason'> & {
    access?: boolean;
    status: ServerSubscription['status'] | AccessAnswer['status'];
} & Partial<
        Pick<
            ServerSubscription,
            'trial_ends_at' | 'current_period_end' | 'confirmed_at' | 'resume_until'
        > &
            Pick<AccessAnswer, 'subscribed_since'>
    >;

/** Whether a row began with a free trial: its wallet paid the deposit, never Mesub. */
function hadTrial(row: Pick<ServerSubscription, 'trial_days' | 'trial_ends_at'>): boolean {
    return row.trial_days !== null || row.trial_ends_at !== null;
}

/** Whether a row began with a free trial and never paid. */
function trialUnpaid(row: Partial<Pick<Closing, 'trial_ends_at' | 'current_period_end'>>): boolean {
    return row.trial_ends_at != null && row.current_period_end == null;
}

/** What a row that is billed again reads: late, or paid once it ever paid. */
function paymentOf(row: ServerSubscription): PaymentStatus {
    if (row.status === 'unpaid') return 'late';
    return trialUnpaid(row) || (row.status === 'cancelled' && !row.access) ? 'none' : 'paid';
}

/** When a running row is charged next: the end of its free trial, else of its period. */
function dueAt(row: ServerSubscription): string | null {
    return trialUnpaid(row) ? row.trial_ends_at : row.current_period_end;
}

/** Whether that date has passed, or there is none. */
function isPast(date: string | null): boolean {
    return date === null || Date.parse(date) <= Date.now();
}

/** What decides a resume, on a subscription and on an access answer alike. */
type Resuming = Pick<
    ServerSubscription,
    'access' | 'access_until' | 'trial_ends_at' | 'stop_reason' | 'resume_until'
> &
    Partial<Pick<ServerSubscription, 'confirmed_at'> & Pick<AccessAnswer, 'subscribed_since'>> & {
        status: ServerSubscription['status'] | AccessAnswer['status'];
    };

/** A row with `resume_until` as Mesub serves it: on a cancelled one only, null once passed. */
function withResume<T extends Resuming>(row: T): T {
    const { resume_until: held, ...rest } = row;
    if (row.status !== 'cancelled') return rest as T;
    // A test gave no date to its access: none is made up for the resume.
    if (held === undefined && row.access && row.access_until === null) return rest as T;
    const until = held === undefined ? resumeLimit(row, Date.now()) : held;

    return { ...rest, resume_until: isPast(until) ? null : until } as T;
}

/**
 * Until when a row cancelled at `now` can be resumed: the end of its period
 * on chain, counted from its signature, so before the end of its access once
 * a free trial moved its charges; never after that access. Null when the
 * merchant stopped it, or when it was behind.
 */
function resumeLimit(row: Resuming, now: number): string | null {
    const { access, access_until, trial_ends_at, stop_reason } = row;
    const signedAt = row.confirmed_at ?? row.subscribed_since ?? null;
    if (!access || access_until === null || stop_reason === 'merchant') return null;
    if (trial_ends_at === null || signedAt === null) return access_until;

    const expiry = chainEndAfter(signedAt, now);
    return Date.parse(expiry) < Date.parse(access_until) ? expiry : access_until;
}

/** The end of the period on chain that runs at `now`, its periods following one another from `from`. */
function chainEndAfter(from: string, now: number): string {
    const start = Date.parse(from);

    return new Date(start + (Math.floor((now - start) / PERIOD_MS) + 1) * PERIOD_MS).toISOString();
}

/**
 * The end of the period on chain a late row is in at `now`: its periods follow
 * one another from the last one it paid for.
 */
function periodEndAfter(row: ServerSubscription, now: number): string {
    return chainEndAfter(row.current_period_start ?? row.confirmed_at ?? row.created_at, now);
}

/**
 * When a row cancelled at `now`, paid up or in its free trial, can be closed.
 * A free trial moves its charges off its periods on chain: it is then the
 * later of the end of that period and the end of its access. Paid at day 7,
 * cancelled at day 33, its access runs to day 37 and its period to day 60.
 */
function closesAfter(row: ServerSubscription, now: number): string | null {
    if (row.trial_ends_at === null || row.confirmed_at === null) return closesAt(row);

    const expiry = chainEndAfter(row.confirmed_at, now);
    const until = row.access_until;
    return until !== null && Date.parse(until) > Date.parse(expiry) ? until : expiry;
}

/**
 * When a cancelled row can be closed: the end of its period on chain. That is
 * the end of its access, but on a free trial, whose access ends first: the
 * period on chain began at the signature, and runs its full length.
 */
function closesAt(row: Closing): string | null {
    const start = row.confirmed_at ?? row.subscribed_since ?? null;
    // Stopped by the merchant, its access may have ended before its period.
    if (row.status === 'cancelled' && row.stop_reason === 'merchant' && !trialUnpaid(row)) {
        return row.current_period_end ?? row.access_until;
    }
    if (row.status !== 'cancelled' || !trialUnpaid(row) || start === null) return row.access_until;

    const from = Date.parse(start);
    const periods = Math.ceil((Date.parse(row.trial_ends_at!) - from) / PERIOD_MS);
    return new Date(from + Math.max(1, periods) * PERIOD_MS).toISOString();
}

/**
 * Whether the fake's close would take it now (`refusalOf`), and from when
 * when it would not yet: the end of a cancellation's period.
 */
function closingOf(
    row: Closing,
    gone = false,
    expiry?: string,
): Pick<ServerSubscription, 'closable' | 'closable_from'> {
    const closable = refusalOf('close', row, gone, expiry) === null;
    const end = expiry ?? closesAt(row);
    const ahead = end !== null && Date.parse(end) > Date.now();

    return {
        closable,
        closable_from: !closable && row.status === 'cancelled' && ahead ? end : null,
    };
}

/** A subscription with `closable` as the fake's close would take it. */
function withClosing(subscription: ServerSubscription): ServerSubscription {
    return { ...subscription, ...closingOf(subscription) };
}

/** The status each action leaves a subscription in. */
const DONE: Record<FakeAction, ServerSubscription['status']> = {
    cancel: 'cancelled',
    resume: 'active',
    close: 'ended',
};

/**
 * Mesub's 409 for an action a subscription's status does not allow, or null.
 * `gone`: a row ended with its plan whose close landed already. `expiry`: when
 * the period on chain of one cancelled while behind ends.
 */
function refusalOf(
    action: FakeAction,
    subscription: Closing,
    gone = false,
    expiry?: string,
): Response | null {
    const { status, access_until, resume_until = access_until } = subscription;
    const cancelled =
        status === 'cancelled' || (status === 'ended' && subscription.end_reason === 'cancelled');

    if (action === 'cancel') {
        if (status === 'cancelled') {
            return error(409, 'subscription_cancelled', 'This subscription is cancelled already.');
        }
        return ['active', 'trialing', 'unpaid', 'stopped'].includes(status)
            ? null
            : error(409, 'subscription_not_active', 'This subscription is not running.');
    }
    if (action === 'resume') {
        if (status !== 'cancelled') {
            return error(409, 'subscription_not_cancelled', 'This subscription is not cancelled.');
        }
        if (subscription.stop_reason === 'merchant') return stoppedByMerchant();
        // A trial over is come back over by a new checkout, with nothing to close first.
        if (trialUnpaid(subscription) && isPast(subscription.trial_ends_at ?? null)) {
            return error(
                409,
                'subscription_ended',
                'Your free trial has ended, so this subscription cannot be resumed. Subscribe again to come back.',
            );
        }
        return subscription.access === false || isPast(access_until) || isPast(resume_until)
            ? error(
                  409,
                  'subscription_ended',
                  'This subscription has ended, so it cannot be resumed. Close it, then subscribe again.',
              )
            : null;
    }
    // A close, as Mesub's buildCloseTransaction answers it. Ended with its
    // plan, the delegation still holds the deposit (#344): it closes, once.
    if (endedWithPlan(subscription)) {
        return gone
            ? error(
                  409,
                  'subscription_not_on_chain',
                  'This subscription was closed outside Mesub, so it has ended.',
              )
            : null;
    }
    if (isClosed(subscription)) {
        return error(409, 'subscription_not_on_chain', 'This subscription is closed already.');
    }
    if (status === 'ended' && !cancelled) {
        return error(
            409,
            'subscription_not_on_chain',
            'This subscription has ended and cannot be closed through Mesub.',
        );
    }
    // Its authority closed for good (Mesub-io/backend#394): closed at once,
    // nothing to cancel first.
    if (status === 'stopped' && subscription.stop_reason === 'authority_closed') return null;
    // Any other stopped one is one nothing cancelled, which Mesub cancels
    // first: a cancellation signed without Mesub is not modelled here.
    if (!cancelled) {
        return error(
            409,
            'subscription_not_cancelled',
            'Cancel this subscription before closing it.',
        );
    }
    const end = expiry ?? closesAt(subscription);
    return isPast(end)
        ? null
        : error(409, 'close_too_early', `This subscription runs until ${end}.`);
}

/**
 * Whether a new checkout from the same wallet replaces it, as served (`#view`):
 * stopped, a free trial cancelled and over, or one its merchant stopped and
 * its wallet cancelled, until it is to be closed. What refuses one all the
 * same is `liveRefusal`'s.
 */
function isComebackOver(row: ServerSubscription): boolean {
    if (row.status === 'stopped') return true;
    if (row.status !== 'cancelled') return false;

    return row.stop_reason === 'merchant'
        ? !row.closable
        : trialUnpaid(row) && isPast(row.access_until);
}

/** Mesub's 409 for a stop of what is over, was never signed, or was replaced. `row` as served. */
function stopRefusal(row: ServerSubscription, planOver: boolean): Response | null {
    const refused = (message: string) => error(409, 'subscription_not_active', message);

    if (row.status === 'superseded') {
        return refused(
            'This customer came back with a new subscription, so this one is over. Stop the new one instead.',
        );
    }
    if (row.status === 'pending') {
        return refused('This checkout is not a subscription yet, so there is nothing to stop.');
    }
    if (['expired', 'failed'].includes(row.status)) {
        return refused('This checkout never became a subscription, so there is nothing to stop.');
    }

    return row.status === 'ended' || (row.status === 'cancelled' && (row.closable || planOver))
        ? refused('This subscription is over already, so there is nothing to stop.')
        : null;
}

/** Why Mesub lets nobody back over that one (`subscription_not_stopped`). */
function notStopped({ status }: ServerSubscription): string {
    if (status === 'superseded') {
        return 'This customer came back with a new subscription, so this one is over. If you stopped the new one, reopen that one instead.';
    }

    return status === 'pending'
        ? 'This checkout is not a subscription yet. To let its customer back, reopen the subscription you stopped.'
        : 'You did not stop this subscription, so its customer is not kept out by it.';
}

/**
 * Mesub's 409 for a customer let back once their subscription is closed, or
 * to close, before the end of what they paid: a new one would be paid twice.
 */
function paidAhead(held: ServerSubscription[]): Response | null {
    const until = held.find(
        (s) => byMerchant(s) && !trialUnpaid(s) && !isPast(s.current_period_end),
    )?.current_period_end;

    return until
        ? error(
              409,
              'subscription_stopped',
              `You already paid for this plan until ${until}. Subscribe again from then, so you do not pay for those days twice.`,
          )
        : null;
}

/** Mesub's 409 for a trial asked for over a subscription the wallet comes back over. */
function trialNotAvailable(): Response {
    return error(
        409,
        'trial_not_available',
        'This wallet comes back to a subscription it already had, so it cannot start a free trial. Ask again without a trial.',
    );
}

/** The longest free trial Mesub gives, on any plan. */
const TRIAL_DAYS_MAX = 730;

/**
 * Mesub's 400 for a trial longer than any. Of the lengths it refuses, the only
 * one played: the others hang on the plan's period and retries.
 */
function trialTooLong(days: number | null): Response | null {
    if (days === null || days <= TRIAL_DAYS_MAX) return null;

    return error(
        400,
        'trial_length_unavailable',
        `A ${days}-day trial is too long: a free trial lasts ${TRIAL_DAYS_MAX} days at most. Use ${TRIAL_DAYS_MAX} days.`,
        { details: { shorter_trial_days: TRIAL_DAYS_MAX, longer_trial_days: null } },
    );
}

/** What Mesub's DTO refuses of `trial_days` and `reopen`: a null is neither left out nor meant. */
function invalidDecision(trialDays: unknown, reopen: unknown): Response | null {
    const reasons: string[] = [];

    if (trialDays !== undefined && !(Number.isInteger(trialDays) && (trialDays as number) >= 0)) {
        reasons.push(
            'trial_days must be a whole number of days, 0 for no free trial. Leave it out for the trial of the plan.',
        );
    }
    if (reopen !== undefined && typeof reopen !== 'boolean') {
        reasons.push('reopen must be true or false');
    }

    return reasons.length ? error(400, 'invalid_request', reasons) : null;
}

/** Whether the merchant stopped it, cancelled or closed since or not. */
function byMerchant(row: ServerSubscription): boolean {
    return row.stop_reason === 'merchant' && ['stopped', 'cancelled', 'ended'].includes(row.status);
}

/** Mesub's 409 for a customer coming back on their own over a subscription the merchant stopped. */
function stoppedByMerchant(): Response {
    return error(
        409,
        'stopped_by_merchant',
        'The merchant stopped this subscription, so you cannot start it again yourself. Contact them to come back.',
    );
}

/** Mesub's 409 for a free trial, to a client whose header does not say it can show one. */
function trialRefusal(trialDays: number | null, headers: Headers): Response | null {
    const features = (headers.get(CLIENT_FEATURES_HEADER) ?? '').split(',');
    if (trialDays === null || features.some((each) => each.trim().toLowerCase() === 'trial')) {
        return null;
    }

    return error(
        409,
        'trial_client_outdated',
        "This app cannot start this plan's free trial yet, so nothing was signed or charged. Contact the merchant. (For the developer: the trial needs @mesub/node 0.3.0 and @mesub/react 0.2.0, or `trial` in Mesub-Client-Features.)",
    );
}

/**
 * Mesub's 409 for a checkout beside the subscription a wallet holds on the
 * plan, by its status, as the back's `liveRefusal` words it; null when it
 * holds none. A cancelled one past its end is held until it is closed: it
 * reads `ended`, with `end_reason` `cancelled`. A stopped one is not: the
 * fake's is one nothing cancelled, which the wallet comes back over
 * (Mesub-io/backend#211), unless the merchant stopped it. Nor is a free trial
 * cancelled and over: the wallet comes back over it, and pays at once. A
 * cancelled one names itself only to the customer
 * it is for, `caller` (`holderOf`): another customer on the wallet reads
 * nulls (Mesub-io/backend#690). `held` as served (`#view`). `keepsOut` says
 * whether the merchant's stop of one stands for this checkout.
 */
function liveRefusal(
    held: ServerSubscription[],
    caller: string,
    keepsOut: (row: ServerSubscription) => boolean,
): Response | null {
    const live = held.find(
        (s) =>
            (['active', 'trialing', 'cancelled', 'unpaid'].includes(s.status) &&
                !isComebackOver(s)) ||
            (s.status === 'ended' && s.end_reason === 'cancelled'),
    );

    // The merchant's stop first, its subscription cancelled since or not.
    if (held.some(keepsOut) && (!live || keepsOut(live))) return stoppedByMerchant();

    // Its authority closed for good: no comeback goes through it (Mesub-io/backend#394).
    const dead = held.find((s) => s.status === 'stopped' && s.stop_reason === 'authority_closed');
    if (dead && !live) {
        return error(
            409,
            'subscription_stopped',
            "Your wallet's approval for this token was closed for good, so this subscription cannot restart. Close it, then subscribe again.",
        );
    }

    if (!live) return null;
    if (live.status === 'active' || live.status === 'trialing') {
        return error(409, 'already_subscribed', 'You are already subscribed to this plan.');
    }
    if (live.status === 'unpaid') {
        return error(
            409,
            'payment_pending',
            'You already have a subscription to this plan, and its last payment is late. Open it in your subscriptions to see how to fix it, or cancel it.',
        );
    }
    const { access_until: until, closable_from } = live;
    const resumes = refusalOf('resume', live) === null;
    const details: FakeCancelledDetails =
        holderOf(live) === caller
            ? {
                  subscription_id: live.id,
                  can_resume: resumes,
                  // Null while it can be resumed instead.
                  closable_from: resumes ? null : closable_from,
              }
            : { subscription_id: null, can_resume: false, closable_from: null };
    return error(
        409,
        'subscription_cancelled',
        resumes
            ? `Your subscription to this plan is cancelled but runs until ${until}: resume it instead of subscribing again.`
            : 'Your cancelled subscription to this plan must be closed first: close it, then subscribe again.',
        { details },
    );
}

/**
 * Whose checkout it is, as Mesub tells them apart: the external id, else the
 * email, else nobody. Normalised as `create` stores them, since Mesub holds
 * them so and a seeded row may not be.
 */
function holderOf(contact: Pick<ServerSubscription, 'email' | 'external_id'>): string {
    const externalId = contact.external_id?.trim();
    if (externalId) return `x:${externalId}`;
    const email = contact.email?.trim().toLowerCase();

    return email ? `e:${email}` : '-';
}

/** The reasons a row ends with its plan: removed, replaced, or past its end. */
const WITH_ITS_PLAN: Array<ServerSubscription['end_reason']> = [
    'plan_removed',
    'plan_replaced',
    'plan_ended',
];

/** A row ended with its plan, which Mesub still closes (Mesub-io/backend#344). */
function endedWithPlan(subscription: Closing): boolean {
    return subscription.status === 'ended' && WITH_ITS_PLAN.includes(subscription.end_reason);
}

function isClosed(subscription: Closing): boolean {
    return subscription.status === 'ended' && subscription.end_reason === 'closed';
}

function keyOf(asked: Asked, plan: string): string {
    return `${asked.kind}:${asked.value}\n${plan}`;
}

/** Only `signWebhook`'s own: a fake's deliveries are numbered by the fake, apart. */
let signedIds = 0;

/**
 * Signs a body as Mesub does (Standard Webhooks, HMAC-SHA256 of
 * `id.timestamp.body`), for a webhook of your own making: an object is sent
 * as its JSON, a string as is. `FakeMesub.webhook` builds the body for you.
 */
export async function signWebhook(
    payload: unknown,
    options: SignWebhookOptions,
): Promise<SignedWebhook> {
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const id = options.id ?? `msg_signed_${(signedIds += 1)}`;
    const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);

    return { body, headers: await signedHeaders(options.secret, id, timestamp, body) };
}

/** A purchase event's type (Mesub-io/backend#770), whose `data` is a purchase. */
function isPurchaseType(type: string): type is 'purchase.paid' {
    return type === 'purchase.paid';
}

/** A plausible detail for each type that carries one, as the back writes it. */
function detailOf(
    type: WebhookEventType,
    now: Date,
    data: ServerSubscription,
): Record<string, unknown> {
    const start = now.toISOString();
    const end = new Date(now.getTime() + PERIOD_MS).toISOString();
    const paid = { amount: '9990000', mint: USDC, period_start: start, period_end: end };

    switch (type) {
        case 'subscription.renewal_upcoming':
        case 'subscription.trial_ending':
            return {
                can_pay: true,
                renewal_issue: null,
                amount: paid.amount,
                mint: USDC,
                // The check's window opens three days before the charge at most.
                due_at:
                    (type === 'subscription.trial_ending' ? data.trial_ends_at : null) ??
                    new Date(now.getTime() + 3 * DAY_MS).toISOString(),
            };
        case 'subscription.trial_not_converted':
            return { reason: data.stop_reason ?? data.end_reason ?? 'cancelled' };
        case 'subscription.renewed':
            return { ...paid, signature: 'fake_signature' };
        case 'subscription.payment_failed':
            return {
                ...paid,
                reason: 'insufficient_balance',
                next_retry_at: new Date(now.getTime() + 24 * 3600 * 1000).toISOString(),
                retry_deadline: null,
                retries_left: 1,
                retry_mode: 'scheduled',
            };
        case 'subscription.stopped':
            return { reason: 'insufficient_balance' };
        case 'subscription.access_granted':
        case 'subscription.access_revoked':
            return accessDetailOf(data, start);
        case 'subscription.created':
            if (data.status === 'trialing') {
                return { first_payment: null, trial_ends_at: data.trial_ends_at };
            }
            return {
                first_payment: { amount: paid.amount, mint: USDC, signature: 'fake_signature' },
            };
        case 'subscription.ended':
            // A cancellation reaching its end says when (Mesub-io/backend#509).
            return data.end_reason === 'cancelled'
                ? { changed_at: start, end_reason: 'cancelled' }
                : {};
        default:
            return {};
    }
}

/**
 * An access event's detail as Mesub writes it (`accessDetail` and
 * `accessCauseOf`, Mesub-io/backend#511): when, the hold on its charges, and
 * the date access ends. A grant names that date only on a held subscription;
 * a revocation names the date that passed (a held one's `access_until`, the
 * end of a cancellation or of the plan), and none for a stop or a close.
 */
function accessDetailOf(
    data: ServerSubscription,
    changedAt: string,
    stillHasAccess = false,
): Record<string, unknown> {
    const { access, blocked_reason, access_until, status, end_reason } = data;
    const dated =
        blocked_reason !== null ||
        (status === 'ended' && (end_reason === 'cancelled' || end_reason === 'plan_ended'));

    return {
        changed_at: changedAt,
        blocked_reason,
        access_until: access
            ? blocked_reason === null
                ? null
                : access_until
            : (access_until ?? (dated ? changedAt : null)),
        // A revocation says whether a purchase keeps the access (Mesub-io/backend#802).
        ...(!access && {
            still_has_access: stillHasAccess,
            source: stillHasAccess ? 'purchase' : null,
        }),
    };
}

/**
 * The made-up subscription a type carries unless a test says otherwise: an
 * active, paid one, but for `access_revoked`, whose `data.access` is false:
 * a cancellation that reached its end, and the trial events: one in its last
 * three days, one just paid for, one cancelled and over.
 */
function subscriptionOf(type: WebhookEventType, now: number): Partial<ServerSubscription> {
    const iso = (ms: number) => new Date(ms).toISOString();

    /** When a trial that ends now began. */
    const start = iso(now - TRIAL_DAYS * DAY_MS);
    const started = { created_at: start, confirmed_at: start };

    if (type === 'subscription.paused') return { paused: true, next_charge_at: null };
    if (type === 'subscription.trial_ending') {
        return { status: 'trialing', trial_ends_at: iso(now + 3 * DAY_MS) };
    }
    if (type === 'subscription.trial_converted') {
        return { trial_ends_at: iso(now), trial_days: TRIAL_DAYS, ...started };
    }
    if (type === 'subscription.trial_not_converted') {
        return {
            status: 'cancelled',
            trial_ends_at: iso(now),
            trial_days: TRIAL_DAYS,
            ...started,
            access: false,
            payment_status: 'none',
            current_period_start: null,
            current_period_end: null,
            next_charge_at: null,
            access_until: null,
        };
    }
    if (type !== 'subscription.access_revoked') return {};

    return {
        status: 'ended',
        end_reason: 'cancelled',
        access: false,
        payment_status: 'none',
        next_charge_at: null,
        access_until: null,
    };
}

/** What a purchase grants of an answer, if one does: it stays whatever the subscription becomes. */
function purchasedOf({ access, source, access_until }: Held): FakeAccess {
    return access && source === 'purchase' ? { access, source, access_until } : {};
}

function nothing(asked: Asked, plan: string): Held {
    return { wallet: asked.kind === 'wallet' ? asked.value : null, plan, ...NOTHING };
}

/** A Solana address's shape, as Mesub's DTOs hold a wallet to: base58, 32 to 44 characters. */
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Close to the `IsEmail` Mesub checks an email with, validator.js's
 * defaults: no space, one @, and a domain ending in a top-level one of two
 * letters or more, so `ops@localhost` is refused. Not every edge of it.
 */
const EMAIL = /^[^\s@]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

/**
 * Mesub's 400 for a wallet or an email its DTOs refuse (`CustomerQueryDto`,
 * `ServerSubscribeDto`), before anything is looked up; null for those it
 * takes, or that are not given. The email is trimmed and lowercased first,
 * as Mesub does.
 */
function invalidContact({ wallet, email }: { wallet?: unknown; email?: unknown }): Response | null {
    const reasons: string[] = [];
    if (typeof wallet === 'string' && !BASE58_ADDRESS.test(wallet)) {
        reasons.push('wallet must be a base58 Solana address');
    }
    if (typeof email === 'string') {
        const normalised = email.trim().toLowerCase();
        if (!EMAIL.test(normalised)) reasons.push('email must be an email address');
        if (normalised.length > 254) {
            reasons.push('email must be shorter than or equal to 254 characters');
        }
    }

    return reasons.length ? error(400, 'invalid_request', reasons) : null;
}

const LIMIT_MESSAGE = 'limit must be a whole number from 1 to 100';

/** A list's `limit` as Mesub reads it (`asInteger`, then 1 to 100), null when it refuses it. */
function limitOf(value: string): number | null {
    const limit = /^\d{1,4}$/.test(value) ? Number(value) : NaN;

    return limit >= 1 && limit <= 100 ? limit : null;
}

/**
 * Mesub's 400 for a submit body its `ServerSubmitDto` refuses, null for one
 * it takes. The transaction is held to base64, as there; `terms_signature`
 * only to a string that is not empty, where Mesub holds it to 64 bytes in
 * base58: the fake checks no signature, so a test may hand it any.
 */
function invalidSubmit(body: unknown): Response | null {
    const { transaction, terms_signature } = (body ?? {}) as Record<string, unknown>;
    const reasons: string[] = [];

    if (typeof transaction !== 'string' || transaction.length > 2048) {
        reasons.push('transaction must be shorter than or equal to 2048 characters');
    }
    if (typeof transaction !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(transaction)) {
        reasons.push('transaction must be base64');
    }
    if (typeof terms_signature !== 'string' || terms_signature === '') {
        reasons.push('terms_signature must be a base58 signature');
    }

    return reasons.length ? error(400, 'invalid_request', reasons) : null;
}

/** The one customer a query names, or null when it names none or several. */
function askedIn(query: Record<string, string>): Asked | null {
    try {
        return customerOf({
            wallet: query['wallet'],
            external_id: query['external_id'],
            email: query['email'],
        } as unknown as Customer);
    } catch {
        return null;
    }
}

function withAttempts(answer: AccessAnswer, attempts: boolean): AccessAnswer {
    if (attempts) return { ...answer, attempts: answer.attempts ?? [] };

    const light = { ...answer };
    delete light.attempts;
    return light;
}

/**
 * A plan as `/v1/plans` serves one: 9.99 USDC a month on mainnet, unless told
 * otherwise. Its token follows its `symbol`, which only a vouched mint has:
 * verified and worth its amount in dollars with one, unverified and unpriced
 * with a `token` given or a null `symbol`.
 */
function fakePlan(slug: string, { token, ...over }: Omit<FakePlanFields, 'slug'> = {}): Plan {
    const symbol = over.symbol === undefined ? (token ? null : 'USDC') : over.symbol;
    const vouched = token === undefined && symbol !== null;

    return {
        slug,
        name: slug,
        description: null,
        project_name: 'Test project',
        logo_url: null,
        amount: '9990000',
        amount_display: '9.99',
        amount_usd: vouched ? (over.amount_display ?? '9.99') : null,
        decimals: 6,
        symbol,
        token: {
            symbol: token ? null : symbol,
            name: vouched && symbol === 'USDC' ? 'USD Coin' : null,
            logo_url: null,
            verified: vouched,
            ...token,
        },
        mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        period_hours: 720,
        network: 'mainnet-beta',
        status: 'active',
        available: true,
        ends_at: null,
        trial_days: null,
        ...over,
    };
}

/**
 * The codes Mesub answers `retryable: true`, from the back's `ERROR_CODES`,
 * which sets the flag by code alone. Every other code it has is false, and
 * none of those is ever answered as a 408, a 429 or a 5xx, so the status
 * says the same of them.
 */
const RETRYABLE_CODES = new Set([
    'rate_limited',
    'internal_error',
    'unavailable',
    'comeback_in_flight',
    'comeback_period_rolling',
    'pending_cap_reached',
    'subscription_changed',
    'resume_undated',
    'retry_too_soon',
    'pull_running',
    'network_unavailable',
    'sponsor_unavailable',
    'sponsor_attempts_reached',
    'sponsor_failures_reached',
    'submit_in_progress',
]);

/**
 * The `Retry-After` Mesub sends with a 503 on a route that builds, sends or
 * queues: its spec makes it required there. The seat wait of a submit
 * (`SEAT_BUSY_RETRY_AFTER`), the queue of a retry (`UNQUEUED_RETRY_AFTER`),
 * the chain guard's otherwise. And the one `retry_too_soon` always carries, and
 * a stop's `pull_running`.
 * Undefined elsewhere.
 */
function waitOf(
    method: string,
    path: string,
    status: number,
    code: string,
    tier: FakeTier,
): number | undefined {
    // Always sent with its wait: the first one of the tier, as no retry was counted.
    if (code === 'retry_too_soon')
        return (tier === 'free' ? FREE_RETRY_WAIT_MS : PAID_RETRY_WAIT_MS) / 1000;
    // A stop refused for now: a pull's own wait.
    if (path.endsWith('/stop') && code === 'pull_running') return 30;
    if (status !== 503 || method !== 'POST' || !path.startsWith('/v1/subscriptions')) {
        return undefined;
    }
    if (code === 'unavailable' && path.endsWith('/submit')) return 2;
    if (code === 'unavailable' && path.endsWith('/retry')) return 20;
    return 10;
}

/** An error as the back writes it: Nest's body, plus `code` and `retryable`. */
function error(
    status: number,
    code: string,
    // A list for what Mesub's validation refused, as Nest answers it.
    message: string | string[],
    {
        retryable,
        retryAfter,
        details,
    }: { retryable?: boolean; retryAfter?: number; details?: FakeFailureDetails } = {},
): Response {
    return Response.json(
        {
            // First, so they never replace a standard field, as on Mesub.
            ...details,
            statusCode: status,
            error: REASONS[status] ?? 'Error',
            message,
            code,
            retryable:
                retryable ??
                (RETRYABLE_CODES.has(code) || status === 408 || status === 429 || status >= 500),
        },
        {
            status,
            ...(retryAfter !== undefined && { headers: { 'Retry-After': String(retryAfter) } }),
        },
    );
}

/**
 * The answer with the id Mesub gives every request (Mesub-io/backend#472): in
 * `Mesub-Request-Id`, and in an error body's `request_id`. And the version it
 * is written in, `Mesub-Version`, on every answer, errors included: the one
 * served, also for a call that named none or one not served.
 */
async function stamped(response: Response, id: string): Promise<Response> {
    const headers = new Headers(response.headers);
    headers.set(REQUEST_ID_HEADER, id);
    headers.set(API_VERSION_HEADER, API_VERSION);

    if (response.ok) return new Response(response.body, { status: response.status, headers });

    const body = (await response.json()) as Record<string, unknown>;
    return Response.json({ ...body, request_id: id }, { status: response.status, headers });
}

/** An access as the fake holds it: the plans in it by slug. */
interface HeldAccess {
    slug: string;
    name: string;
    plans: Set<string>;
    created_at: string;
}

/** A purchase a checkout opened, with what it was opened with. */
interface HeldPurchase {
    purchase: Purchase;
    /** A pass's days, as its offer had them when opened; null on a lifetime. */
    days: number | null;
    success_url: string | null;
    cancel_url: string | null;
}

/** Where the fake's checkout links point: nowhere real. */
const CHECKOUT_BASE = 'https://checkout.mesub.test';
/** The wallet offers pay when no `payout_address` is given: the made-up team wallet. */
const FAKE_PAYOUT = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const MAINNET = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
/** Wrapped SOL, under SPL Token and under Token-2022: never a price, SOL is. */
const WRAPPED_SOL = new Set([
    'So11111111111111111111111111111111111111112',
    '9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP',
]);
/** The tokens an offer names by symbol, on mainnet. */
const OFFER_TOKENS: Record<OfferToken, { mint: string | null; program: string | null }> = {
    SOL: { mint: null, program: null },
    USDC: { mint: USDC, program: TOKEN_PROGRAM },
    USDT: { mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', program: TOKEN_PROGRAM },
    PYUSD: { mint: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', program: TOKEN_2022_PROGRAM },
};
/** The stablecoins, worth their amount in dollars. */
const DOLLARS = new Set<OfferToken>(['USDC', 'USDT', 'PYUSD']);

/** What an offer says of its token. */
type TokenTerms = Pick<
    Offer,
    'token' | 'mint' | 'token_program' | 'chain' | 'asset_id' | 'decimals'
>;

/**
 * A token as an offer prices in it, by symbol or by mint. Any mint off the
 * list is taken, unverified, with 6 decimals under SPL Token; null for a
 * symbol off the list and for wrapped SOL, which Mesub refuses.
 */
function termsOf(token: string | undefined, mint: string | undefined): TokenTerms | null {
    if (token !== undefined) {
        const known = OFFER_TOKENS[token as OfferToken];
        if (!known) return null;

        return {
            token: token as OfferToken,
            mint: known.mint,
            token_program: known.program,
            chain: MAINNET,
            asset_id:
                known.mint === null ? `${MAINNET}/slip44:501` : `${MAINNET}/token:${known.mint}`,
            decimals: known.mint === null ? 9 : 6,
        };
    }
    if (mint === undefined || WRAPPED_SOL.has(mint)) return null;
    const symbol = (Object.keys(OFFER_TOKENS) as OfferToken[]).find(
        (each) => OFFER_TOKENS[each].mint === mint,
    );
    if (symbol) return termsOf(symbol, undefined);

    return {
        token: null,
        mint,
        token_program: TOKEN_PROGRAM,
        chain: MAINNET,
        asset_id: `${MAINNET}/token:${mint}`,
        decimals: 6,
    };
}

/** An offer's token terms, alone. */
function pickTerms({ token, mint, token_program, chain, asset_id, decimals }: Offer): TokenTerms {
    return { token, mint, token_program, chain, asset_id, decimals };
}

/** A stablecoin's amount in dollars, `"200"` or `"9.99"`; null for any other token. */
/** A date as Mesub's `IsISO8601({ strict: true })` takes it, near enough. */
function isIsoDate(value: string): boolean {
    return (
        /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(value) &&
        !Number.isNaN(Date.parse(value))
    );
}

function usdOf(amount: string, { token, decimals }: Pick<TokenTerms, 'token' | 'decimals'>) {
    if (token === null || !DOLLARS.has(token)) return null;

    const units = amount.padStart(decimals + 1, '0');
    const whole = units.slice(0, -decimals);
    const cents = units.slice(-decimals).replace(/0+$/, '');
    return cents ? `${whole}.${cents}` : whole;
}

function tokenNotOffered(): Response {
    return error(
        400,
        'token_not_offered',
        'That token is not offered on this network: wrapped SOL never is, price in SOL.',
    );
}

/** A slug drawn from a name: lowercase letters, digits and single hyphens, with a letter. */
function slugFrom(name: string): string {
    const slug = name
        .toLowerCase()
        .normalize('NFD')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 50)
        .replace(/-+$/, '');

    return /[a-z]/.test(slug) ? slug : `access-${slug || '1'}`.replace(/-+$/, '');
}

/** One rung of a plan's ladder: a pass of `days`, priced at `periods` of the plan, or the lifetime. */
interface Rung {
    days: number | null;
    periods: number | null;
}

const LIFETIME_RUNG: Rung = { days: null, periods: null };

/**
 * A plan's ladder, as Mesub draws it: a pass of one period, a pass of the
 * next duration up priced at the whole periods it holds, and the lifetime.
 */
function ladderOf(periodHours: number): Rung[] {
    const pass = (days: number, periods: number): Rung => ({ days, periods });

    switch (periodHours) {
        case 24:
            return [pass(1, 1), pass(7, 7), LIFETIME_RUNG];
        case 7 * 24:
            return [pass(7, 1), pass(30, 4), LIFETIME_RUNG];
        case 30 * 24:
            return [pass(30, 1), pass(365, 12), LIFETIME_RUNG];
        case 365 * 24:
            return [pass(365, 1), LIFETIME_RUNG];
    }
    const days = periodHours / 24;
    return Number.isInteger(days) && days >= 1 && days <= PASS_DAYS_MAX
        ? [pass(days, 1), LIFETIME_RUNG]
        : [LIFETIME_RUNG];
}

/** A pass's length, or the lifetime: "lifetime", "1 day", "30 days", "1 year". */
function rungText(days: number | null): string {
    if (days === null) return 'lifetime';
    if (days === 365) return '1 year';
    return days === 1 ? '1 day' : `${days} days`;
}

/** A variant's default name, `Pro lifetime`, `Pro 30 days`: the base cut to fit 40 characters. */
function variantName(base: string, days: number | null): string {
    const suffix = rungText(days);

    return `${base.slice(0, OFFER_NAME_MAX - suffix.length - 1).trimEnd()} ${suffix}`;
}

const OFFER_NAME_MAX = 40;
const DESCRIPTION_MAX = 280;
const PASS_DAYS_MAX = 3650;
/** What an offer may be called: Latin letters, digits, spaces and `.&'-`. */
const OFFER_NAME = /^[\p{Script=Latin}0-9 .&'-]+$/u;
const BASE_UNITS = /^[1-9][0-9]{0,19}$/;
const AMOUNT_MESSAGE = 'amount must be a whole number of base units above zero, sent as a string';

/** A 400 listing what Mesub's validation refused, as Nest answers it; null when nothing is. */
function refused(problems: string[]): Response | null {
    return problems.length ? error(400, 'invalid_request', problems) : null;
}

function nameProblems(name: unknown, field = 'name'): string[] {
    if (typeof name !== 'string' || name.trim() === '' || name.length > OFFER_NAME_MAX) {
        return [`${field} must be 1 to ${OFFER_NAME_MAX} characters`];
    }
    return OFFER_NAME.test(name)
        ? []
        : [`${field} may hold Latin letters, digits, spaces and .&'- only`];
}

/** What every offer's terms are checked for: description, token, amount, kind and days. */
function termProblems(params: Record<string, unknown>, creating: boolean): string[] {
    const { description, token, mint, amount, access_kind, access_days, stops_with_plans } = params;
    const problems: string[] = [];

    if (
        description !== undefined &&
        !(description === null && !creating) &&
        (typeof description !== 'string' || description.length > DESCRIPTION_MAX)
    ) {
        problems.push(`description must be a string of ${DESCRIPTION_MAX} characters at most`);
    }
    if (token !== undefined && mint !== undefined) {
        problems.push('Name the token with token or mint, one of the two.');
    }
    if (token !== undefined && !(typeof token === 'string' && token in OFFER_TOKENS)) {
        problems.push(
            `token must be one of the following values: ${Object.keys(OFFER_TOKENS).join(', ')}`,
        );
    }
    if (mint !== undefined && !(typeof mint === 'string' && BASE58_ADDRESS.test(mint))) {
        problems.push('mint must be a Solana address');
    }
    if (
        (creating || amount !== undefined) &&
        !(typeof amount === 'string' && BASE_UNITS.test(amount))
    ) {
        problems.push(AMOUNT_MESSAGE);
    }
    if (
        (creating || access_kind !== undefined) &&
        access_kind !== 'lifetime' &&
        access_kind !== 'pass'
    ) {
        problems.push('access_kind must be one of the following values: lifetime, pass');
    }
    const daysNull = access_days === null && !creating;
    if (
        access_days !== undefined &&
        !daysNull &&
        !(
            Number.isInteger(access_days) &&
            (access_days as number) >= 1 &&
            (access_days as number) <= PASS_DAYS_MAX
        )
    ) {
        problems.push(`access_days must be a whole number from 1 to ${PASS_DAYS_MAX}`);
    }
    if (stops_with_plans !== undefined && typeof stops_with_plans !== 'boolean') {
        problems.push('stops_with_plans must be a boolean value');
    }
    return problems;
}

/** `POST /v1/offers`, as Mesub's DTO refuses it. */
function invalidOffer(body: unknown): Response | null {
    const params = (body ?? {}) as Record<string, unknown>;
    const { access, new_access, token, mint, access_kind, access_days, payout_address } = params;
    const problems = [...nameProblems(params['name']), ...termProblems(params, true)];

    if (access !== undefined && typeof access !== 'string')
        problems.push('access must be a string');
    if (new_access !== undefined) {
        problems.push(
            ...nameProblems((new_access as { name?: unknown } | null)?.name, 'new_access.name'),
        );
    }
    if (access !== undefined && new_access !== undefined) {
        problems.push('Name the access with access or new_access, not both.');
    }
    if (token === undefined && mint === undefined) {
        problems.push('Name the token with token or mint, one of the two.');
    }
    if (access_kind === 'pass' && access_days === undefined) {
        problems.push('access_days is required on a pass');
    }
    if (access_kind === 'lifetime' && access_days !== undefined) {
        problems.push('access_days is refused on a lifetime');
    }
    if (
        payout_address !== undefined &&
        !(typeof payout_address === 'string' && BASE58_ADDRESS.test(payout_address))
    ) {
        problems.push('payout_address must be a Solana address');
    }
    return refused(problems);
}

/** A slug as Mesub's DTO holds `access` to: lowercase words joined by hyphens, a letter among them. */
const ACCESS_SLUG = /^(?=.*[a-z])[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** `PATCH /v1/offers/:id`, as Mesub's DTO refuses it. */
function invalidOfferUpdate(body: unknown): Response | null {
    const params = (body ?? {}) as Record<string, unknown>;

    const { access } = params;

    return refused([
        ...(params['name'] === undefined ? [] : nameProblems(params['name'])),
        ...termProblems(params, false),
        ...(access === undefined ||
        (typeof access === 'string' && access.length <= 50 && ACCESS_SLUG.test(access))
            ? []
            : ['access must be the slug of an access of the project']),
    ]);
}

/** An https URL, or http on localhost. */
function landingUrl(value: unknown): boolean {
    if (typeof value !== 'string') return false;
    try {
        const url = new URL(value);
        return (
            url.protocol === 'https:' ||
            (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
        );
    } catch {
        return false;
    }
}

/** `POST /v1/offers/:id/checkouts`, as Mesub's DTO refuses it. */
function invalidCheckout(body: unknown): Response | null {
    const { external_id, email, success_url, cancel_url } = (body ?? {}) as Record<string, unknown>;
    const problems: string[] = [];

    if (
        external_id !== undefined &&
        (typeof external_id !== 'string' ||
            external_id.trim() === '' ||
            external_id.trim().length > 255)
    ) {
        problems.push('external_id must be between 1 and 255 characters');
    }
    if (
        email !== undefined &&
        !(typeof email === 'string' && EMAIL.test(email.trim().toLowerCase()))
    ) {
        problems.push('email must be an email');
    }
    for (const [field, value] of Object.entries({ success_url, cancel_url })) {
        if (value !== undefined && !landingUrl(value)) {
            problems.push(`${field} must be https, or http on localhost`);
        }
    }
    // Mesub-io/backend#807: past the DTO, a link must name its customer.
    if (problems.length === 0 && external_id === undefined && email === undefined) {
        return error(
            400,
            'customer_required',
            'Name the customer: external_id, or email for a customer you know by email only.',
        );
    }
    return refused(problems);
}

/**
 * Whether a purchase is that customer's, as Mesub matches them
 * (Mesub-io/backend#807): by `external_id`, else by `email` among the
 * purchases carrying no `external_id`. Never by wallet.
 */
/** Whether that purchase is paid and grants its access at `at`: a lifetime, or a pass not ended. */
function holdsAt(purchase: Purchase, at: string): boolean {
    return (
        purchase.status === 'paid' &&
        (purchase.access_until === null || Date.parse(purchase.access_until) > Date.parse(at))
    );
}

/** The key its customer is answered under: their external id, else their email, never the wallet. */
function keyOfBuyer({ external_id, email, slug }: Purchase): string | null {
    if (external_id !== null) return keyOf(customerOf({ external_id }), slug);
    return email === null ? null : keyOf(customerOf({ email }), slug);
}

function sameCustomer(
    purchase: Pick<Purchase, 'external_id' | 'email'>,
    customer: Pick<Purchase, 'external_id' | 'email'>,
): boolean {
    if (customer.external_id !== null) return purchase.external_id === customer.external_id;
    return (
        customer.email !== null &&
        purchase.external_id === null &&
        purchase.email === customer.email
    );
}

/** `POST /v1/plans/:slug/offers`, as Mesub's DTO refuses it. */
function invalidVariants(body: unknown): Response | null {
    const { variants, payout_address } = (body ?? {}) as Record<string, unknown>;

    if (!Array.isArray(variants) || variants.length < 1 || variants.length > 3) {
        return refused(['variants must hold 1 to 3 variants']);
    }
    const problems = variants.flatMap((variant: unknown, at) => {
        if (typeof variant !== 'object' || variant === null)
            return [`variants.${at} must be an object`];
        const params = variant as Record<string, unknown>;
        const own = [
            ...(params['name'] === undefined ? [] : nameProblems(params['name'])),
            ...termProblems(params, true).filter((each) => each !== AMOUNT_MESSAGE),
            ...(typeof params['amount'] === 'string' && BASE_UNITS.test(params['amount'])
                ? []
                : ['Every variant is priced by you, the lifetime too: amount, in base units.']),
        ];
        return own.map((problem) => `variants.${at}.${problem}`);
    });
    if (
        payout_address !== undefined &&
        !(typeof payout_address === 'string' && BASE58_ADDRESS.test(payout_address))
    ) {
        problems.push('payout_address must be a Solana address');
    }
    return refused(problems);
}
