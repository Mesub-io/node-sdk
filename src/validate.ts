import type { Access, AccessesList } from './accesses.js';
import type { AccessAnswer, AccessList, ServedAttempt } from './answer.js';
import type { Project } from './client.js';
import type { EventList } from './events.js';
import { MesubError } from './errors.js';
import type { Checkout, Offer, OfferList, Purchase } from './offers.js';
import type { OfferVariant, OfferVariants, Plan, PlanToken } from './plans.js';
import type { PurchaseList, PurchaseRecord } from './purchases.js';
import type {
    ConfirmResult,
    Deposit,
    ServerSubscription,
    ServerSubscriptionList,
    SponsorDeclined,
    ReopenResult,
    StopResult,
    SubmitResult,
    SubscribeCosts,
    SubscribeTransaction,
    SubscriptionAttempt,
    SubscriptionAttemptList,
    TokenFee,
    WalletTransaction,
} from './subscriptions.js';
import type {
    AccessChangedDetail,
    CreatedDetail,
    EndedDetail,
    KnownEvent,
    MesubEvent,
    PaymentFailedDetail,
    RenewalUpcomingDetail,
    RenewedDetail,
    StoppedDetail,
    TrialNotConvertedDetail,
    WebhookEvent,
    WebhookEventType,
} from './webhooks.js';

/** One field of an answer: how to tell it is right, and what it should have been. */
interface Field {
    check: (value: unknown) => boolean;
    expected: string;
    /**
     * A field newer than some backs still serving: absent, it is set to this
     * value rather than refused, so the answer still holds its type. A
     * function builds a fresh one for each answer.
     */
    absent?: null | false | (() => unknown);
    /** A field the back leaves out when it has nothing to say: absent is fine, as is. */
    optional?: true;
}

const STRING: Field = { check: (value) => typeof value === 'string', expected: 'a string' };
const STRING_OR_NULL: Field = {
    check: (value) => value === null || typeof value === 'string',
    expected: 'a string or null',
};
const OPTIONAL_STRING: Field = { ...STRING, optional: true };
const COUNT: Field = {
    check: (value) => typeof value === 'number' && Number.isInteger(value) && value >= 0,
    expected: 'a whole number',
};
const BOOLEAN: Field = { check: (value) => typeof value === 'boolean', expected: 'a boolean' };
const OBJECT: Field = { check: isObject, expected: 'an object' };
const CUT: Field = {
    check: (value) => value === null || isObject(value),
    expected: 'an object or null',
};
const LIST_OF: Field = { check: Array.isArray, expected: 'a list' };
const DATE: Field = { check: isDate, expected: 'a date' };
const DATE_OR_NULL: Field = {
    check: (value) => value === null || isDate(value),
    expected: 'a date or null',
};
/** `retry_deadline`, served since Mesub-io/backend#191: null when a back predates it. */
const RETRY_DEADLINE: Field = { ...DATE_OR_NULL, absent: null };
/** `paused` and `end_reason`, served since Mesub-io/backend#236: false and null before it. */
const PAUSED: Field = { ...BOOLEAN, absent: false };
const END_REASON: Field = { ...STRING_OR_NULL, absent: null };
/** `blocked_since` and `blocked_reason`, served since Mesub-io/backend#398: null before it. */
const BLOCKED_SINCE: Field = { ...DATE_OR_NULL, absent: null };
const BLOCKED_REASON: Field = { ...STRING_OR_NULL, absent: null };
/**
 * `subscription_id` (Mesub-io/backend#469), `stop_reason`, `closable` and
 * `closable_from` (Mesub-io/backend#402), and `transaction_expires_at`
 * (Mesub-io/backend#471): null, and false, before them.
 */
const SUBSCRIPTION_ID: Field = { ...STRING_OR_NULL, absent: null };
const STOP_REASON: Field = { ...STRING_OR_NULL, absent: null };
const CLOSABLE: Field = { ...BOOLEAN, absent: false };
const CLOSABLE_FROM: Field = { ...DATE_OR_NULL, absent: null };
const TRANSACTION_EXPIRES_AT: Field = { ...DATE_OR_NULL, absent: null };
/** `trial_ends_at` and `trial_days`: null from a back that predates free trials. */
const TRIAL_ENDS_AT: Field = { ...DATE_OR_NULL, absent: null };
/** Left absent when absent: null says a cancelled one can no longer be resumed, an older back says nothing. */
const RESUME_UNTIL: Field = { ...DATE_OR_NULL, optional: true };
/** Left absent when absent: null says the first payment is taken as usual, an older back says nothing. */
const NO_CHARGE_UNTIL: Field = { ...DATE_OR_NULL, optional: true };
/** Left absent when absent: null says a stopped customer is kept out, an older back says nothing. */
const REOPENED_AT: Field = { ...DATE_OR_NULL, optional: true };
const TRIAL_DAYS: Field = {
    check: (value) => value === null || COUNT.check(value),
    expected: 'a whole number or null',
    absent: null,
};
/**
 * A plan's `token` and `amount_usd`, and an attempt's `amount_usd`, served
 * since Mesub-io/backend#433: an unverified token with nothing known, and
 * null, before it.
 */
const AMOUNT_USD: Field = { ...STRING_OR_NULL, absent: null };
/** An attempt's `amount_received`, served since Mesub-io/backend#396: null before it. */
const AMOUNT_RECEIVED: Field = { ...STRING_OR_NULL, absent: null };
const TOKEN: Field = {
    ...OBJECT,
    absent: (): PlanToken => ({ symbol: null, name: null, logo_url: null, verified: false }),
};
/**
 * `next_retry_number`, `retry_number` and `retries_allowed`, served since
 * Mesub-io/backend#289: null when a back predates them.
 */
