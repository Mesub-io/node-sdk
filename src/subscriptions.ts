import type {
    BlockedReason,
    Customer,
    EndReason,
    LateReason,
    PaymentStatus,
    PullOutcome,
    StopReason,
} from './answer.js';
import { customerOf } from './customer.js';
import { type MesubErrorCode, MesubError, MesubSubmitError } from './errors.js';
import { numberOf } from './options.js';
import {
    type CallOptions,
    type QueryValue,
    type RequestOptions,
    type Transport,
    sleep,
} from './transport.js';
import { clientFeatures } from './version.js';
import {
    confirmResultFrom,
    serverSubscriptionFrom,
    serverSubscriptionListFrom,
    subscriptionAttemptListFrom,
    submitResultFrom,
    reopenResultFrom,
    stopResultFrom,
    subscribeTransactionFrom,
    walletTransactionFrom,
} from './validate.js';

/**
 * Subscribing from your own server, with the API key (Mesub-io/backend#143):
 * `POST /v1/subscriptions`, a fresh transaction, its submit, the reads, and what stops one
 * (Mesub-io/backend#276): cancel, resume and close. The types copy the
 * back's `server-subscriptions.service.ts`, which stays the source of truth.
 * Snake case, as the API serves it.
 */

/**
 * A subscription's status. Unlike `/v1/access`, may be `expired`: a checkout
 * nobody signed (Mesub-io/backend#139). `superseded` is a stopped one the
 * wallet came back over (Mesub-io/backend#213): a newer row holds the
 * subscription. Never `none`: a row exists. `cancelled` reads `ended` once
 * its end date passed, as on `/v1/access` (Mesub-io/backend#236).
 * `trialing` is a free trial, as on `/v1/access`.
 */
export type ServerSubscriptionStatus =
    | 'pending'
    | 'trialing'
    | 'active'
    | 'cancelled'
    | 'unpaid'
    | 'stopped'
    | 'ended'
    | 'failed'
    | 'expired'
    | 'superseded';

/** One subscription to your project's plans, as `GET /v1/subscriptions/:id` answers it. */
export interface ServerSubscription {
    id: string;
    status: ServerSubscriptionStatus;
    /** A seat parked over the project's cap, status unchanged, as `/v1/access` answers it. */
    paused: boolean;
    /** Why it ended, only on `ended`, as `/v1/access` answers it. */
    end_reason: EndReason | null;
    /** Why it is late, on `unpaid` or `stopped`, as `/v1/access` answers it. */
    late_reason: LateReason | null;
    /** Why it stopped, on `stopped`, and `merchant` on a `cancelled` or `ended` one too, as `/v1/access` answers it. */
    stop_reason: StopReason | null;
    /**
     * Since when a customer you stopped may come back (`reopen`), while they
     * have not. Null once they did, or were stopped again, and on any one you
     * did not stop. Absent from a back that lets nobody back.
     */
    reopened_at?: string | null;
    /** Whether it grants access now, as `/v1/access` answers it. */
    access: boolean;
    /** `paid`, `late` or `none`, as `/v1/access` answers it. */
    payment_status: PaymentStatus;
    /**
     * Since when its charges are blocked for a reason that is not the
     * subscriber's, and whose cause it is, as `/v1/access` answers them
     * (Mesub-io/backend#398): both null unless blocked. Read as null from a
     * back that predates them.
     */
    blocked_since: string | null;
    blocked_reason: BlockedReason | null;
    /** The plan's slug. */
    plan: string | null;
    wallet: string;
    email: string | null;
    external_id: string | null;
    /**
     * When its free trial ends, or ended, as `/v1/access` answers it. Read as
     * null from a back that predates trials.
     */
    trial_ends_at: string | null;
    /**
     * The free trial its terms give, in days, said while it is still
     * `pending` and kept after. Null without a trial, and from a back that
     * predates trials.
     */
    trial_days: number | null;
    /** The period paid for last; null before the first, a free trial included. */
    current_period_start: string | null;
    current_period_end: string | null;
    /**
     * The next charge on a running one, the next retry on a late one: never
     * both, and neither once the plan's end leaves no pull to run.
     */
    next_charge_at: string | null;
    next_retry_at: string | null;
    /**
     * Free only, as `/v1/access` answers it (Mesub-io/backend#191): when hand
     * retries close, the plan's end when that comes first; past it the
     * subscription stops. Read as null from a back that predates it.
     */
    retry_deadline: string | null;
    /**
     * The retry due at `next_retry_at` and how many the missed period gets
     * (Mesub-io/backend#289): 2 and 3 before the second retry of three. Both
     * null unless Mesub retries on its own: not late, paused, stopped, on
     * Free, or on a plan that ends before the retry. Read as null from a
     * back that predates them.
     */
    next_retry_number: number | null;
    retries_allowed: number | null;
    /**
     * When access ends unless a pull renews it; null while `access` is false.
     * Never later than the plan's end.
     */
    access_until: string | null;
    /**
     * Until when a `cancelled` one can be resumed, as `/v1/access` answers it:
     * null when it no longer can, absent when Mesub does not say. The two differ.
     */
    resume_until?: string | null;
    /** Whether the subscriber can close it now, as `/v1/access` answers it. */
    closable: boolean;
    /** When it can be closed, if not now and a date is known, as `/v1/access` answers it. */
    closable_from: string | null;
    created_at: string;
    /** When it landed on Solana: with its first payment, or at the start of its free trial. */
    confirmed_at: string | null;
    /**
     * Who paid its Solana deposit and who gets it back when it is closed
     * (Mesub-io/backend#742). Null before it is confirmed. Absent from a back
     * that predates it, where every deposit was the wallet's: read absent as
     * `wallet`. Promise "your deposit comes back" on `comes_back_to: 'wallet'`
     * or no `deposit` at all; any other holder is not the wallet.
     */
    deposit?: Deposit | null;
}

/**
 * Who holds a deposit: the subscription's own `wallet`, or `mesub`, whose fee
 * payer fronted it. An open family: read any other value as "not the wallet".
 */
export type DepositHolder = 'wallet' | 'mesub' | (string & {});

/** Who paid a subscription's Solana deposit, and who gets it back on its close. */
export interface Deposit {
    paid_by: DepositHolder;
    comes_back_to: DepositHolder;
}

/**
 * What subscribing costs the wallet in SOL, in lamports, as strings: a u64
 * does not survive JSON. When Mesub pays the network fee
 * (Mesub-io/backend#742), `rent`, `fee` and `total` still say what leaves the
 * wallet in SOL, "0", and `rent_fronted` and `token_fee` say the rest.
 */
