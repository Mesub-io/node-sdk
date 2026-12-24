/**
 * What `GET /v1/access` answers, copied from the back's `AccessAnswer`, which
 * stays the source of truth. The contract test of #8 checks the two agree.
 * Snake case, as the API serves it.
 */

/**
 * `superseded` is a stopped subscription the wallet came back over
 * (Mesub-io/backend#213): the row that replaced it is the one in force, so
 * `/v1/access` answers that one, but the back's type allows it.
 *
 * `trialing` is a free trial: access is on, nothing was charged yet, and the
 * first charge is at `next_charge_at`. Never served by a Mesub without trials.
 *
 * `cancelled` only while the cancellation runs: once its end date passed it
 * reads `ended`, with `end_reason` `cancelled` (Mesub-io/backend#236).
 *
 * For a few minutes past a plan's end, `active` or `unpaid` is still read
 * with `access` false, until Mesub ends the row: a guard reads `access`.
 */
export type SubscriptionStatus =
    | 'pending'
    | 'trialing'
    | 'active'
    | 'cancelled'
    | 'unpaid'
    | 'stopped'
    | 'ended'
    | 'failed'
    | 'superseded'
    | 'none';

/**
 * What grants access (Mesub-io/node-sdk#194): an active subscription to the
 * plan, or a paid one-time purchase of it. An open string, like a status:
 * one Mesub adds later is handed back as served.
 */
export type AccessSource = 'subscription' | 'purchase';

/** `late` only while a pull failed and a retry is pending. */
export type PaymentStatus = 'paid' | 'late' | 'none';

/**
 * Why a subscription ended (Mesub-io/backend#236): cancelled and past its end
 * date, the plan deleted, replaced by another at its address or past its own
 * end, its subscription account closed outside Mesub (`closed_elsewhere`) or
 * through it (`closed`). `authority_closed` is what Mesub served for
 * `closed_elsewhere` before Mesub-io/backend#476: read the same way, it goes
 * once no Mesub serves it.
 */
export type EndReason =
    | 'cancelled'
    | 'plan_removed'
    | 'plan_replaced'
    | 'plan_ended'
    | 'closed_elsewhere'
    | 'authority_closed'
    | 'closed';

/**
 * Why a payment is late (Mesub-io/backend#264), as the last failed pull found
 * it: the wallet holds too little (adding funds fixes it), Mesub's approval on
 * the token account was revoked or replaced by another app's (adding funds
 * does not fix it), or the wallet's authorisation was closed, which is final.
 */
export type LateReason = 'insufficient_balance' | 'approval_revoked' | 'authority_closed';

/**
 * Why a subscription stopped (Mesub-io/backend#402): every retry of the
 * missed payment failed (`out_of_retries`), on Free the last day to pay it
 * passed (`retry_deadline_passed`), or the wallet closed its subscription
 * authority for good (`authority_closed`). After the first two the
 * subscription stays open on chain and the subscriber can come back over it;
 * after the third nobody can charge it again, the subscriber cannot come
 * back over it, and can close it at once (`closable`). `merchant`: the
 * merchant stopped it, and Mesub never charges it again; access may run on
 * until `access_until`. `trial_over`: resumed from the wallet, outside Mesub,
 * once its free trial was over, so under no terms Mesub may charge. The
 * subscriber cancels then closes it, or subscribes again.
 */
export type StopReason =
    'out_of_retries' | 'retry_deadline_passed' | 'authority_closed' | 'merchant' | 'trial_over';

/**
 * Why every charge of a subscription is blocked, none of it the subscriber's
 * doing (Mesub-io/backend#398). The merchant's own setup, theirs to fix, by
 * name: Mesub's puller taken off the plan on chain, a receiving wallet that
 * is not in the plan's destinations, has no token account for the plan's
 * token, whose token account is frozen (Mesub-io/backend#395) or refuses a
 * plain transfer in (a memo required, or confidential transfers only), a
 * token that no longer exists. Two are the token issuer's to lift, not the
 * merchant's: a token its issuer paused, or gave a transfer hook program
 * (Mesub-io/backend#396). `mesub` for every cause of Mesub's.
 */
export type BlockedReason =
    | 'puller_not_allowed'
    | 'receiver_not_allowed'
    | 'receiver_account_missing'
    | 'receiver_account_frozen'
    | 'receiver_account_needs_memo'
    | 'receiver_account_confidential_only'
    | 'mint_gone'
    | 'mint_paused'
    | 'mint_transfer_hook'
    | 'mesub';

/**
 * `blocked` is a pull nothing was tried for, none of it the subscriber's
 * doing (Mesub's fee payer, the network): it never counts against them.
 */
export type PullOutcome = 'paid' | 'skipped' | 'rejected' | 'blocked';

/** One pull attempt, newest first, as the subscriber it concerns may see it. */
export interface ServedAttempt {
    outcome: PullOutcome;
    /**
     * Mesub's short reason, null on a paid one: snake case
     * (`insufficient_balance`) since Mesub-io/backend#475. An open string:
     * besides the named ones, two families carry a code, `program_${number}`
     * (a program refused the transfer, `program_4`) and `solana_${number}`
     * (any other failure, `solana_7050005`), and new names get added.
     */
    reason: string | null;
    /** In the mint's smallest unit, as a string: a u64 does not survive JSON. */
    amount: string;
    attempted_at: string;
    signature: string | null;
}