const RETRY_COUNT: Field = {
    check: (value) => value === null || COUNT.check(value),
    expected: 'a whole number or null',
    absent: null,
};
/**
 * What the cache turns into its dates: NaN or Infinity would never go stale.
 * A negative one is read as 0 there, so it is let through.
 */
const SECONDS: Field = {
    check: (value) => typeof value === 'number' && Number.isFinite(value),
    expected: 'a finite number of seconds',
};

/**
 * Every field of an `AccessAnswer` but `attempts`, which is checked apart: a
 * field added to the type and not here fails to compile. A status, an end
 * or blocked reason, a source or an outcome is only checked to be a string, never against the
 * list: one the back adds later must not turn every guard into an error.
 * A field it does not name is let through as served.
 */
const ANSWER = {
    /** Null asked by external id or email, for a customer with nothing on that plan. */
    wallet: STRING_OR_NULL,
    plan: STRING,
    subscription_id: SUBSCRIPTION_ID,
    access: BOOLEAN,
    // Optional, an open string (Mesub-io/node-sdk#194): absent from a back without purchases.
    source: { ...STRING_OR_NULL, optional: true },
    status: STRING,
    paused: PAUSED,
    end_reason: END_REASON,
    late_reason: STRING_OR_NULL,
    stop_reason: STOP_REASON,
    payment_status: STRING,
    blocked_since: BLOCKED_SINCE,
    blocked_reason: BLOCKED_REASON,
    subscribed_since: DATE_OR_NULL,
    first_subscribed_at: DATE_OR_NULL,
    trial_ends_at: TRIAL_ENDS_AT,
    trial_days: TRIAL_DAYS,
    current_period_end: DATE_OR_NULL,
    cancelled_at: DATE_OR_NULL,
    access_until: DATE_OR_NULL,
    resume_until: RESUME_UNTIL,
    next_charge_at: DATE_OR_NULL,
    next_retry_at: DATE_OR_NULL,
    retry_deadline: RETRY_DEADLINE,
    closable: CLOSABLE,
    closable_from: CLOSABLE_FROM,
    revalidate_after: SECONDS,
} satisfies Record<Exclude<keyof AccessAnswer, 'attempts'>, Field>;

const ATTEMPT = {
    outcome: STRING,
    reason: STRING_OR_NULL,
    amount: STRING,
    attempted_at: DATE,
    signature: STRING_OR_NULL,
} satisfies Record<keyof ServedAttempt, Field>;

/**
 * What `/v1/access` answered for one plan, checked before anything reads or
 * caches it (#31). Without `revalidate_after` an entry's dates were NaN and it
 * never went stale, `access: true` served for good; a Redis store refused
 * `PX NaN`.
 *
 * Throws a MesubError `unexpected` on any answer of another shape: a wrong
 * `baseUrl` answering JSON, or a back the SDK no longer agrees with. Never
 * cached, so the next call asks again.
 */
export function accessAnswerFrom(body: unknown): AccessAnswer {
    const problem = answerProblem(body);

    if (problem !== null) throw unreadable(problem, body);

    return body as AccessAnswer;
}

/**
 * What `/v1/access` answered without a plan, for `accessList`: a list of
 * answers, each checked like `accessAnswerFrom`'s, and a finite
 * `revalidate_after` for the list itself. Throws and is never cached the same way.
 */
export function accessListFrom(body: unknown): AccessList {
    const problem = problemWith(body, LIST) ?? plansProblem(body);

    if (problem !== null) throw unreadable(problem, body);

    return body as AccessList;
}

const LIST = {
    plans: LIST_OF,
    revalidate_after: SECONDS,
} satisfies Record<keyof AccessList, Field>;

function answerProblem(body: unknown, label?: string): string | null {
    return problemWith(body, ANSWER, label) ?? attemptsProblem(body, label);
}

function plansProblem(body: unknown): string | null {
    const { plans } = body as { plans: unknown[] };

    for (const [index, answer] of plans.entries()) {
        const problem = answerProblem(answer, `plans[${index}]`);

        if (problem !== null) return problem;
    }

    return null;
}

/**
 * Every field of a `ServerSubscription`, as `GET /v1/subscriptions/:id`
 * answers it and as `submit` and `list` embed it. Its status is only checked
 * to be a string, like an access answer's.
 */
const SUBSCRIPTION = {
    id: STRING,
    status: STRING,
    paused: PAUSED,
    end_reason: END_REASON,
    late_reason: STRING_OR_NULL,
    stop_reason: STOP_REASON,
    reopened_at: REOPENED_AT,
    access: BOOLEAN,
    payment_status: STRING,
    blocked_since: BLOCKED_SINCE,
    blocked_reason: BLOCKED_REASON,
    plan: STRING_OR_NULL,
    wallet: STRING,
    email: STRING_OR_NULL,
    external_id: STRING_OR_NULL,
    trial_ends_at: TRIAL_ENDS_AT,
    trial_days: TRIAL_DAYS,
    current_period_start: DATE_OR_NULL,
    current_period_end: DATE_OR_NULL,
    next_charge_at: DATE_OR_NULL,
    next_retry_at: DATE_OR_NULL,
    retry_deadline: RETRY_DEADLINE,
    next_retry_number: RETRY_COUNT,
    retries_allowed: RETRY_COUNT,
    access_until: DATE_OR_NULL,
    closable: CLOSABLE,
    closable_from: CLOSABLE_FROM,
    created_at: DATE,
    confirmed_at: DATE_OR_NULL,
    resume_until: RESUME_UNTIL,
    // Mesub-io/backend#742: null before the confirmation, absent from an older back.
    deposit: {
        check: (value) => value === null || isObject(value),
        expected: 'an object or null',
        optional: true,
    },
} satisfies Record<keyof ServerSubscription, Field>;

const SUBSCRIPTION_LIST = {
    data: LIST_OF,
    has_more: BOOLEAN,
} satisfies Record<keyof ServerSubscriptionList, Field>;