export interface SubscribeCosts {
    /**
     * The deposit the wallet pays, given back to it when the accounts are
     * closed. `authority` is null if it exists. "0" when Mesub fronts it.
     */
    rent: { subscription: string; authority: string | null; total: string };
    /** Spent: the network's fee per signature, the wallet's and Mesub's. "0" when Mesub pays it. */
    fee: { signatures: number; per_signature: string; priority: string; total: string };
    total: string;
    /**
     * Only when Mesub pays the network fee: the deposit Mesub fronts for the
     * accounts the transaction opens, in lamports, which goes back to Mesub,
     * not to the wallet, when they are closed. Absent otherwise, and from a
     * back that predates it.
     */
    rent_fronted?: { subscription: string; authority: string | null; total: string };
    /**
     * Only when Mesub pays the network fee: what the wallet pays Mesub back
     * for it, in the plan's token, in the same transaction as the first
     * payment. Show it beside the price. Absent (or null) otherwise.
     */
    token_fee?: TokenFee | null;
}

/** A network fee paid back in the plan's token (Mesub-io/backend#742). */
export interface TokenFee {
    /** In the token's base units, as a string. */
    amount: string;
    mint: string;
    symbol: string | null;
    decimals: number;
}

/** What `create` and `transaction` answer: what the wallet signs, terms first, then the transaction. */
export interface SubscribeTransaction {
    subscription: { id: string; status: ServerSubscriptionStatus };
    /** Base64, signed by nobody: the wallet signs it with signTransaction, without sending it. */
    transaction: string;
    last_valid_block_height: string;
    /**
     * When `last_valid_block_height` is expected to pass, about half a minute
     * after the answer (Mesub-io/backend#471): an estimate that errs early,
     * for a countdown or to ask `transaction` for a fresh one in time. The
     * height is the truth: rebuild after `transaction_expired`, before this
     * time as after it. Null from a back that predates it.
     */
    transaction_expires_at: string | null;
    costs: SubscribeCosts;
    /** Signed as is with the wallet's signMessage, over its UTF-8 bytes, before `expires_at`. */
    terms: { message: string; expires_at: string };
    /**
     * The free trial these terms give, in days: nothing is charged when it is
     * signed. Null when they give none, the first payment being taken at
     * once unless `no_charge_until` says otherwise, and from a back that predates trials.
     */
    trial_days: number | null;
    /**
     * Set when this checkout lets back (`reopen`) a customer you stopped
     * whose paid period or free trial is not over: they go on with it, and
     * Mesub charges nothing before this date. Show it in place of a payment
     * now. Null on every other checkout, one with a free trial included.
     * Absent from a back that lets nobody back.
     */
    no_charge_until?: string | null;
    /**
     * Only when Mesub would have paid the network fee and does not
     * (Mesub-io/backend#742): why. The transaction is then built for the
     * wallet to pay, in SOL, with no `costs.token_fee`. For the merchant's
     * code and logs. Absent otherwise, and from a back that predates it.
     */
    sponsor_declined?: SponsorDeclined;
}

/**
 * Why Mesub does not pay a subscribe's network fee and Solana deposit when it
 * would have (Mesub-io/backend#742): a limit on failed transactions, on the
 * deposits Mesub holds, or a plan ending within minutes. On a subscribe
 * answer, and on a 409 refusing one (`MesubError.sponsorDeclined`).
 */
export interface SponsorDeclined {
    reason: SponsorDeclinedReason;
    /** A sentence for a person, which Mesub may reword: branch on `reason`. */
    message: string;
}

/**
 * Why Mesub declined to pay, stable and in snake case. An open family: Mesub
 * adds reasons, so keep a default branch.
 *
 * - `wallet_failed`, `wallet_expired`: too many of this wallet's sponsored
 *   transactions failed, or never landed, today.
 * - `customer_failed`: too many of this customer's failed today.
 * - `org_failed`: too many of the merchant's failed today.
 * - `org_failed_in_flight`: the merchant's still in flight could take its
 *   failures of the day past their limit.
 * - `global_failed`: too many failed today, across Mesub.
 * - `rent`: Mesub holds as many Solana deposits as it can.
 * - `plan_ending`: the plan ends within minutes.
 * - `trial`: the subscription starts with a free trial.
 */
export type SponsorDeclinedReason =
    | 'wallet_failed'
    | 'wallet_expired'
    | 'customer_failed'
    | 'org_failed'
    | 'org_failed_in_flight'
    | 'global_failed'
    | 'rent'
    | 'plan_ending'
    | 'trial'
    | (string & {});

/**
 * What `submit` settled on: what Mesub answered, or, when its answer was lost
 * and the subscription read back is `active`, `trialing` or `cancelled`, that one.
 */
export interface SubmitResult {
    /**
     * `active`, `trialing` on a free trial, or `cancelled` if the wallet set
     * an end (`ended` once that end passed); `pending` or `failed` with a `reason`.
     */
    subscription: ServerSubscription;
    /**
     * Mesub's own, set when nothing landed (`pending`) or what landed is not
     * Mesub's (`failed`). Never made up by the SDK. A sentence for a person,
     * which Mesub may reword: branch on `reason_code`.
     */
    reason?: string;
    /** Why, for a program: set exactly when `reason` is, from a back that serves it. */
    reason_code?: ConfirmReasonCode;
}

/**
 * What `cancel`, `resume` and `close` answer: a transaction only the wallet
 * signs. It sends it itself, unless `signs_first` is set: then it signs it
 * only, and `submitCancel`, `submitResume` or `submitClose` sends it. Handle
 * both: Mesub chooses per subscription, whatever the client.
 */
export interface WalletTransaction {
    /**
     * Base64, signed by nobody. The wallet signs and sends it, then names
     * its signature to `confirmCancel`, `confirmResume` or `confirmClose`.
     */
    transaction: string;
    /** The block height past which it can no longer land. */
    last_valid_block_height: string;
    /** When that height is expected to pass, as `SubscribeTransaction` says it. */
    transaction_expires_at: string | null;
    /**
     * `'wallet'` when Mesub pays this transaction's network fee
     * (Mesub-io/backend#742): the wallet signs it without sending it
     * (`signTransaction`), and `submitCancel`, `submitResume` or
     * `submitClose` hands it to Mesub, which sends it. A wallet with no SOL
     * can do it; a wallet that sends it itself would only see it fail. Read
     * any truthy value the same. Absent: sign, send, then confirm.
     */
    signs_first?: boolean | 'wallet' | null;
    /**
     * Who pays its network fee (Mesub-io/backend#742): `mesub` with
     * `signs_first`, else the `wallet`, which then needs a little SOL.
     * Absent from a back that predates it.
     */
    fee_paid_by?: 'wallet' | 'mesub' | (string & {});
    /**
     * Who paid the subscription's deposit and who gets it back. Null when
     * that payer is nobody Mesub knows: promise the deposit to no one. Absent
     * from an older back, where the wallet paid every deposit: read it as `wallet`.
     */
    deposit?: Deposit | null;
    /**
     * A resume Mesub pays the fee of only: what the wallet pays Mesub back
     * for it, in the plan's token, in this transaction. Show it before the
     * wallet signs. Absent otherwise.
     */
    token_fee?: TokenFee;
}

/** What the wallet answered when it sent the transaction of `cancel`, `resume` or `close`. */
export interface ConfirmParams {
    /** The transaction's signature, base58. */
    signature: string;
}

