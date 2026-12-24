import type { Customer, ServedAttempt } from './answer.js';
import type { Mesub, Project } from './client.js';
import { type Asked, customerOf } from './customer.js';
import { MesubError } from './errors.js';
import type { Offer } from './offers.js';
import type { Plan } from './plans.js';
import type { PurchaseRecord } from './purchases.js';
import type { BuildOptions, ServerSubscription, SubscriptionAttempt } from './subscriptions.js';
import type { CallOptions } from './transport.js';

/**
 * The routes `@mesub/react` calls on your own server, so the browser never
 * talks to Mesub nor holds a key: a plan to show, the customer's
 * subscriptions, one of them with its payments, and each step of
 * subscribing (a fresh transaction to sign included), cancelling, resuming,
 * closing and paying a late payment now; an offer to show, its checkout
 * link, and the customer's paid purchases. One function, `handleWidget`;
 * the Express and Next entries only carry a request to it.
 *
 * Who is asking comes from `customer`, your own verified auth, as on the
 * guards. A subscription that is not that customer's is answered 404, the
 * same as one that does not exist.
 */

/** Who is asking, from your own auth. Null when nobody is signed in, a 401. */
export type WidgetCustomer<Req> = (
    request: Req,
) => Customer | string | null | undefined | Promise<Customer | string | null | undefined>;

export interface WidgetRoutesOptions<Req> {
    /**
     * Your client, the one your webhook verifies with: it drops the answers
     * cached here when a subscription moves. Defaults to one built from
     * MESUB_API_KEY, whose cache your webhook cannot reach.
     */
    client?: Mesub;
    /**
     * Who is asking, from a session you verified, never from the request
     * itself: `(req) => ({ external_id: req.user.id })`, a wallet or an email.
     * Every subscription created is tied to it, and only its own are reached.
     *
     * `external_id` finds the same customer whatever wallet they pay with, and
     * keeps one you stopped from subscribing again with another wallet: always
     * return it when they have an account with you. Not their email, which can
     * change, and never a fixed value in your code: all your customers would be
     * the same person. The plan's own free trial is given to them once, on
     * whichever wallet; with no `external_id`, once per wallet.
     */
    customer: WidgetCustomer<Req>;
    /**
     * Where that customer's notices go, when `customer` is not an email:
     * `(req) => req.user.email`. Not verified by Mesub.
     */
    email?: (request: Req) => string | null | undefined | Promise<string | null | undefined>;
    /**
     * The free trial of a checkout, in whole days, decided by your server:
     * `(req) => (req.user.invited ? 14 : undefined)`. Undefined for the
     * plan's own, 0 for none. Asked for every new subscription, and never
     * read from what the browser sends.
     *
     * Answer a length for a new customer only. Mesub gives the plan's own
     * trial once to a customer, but one you ask for again to who closed their
     * subscription, or comes on another wallet; and it refuses one (`trial_not_available`) to a
     * customer who comes back over a stopped subscription, who can then only
     * subscribe on undefined or 0.
     */
    trialDays?: (request: Req) => number | undefined | Promise<number | undefined>;
    /**
     * The plans the widget may subscribe to. Any plan of your project by
     * default; name them to keep one off your site.
     */
    plans?: readonly string[];
    /**
     * The offers the widget may show and sell, by id. Any offer of your
     * project by default; name them to keep one off your site.
     */
    offers?: readonly string[];
    /**
     * Where the customer lands once an offer is paid: https, or http on
     * localhost. A string, or `(req) => ...` for one per request.
     */
    successUrl?: WidgetUrl<Req>;
    /** Where the customer goes back from the checkout without paying, as `successUrl`. */
    cancelUrl?: WidgetUrl<Req>;
}

/** A URL of the checkout: the same for everybody, or one per request. */
export type WidgetUrl<Req> =
    string | ((request: Req) => string | null | undefined | Promise<string | null | undefined>);

/** What `handleWidget` takes besides the request, resolved from `WidgetRoutesOptions`. */
export interface WidgetCallOptions {
    /** The signed-in customer's notices and receipts address. */
    email?: string | null | undefined;
    /** Of the subscription to create, from your server only. */
    trialDays?: number | undefined;
    plans?: readonly string[];
    offers?: readonly string[];
    /** Sent with an offer's checkout only. */
    success_url?: string | null | undefined;
    cancel_url?: string | null | undefined;
}

/** A request as the core reads it, whatever the framework. */
export interface WidgetRequest {
    method: string;
    /** After the mount point: `/subscriptions/sub_1/cancel`. */
    path: string;
    /** Parsed JSON, or undefined when there was none. */
    body: unknown;
    /** The request's `Content-Type`, to refuse a POST a plain form could send. */
    contentType: string | null;
}

/** What the core answers: a status and a JSON body. */
export interface WidgetResponse {
    status: number;
    body: unknown;
    headers?: Record<string, string>;
}

/** The most a widget request's body may weigh: a signed transaction is under 2 kB. */
export const MAX_BODY_BYTES = 64 * 1024;

const ACTIONS = ['cancel', 'resume', 'close'] as const;
type Action = (typeof ACTIONS)[number];