/** An outcome is only checked to be a string: one the back adds later is handed on. */
const SUBSCRIPTION_ATTEMPT = {
    id: STRING,
    attempted_at: DATE,
    outcome: STRING,
    reason: STRING_OR_NULL,
    amount: STRING,
    amount_usd: AMOUNT_USD,
    amount_received: AMOUNT_RECEIVED,
    signature: STRING_OR_NULL,
    retry: BOOLEAN,
    retry_number: RETRY_COUNT,
    retries_allowed: RETRY_COUNT,
    period_start: DATE_OR_NULL,
} satisfies Record<keyof SubscriptionAttempt, Field>;

const SUBSCRIPTION_ATTEMPT_LIST = {
    data: LIST_OF,
    has_more: BOOLEAN,
    paid: OBJECT,
} satisfies Record<keyof SubscriptionAttemptList, Field>;

/** A sum in base units: digits only, so it can be shown or added without a float. */
const BASE_UNITS: Field = {
    check: (value) => typeof value === 'string' && /^\d+$/.test(value),
    expected: 'a whole number as a string',
};

/** What the front needs to have the wallet sign; the costs are only shown. */
const SUBSCRIBE_TRANSACTION = {
    subscription: OBJECT,
    transaction: STRING,
    last_valid_block_height: STRING,
    transaction_expires_at: TRANSACTION_EXPIRES_AT,
    costs: OBJECT,
    terms: OBJECT,
    trial_days: TRIAL_DAYS,
    no_charge_until: NO_CHARGE_UNTIL,
    // Only when Mesub declines to pay the fee (Mesub-io/backend#742).
    sponsor_declined: { ...OBJECT, optional: true },
} satisfies Record<keyof SubscribeTransaction, Field>;

/**
 * Lamports, as the back writes a u64. `rent_fronted` and `token_fee` only
 * when Mesub pays the network fee (Mesub-io/backend#742): absent is fine, as
 * is a null `token_fee`.
 */
const COSTS = {
    rent: OBJECT,
    fee: OBJECT,
    total: BASE_UNITS,
    rent_fronted: { ...OBJECT, optional: true },
    token_fee: {
        check: (value) => value === null || isObject(value),
        expected: 'an object or null',
        optional: true,
    },
} satisfies Record<keyof SubscribeCosts, Field>;

const SPONSOR_DECLINED = {
    reason: STRING,
    message: STRING,
} satisfies Record<keyof SponsorDeclined, Field>;

const TOKEN_FEE = {
    amount: BASE_UNITS,
    mint: STRING,
    symbol: STRING_OR_NULL,
    decimals: COUNT,
} satisfies Record<keyof TokenFee, Field>;

const RENT = {
    subscription: BASE_UNITS,
    // Null when the authority exists already: no rent for it.
    authority: {
        check: (value) => value === null || BASE_UNITS.check(value),
        expected: 'a whole number as a string or null',
    },
    total: BASE_UNITS,
} satisfies Record<keyof SubscribeCosts['rent'], Field>;

const FEE = {
    signatures: COUNT,
    per_signature: BASE_UNITS,
    priority: BASE_UNITS,
    total: BASE_UNITS,
} satisfies Record<keyof SubscribeCosts['fee'], Field>;

const PLAN = {
    slug: STRING,
    name: STRING,
    description: STRING_OR_NULL,
    project_name: STRING,
    logo_url: STRING_OR_NULL,
    amount: STRING,
    amount_display: STRING,
    amount_usd: AMOUNT_USD,
    decimals: COUNT,
    symbol: STRING_OR_NULL,
    token: TOKEN,
    mint: STRING,
    period_hours: COUNT,
    network: STRING,
    // A string, not one of two: a status added later is handed back, not refused.
    status: STRING,
    available: BOOLEAN,
    ends_at: DATE_OR_NULL,
    trial_days: TRIAL_DAYS,
} satisfies Record<keyof Plan, Field>;

/** A served `token` is whole: one field missing or of another type is refused. */
const PLAN_TOKEN = {
    symbol: STRING_OR_NULL,
    name: STRING_OR_NULL,
    logo_url: STRING_OR_NULL,
    verified: BOOLEAN,
} satisfies Record<keyof PlanToken, Field>;

/** A plan's own fields, then its token's. */
function planProblem(body: unknown, label?: string): string | null {
    return (
        problemWith(body, PLAN, label) ??
        problemWith(
            (body as Plan).token,
            PLAN_TOKEN,
            label === undefined ? 'token' : `${label}.token`,
        )
    );
}

/** `project()`: the id of the project the API key belongs to. */
export function projectFrom(body: unknown): Project {
    const problem = problemWith(body, {
        id: STRING,
        // Served since Mesub-io/backend#852: null before it.
        name: { ...STRING_OR_NULL, absent: null },
        logo_url: { ...STRING_OR_NULL, absent: null },
    } satisfies Record<keyof Project, Field>);

    if (problem !== null) throw unreadable(problem, body, 'GET /v1/project');

    return body as Project;
}

/** One plan, from `plans.retrieve`. */
export function planFrom(body: unknown): Plan {
    const problem = planProblem(body);

    if (problem !== null) throw unreadable(problem, body, 'GET /v1/plans/:slug');

    return body as Plan;
}

/** `plans.list`: each plan checked like `retrieve`'s. */
export function planListFrom(body: unknown): Plan[] {
    const problem =
        problemWith(body, { plans: LIST_OF }) ??
        firstProblem((body as { plans: unknown[] }).plans, 'plans', planProblem);

    if (problem !== null) throw unreadable(problem, body, 'GET /v1/plans');

    return (body as { plans: Plan[] }).plans;
}