/**
 * What the wallet answered when it signed, without sending, the transaction
 * of a `cancel`, `resume` or `close` that came with `signs_first`.
 */
export interface SignedParams {
    /** The signed wire transaction, base64, as the wallet's `signTransaction` answered it. */
    transaction: string;
}

/**
 * What `confirmCancel`, `confirmResume` and `confirmClose` settled on, and
 * `submitCancel`, `submitResume` and `submitClose`.
 */
export interface ConfirmResult {
    /** The subscription as it is now: moved, or as it was with a `reason`. */
    subscription: ServerSubscription;
    /**
     * Mesub's own, set when nothing changed: the transaction failed, expired
     * before it landed, or the subscription moved on meanwhile. A sentence
     * for a person, which Mesub may reword: branch on `reason_code`.
     */
    reason?: string;
    /** Why, for a program: set exactly when `reason` is, from a back that serves it. */
    reason_code?: ConfirmReasonCode;
}

/**
 * Why a submit or a confirm settled nothing, or not what was built
 * (Mesub-io/backend#470): stable, snake case, never reworded. An open family:
 * Mesub adds codes, so keep a default branch; one newer than this release is
 * handed on as it is.
 *
 * - `not_our_transaction`: not a transaction Mesub co-signed over terms the
 *   wallet signed for this subscription.
 * - `transaction_failed`: it landed and the chain refused it.
 * - `transaction_expired`: its blockhash ran out before it landed.
 * - `nothing_landed`: on a submit, nothing stands at its address yet.
 * - `subscription_not_on_chain`: on a cancel or a resume, it is gone on chain.
 * - `subscription_mismatch`: what landed names another wallet, plan, amount
 *   or period: now `failed`.
 * - `dev_not_running`: Mesub's own Dev plan landed cancelled or part paid.
 * - `earlier_subscription_running`: a comeback paid while the one it came
 *   back over ran again.
 * - `subscription_remade`: on a submit, closed and made again without Mesub.
 * - `cancellation_not_landed`, `resume_not_landed`, `close_not_landed`: the
 *   chain does not show the action.
 * - `subscription_changed`: it moved on while the cancellation was read.
 * - `subscription_not_cancelled`: on a resume, nothing to resume.
 * - `cancelled_subscription_remade`: on a resume, closed and made again
 *   without Mesub: it stays `cancelled`.
 * - `resume_unverified`: on a resume, the one on chain cannot be told to be
 *   the one cancelled: it stays `cancelled`.
 * - `trial_unverified`: on a submit, it landed with its free trial, and Mesub
 *   could not read yet when it started: it stays `pending`. Send the same
 *   submit again in a moment, or let Mesub settle it within the hour.
 * - `return_unverified`: on a submit, a customer let back landed, and Mesub
 *   could not read its dates yet: it stays `pending`. Do not have them pay
 *   again: send the same submit again in a moment.
 * - `trial_over`: on a resume, it is not known to have landed before the free
 *   trial ended: now `stopped`, and never charged. Subscribe again.
 * - `resume_undated`: on a resume, the chain does not say yet whether it
 *   landed before the free trial ended: it stays `cancelled`, and Mesub checks
 *   again on its own. The `apiCode` of a `retryable` 409 on `resume` too.
 */
export type ConfirmReasonCode =
    | 'not_our_transaction'
    | 'transaction_failed'
    | 'transaction_expired'
    | 'nothing_landed'
    | 'subscription_not_on_chain'
    | 'subscription_mismatch'
    | 'dev_not_running'
    | 'earlier_subscription_running'
    | 'subscription_remade'
    | 'cancellation_not_landed'
    | 'resume_not_landed'
    | 'close_not_landed'
    | 'subscription_changed'
    | 'subscription_not_cancelled'
    | 'cancelled_subscription_remade'
    | 'resume_unverified'
    | 'trial_unverified'
    | 'return_unverified'
    | 'trial_over'
    | 'resume_undated'
    // Any newer code, while the names above still complete.
    | (string & {});

/** One page of a customer's subscriptions, newest first. */
export interface ServerSubscriptionList {
    data: ServerSubscription[];
    /** Ask for the next page with `starting_after` set to the last id of this one. */
    has_more: boolean;
}

/**
 * One pull attempt of a subscription, as `GET /v1/subscriptions/:id/attempts`
 * answers it (Mesub-io/backend#289): an attempt of `/v1/access`, with its id,
 * whether it was a retry and the period it was for.
 */
export interface SubscriptionAttempt {
    id: string;
    attempted_at: string;
    /** One of `PullOutcome` today; a newer one is handed on as is. */
    outcome: PullOutcome;
    /**
     * Mesub's short reason, null on a paid one, as on `ServedAttempt`: snake
     * case, an open string with the `program_${number}` and
     * `solana_${number}` families.
     */
    reason: string | null;
    /**
     * In the mint's smallest unit, as a string. What was asked for; on a
     * `paid` one that is what the transfer moved.
     */
    amount: string;
    /**
     * That amount in dollars at the price of the instant it was attempted, a
     * decimal string such as `"9.99"`. Null until Mesub priced it, when it
     * knows no price, and from a Mesub that predates it.
     */
    amount_usd: string | null;
    /**
     * What the receiver's account got of a `paid` one, in the mint's smallest
     * unit: `amount` less the fee a Token-2022 mint withholds on transfers.
     * Null when not known (an attempt not paid, one recorded before Mesub
     * kept it) and from a Mesub that predates it.
     */
    amount_received: string | null;
    /** The transaction that paid. Null on every outcome but `paid`, a refused one included. */
    signature: string | null;
    /** The subscription had already failed on this period. */
    retry: boolean;
    /**
     * On a retry of the plan's, which one and out of how many, as recorded
     * when it ran: 1 is the first after the missed charge. Both null on a
     * first try, on a hand retry on Dev or Business, on an attempt that kept
     * none, and from a back that does not serve them.
     */
    retry_number: number | null;
    retries_allowed: number | null;
    /** The start of the period it was for; null when Mesub recorded none. */
    period_start: string | null;
}

/** One page of a subscription's attempts, newest first, and what it paid in all. */
export interface SubscriptionAttemptList {
    data: SubscriptionAttempt[];
    /** Ask for the next page with `starting_after` set to the last id of this one. */
    has_more: boolean;
    /**
     * Its `paid` attempts since it began and the sum of what they moved, in
     * the mint's smallest unit: counted by Mesub over all of them, not this page.
     */
    paid: { count: number; amount: string };
}

/** Which page of a subscription's attempts. */
export interface AttemptsParams {
    /** 1 to 100, 20 by default. */
    limit?: number;
    /** The id of the last attempt of the previous page. */
    starting_after?: string;
}