/** An id as Mesub writes them: nothing that could rewrite the path. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A plan slug as Mesub writes them: with at least one letter, never a number. */
const SLUG = /^(?=.*[a-z])[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * How long one widget request gives Mesub for all its reads, in milliseconds:
 * a browser is waiting, and a detail or a list makes several calls.
 */
const WIDGET_READ_TIME = 10_000;

/**
 * How every read of one request is made, as a guard's: cut at one deadline,
 * and a 429 handed on at once, never waited out. The client's methods pass
 * their options to the transport whole, which is how these reach it.
 */
function bounded(): CallOptions {
    return { deadline: Date.now() + WIDGET_READ_TIME, retryRateLimited: false };
}

function refusal(status: number, code: string, message: string): WidgetResponse {
    return { status, body: { error: { code, message } } };
}

const NOT_FOUND = () => refusal(404, 'not_found', 'Nothing here.');
const NO_SUBSCRIPTION = () => refusal(404, 'subscription_not_found', 'No such subscription.');

/** Said to the browser for an error Mesub did not word itself. */
const NO_ANSWER = 'Mesub could not answer this request.';

/** Mesub's own words only: the transport's may name `baseUrl` or a network error. */
function said(error: MesubError): string {
    return error.apiCode === null ? NO_ANSWER : error.message;
}

/**
 * Whether Mesub refused your server, not what the customer did: any 401,
 * which Mesub answers only to an API key missing, never issued or rotated
 * since (`missing_api_key`, `invalid_api_key`), or a 403 that names none of
 * Mesub's own codes, from something in front of Mesub turning your server
 * away. Handed on, a 401 reads to `@mesub/react` as "nobody is signed in",
 * and every visitor gets the sign-in screen: thrown instead, a broken
 * integration, for the framework to log and answer 500.
 */
function brokenIntegration(error: MesubError): boolean {
    if (error.status === 401) return true;

    return error.status === 403 && (error.apiCode === null || error.apiCode === 'forbidden');
}

/** A Mesub refusal, handed on with its own status and code, and nothing of the key. */
function fromMesub(error: MesubError): WidgetResponse {
    // No answer from Mesub, or a 2xx this SDK cannot read: a 502 of yours.
    const status = error.status === null || error.status < 400 ? 502 : error.status;
    const retry =
        error.retryAfter === null
            ? undefined
            : { 'Retry-After': String(Math.ceil(error.retryAfter / 1000)) };

    return {
        status,
        body: {
            error: {
                code: error.apiCode ?? error.code,
                message: said(error),
                ...cancelledOf(error),
            },
        },
        ...(retry && { headers: retry }),
    };
}

/**
 * What a subscribe refused over a cancelled subscription adds (Mesub-io/backend#690),
 * as Mesub sent it: the blocking one's id when it is this customer's, else
 * null, whether to resume it, and from when it closes. Nothing on any other
 * refusal, nor from a Mesub that does not send them.
 */
function cancelledOf(error: MesubError) {
    if (error.apiCode !== 'subscription_cancelled' || error.canResume === null) return {};

    return {
        subscription_id: error.subscriptionId,
        can_resume: error.canResume,
        closable_from: error.closableFrom,
    };
}

function isString(value: unknown): value is string {
    return typeof value === 'string' && value !== '';
}

function fieldsOf(body: unknown): Record<string, unknown> | null {
    return typeof body === 'object' && body !== null && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
}

/** Far more features than a widget has: a longer list is not one, and is not read. */
const MAX_FEATURES = 32;

/**
 * Whether the browser can show a free trial: `features`, in the body of what
 * `@mesub/react` has built, is a list of words with `trial` among them. In the
 * body, not a header, which the site's CORS would have to allow. Anything else
 * is a no, never an error, and nothing of the list is handed on.
 */
function showsTrial(features: unknown): boolean {
    return (
        Array.isArray(features) &&
        features.length <= MAX_FEATURES &&
        features.every((each) => typeof each === 'string') &&
        features.includes('trial')
    );
}

/** Whether that subscription is the customer's: by the same identifier it was asked with. */
function isTheirs(subscription: ServerSubscription, asked: Asked): boolean {
    if (asked.kind === 'wallet') return subscription.wallet === asked.value;
    if (asked.kind === 'external_id') return subscription.external_id === asked.value;

    return subscription.email === asked.value;
}

/** What a browser gets of a subscription: the merchant's own id and email stay on the server. */
function shown(subscription: ServerSubscription) {
    const { email: _email, external_id: _externalId, ...rest } = subscription;

    return rest;
}

/** `GET /subscriptions` reads pages of 100, Mesub's largest, and 5 at most. */
const LIST_PAGE = 100;
const LIST_MAX_PAGES = 5;

/** What `GET /subscriptions` answers. */
export interface WidgetSubscriptionList {
    /** Newest first, expired checkouts included: the 500 newest at most. */
    subscriptions: Array<Omit<ServerSubscription, 'email' | 'external_id'>>;
    /** True when the customer has more than those, which are not read. */
    has_more: boolean;
}

/** One pull attempt as the browser gets it: the fields Mesub serves, and no other. */
export interface WidgetPayment {
    attempted_at: string;
    /** `paid`, `skipped`, `rejected` or `blocked` today; a newer one is handed on as is. */
    outcome: string;
    /** What was asked for, in the mint's smallest unit; on a paid one, what was paid. */
    amount: string;
    /**
     * That amount in dollars when it was attempted, a decimal string. Null
     * until Mesub priced it, and from a Mesub that does not say.
     */
    amount_usd: string | null;
    /**
     * Mesub's short reason, null on a paid one, as on `ServedAttempt`: snake
     * case, an open string with the `program_${number}` and
     * `solana_${number}` families.
     */
    reason: string | null;
    /** The transaction that paid. Null on every outcome but `paid`. */
    signature: string | null;
    /** A retry of a missed charge. Null from a Mesub that does not say. */
    retry: boolean | null;
    /**
     * Which retry and out of how many, as Mesub recorded them when it ran:
     * 2 and 3 for "retry 2 / 3". Null when it is no retry of the plan's, or
     * Mesub does not say.
     */
    retry_number: number | null;
    retries_allowed: number | null;
    /** The start of the period it was for. Null when Mesub recorded none or does not say. */
    period_start: string | null;
}

/** What `GET /subscriptions/:id` answers. */
export interface WidgetSubscriptionDetail {
    subscription: Omit<ServerSubscription, 'email' | 'external_id'>;
    /** What Mesub pulls next, soonest first: one entry at most, none when nothing is due. */
    upcoming: WidgetUpcoming[];
    /**
     * This subscription's own pull attempts, newest first: the first page,
     * twenty at most, so not always its full history. Null when they could
     * not be read: `payments_error` says why.
     */
    payments: WidgetPayment[] | null;
    /**
     * What it paid since it began, counted by Mesub over all its attempts,
     * not over `payments`: how many were paid, and their sum in the mint's
     * smallest unit. Null when the read failed, and from a Mesub that does
     * not serve it: never summed here.
     */
    paid: { count: number; amount: string } | null;
    /** Why `payments` is null; null otherwise. */
    payments_error: { code: string; message: string } | null;
}

/** The one pull Mesub announces next for a subscription. */
export interface WidgetUpcoming {
    /** `charge` at the due date of a running one or the end of a free trial, `retry` of a missed one. */
    kind: 'charge' | 'retry';
    due_at: string;
    /**
     * The plan's price in the mint's smallest unit, and as a person counts
     * it. Null when the plan could not be read, never guessed.
     */
    amount: string | null;
    amount_display: string | null;
    /**
     * The plan's amount in dollars at the latest price Mesub knows, a decimal
     * string such as `"9.99"`: an estimate to show beside the amount, never
     * what is charged. Null when Mesub knows no price, and when the plan could
     * not be read.
     */
    amount_usd: string | null;
    /**
     * On a `retry`, which one it will be and out of how many: 2 and 3 for
     * "next try 2 / 3". Null on a `charge`, and when Mesub does not say.
     */
    retry_number: number | null;
    retries_allowed: number | null;
}

/** How long the plan and offer lists read for the widget are kept. */
const LIST_TTL_MS = 60_000;

interface HeldList<T> {
    /** Shared while the request is out. */
    items: Promise<T[]>;
    /** Infinity until Mesub answered. */
    until: number;
}

// Per client, so two projects never share a plan nor an offer.
const planLists = new WeakMap<Mesub, HeldList<Plan>>();
const offerLists = new WeakMap<Mesub, HeldList<Offer>>();
const projects = new WeakMap<Mesub, HeldList<Project>>();

/**
 * A list for the widget routes: public reads must not spend the API key's
 * rate limit, so one call per TTL whatever is asked. A failed read is
 * forgotten at once.
 */
function heldList<T>(
    lists: WeakMap<Mesub, HeldList<T>>,
    client: Mesub,
    load: () => Promise<T[]>,
): Promise<T[]> {
    let list = lists.get(client);

    if (!list || list.until <= Date.now()) {
        // Shared while in flight: bound by the first asker's deadline, as a guard's flight.
        const fresh: HeldList<T> = { items: load(), until: Infinity };

        list = fresh;
        lists.set(client, fresh);
        fresh.items.then(
            () => {
                fresh.until = Date.now() + LIST_TTL_MS;
            },
            () => {
                if (lists.get(client) === fresh) lists.delete(client);
            },
        );
    }

    return list.items;
}

/** A plan for the widget routes, from the project's list: null, with no call, for a slug not in it. */
async function planOf(client: Mesub, slug: string, read: CallOptions): Promise<Plan | null> {
    const plans = await heldList(planLists, client, () => client.plans.list(read));

    return plans.find((plan) => plan.slug === slug) ?? null;
}

/** An offer for the widget routes, from the project's list, as `planOf`. */
async function offerOf(client: Mesub, id: string, read: CallOptions): Promise<Offer | null> {
    const offers = await heldList(
        offerLists,
        client,
        async () => (await client.offers.list({}, read)).offers,
    );

    return offers.find((offer) => offer.id === id) ?? null;
}

/** The project as a page shows it. */
interface ProjectShown {
    project_name: string;
    logo_url: string | null;
}

/**
 * The project's name and logo, from `GET /v1/project` (Mesub-io/backend#852),
 * read once and held like the plan list. A back older than the fields
 * serves them on each plan only: from the plan list the widget holds then.
 * Empty, never guessed, for such a back's project without a plan, and when
 * nothing could be read.
 */
async function projectOf(client: Mesub, read: CallOptions): Promise<ProjectShown> {
    try {
        const [project] = await heldList(projects, client, async () => [
            await client.project(read),
        ]);

        if (project && project.name !== null)
            return { project_name: project.name, logo_url: project.logo_url };
    } catch (error) {
        if (!(error instanceof MesubError) || brokenIntegration(error)) throw error;
    }
    try {
        const [plan] = await heldList(planLists, client, () => client.plans.list(read));

        if (plan) return { project_name: plan.project_name, logo_url: plan.logo_url };
    } catch (error) {
        if (!(error instanceof MesubError) || brokenIntegration(error)) throw error;
    }

    return { project_name: '', logo_url: null };
}

/** An amount in base units as a person counts it: `200000000` at 6 decimals is `200`. */
function displayOf(amount: string, decimals: number): string {
    const units = amount.padStart(decimals + 1, '0');
    const whole = units.slice(0, units.length - decimals).replace(/^0+(?=\d)/, '');
    const fraction = units.slice(units.length - decimals).replace(/0+$/, '');

    return fraction ? `${whole}.${fraction}` : whole;
}

/** A token as `@mesub/react` reads it on a plan: one of the list is vouched for. */
export interface WidgetToken {
    symbol: string | null;
    name: string | null;
    logo_url: string | null;
    verified: boolean;
}

/** What `GET /offers/:id` answers: an offer as a buy button shows it. */
export interface WidgetOffer {
    id: string;
    name: string;
    description: string | null;
    project_name: string;
    logo_url: string | null;
    /** The price in the token's base units, a string. */
    amount: string;
    /** The price as a person counts it: `"200"`. */
    amount_display: string;
    decimals: number;
    /** USDC, USDT, PYUSD or SOL; null for any other mint. */
    symbol: string | null;
    /**
     * The token's mint; null for SOL. With `symbol` null, the only name the
     * token has: show it short, `4B7X…ZbQb`, as the checkout does.
     */
    mint: string | null;
    /** Null for a mint off the list: show it as unverified. */
    token: WidgetToken | null;
    /** The price in dollars at the latest price known; null when the token has none. */
    amount_usd: string | null;
    access_kind: Offer['access_kind'];
    /** A pass's length in days; null on a lifetime. */
    access_days: number | null;
    /** Whether it sells now: show "Buy" only when true. */
    available: boolean;
}

/** One paid purchase as the browser gets it: the merchant's own id and email stay on the server. */
export interface WidgetPurchase {
    id: string;
    offer: { id: string; name: string };
    project_name: string;
    logo_url: string | null;
    amount: string;
    amount_display: string;
    decimals: number;
    symbol: string | null;
    /** The token's mint; null for SOL. With `symbol` null, show it short. */
    mint: string | null;
    access_kind: PurchaseRecord['access_kind'];
    /** On a pass, when its access ends; null for a lifetime. */
    access_until: string | null;
    paid_at: string;
    /** The transaction that paid it. */
    tx_id: string | null;
}

/** What `GET /purchases` answers. */
export interface WidgetPurchaseList {
    /** Paid ones only, newest first: the 500 newest at most. */
    purchases: WidgetPurchase[];
    /** True when the customer has more than those, which are not read. */
    has_more: boolean;
}

function offerShown(offer: Offer, project: ProjectShown): WidgetOffer {
    const { token } = offer;

    return {
        id: offer.id,
        name: offer.name,
        description: offer.description,
        ...project,
        // The offer's own logo first, as the checkout shows it (Mesub-io/backend#858).
        logo_url: offer.logo_url ?? project.logo_url,
        amount: offer.amount,
        amount_display: displayOf(offer.amount, offer.decimals),
        decimals: offer.decimals,
        symbol: token,
        mint: offer.mint,
        token:
            token === null ? null : { symbol: token, name: null, logo_url: null, verified: true },
        amount_usd: offer.amount_usd,
        access_kind: offer.access_kind,
        access_days: offer.access_days,
        // `?? status` for a back older than the field (Mesub-io/backend#853).
        available: offer.available ?? offer.status === 'active',
    };
}

function purchaseShown(purchase: PurchaseRecord, project: ProjectShown): WidgetPurchase {
    return {
        id: purchase.id,
        offer: { id: purchase.offer_id, name: purchase.offer_name },
        ...project,
        amount: purchase.amount,
        amount_display: displayOf(purchase.amount, purchase.decimals),
        decimals: purchase.decimals,
        symbol: purchase.token,
        mint: purchase.mint ?? mintOf(purchase.asset),
        access_kind: purchase.access_kind,
        access_until: purchase.access_until,
        // A paid one has its date: the list asks for paid ones only.
        paid_at: purchase.paid_at!,
        tx_id: purchase.tx_id,
    };
}

/**
 * The mint of a CAIP-19 asset, `solana:<chain>/token:<mint>`; null for SOL
 * (`slip44:501`) and anything else. A purchase's own `mint` comes first:
 * this only covers a back that leaves it out for a token off the list.
 */
function mintOf(asset: string): string | null {
    return /\/token:([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(asset)?.[1] ?? null;
}

const NO_OFFER = () => refusal(404, 'offer_not_found', 'No such offer.');

/**
 * Purchases go by the customer Mesub knows: your own id for them, or their
 * email alone. A wallet names nobody a purchase belongs to: named by wallet,
 * the customer gets a clear refusal, never another's.
 */
const NEEDS_EXTERNAL_ID = () =>
    refusal(
        400,
        'external_id_required',
        'Purchases go by your own id for the customer, or their email: name them with external_id or email.',
    );

/**
 * Whether a purchase is the customer's: by `external_id`, or, for one named
 * by email, a purchase carrying that email and no `external_id`, as Mesub
 * matches them.
 */
function purchaseOf(asked: Asked, purchase: PurchaseRecord): boolean {
    return asked.kind === 'external_id'
        ? purchase.external_id === asked.value
        : purchase.external_id === null && purchase.email?.toLowerCase() === asked.value;
}

/**
 * What Mesub will pull next: the next charge of a running subscription, the
 * first one of a free trial, the next retry of a late one, and nothing for any other, a parked seat
 * included. One event at most: later periods are not served, so not computed.
 * On Free a late one has no retry of Mesub's, only `retry_deadline`.
 */
async function upcomingOf(
    client: Mesub,
    subscription: ServerSubscription,
    read: CallOptions,
): Promise<WidgetUpcoming[]> {
    const { status, plan } = subscription;
    const next =
        status === 'active' || status === 'trialing'
            ? { kind: 'charge' as const, due_at: subscription.next_charge_at }
            : status === 'unpaid'
              ? { kind: 'retry' as const, due_at: subscription.next_retry_at }
              : null;

    // A date on any other status is no pull Mesub will run.
    if (!next || next.due_at === null || subscription.paused) return [];

    let price: Pick<Plan, 'amount' | 'amount_display' | 'amount_usd'> | null = null;

    if (plan !== null && SLUG.test(plan)) {
        try {
            price = await planOf(client, plan, read);
        } catch (error) {
            if (!(error instanceof MesubError) || brokenIntegration(error)) throw error;
        }
    }

    const retry = next.kind === 'retry';

    return [
        {
            kind: next.kind,
            due_at: next.due_at,
            amount: price?.amount ?? null,
            amount_display: price?.amount_display ?? null,
            amount_usd: price?.amount_usd ?? null,
            // Mesub's own, never counted here; `?? null` for a subscription cached by an older SDK.
            retry_number: retry ? (subscription.next_retry_number ?? null) : null,
            retries_allowed: retry ? (subscription.retries_allowed ?? null) : null,
        },
    ];
}

/** The statuses nothing is ever pulled in: a checkout that never started. */
const NEVER_STARTED = ['pending', 'expired', 'failed'];

function payment(attempt: SubscriptionAttempt): WidgetPayment {
    return {
        attempted_at: attempt.attempted_at,
        outcome: attempt.outcome,
        amount: attempt.amount,
        // `?? null` for an attempt handed by a client that predates the field.
        amount_usd: attempt.amount_usd ?? null,
        reason: attempt.reason,
        signature: attempt.signature,
        retry: attempt.retry,
        retry_number: attempt.retry_number,
        retries_allowed: attempt.retries_allowed,
        period_start: attempt.period_start,
    };
}

/** An attempt of `/v1/access`, which says nothing of retries nor periods. */
function olderPayment(attempt: ServedAttempt): WidgetPayment {
    return {
        attempted_at: attempt.attempted_at,
        outcome: attempt.outcome,
        amount: attempt.amount,
        amount_usd: null,
        reason: attempt.reason,
        signature: attempt.signature,
        retry: null,
        retry_number: null,
        retries_allowed: null,
        period_start: null,
    };
}

type Payments = Omit<WidgetSubscriptionDetail, 'subscription' | 'upcoming'>;

function unlisted(code: string, message: string): Payments {
    return { payments: null, paid: null, payments_error: { code, message } };
}

/**
 * A subscription's own pull attempts and what it paid, from
 * `GET /v1/subscriptions/:id/attempts`. A Mesub that predates the route
 * (Mesub-io/backend#289) answers a 404 that names no code for it: its payments are then
 * read the older way, without a total.
 */
async function paymentsOf(
    client: Mesub,
    subscription: ServerSubscription,
    read: CallOptions,
): Promise<Payments> {
    try {
        const page = await client.subscriptions.attempts(subscription.id, {}, read);

        return { payments: page.data.map(payment), paid: page.paid, payments_error: null };
    } catch (error) {
        if (!(error instanceof MesubError) || brokenIntegration(error)) throw error;
        // No such route, not no such subscription: that one names its code.
        if (error.status === 404 && error.apiCode === null) {
            return olderPaymentsOf(client, subscription, read);
        }

        // The subscription was read: it is answered without them, so the dialog still opens.
        return unlisted(error.apiCode ?? error.code, said(error));
    }
}

/**
 * The last pull attempts as a Mesub without the attempts route serves them:
 * through `/v1/access` only, five at most, for the subscription in force on
 * that wallet and plan, naming no id. They are this one's only when the
 * answer started when this one did. No total: five attempts are not one.
 */
async function olderPaymentsOf(
    client: Mesub,
    subscription: ServerSubscription,
    read: CallOptions,
): Promise<Payments> {
    const { plan, wallet, confirmed_at: confirmedAt } = subscription;
    const listed = (payments: WidgetPayment[]): Payments => ({
        payments,
        paid: null,
        payments_error: null,
    });

    // Never started, so never pulled: nothing to ask.
    if (confirmedAt === null && NEVER_STARTED.includes(subscription.status)) return listed([]);
    if (plan === null || !SLUG.test(plan)) {
        return unlisted('plan_without_slug', 'Its plan has no slug to read payments by.');
    }

    try {
        const answer = await client.access({ wallet }, plan, { attempts: true, ...read });
        const same =
            confirmedAt !== null &&
            answer.subscribed_since !== null &&
            Date.parse(answer.subscribed_since) === Date.parse(confirmedAt);

        if (!same) {
            return unlisted(
                'not_the_current_subscription',
                'This Mesub serves payments for the current subscription of a wallet on a plan only.',
            );
        }

        return listed(
            (answer.attempts ?? [])
                .map(olderPayment)
                .sort((a, b) => Date.parse(b.attempted_at) - Date.parse(a.attempted_at)),
        );
    } catch (error) {
        if (!(error instanceof MesubError) || brokenIntegration(error)) throw error;

        return unlisted(error.apiCode ?? error.code, said(error));
    }
}

/**
 * Answers one request of the widget. `asked` is who your auth says is asking,
 * already normalised, or null for nobody; `email` their notices' address.
 *
 * Never throws for what the caller sent or what Mesub refused of the
 * customer's request: both are answered. An integration error is thrown to
 * the framework, which logs it and answers 500: Mesub refusing your API key
 * (its 401, never handed on as the customer's own) or something in front of
 * Mesub refusing your server (a 403 without Mesub's code), and anything that
 * is not a MesubError. The 401 answered here means nobody is signed in, only.
 */
export async function handleWidget(
    client: Mesub,
    request: WidgetRequest,
    asked: Asked | null,
    options: WidgetCallOptions = {},
): Promise<WidgetResponse> {
    const segments = request.path.split('?')[0]!.split('/').filter(Boolean);
    const method = request.method.toUpperCase();
    const read = bounded();

    try {
        // A plan is public: the page shows its price before anybody signs in.
        if (method === 'GET' && segments.length === 2 && segments[0] === 'plans') {
            const slug = segments[1]!;

            if (!SLUG.test(slug) || (options.plans && !options.plans.includes(slug))) {
                return refusal(404, 'plan_not_found', 'No such plan.');
            }

            const plan = await planOf(client, slug, read);

            return plan
                ? { status: 200, body: plan }
                : refusal(404, 'plan_not_found', 'No such plan.');
        }

        if (segments[0] === 'offers') return await offerRoute(client, request, asked, options);
        if (segments[0] === 'purchases') return await purchasesRoute(client, request, asked);
        if (segments[0] !== 'subscriptions') return NOT_FOUND();
        if (method !== 'GET' && method !== 'POST') {
            return refusal(405, 'method_not_allowed', 'GET or POST.');
        }
        if (!asked) return refusal(401, 'unauthenticated', 'Sign in first.');

        if (method === 'GET' && segments.length === 2) {
            const id = segments[1]!;

            if (!ID.test(id)) return NO_SUBSCRIPTION();

            // Theirs first: another customer's is not read any further.
            const subscription = await client.subscriptions.retrieve(id, read);
            if (!isTheirs(subscription, asked)) return NO_SUBSCRIPTION();

            const [upcoming, payments] = await Promise.all([
                upcomingOf(client, subscription, read),
                paymentsOf(client, subscription, read),
            ]);
            const detail: WidgetSubscriptionDetail = {
                subscription: shown(subscription),
                upcoming,
                ...payments,
            };

            return { status: 200, body: detail };
        }

        if (method === 'GET') {
            if (segments.length !== 1) return NOT_FOUND();

            const params = { ...customerParam(asked), limit: LIST_PAGE };
            let page = await client.subscriptions.list(params, read);
            const subscriptions = [...page.data];

            const more = () => page.has_more && page.data.length > 0;

            // One browser request is LIST_MAX_PAGES calls to Mesub at most.
            for (let pages = 1; more() && pages < LIST_MAX_PAGES; pages++) {
                page = await client.subscriptions.list(
                    { ...params, starting_after: page.data.at(-1)!.id },
                    read,
                );
                subscriptions.push(...page.data);
            }

            const list: WidgetSubscriptionList = {
                subscriptions: subscriptions.map(shown),
                has_more: more(),
            };

            return { status: 200, body: list };
        }

        // A JSON body cannot be sent by a plain form from another site.
        if (!request.contentType?.toLowerCase().startsWith('application/json')) {
            return refusal(415, 'unsupported_media_type', 'Send JSON.');
        }

        const body = fieldsOf(request.body) ?? {};
        // `@mesub/react` draws the checkout: an older one that cannot show a
        // free trial must never be handed one, whatever this release can do.
        const build: BuildOptions = { announceTrial: showsTrial(body['features']) };

        if (segments.length === 1) {
            const { plan, wallet } = body;

            if (!isString(plan) || !SLUG.test(plan) || !isString(wallet)) {
                return refusal(400, 'invalid_request', 'A plan and a wallet are needed.');
            }
            if (options.plans && !options.plans.includes(plan)) {
                return refusal(404, 'plan_not_found', 'No such plan.');
            }
            // Named by wallet, the customer is that wallet: no other may be subscribed for them.
            if (asked.kind === 'wallet' && asked.value !== wallet) {
                return refusal(403, 'wallet_mismatch', 'Connect the wallet you signed in with.');
            }

            const email = asked.kind === 'email' ? asked.value : options.email;
            const created = await client.subscriptions.create(
                {
                    plan,
                    wallet,
                    ...(asked.kind === 'external_id' && { external_id: asked.value }),
                    ...(isString(email) && { email }),
                    // Your server's word, never the body's, and never `reopen`:
                    // a customer you stopped is not let back from a page. Your
                    // server calls `subscriptions.reopen` first.
                    trial_days: options.trialDays,
                },
                build,
            );

            return { status: 201, body: created };
        }

        const id = segments[1]!;
        const step = segments.slice(2).join('/');

        if (!ID.test(id)) return NO_SUBSCRIPTION();

        const known = [
            'submit',
            'transaction',
            'retry',
            ...ACTIONS,
            ...ACTIONS.map((action) => `${action}/confirm`),
            ...ACTIONS.map((action) => `${action}/submit`),
        ];
        if (!known.includes(step)) return NOT_FOUND();

        // Before anything is built or confirmed: is it theirs at all.
        const subscription = await client.subscriptions.retrieve(id, read);
        if (!isTheirs(subscription, asked)) return NO_SUBSCRIPTION();

        if (step === 'submit') {
            const { transaction, terms_signature: termsSignature } = body;

            if (!isString(transaction) || !isString(termsSignature)) {
                return refusal(
                    400,
                    'invalid_request',
                    'The signed transaction and the terms signature are needed.',
                );
            }

            const settled = await client.subscriptions.submit(id, {
                transaction,
                terms_signature: termsSignature,
            });

            return { status: 201, body: { ...settled, subscription: shown(settled.subscription) } };
        }

        // A fresh transaction for a pending one (Mesub-io/backend#427): answered as subscribing is.
        if (step === 'transaction') {
            return { status: 201, body: await client.subscriptions.transaction(id, build) };
        }

        // Pay now (Mesub-io/backend#354): nothing to sign, the outcome comes with the pull.
        if (step === 'retry') {
            const retried = await client.subscriptions.retry(id);

            return { status: 202, body: { subscription: shown(retried) } };
        }

        const [action, then] = step.split('/') as [Action, 'confirm' | 'submit' | undefined];

        if (!then) {
            // Handed on as is: with `signs_first` when Mesub pays the fee, for `.../submit`.
            return { status: 201, body: await client.subscriptions[action](id, build) };
        }

        // Signed without being sent (Mesub-io/backend#742): Mesub sends it and settles it.
        if (then === 'submit') {
            const { transaction } = body;
            if (!isString(transaction)) {
                return refusal(400, 'invalid_request', 'The signed transaction is needed.');
            }

            const submitted = await client.subscriptions[SUBMIT[action]](id, { transaction });

            return {
                status: 201,
                body: { ...submitted, subscription: shown(submitted.subscription) },
            };
        }

        const { signature } = body;
        if (!isString(signature)) {
            return refusal(400, 'invalid_request', 'The signature of the transaction is needed.');
        }

        const confirmed = await client.subscriptions[CONFIRM[action]](id, { signature });

        return {
            status: 201,
            body: { ...confirmed, subscription: shown(confirmed.subscription) },
        };
    } catch (error) {
        if (!(error instanceof MesubError) || brokenIntegration(error)) throw error;
        // An unknown id is Mesub's 404, answered as ours: nothing tells the two apart.
        if (error.apiCode === 'subscription_not_found') return NO_SUBSCRIPTION();

        return fromMesub(error);
    }
}

/** `GET /offers/:id`, public, and `POST /offers/:id/checkout`, signed in. */
async function offerRoute(
    client: Mesub,
    request: WidgetRequest,
    asked: Asked | null,
    options: WidgetCallOptions,
): Promise<WidgetResponse> {
    const segments = request.path.split('?')[0]!.split('/').filter(Boolean);
    const method = request.method.toUpperCase();
    const id = segments[1];
    const read = bounded();

    const isShow = segments.length === 2;
    const isCheckout = segments.length === 3 && segments[2] === 'checkout';
    if (!isShow && !isCheckout) return NOT_FOUND();
    if (method !== (isShow ? 'GET' : 'POST')) {
        return refusal(405, 'method_not_allowed', isShow ? 'GET.' : 'POST.');
    }
    if (!ID.test(id!) || (options.offers && !options.offers.includes(id!))) return NO_OFFER();

    // An offer is public: the page shows its price before anybody signs in.
    if (isShow) {
        const offer = await offerOf(client, id!, read);
        // Taken down: it is no offer of the page any more.
        if (!offer || offer.status === 'archived') return NO_OFFER();

        return { status: 200, body: offerShown(offer, await projectOf(client, read)) };
    }

    if (!asked) return refusal(401, 'unauthenticated', 'Sign in first.');
    // A JSON body cannot be sent by a plain form from another site.
    if (!request.contentType?.toLowerCase().startsWith('application/json')) {
        return refusal(415, 'unsupported_media_type', 'Send JSON.');
    }
    if (asked.kind === 'wallet') return NEEDS_EXTERNAL_ID();

    const { email, success_url, cancel_url } = options;
    const { url } = await client.offers.checkout(id!, {
        // Named by email, the customer is that email: the receipt goes there too.
        ...(asked.kind === 'external_id'
            ? { external_id: asked.value, ...(isString(email) && { email }) }
            : { email: asked.value }),
        ...(isString(success_url) && { success_url }),
        ...(isString(cancel_url) && { cancel_url }),
    });

    return { status: 201, body: { url } };
}

/** `GET /purchases`: the signed-in customer's paid purchases, and no one else's. */
async function purchasesRoute(
    client: Mesub,
    request: WidgetRequest,
    asked: Asked | null,
): Promise<WidgetResponse> {
    const segments = request.path.split('?')[0]!.split('/').filter(Boolean);

    if (segments.length !== 1) return NOT_FOUND();
    if (request.method.toUpperCase() !== 'GET') return refusal(405, 'method_not_allowed', 'GET.');
    if (!asked) return refusal(401, 'unauthenticated', 'Sign in first.');
    if (asked.kind === 'wallet') return NEEDS_EXTERNAL_ID();

    const read = bounded();
    const params = {
        ...(asked.kind === 'external_id' ? { external_id: asked.value } : { email: asked.value }),
        status: 'paid' as const,
        limit: LIST_PAGE,
    };
    let page = await client.purchases.list(params, read);
    const purchases = [...page.data];
    const more = () => page.has_more && page.data.length > 0;

    // One browser request is LIST_MAX_PAGES calls to Mesub at most.
    for (let pages = 1; more() && pages < LIST_MAX_PAGES; pages++) {
        page = await client.purchases.list(
            { ...params, starting_after: page.data.at(-1)!.id },
            read,
        );
        purchases.push(...page.data);
    }

    const project = await projectOf(client, read);
    const list: WidgetPurchaseList = {
        // Mesub filtered them; checked again, so another customer's is never shown.
        purchases: purchases
            .filter((each) => purchaseOf(asked, each) && each.status === 'paid')
            .map((each) => purchaseShown(each, project)),
        has_more: more(),
    };

    return { status: 200, body: list };
}

const CONFIRM = {
    cancel: 'confirmCancel',
    resume: 'confirmResume',
    close: 'confirmClose',
} as const satisfies Record<Action, string>;

const SUBMIT = {
    cancel: 'submitCancel',
    resume: 'submitResume',
    close: 'submitClose',
} as const satisfies Record<Action, string>;

function customerParam(asked: Asked): Customer {
    if (asked.kind === 'wallet') return { wallet: asked.value };

    return asked.kind === 'email' ? { email: asked.value } : { external_id: asked.value };
}

/**
 * Who your auth says is asking, normalised as Mesub reads it. Null for
 * nobody; a value Mesub cannot be asked about is a broken integration, thrown.
 */
export async function widgetCustomer<Req>(
    request: Req,
    customer: WidgetCustomer<Req>,
): Promise<Asked | null> {
    const named = await customer(request);

    if (named === null || named === undefined) return null;

    const asked = customerOf(named);

    if (asked.value === '') {
        throw new TypeError(
            '`customer` returned an empty value: return null when nobody is signed in.',
        );
    }

    return asked;
}

/** Checked when the routes are built: without `customer` they would serve anybody. */
export function checkWidgetOptions<Req>(options: WidgetRoutesOptions<Req>): void {
    if (typeof options?.customer !== 'function') {
        throw new TypeError(
            'The widget routes need `customer`: a function of the request returning who is signed in.',
        );
    }
    if (options.plans !== undefined && !options.plans.every((plan) => SLUG.test(plan))) {
        throw new TypeError('`plans` is a list of plan slugs.');
    }
    if (options.offers !== undefined && !options.offers.every((offer) => ID.test(offer))) {
        throw new TypeError('`offers` is a list of offer ids.');
    }
    if (options.trialDays !== undefined && typeof options.trialDays !== 'function') {
        throw new TypeError('`trialDays` is a function of the request returning a number of days.');
    }
    for (const name of ['successUrl', 'cancelUrl'] as const) {
        const url = options[name];
        if (url !== undefined && typeof url !== 'string' && typeof url !== 'function') {
            throw new TypeError(
                `\`${name}\` is a URL, or a function of the request returning one.`,
            );
        }
    }
}

/** A read anybody may make, signed in or not: a plan, or an offer, to show its price. */
export function isPublicRead(method: string, path: string): boolean {
    const segments = path.split('?')[0]!.split('/').filter(Boolean);

    return (
        method.toUpperCase() === 'GET' &&
        segments.length === 2 &&
        (segments[0] === 'plans' || segments[0] === 'offers')
    );
}

/**
 * What `handleWidget` takes besides the request, from the routes' options:
 * the email of a signed-in customer, the trial of a new subscription, and the
 * checkout URLs on a checkout only.
 */
export async function widgetCallOptions<Req>(
    options: WidgetRoutesOptions<Req>,
    request: Req,
    asked: Asked | null,
    method: string,
    path: string,
): Promise<WidgetCallOptions> {
    const segments = path.split('?')[0]!.split('/').filter(Boolean);
    const posts = asked !== null && method.toUpperCase() === 'POST';
    const checkout = posts && segments[0] === 'offers';
    const subscribes = posts && segments.length === 1 && segments[0] === 'subscriptions';
    const urlOf = async (url: WidgetUrl<Req> | undefined) =>
        typeof url === 'function' ? await url(request) : url;

    return {
        email: asked && options.email ? await options.email(request) : undefined,
        ...(subscribes && options.trialDays && { trialDays: await options.trialDays(request) }),
        ...(options.plans && { plans: options.plans }),
        ...(options.offers && { offers: options.offers }),
        ...(checkout && {
            success_url: await urlOf(options.successUrl),
            cancel_url: await urlOf(options.cancelUrl),
        }),
    };
}