/** One subscription, from `retrieve`, `retry`, or read back after a submit. */
export function serverSubscriptionFrom(
    body: unknown,
    route = 'GET /v1/subscriptions/:id',
    status = 200,
): ServerSubscription {
    const problem = problemWith(body, SUBSCRIPTION) ?? depositProblem(body);

    if (problem !== null) throw unreadable(problem, body, route, status);

    return body as ServerSubscription;
}

/** One page of `list`: each subscription checked like `retrieve`'s. */
export function serverSubscriptionListFrom(body: unknown): ServerSubscriptionList {
    const problem =
        problemWith(body, SUBSCRIPTION_LIST) ??
        firstProblem((body as { data: unknown[] }).data, 'data', SUBSCRIPTION);

    if (problem !== null) throw unreadable(problem, body, 'GET /v1/subscriptions');

    return body as ServerSubscriptionList;
}

/** One page of `attempts`: each attempt checked, and the paid total. */
export function subscriptionAttemptListFrom(body: unknown): SubscriptionAttemptList {
    const problem =
        problemWith(body, SUBSCRIPTION_ATTEMPT_LIST) ??
        firstProblem((body as { data: unknown[] }).data, 'data', SUBSCRIPTION_ATTEMPT) ??
        problemWith(
            (body as SubscriptionAttemptList).paid,
            { count: COUNT, amount: BASE_UNITS },
            'paid',
        );

    if (problem !== null) throw unreadable(problem, body, 'GET /v1/subscriptions/:id/attempts');

    return body as SubscriptionAttemptList;
}

/** What `create` or `transaction` answered: what the wallet signs, and the subscription's id. */
export function subscribeTransactionFrom(
    body: unknown,
    route = 'POST /v1/subscriptions',
): SubscribeTransaction {
    const problem =
        problemWith(body, SUBSCRIBE_TRANSACTION) ??
        problemWith(
            (body as SubscribeTransaction).subscription,
            { id: STRING, status: STRING },
            'subscription',
        ) ??
        problemWith((body as SubscribeTransaction).costs, COSTS, 'costs') ??
        problemWith((body as SubscribeTransaction).costs.rent, RENT, 'costs.rent') ??
        problemWith((body as SubscribeTransaction).costs.fee, FEE, 'costs.fee') ??
        sponsoredProblem((body as SubscribeTransaction).costs) ??
        problemWith(
            (body as SubscribeTransaction).terms,
            { message: STRING, expires_at: DATE },
            'terms',
        ) ??
        declinedProblem((body as SubscribeTransaction).sponsor_declined);

    if (problem !== null) throw unreadable(problem, body, route, 201);

    return body as SubscribeTransaction;
}

/** A subscription's deposit, checked only when it has one (Mesub-io/backend#742). */
function depositProblem(body: unknown, label?: string): string | null {
    const { deposit } = body as ServerSubscription;
    if (deposit === undefined || deposit === null) return null;
    return problemWith(deposit, DEPOSIT, label === undefined ? 'deposit' : `${label}.deposit`);
}

/** What a subscribe Mesub pays the fee of adds to its costs, checked only when present. */
function sponsoredProblem({ rent_fronted, token_fee }: SubscribeCosts): string | null {
    return (
        (rent_fronted === undefined
            ? null
            : problemWith(rent_fronted, RENT, 'costs.rent_fronted')) ??
        (token_fee === undefined || token_fee === null
            ? null
            : problemWith(token_fee, TOKEN_FEE, 'costs.token_fee'))
    );
}

/** Why Mesub does not pay the fee, checked only when present. */
function declinedProblem(declined: SponsorDeclined | undefined): string | null {
    if (declined === undefined) return null;
    return problemWith(declined, SPONSOR_DECLINED, 'sponsor_declined');
}

/** What `submit` answered: the subscription as it settled, and a reason when one came. */
export function submitResultFrom(body: unknown): SubmitResult {
    return confirmResultFrom(body, 'POST /v1/subscriptions/:id/submit');
}

/** What a confirm of `route` answered: the same shape as `submit`'s. */
export function confirmResultFrom(body: unknown, route: string): ConfirmResult {
    const problem =
        problemWith(body, { subscription: OBJECT }) ??
        problemWith((body as ConfirmResult).subscription, SUBSCRIPTION, 'subscription') ??
        reasonProblem(body as ConfirmResult);

    if (problem !== null) throw unreadable(problem, body, route, 201);

    return body as ConfirmResult;
}

/** What a stop answered: the subscription, and the days of access it took, null for none. */
export function stopResultFrom(body: unknown): StopResult {
    const problem =
        problemWith(body, { subscription: OBJECT, cut: CUT }) ??
        problemWith((body as StopResult).subscription, SUBSCRIPTION, 'subscription') ??
        ((body as StopResult).cut === null
            ? null
            : problemWith(
                  (body as StopResult).cut,
                  { kind: STRING, from: DATE, until: DATE },
                  'cut',
              ));

    if (problem !== null) {
        throw unreadable(problem, body, 'POST /v1/subscriptions/:id/stop', 200);
    }

    return body as StopResult;
}

/** What a reopen answered: the subscription, and over how many its customer may come back. */
export function reopenResultFrom(body: unknown): ReopenResult {
    const problem =
        problemWith(body, { subscription: OBJECT, reopened: COUNT }) ??
        problemWith((body as ReopenResult).subscription, SUBSCRIPTION, 'subscription');

    if (problem !== null) {
        throw unreadable(problem, body, 'POST /v1/subscriptions/:id/reopen', 200);
    }

    return body as ReopenResult;
}