export interface SubscribeParams {
    /** The plan's slug. */
    plan: string;
    /** The wallet that signs and pays. */
    wallet: string;
    /** Where the subscriber's notices go. Not verified by Mesub. */
    email?: string;
    /**
     * Finds the same customer whatever wallet they pay with, and keeps one you
     * stopped from subscribing again with another wallet. Your own id for them,
     * from a session you verified, handed back as given: always send it when
     * they have an account with you. Not their email, which can change, and
     * never a fixed value in your code: all your customers would be the same
     * person. The plan's own free trial is given to them once, on whichever
     * wallet; with no `external_id`, once per wallet.
     */
    external_id?: string;
    /**
     * The free trial of this subscription, in whole days, in place of the
     * plan's: 0 for none, left out for the plan's own. Asked for here, it is
     * given to a wallet that closed its former subscription too, which the
     * plan's own never is: one trial per customer is then yours to keep. 730
     * days at most, on any plan.
     */
    trial_days?: number | undefined;
    /**
     * True lets back a customer you stopped, once this subscription is signed:
     * until then the stop stands. `subscriptions.reopen` lets them back
     * without a checkout, to come back from your page by themselves. While what they held is not over, nothing is
     * paid now (`no_charge_until`). It changes nothing for anybody else.
     * Decide it on your server, never from what a browser sends.
     */
    reopen?: boolean | undefined;
}

/**
 * When a subscriber you stop loses access: `now`, or `period_end`, when the
 * period they paid for or their free trial is over. One with nothing left, late
 * or stopped already, loses it at once either way.
 */
export type StopAccess = 'now' | 'period_end';

/** What `stop` takes. */
export interface StopParams {
    /** Always said: Mesub has no default for it. */
    access: StopAccess;
}

/** The days of access a stop took from its subscriber. */
export interface StopCut {
    /** `paid`: days they paid for. `trial`: days left of their free trial. */
    kind: 'paid' | 'trial';
    /** When their access ended. */
    from: string;
    /** When it would have ended. */
    until: string;
}

/** What `reopen` answers. */
export interface ReopenResult {
    /** The subscription as it is now, with its `reopened_at`. */
    subscription: ServerSubscription;
    /** Over how many stopped subscriptions to the plan they may come back: 0 once they are back. */
    reopened: number;
}

/** What `stop` answers. */
export interface StopResult {
    /** The subscription as it is now, its `stop_reason` `merchant`. */
    subscription: ServerSubscription;
    /** What to refund if you wish, since Mesub refunds nothing; null when the stop took no day. */
    cut: StopCut | null;
}

export interface SubmitParams {
    /** The transaction of `create`, signed by the wallet, base64. */
    transaction: string;
    /** The wallet's signMessage over `terms.message`, base58. */
    terms_signature: string;
}

export interface SubmitOptions extends RequestOptions {
    /**
     * Per send, in milliseconds: 90 s by default. Lower it behind a proxy
     * or a function with a shorter limit (Cloudflare cuts at 100 s); a send
     * cut short may still be co-signed and land, so read the subscription
     * back afterwards.
     */
    timeout?: number;
    /**
     * The whole submit in milliseconds, its sends and the waits between
     * them: `timeout` plus 30 s by default, so 120 s. A send is cut at it,
     * and a wait that would outlast it is not waited. Reading the
     * subscription back once it is spent takes 10 s more at most, retries
     * included: 130 s in all by default.
     */
    budget?: number;
}

export interface ConfirmOptions extends RequestOptions {
    /**
     * In milliseconds: 90 s by default. Mesub waits for the transaction to
     * land or its blockhash to expire, about a minute. A confirm cut short
     * changed nothing: send it again with the same signature.
     */
    timeout?: number;
}

/**
 * Whose subscriptions to list: a `Customer`, named exactly one way and
 * normalised as `access` names them, and what narrows the page.
 */
export type ListParams = Customer & {
    /** Only this plan's, by slug. */
    plan?: string;
    /** 1 to 100, 20 by default. */
    limit?: number;
    /** The id of the last subscription of the previous page. */
    starting_after?: string;
};

/**
 * How long one send of `submit` waits by default. Mesub answers once the
 * transaction landed or its blockhash expired, about 150 blocks: a minute,
 * give or take.
 */
const SUBMIT_TIMEOUT = 90_000;
/**
 * What the whole submit gets beyond its first send's timeout, by default:
 * room for a replay, which Mesub answers from the chain, at once if the
 * blockhash has expired by then.
 */
const REPLAY_ROOM = 30_000;
/** The first send and two replays, at most. */
const MAX_SENDS = 3;
/** The wait before a replay when Mesub named none: what `network_unavailable` asks. */
const REPLAY_WAIT = 10_000;
/**
 * The read back once the sends are done, retries included: a submit never
 * takes longer than its budget plus this.
 */
const READ_BACK_TIME = 10_000;

/** How long a confirm waits by default: as one send of `submit`, for the same chain. */
const CONFIRM_TIMEOUT = SUBMIT_TIMEOUT;

/** What stops, takes back or closes a subscription: each a route, and its `/confirm`. */
type Action = 'cancel' | 'resume' | 'close';

/**
 * What the widget routes add to a call that builds a transaction. Not on the
 * public options: a direct call always says it can show a trial.
 *
 * @internal
 */
export interface BuildOptions extends RequestOptions {
    /** False when the browser asking did not say it can show a free trial. */
    announceTrial?: boolean;
}

/** The statuses a subscribe that landed reads as. */
const LANDED: readonly ServerSubscriptionStatus[] = ['active', 'trialing', 'cancelled'];

/** How a submit whose outcome is unknown is settled from the subscription read back. */
interface Unsettled {
    sends: number;
    /** The last send's error. */
    cause: MesubError;
    /** Whose status, apiCode, body and retryAfter the error keeps. */
    from: MesubError;
    code: MesubErrorCode;
    retryable: boolean;
    /** What the message says first. */
    lead: string;
}

export class Subscriptions {
    readonly #transport: Transport;
    /**
     * Told of every subscription `submit`, `retrieve` and `list` answer, so
     * the client drops the cached access answers one that landed outdates.
     */
    readonly #seen: (subscription: ServerSubscription) => Promise<void>;

    /**
     * Told of the subscription a confirm moved, so the client drops every
     * access answer cached for its customer, the yes as well as the no.
     */
    readonly #changed: (subscription: ServerSubscription) => Promise<void>;

    /** @internal */
    constructor(
        transport: Transport,
        seen: (subscription: ServerSubscription) => Promise<void> = async () => {},
        changed: (subscription: ServerSubscription) => Promise<void> = seen,
    ) {
        this.#transport = transport;
        this.#seen = seen;
        this.#changed = changed;
    }