export interface AccessAnswer {
    /**
     * The wallet the answer is about. Asked by external id or email, the one
     * that pays, and null when the customer has nothing on this plan.
     */
    wallet: string | null;
    plan: string;
    /**
     * The subscription this answer is about (Mesub-io/backend#469), the one
     * to `cancel`, `resume`, `close` or `retry` without listing the
     * customer's subscriptions first. Null with `status` `none`. Read as null
     * from a back that predates it.
     */
    subscription_id: string | null;
    /**
     * The only field a guard needs. False from the plan's end on, for a plan
     * that has one, whatever `status` still reads.
     */
    access: boolean;
    /**
     * What grants it, null without access. Absent from a back that predates
     * one-time purchases: read it as `subscription` when `access` is true.
     */
    source?: AccessSource | null;
    status: SubscriptionStatus;
    /**
     * A seat parked over the project's cap (Mesub-io/backend#236): `status`
     * stays as it was, nothing is charged, and access runs to the end of the
     * paid period. Read as false from a back that predates it.
     */
    paused: boolean;
    /**
     * Why it ended, only when `status` is `ended`; null on one that ended
     * before the back recorded reasons. Read as null from a back that
     * predates it.
     */
    end_reason: EndReason | null;
    /**
     * Why it is late, when `status` is `unpaid`, or `stopped` for the payment
     * it stopped on; null on a refusal Mesub cannot place.
     */
    late_reason: LateReason | null;
    /**
     * Why it stopped, when `status` is `stopped`. Kept as `merchant` once the
     * customer cancels or closes one the merchant stopped (`cancelled`,
     * `ended`): they cannot resume it, and subscribe again only once you let
     * them back. Null on one that stopped before Mesub recorded why. Read as
     * null from a back that predates it (Mesub-io/backend#402).
     */
    stop_reason: StopReason | null;
    /** `none` on a paused seat: nothing is billed, so nothing is late. */
    payment_status: PaymentStatus;
    /**
     * Since when every charge is blocked for a reason that is not the
     * subscriber's (Mesub-io/backend#398), and whose cause it is; both null
     * unless blocked. `status` and `payment_status` do not move for it, and
     * Mesub keeps trying. `access` does: it ends at `access_until`, the end
     * of the period after the one paid for, or sooner under a cause of the
     * merchant's setup, and comes back with the first charge that goes
     * through, nothing to sign. Read as null from a back that predates them.
     */
    blocked_since: string | null;
    blocked_reason: BlockedReason | null;
    subscribed_since: string | null;
    first_subscribed_at: string | null;
    /**
     * When its free trial ends, or ended: kept after the trial. Null without
     * a trial, before it is confirmed, and from a back that predates trials.
     */
    trial_ends_at: string | null;
    /**
     * The free trial its terms give, in days, said while it is still
     * `pending` and kept after. Null without a trial, and from a back that
     * predates trials.
     */
    trial_days: number | null;
    /** The end of the period paid for last; null before the first, a free trial included. */
    current_period_end: string | null;
    cancelled_at: string | null;
    /**
     * When access ends unless a pull renews it; null while `access` is false,
     * and on a lifetime purchase (`source` `purchase`), which never ends.
     * Never later than the plan's end, where access stops for everyone, the
     * last period being charged in full all the same. On a blocked one
     * (`blocked_since`), when access ends if nothing is collected by then.
     */
    access_until: string | null;
    /**
     * Until when a `cancelled` one can be resumed: its expiry on Solana, or
     * the end of a free trial that never paid. It can come before
     * `access_until`: do not read one for the other. **Null and absent
     * differ**: null, it can no longer be resumed; absent, Mesub does not say
     * (it is not cancelled, or this Mesub predates the field), and a cancelled
     * one resumes until `access_until`. Never filled in by the SDK.
     */
    resume_until?: string | null;
    /**
     * A pull Mesub will run: the next charge, or the next retry on a late
     * one, never both. Neither once the plan's end leaves no pull to run
     * (Mesub-io/backend#362): the last period has no `next_charge_at`.
     */
    next_charge_at: string | null;
    next_retry_at: string | null;
    /**
     * Free only (Mesub-io/backend#191): when hand retries of a missed pull
     * close, two minutes before the end of its period, or the plan's end
     * when that comes first; past it the subscription stops. Null on every
     * other tier, whose retries are in `next_retry_at`. Read as null from a
     * back that predates it. Like
     * `paused` and `end_reason`, undefined only on an answer cached by an
     * older SDK.
     */
    retry_deadline: string | null;
    /**
     * Whether the subscriber can close the subscription on chain now, which
     * returns its deposit to their wallet (Mesub-io/backend#402): a
     * cancellation past its end, one ended with its plan, or one stopped
     * with `stop_reason` `authority_closed`. As Mesub last read the chain:
     * `close` reads it again, and may still refuse. Read as false from a back
     * that predates it.
     */
    closable: boolean;
    /**
     * When it can be closed, if not now: the end of the period a
     * cancellation set. Null when `closable` is true, and when no date is
     * known yet (a running one, or one stopped with `out_of_retries`, is
     * cancelled first). Read as null from a back that predates it.
     */
    closable_from: string | null;
    /** Only when asked for with `{ attempts: true }`. */
    attempts?: ServedAttempt[];
    /** Seconds this answer stays true: how long it is cached. */
    revalidate_after: number;
}

/**
 * Every plan of the project a customer has, when no plan is named: what
 * `accessList` answers. Plans they never subscribed to are left out.
 */
export interface AccessList {
    plans: AccessAnswer[];
    /** The soonest of the plans', so one cached list goes stale with its first. */
    revalidate_after: number;
}

/**
 * Who an access question is about: exactly one of the wallet that pays, your
 * own id for the customer (the `external_id` given at checkout), or the email
 * given at checkout. A string alone is a wallet, as before.
 */
export type Customer = { wallet: string } | { external_id: string } | { email: string };

export interface AccessOptions {
    /** Also answer the last pull attempts. Skips the cache both ways. */
    attempts?: boolean;
}
