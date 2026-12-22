import type { ServerSubscription, SponsorDeclined } from './subscriptions.js';

/**
 * Stable codes to branch on, one per kind of failure; `apiCode` tells the
 * causes within one apart. `unexpected` covers any status without its own
 * code (408, 413, a 2xx whose body is not JSON or not of the shape the SDK
 * reads, a 404 whose body is not a Mesub error, so a wrong `baseUrl`, ...).
 * `invalid_webhook` is a webhook that fails verification: a header missing,
 * no signature matching the secret, a timestamp too far from now.
 */
export type MesubErrorCode =
    | 'invalid_request'
    | 'unauthorized'
    | 'forbidden'
    | 'not_found'
    | 'plan_not_found'
    | 'conflict'
    | 'rate_limited'
    | 'unavailable'
    | 'invalid_webhook'
    | 'unexpected';

export interface MesubErrorOptions {
    status: number | null;
    code: MesubErrorCode;
    /** The back's own code, from the error body. Defaults to null. */
    apiCode?: string | null;
    /** Defaults to true for `unavailable` and `rate_limited`, false otherwise. */
    retryable?: boolean;
    /** What Mesub answered, when it answered. */
    body?: unknown;
    /** Milliseconds, from the response's `Retry-After`. Defaults to null. */
    retryAfter?: number | null;
    /** The response's `Mesub-Request-Id`, or the body's `request_id`. Defaults to null. */
    requestId?: string | null;
    /** On a `subscription_cancelled` refusal of a subscribe: the body's `subscription_id`. Defaults to null. */
    subscriptionId?: string | null;
    /** The body's `can_resume`. Defaults to null. */
    canResume?: boolean | null;
    /** The body's `closable_from`. Defaults to null. */
    closableFrom?: string | null;
    /** On `trial_length_unavailable`, the body's `shorter_trial_days`. Defaults to null. */
    shorterTrialDays?: number | null;
    /** On `trial_length_unavailable`, the body's `longer_trial_days`. Defaults to null. */
    longerTrialDays?: number | null;
    /** The body's `sponsor_declined`. Defaults to null. */
    sponsorDeclined?: SponsorDeclined | null;
    cause?: unknown;
}

/** Every failure of a call to the Mesub API, after retries. */
export class MesubError extends Error {
    override readonly name = 'MesubError';
    /**
     * The HTTP status, or `null` when no response came back (network error,
     * timeout). On the copy an Express middleware hands to `next(err)` for a
     * 4xx of Mesub's, 500: Mesub's own is on `cause`.
     */
    readonly status: number | null;
    readonly code: MesubErrorCode;
    /**
     * The code Mesub's error body names (`subscription_not_found`,
     * `pending_cap_reached`, ...), finer than `code` and as stable: never
     * renamed nor reused, though new ones get added. Null when no Mesub error
     * came back: a network error, a timeout, a body that is not Mesub's.
     */
    readonly apiCode: string | null;
    /**
     * Whether the same call, sent again unchanged, may succeed later without
     * anybody doing anything: Mesub's own `retryable` when it sent one. Not
     * "at once": the SDK has already retried what it retries.
     */
    readonly retryable: boolean;
    /**
     * The body Mesub answered, parsed when it is JSON, the text otherwise;
     * undefined when no response came back.
     */
    readonly body: unknown;
    /**
     * How long Mesub asked to wait before the same call is sent again, in
     * milliseconds, from the response's `Retry-After`, as sent. It comes on
     * a 429 (`rate_limited`, or `pending_cap_reached` on create: a quota,
     * not a rate, and the wait may be most of an hour), on every 503 of a
     * route that builds, sends or queues (`network_unavailable`, about 10 s;
     * `unavailable` on `submit`, about 2 s, and on `retry`, about 20 s),
     * and on these 409s:
     * `retry_too_soon` on `retry`, `comeback_period_rolling` on
     * `create`, `transaction` and `submit`, `pull_running` and
     * `comeback_in_flight` on `stop`. Null when the response had none,
     * or none came back.
     */
    readonly retryAfter: number | null;
    /**
     * The id Mesub gave the request (`req_` and 24 letters or digits), from
     * the response's `Mesub-Request-Id` header, or the error body's
     * `request_id` when a proxy dropped the header (Mesub-io/backend#472).
     * Log it, and quote it to Mesub support: it finds the request in Mesub's
     * logs. Null when no response came back, or one that is not Mesub's.
     */
    readonly requestId: string | null;
    /**
     * On a `subscription_cancelled` refusal of a subscribe (`create`,
     * `transaction`, `submit`): the cancelled subscription of the same
     * customer that blocks it, to resume or close instead. Null when Mesub
     * does not name it, as for another customer on the same wallet, and on
     * every other error.
     */
    readonly subscriptionId: string | null;
    /**
     * On that refusal, true when the cancelled subscription still runs, so
     * resuming it is the way back, false when it must be closed first. Null
     * when Mesub did not say, and on every other error.
     */
    readonly canResume: boolean | null;
    /**
     * On that refusal, when the cancelled subscription can be closed, an ISO
     * 8601 date, when that is still ahead. Null when it can be closed now,
     * when it can be resumed, or when Mesub did not say.
     */
    readonly closableFrom: string | null;
    /**
     * On a `trial_length_unavailable` refusal, the longest free trial below
     * the one refused that Mesub takes, in days. Null when there is none, and
     * on every other error.
     */
    readonly shorterTrialDays: number | null;
    /** On that refusal, the shortest one above it that Mesub takes. Null as `shorterTrialDays`. */
    readonly longerTrialDays: number | null;
    /**
     * On a 409 refusing a subscribe (`create`, `transaction`, `submit`) that
     * Mesub would have paid the network fee of (Mesub-io/backend#742): why
     * it does not, beside the code the customer acts on (`insufficient_sol`,
     * `sponsor_in_flight` or `sponsor_cap_reached`). For the merchant's code
     * and logs. Null on every other error, and from a back that predates it.
     */
    readonly sponsorDeclined: SponsorDeclined | null;