    /**
     * Reserves a subscription to that plan for that wallet, and builds what
     * it signs: `terms.message`, then `transaction`. Hand both to your front,
     * then their signatures to `submit`. Called again for the same plan,
     * wallet and customer (`external_id`, else `email`) while nothing landed,
     * it answers the same subscription with a fresh transaction; by its id,
     * `transaction` does. Another
     * customer naming that wallet gets a subscription of its own
     * (Mesub-io/backend#311): only the one the wallet signs for lands, and
     * the others then expire. Sent once, never retried.
     *
     * When the answer has `trial_days`, your page must show the free trial:
     * nothing is charged at the signature. A checkout with a trial may be
     * refused, by `apiCode`: `trial_client_outdated` (the page that asked
     * cannot show a trial: update `@mesub/node` and `@mesub/react`),
     * `trial_length_unavailable` (`shorterTrialDays` and `longerTrialDays`
     * say which lengths pass) or `trial_not_available` (a returning
     * subscriber gets none). `stopped_by_merchant` refuses a customer whose
     * subscription the merchant stopped, unless you let them back (`reopen`)
     * or pass `reopen: true`. None is `retryable`. Nor is `transaction_refused`: the wallet holds a
     * subscription to the plan made without Mesub, which the network would
     * refuse a second one beside. It cancels and closes that one first.
     *
     * Throws a `TypeError` before anything is sent on a `trial_days` that is
     * not a whole number from 0, or a `reopen` that is not a boolean.
     */
    async create(
        params: SubscribeParams,
        options: RequestOptions = {},
    ): Promise<SubscribeTransaction> {
        const { plan, wallet, email, external_id, trial_days, reopen } = params;
        checkSubscribe(params);
        const body = { plan, wallet, email, external_id, trial_days, reopen };

        return subscribeTransactionFrom(
            await this.#transport.post('/v1/subscriptions', body, announced(options)),
        );
    }

    /**
     * Relays what the wallet signed. Mesub checks it, co-signs, sends it and
     * waits for the chain, so one send takes up to a minute or so: 90 s
     * unless `options.timeout` says otherwise.
     *
     * When the send gets no answer that says what became of it (a timeout,
     * a network error, a 5xx), or an error Mesub marks `retryable`, the same
     * request, the same body, is sent again, up to twice, after the
     * `Retry-After` Mesub asked for or 10 s, within `options.budget` (120 s
     * by default). That is safe since Mesub-io/backend#190 and #202: Mesub
     * recognises the transaction and the terms signature it already
     * co-signed, signs nothing again, and answers from the chain or from the
     * subscription it settled. Its answer is then returned as if the first
     * send had got it, a `pending` with Mesub's own `reason` included.
     *
     * When no send got an answer, the subscription is read back once, within
     * 10 s: it is returned if `active`, `trialing` or `cancelled` (it
     * landed), and otherwise a `MesubSubmitError` `unavailable` is thrown with it attached
     * as `subscription` (null if that read failed too): the wallet may have
     * paid and the transaction may still land, so read it again with
     * `retrieve` rather than create anew. A 2xx this SDK cannot read is read
     * back the same way, and thrown as `unexpected`; so is a replay refused
     * with `not_awaiting_signature` after a send that got no answer, thrown
     * as that `conflict`.
     *
     * A 503 `unavailable` (too many submits waiting on the project,
     * Mesub-io/backend#505) says nothing was signed or sent: it is replayed
     * after its `Retry-After` (2 s) like any retryable refusal, and when the
     * replays run out it is thrown as is, `retryable`, with no read back,
     * unless an earlier send got no answer.
     *
     * Any other refusal (`terms_expired`, `transaction_expired`, ...) is
     * thrown as is. After `transaction_expired` nothing was sent and the same
     * submit cannot land: call `transaction(id)` for a new one, never
     * `create` again.
     * An abort through `options.signal` stops everything, sends, waits and
     * the read back, and rejects with the signal's reason; a send already out
     * may have been co-signed, so read the subscription back.
     *
     * A subscription returned with `access` (`active`, `trialing`, or
     * `cancelled` before its end) drops the `/v1/access` answers cached for that customer (its
     * wallet, external id and email) that still say no: `hasAccess` right
     * after asks Mesub again.
     */
    async submit(
        id: string,
        params: SubmitParams,
        options: SubmitOptions = {},
    ): Promise<SubmitResult> {
        const result = await this.#submit(id, params, options);

        await this.#seen(result.subscription);
        return result;
    }

    /**
     * A fresh transaction for a subscription still `pending`, with the terms
     * it names (Mesub-io/backend#427). A transaction lives about half a
     * minute, the terms five: have the terms signed first, call this when the
     * wallet is ready, have it sign the transaction at once, then `submit`.
     * Always sign the transaction of the last call. It is also what follows
     * a submit refused with `transaction_expired`.
     *
     * A terms signature you hold is still good when `terms.message` is, to
     * the letter, the message the wallet signed. Another text is new terms:
     * have the wallet sign it, the old signature is refused
     * (`invalid_terms_signature`).
     *
     * Reserves nothing and sends no body: the wallet, the plan and the
     * customer are the subscription's own. Refused with `apiCode`
     * `not_awaiting_signature` once it is signed, expired or ended (call
     * `create` again for an expired one), and with what `create` refuses of
     * a plan or a wallet (`plan_ended`, `insufficient_balance`,
     * `already_subscribed`, ...). Sent once, never retried: asking twice is
     * safe, only the last transaction is to be signed.
     */
    async transaction(id: string, options: RequestOptions = {}): Promise<SubscribeTransaction> {
        return subscribeTransactionFrom(
            await this.#transport.post(`${pathOf(id)}/transaction`, undefined, announced(options)),
            'POST /v1/subscriptions/:id/transaction',
        );
    }

    async #submit(id: string, params: SubmitParams, options: SubmitOptions): Promise<SubmitResult> {
        const path = `${pathOf(id)}/submit`;
        // Built once: every send carries exactly this body.
        const body = { transaction: params.transaction, terms_signature: params.terms_signature };
        const { signal } = options;
        // Checked here too: the budget is worked out from it.
        const timeout = numberOf('timeout', options.timeout, SUBMIT_TIMEOUT, { delay: true });
        const budget = options.budget ?? timeout + REPLAY_ROOM;
        if (!Number.isFinite(budget) || budget <= 0) {
            throw new TypeError(`budget must be a positive number of ms, not ${budget}.`);
        }
        const deadline = Date.now() + budget;
        /** Whether a send got no answer that says what became of it. */
        let lost = false;
        /** The last send's error that came with a response. */
        let responded: MesubError | null = null;