const WALLET_TRANSACTION = {
    transaction: STRING,
    last_valid_block_height: STRING,
    transaction_expires_at: TRANSACTION_EXPIRES_AT,
    // Mesub-io/backend#742: only when Mesub pays the fee. `true` today, and
    // read as truthy: a back may write it `'wallet'`, as on a subscribe, or null.
    signs_first: {
        check: (value) => value === null || typeof value === 'boolean' || typeof value === 'string',
        expected: 'a boolean, a string or null',
        optional: true,
    },
    fee_paid_by: { ...STRING, optional: true },
    // Null when Mesub knows no payer, absent from an older back.
    deposit: {
        check: (value) => value === null || isObject(value),
        expected: 'an object or null',
        optional: true,
    },
    token_fee: { ...OBJECT, optional: true },
} satisfies Record<keyof WalletTransaction, Field>;

/** Who paid a deposit and who gets it back: each a string, any value read. */
const DEPOSIT = { paid_by: STRING, comes_back_to: STRING } satisfies Record<keyof Deposit, Field>;

/** What `cancel`, `resume` or `close` answered: the transaction the wallet signs and sends. */
export function walletTransactionFrom(body: unknown, route: string): WalletTransaction {
    const { deposit, token_fee } = (body ?? {}) as WalletTransaction;
    const problem =
        problemWith(body, WALLET_TRANSACTION) ??
        (deposit === undefined || deposit === null
            ? null
            : problemWith(deposit, DEPOSIT, 'deposit')) ??
        (token_fee === undefined ? null : problemWith(token_fee, TOKEN_FEE, 'token_fee'));

    if (problem !== null) throw unreadable(problem, body, route, 201);

    return body as WalletTransaction;
}

/**
 * `reason` and `reason_code` (Mesub-io/backend#470), each a string when
 * present. One without the other is let through: a back that predates
 * `reason_code` sends `reason` alone.
 */
function reasonProblem({ reason, reason_code }: ConfirmResult): string | null {
    if (reason !== undefined && typeof reason !== 'string') return 'reason is not a string';
    if (reason_code !== undefined && typeof reason_code !== 'string') {
        return 'reason_code is not a string';
    }
    return null;
}

/**
 * `sequence` (Mesub-io/backend#502): a whole number from 1, left out on a
 * body written before it and on an event Mesub could not number.
 */
const SEQUENCE: Field = {
    check: (value) => typeof value === 'number' && Number.isInteger(value) && value >= 1,
    expected: 'a whole number from 1',
    optional: true,
};

/**
 * What every event carries (Mesub-io/backend#482), as `GET /v1/events`
 * serves it and a webhook carries it, whatever its type: its id, type and
 * date, the network, the version it is written in. A type, a network or a
 * version this release does not know is only checked to be a string, like
 * a status: one the back adds later must not turn every delivery into an
 * error.
 */
const EVENT_ENVELOPE = {
    id: STRING,
    object: { check: (value) => value === 'event', expected: '"event"' },
    type: STRING,
    created_at: DATE,
    network: STRING,
    api_version: STRING,
    sequence: SEQUENCE,
} satisfies Record<Exclude<keyof KnownEvent, 'data' | 'detail'>, Field>;

/**
 * An event of a type this release knows: the envelope, then its `data` (the
 * subscription as `retrieve` answers it, or the purchase) and its `detail`,
 * checked field by field below.
 */
const EVENT = {
    ...EVENT_ENVELOPE,
    data: OBJECT,
    detail: OBJECT,
} satisfies Record<keyof KnownEvent, Field>;

/** Only on a body sent by hand from the dashboard, and then true. */
const TEST: Field = { check: (value) => value === true, expected: 'true', optional: true };

/**
 * A webhook body written before the event shape (Mesub-io/backend#144), and
 * kept as it was sent: no id, and the detail inside `data`.
 */
const OLDER_WEBHOOK = { type: STRING, created_at: DATE, data: OBJECT, test: TEST };

/**
 * `first_payment` on `subscription.created` (Mesub-io/backend#509): null, or
 * what the first payment paid; left out by an event written before it.
 */
const FIRST_PAYMENT: Field = {
    check: (value) =>
        value === null ||
        problemWith(value, { amount: STRING, mint: STRING_OR_NULL, signature: STRING_OR_NULL }) ===
            null,
    expected: 'null or a payment (amount, mint, signature)',
    optional: true,
};

/**
 * An access event's detail (Mesub-io/backend#507), and since #511 why and
 * until when: both left out by an event written before it.
 */
const ACCESS_CHANGED = {
    changed_at: DATE,
    blocked_reason: { ...STRING_OR_NULL, optional: true },
    access_until: { ...DATE_OR_NULL, optional: true },
    still_has_access: { ...BOOLEAN, optional: true },
    source: { ...STRING_OR_NULL, optional: true },
} satisfies Record<keyof AccessChangedDetail, Field>;

/** A charge to come: a renewal's, or the first one, at the end of a free trial. */
const CHARGE_UPCOMING = {
    can_pay: BOOLEAN,
    renewal_issue: STRING_OR_NULL,
    amount: STRING,
    mint: STRING,
    due_at: DATE,
} satisfies Record<keyof RenewalUpcomingDetail, Field>;