    constructor(message: string, options: MesubErrorOptions) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause });
        this.status = options.status;
        this.code = options.code;
        this.apiCode = options.apiCode ?? null;
        this.retryable =
            options.retryable ??
            (options.code === 'unavailable' || options.code === 'rate_limited');
        this.body = options.body;
        this.retryAfter = options.retryAfter ?? null;
        this.requestId = options.requestId ?? null;
        this.subscriptionId = options.subscriptionId ?? null;
        this.canResume = options.canResume ?? null;
        this.closableFrom = options.closableFrom ?? null;
        this.shorterTrialDays = options.shorterTrialDays ?? null;
        this.longerTrialDays = options.longerTrialDays ?? null;
        this.sponsorDeclined = options.sponsorDeclined ?? null;
    }
}

/** What a `MesubSubmitError` carries beyond a `MesubError`'s. */
export interface MesubSubmitErrorOptions extends MesubErrorOptions {
    subscription: ServerSubscription | null;
    sends: number;
}

/**
 * A submit whose outcome Mesub never told, thrown with the subscription read
 * back. The wallet may have paid: `subscription` is never `active`,
 * `trialing` nor `cancelled` (those are returned), and null when that read failed too. Read
 * it again with `retrieve` before creating anew; a `pending` one may still
 * land, and Mesub settles it on its own within the hour. Three cases:
 *
 * - no send got an answer that says (a timeout, a network error, a 5xx,
 *   after the replays): `code` is `unavailable` and `retryable` true, since
 *   the same submit, sent again with the same transaction and terms
 *   signature, co-signs nothing more and is answered from the chain
 *   (Mesub-io/backend#190). `status`, `apiCode`, `body`, `retryAfter` and `requestId` are
 *   those of the last send that got a response (a 503, a 429), or all null
 *   when none did (timeouts, network errors);
 * - a replay refused with `not_awaiting_signature` after a send that got no
 *   answer: the row moved on (`failed`, `expired`), and the error is that
 *   refusal's, `conflict`, not retryable;
 * - a 2xx this SDK cannot read: `unexpected`, not retryable, its fields.
 *
 * `cause` is always the last send's own error.
 */
export class MesubSubmitError extends MesubError {
    /** The subscription as read back after the last send, or null if that read failed. */
    readonly subscription: ServerSubscription | null;
    /** How many times the submit was sent, the same request each time. */
    readonly sends: number;

    constructor(message: string, options: MesubSubmitErrorOptions) {
        super(message, options);
        this.subscription = options.subscription;
        this.sends = options.sends;
    }
}

/**
 * The SDK's code for an error Mesub answered: its status, but for
 * `plan_not_found`, which keeps its own code from before the back had codes.
 * Every other 404 (`subscription_not_found`, a route Mesub does not have)
 * is `not_found`.
 */
export function codeFor(status: number, apiCode: string | null): MesubErrorCode {
    if (status === 404 && apiCode === 'plan_not_found') return 'plan_not_found';
    if (status === 400) return 'invalid_request';
    if (status === 401) return 'unauthorized';
    if (status === 403) return 'forbidden';
    if (status === 404) return 'not_found';
    if (status === 409) return 'conflict';
    if (status === 429) return 'rate_limited';
    if (status >= 500) return 'unavailable';
    return 'unexpected';
}