        for (let sent = 1; ; sent++) {
            let error: MesubError;
            try {
                const answer = await this.#transport.post(path, body, {
                    timeout,
                    deadline,
                    ...(signal !== undefined && { signal }),
                });
                return submitResultFrom(answer);
            } catch (caught) {
                // The caller's abort, as is: nothing more is sent nor read.
                if (!(caught instanceof MesubError)) throw caught;
                error = caught;
            }

            const lostBefore = lost;
            if (unanswered(error)) lost = true;
            if (error.status !== null) responded = error;
            const unsettled = { sends: sent, cause: error, from: error, lead: error.message };

            // Mesub answered, and this SDK cannot read what: the row says.
            if (error.status !== null && error.status < 300) {
                return this.#settle(id, signal, {
                    ...unsettled,
                    code: 'unexpected',
                    retryable: false,
                });
            }
            // The row moved on (failed, expired) since a send that got no
            // answer, which may have been co-signed: the row says what it is.
            if (lostBefore && error.apiCode === 'not_awaiting_signature') {
                return this.#settle(id, signal, {
                    ...unsettled,
                    code: error.code,
                    retryable: error.retryable,
                });
            }

            // Refused while the billing period turns: the same transaction is
            // not taken after the wait, a new one is. Nothing to send again.
            const rebuild = error.apiCode === 'comeback_period_rolling';
            const replay = !rebuild && (error.status === null || error.retryable);
            const wait = error.retryAfter ?? REPLAY_WAIT;
            if (!replay || sent >= MAX_SENDS || Date.now() + wait >= deadline) {
                // A refusal is Mesub's word on the request, whatever was lost
                // before. A send that got no answer, or a retryable refusal
                // after one, leaves it to the row.
                if (!lost || (!unanswered(error) && !error.retryable)) throw error;
                return this.#settle(id, signal, {
                    ...unsettled,
                    from: responded ?? error,
                    code: 'unavailable',
                    retryable: true,
                    lead:
                        `Mesub never said what became of the submit, sent ${sent} ` +
                        `${sent === 1 ? 'time' : 'times'}: ${error.message}`,
                });
            }

            await sleep(wait, signal);
        }
    }

    /**
     * A submit whose outcome is unknown, settled from the subscription read
     * back: returned if it landed, thrown with it otherwise.
     */
    async #settle(
        id: string,
        signal: AbortSignal | undefined,
        { sends, cause, from, code, retryable, lead }: Unsettled,
    ): Promise<SubmitResult> {
        const subscription = await this.#readBack(id, signal);

        if (subscription !== null && LANDED.includes(subscription.status)) {
            return { subscription };
        }

        const then =
            subscription === null
                ? 'Reading the subscription back failed too'
                : `The subscription read back is ${subscription.status}`;

        throw new MesubSubmitError(
            `${lead} ${then}: read it again with retrieve before creating anew.`,
            {
                status: from.status,
                code,
                apiCode: from.apiCode,
                retryable,
                body: from.body,
                retryAfter: from.retryAfter,
                requestId: from.requestId,
                subscriptionId: from.subscriptionId,
                canResume: from.canResume,
                closableFrom: from.closableFrom,
                shorterTrialDays: from.shorterTrialDays,
                longerTrialDays: from.longerTrialDays,
                sponsorDeclined: from.sponsorDeclined,
                cause,
                subscription,
                sends,
            },
        );
    }

    /**
     * The subscription after a submit, within `READ_BACK_TIME`: no attempt
     * nor retry wait goes past it. Null when it cannot be read; the caller's
     * abort is thrown as is.
     */
    async #readBack(
        id: string,
        signal: AbortSignal | undefined,
    ): Promise<ServerSubscription | null> {
        try {
            const body = await this.#transport.get(
                pathOf(id),
                {},
                {
                    deadline: Date.now() + READ_BACK_TIME,
                    ...(signal !== undefined && { signal }),
                },
            );
            return serverSubscriptionFrom(body);
        } catch (error) {
            if (signal?.aborted) throw error;
            return null;
        }
    }

    /**
     * Builds the transaction that cancels an `active`, `trialing`, `unpaid` or
     * `stopped` subscription. Hand it to your front: the subscription's wallet signs
     * and sends it, then `confirmCancel` takes the signature. Nothing is
     * cancelled until then. Sent once, never retried.
     *
     * With `signs_first` (Mesub pays the network fee, on any client), the
     * wallet signs it without sending it, and `submitCancel` takes it
     * instead: your front must handle both.
     *
     * One paid up keeps its access to the end of its period
     * (`current_period_end`); past it, until the next payment lands, a cancel
     * ends the access at once. A late or stopped one has none left, and its
     * missed period is never collected. One in
     * its free trial keeps its access to the end of it, and is never charged.
     */
    async cancel(id: string, options: RequestOptions = {}): Promise<WalletTransaction> {
        return this.#build('cancel', id, options);
    }

    /**
     * Settles a cancellation the wallet sent, by the signature it answered:
     * `cancelled`, or the subscription as it was with a `reason` when nothing
     * landed. Mesub waits for the chain, so up to a minute or so: 90 s unless
     * `options.timeout` says otherwise. Sent once, never retried; the same
     * confirm sent again is answered the same.
     *
     * Settled without a `reason`, it drops every `/v1/access` answer cached
     * for that customer on that plan: `access` right after asks Mesub again.
     */
    async confirmCancel(
        id: string,
        params: ConfirmParams,
        options: ConfirmOptions = {},
    ): Promise<ConfirmResult> {
        return this.#confirm('cancel', id, params, options);
    }

    /**
     * Sends a cancellation the wallet signed without sending it, when
     * `cancel` answered `signs_first` (Mesub-io/backend#742): Mesub
     * checks it is the transaction it built, adds its fee payer's signature,
     * sends it, and settles it as `confirmCancel` does, waiting for the
     * chain: 90 s unless `options.timeout` says otherwise. Sent once, never
     * retried; the same transaction sent again is settled again, never
     * signed twice.
     *
     * Refusals of its own, by `apiCode`: `not_our_transaction`,
     * `sponsor_refused` (it would fail on chain), `transaction_not_built`,
     * `transaction_expired`, `transaction_refused` and `transaction_used`
     * (ask `cancel` for a new one), `submit_in_progress` (the same request,
     * in a moment), `sponsor_attempts_reached` and `sponsor_failures_reached`
     * (Mesub's daily bound), `sponsor_unavailable` (ask for a new one in a
     * moment).
     */
    async submitCancel(
        id: string,
        params: SignedParams,
        options: ConfirmOptions = {},
    ): Promise<ConfirmResult> {
        return this.#submitSigned('cancel', id, params, options);
    }

    /**
     * Builds the transaction that takes a `cancelled` subscription back,
     * before the period it paid for is over (`resume_until` when Mesub says
     * it). Hand it to your front: the wallet signs and sends it, then
     * `confirmResume` takes the signature. Sent once, never retried.
     *
     * With `signs_first` (Mesub pays the network fee), the wallet
     * signs it without sending it, and `submitResume` takes it instead. The
     * wallet then pays that fee back in the plan's token, as on a subscribe,
     * so it must hold it.
     */
    async resume(id: string, options: RequestOptions = {}): Promise<WalletTransaction> {
        return this.#build('resume', id, options);
    }

    /** As `confirmCancel`, for a resume: `active` again, or a `reason`. */
    async confirmResume(
        id: string,
        params: ConfirmParams,
        options: ConfirmOptions = {},
    ): Promise<ConfirmResult> {
        return this.#confirm('resume', id, params, options);
    }

    /** As `submitCancel`, for a resume: `active` again, or a `reason`. */
    async submitResume(
        id: string,
        params: SignedParams,
        options: ConfirmOptions = {},
    ): Promise<ConfirmResult> {
        return this.#submitSigned('resume', id, params, options);
    }

    /**
     * Builds the transaction that closes the wallet's authorisation on a
     * subscription that is over: its rent goes back to whoever paid it, the
     * wallet, or Mesub when it fronted it (Mesub-io/backend#742). Mesub
     * builds it for a cancelled one past its end; for a stopped one
     * cancelled on chain and past its end, or whose authority is closed for
     * good; and for one `ended` with its plan (`end_reason` `plan_removed`,
     * `plan_replaced` or `plan_ended`). A stopped one that nothing cancelled
     * is refused with `subscription_not_cancelled`: cancel it first.
     * Hand the transaction to your front: the wallet signs and sends it,
     * then `confirmClose` takes the signature. Sent once, never retried.
     * With `signs_first`, the wallet signs it without sending it, and
     * `submitClose` takes it instead.
     */
    async close(id: string, options: RequestOptions = {}): Promise<WalletTransaction> {
        return this.#build('close', id, options);
    }

    /** As `confirmCancel`, for a close: `ended` with `end_reason` `closed`, or a `reason`. */
    async confirmClose(
        id: string,
        params: ConfirmParams,
        options: ConfirmOptions = {},
    ): Promise<ConfirmResult> {
        return this.#confirm('close', id, params, options);
    }

    /** As `submitCancel`, for a close: `ended` with `end_reason` `closed`, or a `reason`. */
    async submitClose(
        id: string,
        params: SignedParams,
        options: ConfirmOptions = {},
    ): Promise<ConfirmResult> {
        return this.#submitSigned('close', id, params, options);
    }

    /**
     * Pays a late payment now (Mesub-io/backend#354): the pull of the missed
     * period runs at once rather than at its next retry, with nothing for the
     * wallet to sign, since it approved the plan when it subscribed. Answers
     * the subscription, still `unpaid`: the outcome comes with the pull, as
     * the `subscription.renewed` or `subscription.payment_failed` webhook.
     *
     * The merchant's hand retry from the dashboard follows the same rules: on
     * Free it is one of the missed period's three, whoever fires it; on Dev
     * and Business it runs beside the schedule, the wait between two doubling.
     * Mesub refuses it first when it cannot succeed, so it never spends a
     * retry for nothing: `apiCode` `insufficient_balance` (top up, then pay
     * again), `retry_cannot_succeed` (the wallet no longer approves it, its
     * token account is frozen, or its authority is closed), `retry_too_soon`
     * (`retryAfter` says when), `retries_spent`, `retry_deadline_passed`,
     * `subscription_not_late`, `subscription_paused`, `plan_ended`. Two more
     * are `retryable`: `subscription_changed` (two retries met, or a pull
     * moved the subscription on) and, on Free, `pull_running` (a pull runs
     * now). Read the subscription back before you ask again. A 503 is
     * `retryable` too, and nothing changed: `unavailable` (the charge could
     * not be queued) or `network_unavailable`, with `retryAfter` saying when
     * to ask again (20 s and 10 s). Sent once, never retried: a second one is
     * a second retry.
     */
    async retry(id: string, options: RequestOptions = {}): Promise<ServerSubscription> {
        return serverSubscriptionFrom(
            await this.#transport.post(`${pathOf(id)}/retry`, undefined, options),
            'POST /v1/subscriptions/:id/retry',
            202,
        );
    }

    /**
     * Stops one of your subscribers, for good: Mesub charges nothing more and
     * refunds nothing, and `cut` says the days of access it took. `access`
     * says when that access ends.
     *
     * They do not come back on their own: their open checkouts of the plan
     * expire (one they signed already stays `pending` until Solana says
     * whether it landed, then is stopped with the days it paid for, or
     * expires), and neither their wallet nor the same `external_id` subscribes
     * to it again (`stopped_by_merchant`), even once the subscription is
     * cancelled or closed. `reopen` lets them back. A late,
     * stopped or cancelled one can be stopped too, a cancelled one staying
     * `cancelled`. The authorisation stays open on Solana until the subscriber
     * cancels it: until then, the wallet that owns the plan could still
     * charge it.
     *
     * Asked again, it answers the same: it brings the end of the access
     * forward, never back. So sending it again is safe. Refused by `apiCode`
     * with `subscription_not_active` (over, or never signed), and, `retryable`
     * with nothing written, `retryAfter` saying when to ask again, with
     * `pull_running` (it is being charged, 10 minutes at most). Sent once,
     * never retried.
     *
     * It drops every `/v1/access` answer cached for that customer on that
     * plan: `access` right after asks Mesub again.
     */
    async stop(id: string, params: StopParams, options: RequestOptions = {}): Promise<StopResult> {
        const path = `${pathOf(id)}/stop`;
        const { access } = params;

        const result = stopResultFrom(
            await served(
                this.#transport.post(path, { access }, options),
                'POST /v1/subscriptions/:id/stop',
            ),
        );

        await this.#changed(result.subscription);
        return result;
    }

    /**
     * Lets back the customer of a subscription you stopped: they may subscribe
     * to that plan again, from your page or the widget, as anybody else.
     * Nothing is charged and nothing starts until they do. While what they
     * held is not over, they pay nothing then (`no_charge_until`).
     *
     * It lifts every stop that keeps them out of this plan, this wallet's and
     * the same `external_id`'s, and none of another plan. Stopped again, they
     * are kept out again. Asked again, it answers the same. A checkout they
     * signed before the stop stays stopped: until Mesub knows whether it paid,
     * their wallet is answered `comeback_in_flight`, which is `retryable`.
     *
     * Refused by `apiCode` with `subscription_not_stopped`, not `retryable`:
     * you did not stop it, or its customer came back over it with a new one.
     * Sent once, never retried. The widget routes never call it: call it from
     * your server, when you decide to.
     */
    async reopen(id: string, options: RequestOptions = {}): Promise<ReopenResult> {
        return reopenResultFrom(
            await served(
                this.#transport.post(`${pathOf(id)}/reopen`, undefined, options),
                'POST /v1/subscriptions/:id/reopen',
            ),
        );
    }

    async #build(action: Action, id: string, options: RequestOptions): Promise<WalletTransaction> {
        const path = `${pathOf(id)}/${action}`;

        // No body: the wallet is the subscription's own.
        return walletTransactionFrom(
            await this.#transport.post(path, undefined, announced(options)),
            `POST /v1/subscriptions/:id/${action}`,
        );
    }

    async #confirm(
        action: Action,
        id: string,
        params: ConfirmParams,
        options: ConfirmOptions,
    ): Promise<ConfirmResult> {
        return this.#confirmOrSubmit(
            action,
            'confirm',
            id,
            { signature: params.signature },
            options,
        );
    }

    async #submitSigned(
        action: Action,
        id: string,
        params: SignedParams,
        options: ConfirmOptions,
    ): Promise<ConfirmResult> {
        return this.#confirmOrSubmit(
            action,
            'submit',
            id,
            { transaction: params.transaction },
            options,
        );
    }

    /** A confirm or a submit of `action`: both wait for the chain and answer alike. */
    async #confirmOrSubmit(
        action: Action,
        step: 'confirm' | 'submit',
        id: string,
        body: Record<string, string>,
        options: ConfirmOptions,
    ): Promise<ConfirmResult> {
        const path = `${pathOf(id)}/${action}/${step}`;
        const result = confirmResultFrom(
            await this.#transport.post(path, body, {
                ...options,
                timeout: options.timeout ?? CONFIRM_TIMEOUT,
            }),
            `POST /v1/subscriptions/:id/${action}/${step}`,
        );

        // A reason says nothing moved: only a cached no may be outdated then.
        await (result.reason === undefined ? this.#changed : this.#seen)(result.subscription);
        return result;
    }

    /**
     * One subscription of your project, by id. Found with `access`, it drops
     * the access answers cached that still say no, as `submit` does.
     */
    async retrieve(id: string, options: RequestOptions = {}): Promise<ServerSubscription> {
        const subscription = serverSubscriptionFrom(
            await this.#transport.get(pathOf(id), {}, options),
        );

        await this.#seen(subscription);
        return subscription;
    }

    /**
     * A customer's subscriptions, newest first, one page at a time; expired
     * checkouts included. `listAll` walks every page.
     *
     * The customer is named as for `access`, and normalised the same way;
     * none or two of `wallet`, `external_id` and `email` throws a TypeError.
     * Each one with `access` drops the access answers cached that still say
     * no, as `submit` does.
     */
    async list(params: ListParams, options: RequestOptions = {}): Promise<ServerSubscriptionList> {
        const { kind, value } = customerOf(params);
        const { plan, limit, starting_after } = params;
        const query: Record<string, QueryValue> = {
            [kind]: value,
            plan,
            limit,
            starting_after,
        };

        const page = serverSubscriptionListFrom(
            await this.#transport.get('/v1/subscriptions', query, options),
        );

        // Together: a store that is slow is waited for once, not once per row.
        await Promise.all(page.data.map((subscription) => this.#seen(subscription)));
        return page;
    }

    /**
     * Every subscription `list` would answer, page after page, for `for await`.
     * Each page is one call, made when the previous one is used up.
     */
    async *listAll(
        params: ListParams,
        options: RequestOptions = {},
    ): AsyncGenerator<ServerSubscription, void, undefined> {
        let page = await this.list(params, options);
        yield* page.data;

        while (page.has_more && page.data.length > 0) {
            page = await this.list({ ...params, starting_after: page.data.at(-1)!.id }, options);
            yield* page.data;
        }
    }

    /**
     * That subscription's own pull attempts, newest first, one page at a
     * time, and `paid`: what it paid since it began, whatever the page.
     * `allAttempts` walks every page.
     *
     * The id asked and no other: a subscription the wallet came back over
     * (`superseded`) keeps its own payments, and the one that replaced it
     * starts from its first pull. Needs a Mesub that serves the route
     * (Mesub-io/backend#289): from an older one it throws a `not_found`
     * whose `apiCode` is null, where an id it does not hold is a `not_found`
     * whose `apiCode` is `subscription_not_found`.
     */
    async attempts(
        id: string,
        params: AttemptsParams = {},
        options: RequestOptions = {},
    ): Promise<SubscriptionAttemptList> {
        const { limit, starting_after } = params;

        const path = `${pathOf(id)}/attempts`;

        return subscriptionAttemptListFrom(
            await served(
                this.#transport.get(path, { limit, starting_after }, options),
                'GET /v1/subscriptions/:id/attempts',
            ),
        );
    }

    /**
     * Every attempt `attempts` would answer, page after page, for `for await`.
     * Each page is one call, made when the previous one is used up.
     */
    async *allAttempts(
        id: string,
        params: AttemptsParams = {},
        options: RequestOptions = {},
    ): AsyncGenerator<SubscriptionAttempt, void, undefined> {
        let page = await this.attempts(id, params, options);
        yield* page.data;

        while (page.has_more && page.data.length > 0) {
            page = await this.attempts(
                id,
                { ...params, starting_after: page.data.at(-1)!.id },
                options,
            );
            yield* page.data;
        }
    }
}

/**
 * What JSON would turn into something else, refused before it is sent: a NaN
 * goes as null. And the name the widget routes' option has, which would be dropped: the
 * plan's own trial, or a charge at once, in place of the length asked for.
 */
function checkSubscribe(params: SubscribeParams): void {
    const { trial_days: days, reopen } = params;

    if ('trialDays' in params) {
        throw new TypeError('subscriptions.create takes `trial_days`, not `trialDays`.');
    }
    if (days !== undefined && !(Number.isSafeInteger(days) && days >= 0)) {
        throw new TypeError(
            'trial_days must be a whole number of days, 0 for no free trial. Leave it out for the trial of the plan.',
        );
    }
    if (reopen !== undefined && typeof reopen !== 'boolean') {
        throw new TypeError('reopen must be true or false.');
    }
}

/** The answer of a route an older Mesub does not have, said for what it is, not as a wrong baseUrl. */
async function served(answer: Promise<unknown>, route: string): Promise<unknown> {
    try {
        return await answer;
    } catch (error) {
        if (!(error instanceof MesubError) || !routeMissing(error)) throw error;

        throw new MesubError(`This Mesub does not serve ${route} yet.`, {
            status: 404,
            code: 'not_found',
            body: error.body,
            requestId: error.requestId,
            cause: error,
        });
    }
}

/** A call that builds a transaction, saying what its caller can show and sign. */
function announced({ announceTrial = true, ...options }: BuildOptions): CallOptions {
    return { ...options, headers: clientFeatures(announceTrial) };
}

/** An id as Mesub writes them, and the only kind it reads (`RESOURCE_ID`). */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function pathOf(id: string): string {
    // An empty id would reach the list route and read as a missing customer.
    if (typeof id !== 'string' || id === '') {
        throw new MesubError('A subscription id is required.', {
            status: null,
            code: 'invalid_request',
        });
    }
    // `.` and `..` survive encoding and the URL resolves them: `retrieve('.')` would
    // ask the list, `cancel('..')` another route. Refused before it is sent.
    if (!ID.test(id)) {
        throw new MesubError(
            'A subscription id is letters, digits, hyphens and underscores, 64 at most.',
            { status: null, code: 'invalid_request' },
        );
    }
    return `/v1/subscriptions/${id}`;
}

/**
 * Mesub's own 404 for a route it does not have: `Cannot GET /v1/...`, or
 * another method's, never a subscription's nor an event's.
 *
 * @internal
 */
export function routeMissing(error: MesubError): boolean {
    const { message } = (error.body ?? {}) as { message?: unknown };

    return (
        error.status === 404 &&
        error.apiCode === null &&
        typeof message === 'string' &&
        /^Cannot [A-Z]+ \//.test(message)
    );
}

/**
 * No answer that says what became of the submit: a timeout, a network error,
 * or a 5xx (a proxy's 502 or 504 among them) after Mesub may have co-signed.
 */
function unanswered(error: MesubError): boolean {
    // Mesub-io/backend#505: too many submits waiting, nothing signed or sent.
    if (error.status === 503 && error.apiCode === 'unavailable') return false;

    return error.status === null || error.status >= 500;
}