const DETAILS: Partial<Record<string, Record<string, Field>>> = {
    'subscription.created': {
        previous_id: OPTIONAL_STRING,
        first_payment: FIRST_PAYMENT,
        trial_ends_at: { ...DATE_OR_NULL, optional: true },
    } satisfies Record<keyof CreatedDetail, Field>,
    'subscription.ended': {
        changed_at: { ...DATE, optional: true },
        // Only `cancelled` today: a newer word is let through, as a status is.
        end_reason: OPTIONAL_STRING,
    } satisfies Record<keyof EndedDetail, Field>,
    'subscription.renewal_upcoming': CHARGE_UPCOMING,
    'subscription.trial_ending': CHARGE_UPCOMING,
    // A string, never checked against the list: Mesub adds reasons.
    'subscription.trial_not_converted': {
        reason: STRING,
    } satisfies Record<keyof TrialNotConvertedDetail, Field>,
    'subscription.renewed': {
        amount: STRING,
        mint: STRING,
        period_start: DATE,
        period_end: DATE,
        signature: STRING,
        amount_received: { ...STRING_OR_NULL, optional: true },
    } satisfies Record<keyof RenewedDetail, Field>,
    'subscription.payment_failed': {
        reason: STRING,
        amount: STRING,
        mint: STRING,
        period_start: DATE_OR_NULL,
        period_end: DATE_OR_NULL,
        next_retry_at: DATE_OR_NULL,
        retry_deadline: DATE_OR_NULL,
        retries_left: COUNT,
        retry_mode: STRING_OR_NULL,
    } satisfies Record<keyof PaymentFailedDetail, Field>,
    'subscription.stopped': {
        reason: STRING,
    } satisfies Record<keyof StoppedDetail, Field>,
    'subscription.access_granted': ACCESS_CHANGED,
    'subscription.access_revoked': ACCESS_CHANGED,
};

/**
 * Which `data` each type this release knows carries: the subscription, or
 * the purchase. A `Record`, so a type added to `EventType` and left out here
 * does not compile.
 *
 * @internal
 */
export const EVENT_DATA: Readonly<Record<WebhookEventType, 'subscription' | 'purchase'>> = {
    'subscription.created': 'subscription',
    'subscription.renewal_upcoming': 'subscription',
    'subscription.renewed': 'subscription',
    'subscription.payment_failed': 'subscription',
    'subscription.stopped': 'subscription',
    'subscription.cancelled': 'subscription',
    'subscription.resumed': 'subscription',
    'subscription.ended': 'subscription',
    'subscription.expired': 'subscription',
    'subscription.access_granted': 'subscription',
    'subscription.access_revoked': 'subscription',
    'subscription.paused': 'subscription',
    'subscription.unpaused': 'subscription',
    'subscription.trial_ending': 'subscription',
    'subscription.trial_converted': 'subscription',
    'subscription.trial_not_converted': 'subscription',
    'purchase.paid': 'purchase',
    test: 'subscription',
};

/** Whether this release knows the type: its `data` and `detail` are then checked and typed. */
export function isKnownEventType(type: unknown): type is WebhookEventType {
    return typeof type === 'string' && Object.hasOwn(EVENT_DATA, type);
}

/**
 * What an event's `data` is checked as, by its type: a subscription or a
 * purchase (Mesub-io/backend#770), for the types this release knows only.
 * A type newer than it, whatever its prefix, may carry any `data`: a
 * `purchase.refunded` or a `subscription.moved` need not carry a
 * purchase or a subscription. 0.1.7 checked every `data` as a subscription,
 * and threw on the whole page at the first `purchase.paid`.
 */
function dataFieldsOf(type: unknown): Record<string, Field> | null {
    if (!isKnownEventType(type)) return null;

    return EVENT_DATA[type] === 'purchase' ? PURCHASE : SUBSCRIPTION;
}

/**
 * An event's envelope, then, for a type this release knows, its data and
 * its detail. A newer type's `data` and `detail` are left as they came.
 */
function eventProblem(body: unknown, label?: string): string | null {
    if (!isObject(body)) return `${label ?? 'the body'} is not an object`;

    const prefix = label === undefined ? '' : `${label}.`;
    const { type, data, detail } = body as { type: unknown; data: unknown; detail: unknown };
    const dataFields = dataFieldsOf(type);

    if (dataFields === null) return problemWith(body, EVENT_ENVELOPE, label);

    const fields = DETAILS[type as string];

    return (
        problemWith(body, EVENT, label) ??
        problemWith(data, dataFields, `${prefix}data`) ??
        (fields ? problemWith(detail, fields, `${prefix}detail`) : null)
    );
}

/** One event, from `events.retrieve`. */
export function eventFrom(body: unknown): MesubEvent {
    const problem = eventProblem(body);

    if (problem !== null) throw unreadable(problem, body, 'GET /v1/events/:id');

    return body as MesubEvent;
}

/** One page of `events.list`: each event checked like `retrieve`'s, and `available_since`. */
export function eventListFrom(body: unknown): EventList {
    const problem =
        problemWith(body, EVENT_LIST) ??
        firstProblem((body as EventList).data, 'data', eventProblem);

    if (problem !== null) throw unreadable(problem, body, 'GET /v1/events');

    return body as EventList;
}

const EVENT_LIST = {
    data: LIST_OF,
    has_more: BOOLEAN,
    available_since: DATE,
} satisfies Record<keyof EventList, Field>;

/**
 * A webhook whose signature verified, and `delivery_id`, its `webhook-id`
 * header. The event shape (Mesub-io/backend#482) is handed back as it came;
 * a body written before it (no `id`, no `object`, the detail inside `data`)
 * in the same shape, with its detail at the top and what it never carried
 * null. Throws a MesubError `unexpected` on a body of another shape: Mesub
 * signed it, so it is a back this release no longer agrees with.
 */
export function webhookEventFrom(body: unknown, deliveryId: string): WebhookEvent {
    const older = isObject(body) && !('id' in (body as object)) && !('object' in (body as object));
    const problem = older
        ? olderWebhookProblem(body)
        : (eventProblem(body) ?? problemWith(body, { test: TEST }));

    if (problem !== null) {
        throw new MesubError(`Mesub sent a webhook this SDK cannot read: ${problem}.`, {
            status: null,
            code: 'unexpected',
            body,
        });
    }

    if (!older) return { ...(body as MesubEvent), delivery_id: deliveryId } as WebhookEvent;

    const { type, created_at, data, test } = body as {
        type: string;
        created_at: string;
        data: ServerSubscription & { detail: Record<string, unknown> };
        test?: true;
    };
    const { detail, ...subscription } = data;

    return {
        id: null,
        delivery_id: deliveryId,
        object: 'event',
        type,
        created_at,
        network: null,
        api_version: null,
        data: subscription,
        detail,
        ...(test !== undefined && { test }),
    } as WebhookEvent;
}

/**
 * A body of the shape webhooks had before the event's: the detail inside
 * `data`, which is the subscription for a type this release knows. Only
 * subscription events were ever sent in it.
 */
function olderWebhookProblem(body: unknown): string | null {
    const { type, data } = body as { type: string; data: unknown };
    const fields = DETAILS[type];
    const known = isKnownEventType(type);

    return (
        problemWith(body, OLDER_WEBHOOK) ??
        (known ? problemWith(data, { ...SUBSCRIPTION, detail: OBJECT }, 'data') : null) ??
        (fields ? problemWith((data as { detail: unknown }).detail, fields, 'data.detail') : null)
    );
}

/** What dropping a customer's cached answers reads of a subscription. */
const LANDED = {
    plan: STRING_OR_NULL,
    access: BOOLEAN,
    wallet: STRING_OR_NULL,
    external_id: STRING_OR_NULL,
    email: STRING_OR_NULL,
};

/**
 * The `data` of an event of a type newer than this release, when it names
 * a plan and a customer as a subscription does; null otherwise. Nothing is
 * filled in or changed.
 */
export function subscriptionIn(data: unknown):
    | (Pick<ServerSubscription, 'plan' | 'access' | 'external_id' | 'email'> & {
          wallet: string | null;
      })
    | null {
    return problemWith(data, LANDED) === null ? (data as ServerSubscription) : null;
}

/**
 * A purchase (Mesub-io/backend#770), in a checkout and in a purchase
 * event's `data`. Its status and access kind are only checked to be
 * strings: one the back adds later is handed back.
 */
const PURCHASE = {
    id: STRING,
    status: STRING,
    offer_id: STRING,
    slug: STRING,
    external_id: STRING_OR_NULL,
    email: STRING_OR_NULL,
    wallet: STRING_OR_NULL,
    chain: STRING,
    asset: STRING,
    decimals: COUNT,
    amount: BASE_UNITS,
    amount_to_merchant: {
        check: (value) => value === null || BASE_UNITS.check(value),
        expected: 'a whole number as a string or null',
    },
    tx_id: STRING_OR_NULL,
    access_kind: STRING,
    access_until: DATE_OR_NULL,
    paid_at: DATE_OR_NULL,
    created_at: DATE,
} satisfies Record<keyof Purchase, Field>;

/** A purchase as `/v1/purchases` serves it (Mesub-io/backend#800): what a sale is shown with besides. */
const PURCHASE_RECORD = {
    ...PURCHASE,
    offer_name: STRING,
    token: STRING_OR_NULL,
    mint: STRING_OR_NULL,
    amount_usd: STRING_OR_NULL,
    price_usd: STRING_OR_NULL,
    priced_at: DATE_OR_NULL,
    expires_at: DATE,
} satisfies Record<keyof PurchaseRecord, Field>;

/** `purchases.retrieve`. */
export function purchaseRecordFrom(body: unknown): PurchaseRecord {
    const problem = problemWith(body, PURCHASE_RECORD);

    if (problem !== null) throw unreadable(problem, body, 'GET /v1/purchases/:id');

    return body as PurchaseRecord;
}

/** `purchases.list`: each purchase checked like `retrieve`'s. */
export function purchaseListFrom(body: unknown): PurchaseList {
    const problem =
        problemWith(body, { data: LIST_OF, has_more: BOOLEAN } satisfies Record<
            keyof PurchaseList,
            Field
        >) ?? firstProblem((body as PurchaseList).data, 'data', PURCHASE_RECORD);

    if (problem !== null) throw unreadable(problem, body, 'GET /v1/purchases');

    return body as PurchaseList;
}

const COUNT_OR_NULL: Field = {
    check: (value) => value === null || COUNT.check(value),
    expected: 'a whole number or null',
};

/** An access as an offer names it. */
const ACCESS_REF = { slug: STRING, name: STRING };

/** An offer. Its status, token and access kind are only checked to be strings, as a plan's. */
const OFFER = {
    id: STRING,
    access: OBJECT,
    name: STRING,
    description: STRING_OR_NULL,
    // Served since Mesub-io/backend#858: left out by an older back.
    logo_url: { ...STRING_OR_NULL, optional: true },
    status: STRING,
    token: STRING_OR_NULL,
    mint: STRING_OR_NULL,
    token_program: STRING_OR_NULL,
    chain: STRING,
    asset_id: STRING,
    decimals: COUNT,
    amount: BASE_UNITS,
    amount_usd: STRING_OR_NULL,
    access_kind: STRING,
    access_days: COUNT_OR_NULL,
    payout_address: STRING,
    stops_with_plans: BOOLEAN,
    // Served since Mesub-io/backend#853: left out by an older back.
    available: { ...BOOLEAN, optional: true },
    created_at: DATE,
    updated_at: DATE,
} satisfies Record<keyof Offer, Field>;

function offerProblem(body: unknown, label?: string): string | null {
    return (
        problemWith(body, OFFER, label) ??
        problemWith(
            (body as Offer).access,
            ACCESS_REF,
            label === undefined ? 'access' : `${label}.access`,
        )
    );
}

/** One offer, from `offers.create`, `retrieve`, `update` or `archive`. */
export function offerFrom(body: unknown, route: string, status = 200): Offer {
    const problem = offerProblem(body);

    if (problem !== null) throw unreadable(problem, body, route, status);

    return body as Offer;
}

/** `offers.list` and `plans.createOffers`: each offer checked like `retrieve`'s. */
export function offerListFrom(body: unknown, route: string, status = 200): OfferList {
    const problem =
        problemWith(body, { offers: LIST_OF } satisfies Record<keyof OfferList, Field>) ??
        firstProblem((body as OfferList).offers, 'offers', offerProblem);

    if (problem !== null) throw unreadable(problem, body, route, status);

    return body as OfferList;
}

/** `offers.checkout`: the link, and the purchase it pays. */
export function checkoutFrom(body: unknown): Checkout {
    const problem =
        problemWith(body, { url: STRING, purchase: OBJECT } satisfies Record<
            keyof Checkout,
            Field
        >) ?? problemWith((body as Checkout).purchase, PURCHASE, 'purchase');

    if (problem !== null) throw unreadable(problem, body, 'POST /v1/offers/:id/checkouts', 201);

    return body as Checkout;
}

const OFFER_VARIANT = {
    access_kind: STRING,
    access_days: COUNT_OR_NULL,
    name: STRING,
    amount: {
        check: (value) => value === null || BASE_UNITS.check(value),
        expected: 'a whole number as a string or null',
    },
    taken: BOOLEAN,
} satisfies Record<keyof OfferVariant, Field>;

const OFFER_VARIANTS = {
    plan: STRING,
    period_hours: COUNT,
    access: {
        check: (value) => value === null || problemWith(value, ACCESS_REF) === null,
        expected: 'null or an access (slug, name)',
    },
    token: STRING_OR_NULL,
    mint: STRING,
    decimals: COUNT_OR_NULL,
    variants: LIST_OF,
} satisfies Record<keyof OfferVariants, Field>;

/** `plans.offerVariants`: the plan's ladder, each rung checked. */
export function offerVariantsFrom(body: unknown): OfferVariants {
    const problem =
        problemWith(body, OFFER_VARIANTS) ??
        firstProblem((body as OfferVariants).variants, 'variants', OFFER_VARIANT);

    if (problem !== null) throw unreadable(problem, body, 'GET /v1/plans/:slug/offer-variants');

    return body as OfferVariants;
}

const ACCESS = {
    slug: STRING,
    name: STRING,
    aliases: { ...LIST_OF, optional: true },
    plans: LIST_OF,
    offers: LIST_OF,
    created_at: DATE,
    updated_at: DATE,
} satisfies Record<keyof Access, Field>;

/** An access, its plans and offers each checked; their statuses only to be strings. */
function accessProblem(body: unknown, label?: string): string | null {
    const prefix = label === undefined ? '' : `${label}.`;

    return (
        problemWith(body, ACCESS, label) ??
        firstProblem((body as Access).plans, `${prefix}plans`, { slug: STRING, status: STRING }) ??
        firstProblem((body as Access).offers, `${prefix}offers`, {
            id: STRING,
            name: STRING,
            status: STRING,
        })
    );
}

/** `accesses.retrieve`. */
export function accessFrom(body: unknown): Access {
    const problem = accessProblem(body);

    if (problem !== null) throw unreadable(problem, body, 'GET /v1/accesses/:slug');

    return body as Access;
}

/** `accesses.list`: each access checked like `retrieve`'s. */
export function accessListOf(body: unknown): AccessesList {
    const problem =
        problemWith(body, { accesses: LIST_OF } satisfies Record<keyof AccessesList, Field>) ??
        firstProblem((body as AccessesList).accesses, 'accesses', accessProblem);

    if (problem !== null) throw unreadable(problem, body, 'GET /v1/accesses');

    return body as AccessesList;
}

/** The first item of a list that is not of those fields, or null when all are. */
function firstProblem(
    items: unknown[],
    label: string,
    fields: Record<string, Field> | ((item: unknown, label: string) => string | null),
): string | null {
    for (const [index, item] of items.entries()) {
        const at = `${label}[${index}]`;
        const problem =
            typeof fields === 'function' ? fields(item, at) : problemWith(item, fields, at);

        if (problem !== null) return problem;
    }

    return null;
}

/**
 * The transport hands back 2xx bodies only: /v1/access and the reads answer
 * 200, the POSTs 201.
 */
function unreadable(
    problem: string,
    body: unknown,
    route = '/v1/access',
    status = 200,
): MesubError {
    return new MesubError(
        `Mesub answered ${route} with an answer this SDK cannot read: ${problem}.`,
        { status, code: 'unexpected', body },
    );
}

/**
 * The first field that is missing or of the wrong type, or null when all are
 * right. A missing field with an `absent` value is set to it on the body,
 * which is the answer just parsed, never one the caller handed in.
 */
function problemWith(body: unknown, fields: Record<string, Field>, label?: string): string | null {
    if (!isObject(body)) {
        return `${label ?? 'the body'} is not an object`;
    }

    const prefix = label === undefined ? '' : `${label}.`;

    for (const [name, field] of Object.entries(fields)) {
        const value = (body as Record<string, unknown>)[name];

        if (value === undefined && field.optional) continue;
        if (value === undefined && 'absent' in field) {
            (body as Record<string, unknown>)[name] =
                typeof field.absent === 'function' ? field.absent() : field.absent;
            continue;
        }
        if (value === undefined) return `${prefix}${name} is missing`;
        if (!field.check(value)) return `${prefix}${name} is not ${field.expected}`;
    }

    return null;
}

/** `attempts`, only there when asked for: a list of attempts when it is. */
function attemptsProblem(body: unknown, label?: string): string | null {
    const { attempts } = body as { attempts?: unknown };
    const prefix = label === undefined ? '' : `${label}.`;

    if (attempts === undefined) return null;
    if (!Array.isArray(attempts)) return `${prefix}attempts is not a list`;

    for (const [index, attempt] of attempts.entries()) {
        const problem = problemWith(attempt, ATTEMPT, `${prefix}attempts[${index}]`);

        if (problem !== null) return problem;
    }

    return null;
}

function isDate(value: unknown): boolean {
    return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isObject(value: unknown): boolean {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
