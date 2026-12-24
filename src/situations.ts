/**
 * One sentence per subscription situation, for the subscriber and for the
 * merchant, and what each of them can do about it: the canonical wording of
 * 2026-10-05, agreed with the backend. Show these instead of writing your
 * own: hand-written ones drift, and some are false ("add funds" on a removed
 * approval, "nothing more is charged" on a stopped subscription).
 *
 * Browser-safe: this module imports types only, so `@mesub/node/situations`
 * loads in a page, a widget or a docs site with nothing of Node.
 *
 * Templates carry `{placeholders}`. A `[segment]` holds a placeholder `/v1`
 * does not always serve: it is shown when every placeholder in it has a
 * value, and left out otherwise, so the sentence stays true without it.
 * `{by_subscription}` is empty text, and has no value when a one-time purchase
 * grants the access: its segment says what is true of a subscription's alone.
 */
import type { AccessAnswer, BlockedReason, EndReason, LateReason, StopReason } from './answer.js';
import type { ServerSubscription } from './subscriptions.js';

/** Who acts. */
export type SituationActor = 'subscriber' | 'merchant';

/**
 * What can be done. `add_funds` has no route (the wallet does it).
 * `transaction` hands a pending checkout a fresh transaction to sign
 * (`subscriptions.transaction`, Mesub-io/backend#427). `retry` is
 * the subscriber's "Pay now" with the API key (`subscriptions.retry`,
 * Mesub-io/backend#354), and the merchant's on the Mesub dashboard; `upgrade`
 * exists on the dashboard only.
 */
export type SituationActionId =
    | 'subscribe'
    | 'transaction'
    | 'submit'
    | 'cancel'
    | 'resume'
    | 'close'
    | 'add_funds'
    | 'retry'
    | 'upgrade'
    | 'retrieve'
    | 'list';

/** One action of a situation, as the table lists it. */
export interface SituationActionTemplate {
    readonly by: SituationActor;
    readonly action: SituationActionId;
    /** The method of `@mesub/node`, when there is one: `subscriptions.cancel`, … */
    readonly sdk?: string;
    /** The API route behind it. */
    readonly route?: string;
    /** On the Mesub dashboard only: an API key cannot call it. */
    readonly dashboard?: true;
    /** The sentence to show before the subscriber signs it, a key of `CONFIRMATIONS`. */
    readonly confirm?: ConfirmationKey;
    /**
     * Only while the date in this field of the subscription is ahead;
     * `resume_until` is `access_until` where Mesub does not serve it.
     */
    readonly until?: 'resume_until' | 'retry_deadline';
    /**
     * Only while the subscription is `closable` (Mesub-io/backend#402): left
     * out where Mesub says `closable: false`, its `closable_from` in the
     * sentence when a date is known.
     */
    readonly when?: 'closable';
}

/**
 * A sentence, or one per tier where the canonical sentence names both:
 * `retries` for Dev and Business (Mesub retries on its own), `free` for Free
 * (hand retries until `retry_deadline`).
 */
export type SituationText = string | { readonly retries: string; readonly free: string };

export interface Situation {
    readonly subscriber: SituationText;
    readonly merchant: SituationText;
    readonly actions: readonly SituationActionTemplate[];
}

const SUBSCRIBE = {
    by: 'subscriber',
    action: 'subscribe',
    sdk: 'subscriptions.create',
    route: 'POST /v1/subscriptions',
} as const;
const CANCEL = {
    by: 'subscriber',
    action: 'cancel',
    sdk: 'subscriptions.cancel',
    route: 'POST /v1/subscriptions/:id/cancel',
} as const;
const RESUME = {
    by: 'subscriber',
    action: 'resume',
    sdk: 'subscriptions.resume',
    route: 'POST /v1/subscriptions/:id/resume',
    until: 'resume_until',
} as const;
const CLOSE = {
    by: 'subscriber',
    action: 'close',
    sdk: 'subscriptions.close',
    route: 'POST /v1/subscriptions/:id/close',
    confirm: 'confirm_close',
    when: 'closable',
} as const;
/** A close on a plan that is gone or over: nothing to subscribe to again after it. */
const CLOSE_OVER = { ...CLOSE, confirm: 'confirm_close_over' } as const;
const ADD_FUNDS = { by: 'subscriber', action: 'add_funds' } as const;
/** Does not count as a retry, and doubles the wait before the next one. */
const RETRY = {
    by: 'merchant',
    action: 'retry',
    route: 'POST /merchant/subscriptions/:id/retry',
    dashboard: true,
} as const;
/**
 * The subscriber's own, shown as "Pay now" (Mesub-io/backend#354): the same
 * rules as the merchant's, nothing to sign, and refused first when it cannot
 * succeed (a short wallet, an approval gone), so no retry is spent for nothing.
 */
const PAY_NOW = {
    by: 'subscriber',
    action: 'retry',
    sdk: 'subscriptions.retry',
    route: 'POST /v1/subscriptions/:id/retry',
} as const;
const UPGRADE = {
    by: 'merchant',
    action: 'upgrade',
    route: 'POST /projects/:id/upgrade',
    dashboard: true,
} as const;
const CANCEL_PAID = { ...CANCEL, confirm: 'confirm_cancel_paid' } as const;
/** While payments are blocked, access outlives the period paid for: a cancel ends it. */
const CANCEL_BLOCKED = { ...CANCEL, confirm: 'confirm_cancel_period_over' } as const;

/**
 * A block of the merchant's setup, as the subscriber reads it: one sentence for
 * all but a gone token, which no payment can lift.
 */
const BLOCKED_BY_SETUP =
    'Mesub cannot take your payments for {plan_name} for now, because of how the plan is set up, not because of anything you did: there is nothing for you to do or sign, and Mesub keeps trying.[ You keep access until {access_until} if no payment goes through by then.][{by_subscription} Access comes back on its own with the first payment that goes through.]';
/** The subscriber's sentence on a token its issuer paused or gave a hook: not the merchant's either. */
const BLOCKED_BY_TOKEN =
    'Mesub cannot take your payments for {plan_name} for now, because of the token it is paid in, not because of anything you did: there is nothing for you to do or sign, and Mesub keeps trying.[ You keep access until {access_until} if no payment goes through by then.][{by_subscription} Access comes back on its own with the first payment that goes through.]';
/** How a merchant's sentence on a block ends, whatever the cause but a gone token. */
const BLOCKED_ACCESS =
    '[ Access ends on {access_until} if nothing is collected by then.][{by_subscription} Access comes back with the first payment that goes through, with nothing for the subscriber to sign.]';
/**
 * How both sentences on a gone token end: Mesub still tries, and no payment
 * can land on a token that no longer exists.
 */
const NEVER_BACK =
    '[{by_subscription} No payment can go through on this plan again, so once access ends it does not come back.]';
const CANCEL_BEHIND = { ...CANCEL, confirm: 'confirm_cancel_behind' } as const;
/** A fresh transaction when the wallet is ready, or after `transaction_expired`, then its submit. */
const SIGN = [
    {
        by: 'merchant',
        action: 'transaction',
        sdk: 'subscriptions.transaction',
        route: 'POST /v1/subscriptions/:id/transaction',
    },
    {
        by: 'merchant',
        action: 'submit',
        sdk: 'subscriptions.submit',
        route: 'POST /v1/subscriptions/:id/submit',
    },
] as const;
const CANCEL_BESIDE_PURCHASE = { ...CANCEL, confirm: 'confirm_cancel_purchase' } as const;
const CANCEL_TRIAL = { ...CANCEL, confirm: 'confirm_cancel_trial' } as const;

/**
 * The canonical table, by situation key. The renewal checks
 * (`active_renewal_*`) are left out: Mesub serves them on its dashboard
 * only, never on `/v1`.
 */
export const SITUATIONS = {
    // Running
    none: {
        subscriber: 'You are not subscribed to {plan_name}.',
        merchant: 'This customer has no subscription to {plan_name}.',
        actions: [SUBSCRIBE],
    },
    active: {
        subscriber: 'Active. Your next payment of {amount} is on {next_charge_at}.',
        merchant: 'Active and paid up. Next payment of {amount} on {next_charge_at}.',
        actions: [CANCEL_PAID],
    },
    // The plan ends before another charge: the last period, paid in full.
    active_last_period: {
        subscriber:
            'Active until {access_until}: {plan_name} is ending, and no further payment will be taken.',
        merchant:
            'Active and paid up, in its last period: the plan is ending, so no further payment is taken. Access ends on {access_until}.',
        actions: [CANCEL_PAID],
    },
    active_unbilled: {
        subscriber: 'Active until {access_until}. No further payment is scheduled.',
        merchant:
            "Not billed: this subscription's terms were never signed through Mesub, so Mesub never takes a payment for it. Access ends on {access_until}.",
        actions: [],
    },

    // In a free trial: nothing was charged yet
    trialing: {
        subscriber:
            'Free trial until {trial_ends_at}. Your first payment of {amount} is on {next_charge_at}. Cancel before then and Mesub will charge you nothing.',
        merchant:
            'In a free trial until {trial_ends_at}. First payment of {amount} on {next_charge_at}.',
        actions: [CANCEL_TRIAL],
    },
    // Read past the end of the trial, the first charge not yet seen: it may have landed since.
    trialing_over: {
        subscriber:
            'Your free trial ended on {trial_ends_at}: your first payment of {amount} may already have been taken.',
        merchant:
            'The free trial ended on {trial_ends_at}: the first payment of {amount} is due, or was just taken. Read the subscription again to know.',
        actions: [CANCEL_TRIAL],
    },
    // The plan ends before the first charge: none is ever taken.
    trialing_plan_ending: {
        subscriber:
            'Free trial until {access_until}: {plan_name} is ending, and no payment will be taken.',
        merchant:
            'In a free trial, with no payment to come: the plan ends first. Access ends on {access_until}.',
        actions: [CANCEL_TRIAL],
    },

    // Late (`unpaid`)
    // The plan ends before the next retry: none is scheduled, whatever the reason.
    unpaid_last_period: {
        subscriber:
            'Your payment of {amount} is late, and Mesub will not try again on its own: {plan_name} is ending. You keep access until {access_until}.',
        merchant:
            'Payment late, with no retry ahead: the plan ends before the next one. Access continues until {access_until}, and the subscription ends with the plan.',
        actions: [PAY_NOW, CANCEL_BEHIND, RETRY],
    },
    unpaid_insufficient_balance_retries: {
        subscriber:
            'Your payment of {amount} is late because your wallet held too little, and nothing was taken. Add {amount} to your wallet, then pay it now, with nothing to sign; otherwise Mesub tries again on {next_retry_at}. Your subscription stops if no payment goes through by {access_until}.',
        merchant:
            "Payment late: the wallet was short. Retry[ {next_retry_number} of {retries_allowed}] on {next_retry_at}, or sooner by hand, yours or the subscriber's. Access continues until {access_until}; the subscription stops then if every retry fails.",
        actions: [ADD_FUNDS, PAY_NOW, CANCEL_BEHIND, RETRY],
    },
    unpaid_insufficient_balance_free: {
        subscriber:
            'Your payment of {amount} is late because your wallet held too little, so your access is off. Add {amount} to your wallet, then pay it now, with nothing to sign, before {retry_deadline}; if no payment goes through by then, the subscription stops.',
        merchant:
            'Payment late: the wallet was short. On Free, Mesub does not retry on its own: you or the subscriber can retry by hand, up to 3 times between you, 10 minutes apart, until {retry_deadline}. Access is off meanwhile, and it stops after that.',
        actions: [
            ADD_FUNDS,
            { ...PAY_NOW, until: 'retry_deadline' },
            CANCEL_BEHIND,
            { ...RETRY, until: 'retry_deadline' },
        ],
    },
    unpaid_approval_revoked: {
        subscriber:
            "Mesub could not take your payment of {amount}: your wallet no longer approves it (the approval was removed, or replaced by another app's). Adding funds will not fix this, and removing the approval did not cancel the subscription: Cancel it if you want to stop.",
        merchant: {
            retries:
                "Payment late: the subscriber's wallet no longer approves Mesub (removed in the wallet, or replaced by another app's approval). Every retry fails until it is back, and no Mesub route restores it today. It stops on {access_until}.",
            free: "Payment late: the subscriber's wallet no longer approves Mesub (removed in the wallet, or replaced by another app's approval). Every retry fails until it is back, and no Mesub route restores it today. It stops at {retry_deadline}.",
        },
        // A retry by hand is accepted by the dashboard but fails, and the
        // subscriber's is refused (`retry_cannot_succeed`): neither is offered.
        actions: [CANCEL_BEHIND],
    },
    unpaid_authority_closed: {
        subscriber:
            "Mesub can no longer take payments for this subscription: your wallet's approval for {token} was closed for good, so adding funds will not help. Cancel it, then close it once its period ends if you want to subscribe again.",
        merchant: {
            retries:
                "Payment late, for good: the subscriber's subscription authority for {token} was closed (or re-created), so no retry can succeed. It stops on {access_until}, unless the subscriber cancels first.",
            free: "Payment late, for good: the subscriber's subscription authority for {token} was closed (or re-created), so no retry can succeed. It stops at {retry_deadline}, unless the subscriber cancels first.",
        },
        // Close, then subscribe, come once it is cancelled and its period ended.
        actions: [CANCEL_BEHIND],
    },
    unpaid_unknown: {
        subscriber:
            'Your wallet refused the payment of {amount}, so nothing was taken. Check that it still holds {amount} in {token} and can send it, then pay it now, or Cancel to stop.',
        merchant:
            "Payment late: the network refused the payment for a reason Mesub does not name (for example a frozen {token} account). See the last attempt's reason.",
        actions: [PAY_NOW, CANCEL_BEHIND, RETRY],
    },

    // Blocked: every charge fails for a reason that is not the subscriber's
    // (Mesub-io/backend#398). The status does not move, access has an end.
    // Worded here from the API's own comments, after the table of 2026-10-05.
    blocked_mesub: {
        subscriber:
            "Mesub cannot take your payments for {plan_name} for now, because of a problem on Mesub's side: there is nothing for you to do or sign, and Mesub keeps trying.[ You keep access until {access_until} if no payment goes through by then.][{by_subscription} Access comes back on its own with the first payment that goes through.]",
        merchant: `Payments blocked[ since {blocked_since}] by a problem on Mesub's side: nothing to fix on yours, and none of it is the subscriber's doing. Mesub keeps trying.${BLOCKED_ACCESS}`,
        actions: [CANCEL_BLOCKED],
    },
    blocked_puller_not_allowed: {
        subscriber: BLOCKED_BY_SETUP,
        merchant: `Payments blocked[ since {blocked_since}] by your plan's setup: Mesub's puller was taken off the plan on chain, so Mesub can take no payment for it. Add Mesub back to the plan's pullers, with the wallet that owns the plan; Mesub keeps trying.${BLOCKED_ACCESS}`,
        actions: [CANCEL_BLOCKED],
    },
    blocked_receiver_not_allowed: {
        subscriber: BLOCKED_BY_SETUP,
        merchant: `Payments blocked[ since {blocked_since}] by your plan's setup: the wallet that receives its payments is not among the plan's destinations on chain. Choose one that is; Mesub keeps trying.${BLOCKED_ACCESS}`,
        actions: [CANCEL_BLOCKED],
    },
    blocked_receiver_account_missing: {
        subscriber: BLOCKED_BY_SETUP,
        merchant: `Payments blocked[ since {blocked_since}] by your plan's setup: the wallet that receives its payments has no token account for the plan's token, and nobody else on the plan can be paid. Open that account; Mesub keeps trying.${BLOCKED_ACCESS}`,
        actions: [CANCEL_BLOCKED],
    },
    blocked_receiver_account_frozen: {
        subscriber: BLOCKED_BY_SETUP,
        merchant: `Payments blocked[ since {blocked_since}] by your plan's setup: the token account of the wallet that receives its payments is frozen, so it cannot take payments. Choose another receiving wallet, or ask the token's issuer to unfreeze that account; Mesub keeps trying.${BLOCKED_ACCESS}`,
        actions: [CANCEL_BLOCKED],
    },
    blocked_receiver_account_needs_memo: {
        subscriber: BLOCKED_BY_SETUP,
        merchant: `Payments blocked[ since {blocked_since}] by your plan's setup: the token account of the wallet that receives its payments requires a memo on every payment in, which Mesub's charges do not carry. Turn that requirement off for the account, or choose another receiving wallet; Mesub keeps trying.${BLOCKED_ACCESS}`,
        actions: [CANCEL_BLOCKED],
    },
    blocked_receiver_account_confidential_only: {
        subscriber: BLOCKED_BY_SETUP,
        merchant: `Payments blocked[ since {blocked_since}] by your plan's setup: the token account of the wallet that receives its payments takes confidential transfers only, and Mesub's charges are plain ones. Allow plain transfers into the account, or choose another receiving wallet; Mesub keeps trying.${BLOCKED_ACCESS}`,
        actions: [CANCEL_BLOCKED],
    },
    // The token issuer's to lift, not the merchant's (Mesub-io/backend#396).
    blocked_mint_paused: {
        subscriber: BLOCKED_BY_TOKEN,
        merchant: `Payments blocked[ since {blocked_since}] by the plan's token: its issuer paused it, so no payment in it can move. Only the issuer can lift the pause, and Mesub charges again once they do.${BLOCKED_ACCESS}`,
        actions: [CANCEL_BLOCKED],
    },
    blocked_mint_transfer_hook: {
        subscriber: BLOCKED_BY_TOKEN,
        merchant: `Payments blocked[ since {blocked_since}] by the plan's token: its issuer made every transfer of it run their own program, which Mesub does not support yet. Mesub charges again if the issuer removes it; otherwise, create a new plan with another token.${BLOCKED_ACCESS}`,
        actions: [CANCEL_BLOCKED],
    },
    blocked_mint_gone: {
        subscriber: `Mesub can no longer take your payments for {plan_name}: the token it is paid in no longer exists. This is not because of anything you did, and there is nothing for you to do or sign.[ You keep access until {access_until}.]${NEVER_BACK}`,
        merchant: `Payments blocked[ since {blocked_since}] by your plan's setup: the plan's token no longer exists on chain, so nothing can be collected on it. Create a new plan with another token.[ Access ends on {access_until}.]${NEVER_BACK}`,
        actions: [CANCEL_BLOCKED],
    },

    // Cancelled
    cancelled_with_access: {
        subscriber:
            'Cancelled: nothing more will be taken, and you keep access until {access_until}. Resume before {resume_before} to keep it going.',
        merchant:
            'Cancelled[ on {cancelled_at}]: access runs until {access_until}, and nothing more will be taken.',
        actions: [{ ...RESUME, confirm: 'confirm_resume' }],
    },
    // Its access outlives the time to resume it: its period on Solana ended first.
    cancelled_no_resume: {
        subscriber:
            'Cancelled: nothing more will be taken[, and you keep access until {access_until}]. It can no longer be resumed. You can close it[ from {closable_from}] to get your deposit back.',
        merchant:
            'Cancelled[ on {cancelled_at}]: nothing more will be taken.[ Access runs until {access_until}.] The subscriber can no longer resume it, and can close it[ from {closable_from}].',
        actions: [CLOSE_OVER],
    },
    cancelled_no_access: {
        subscriber:
            'Cancelled. Your last payment was missed, so you have no access, and Mesub will not collect it; you can close the subscription[ from {closable_from}] to get your deposit back.',
        merchant:
            'Cancelled while behind[ on {cancelled_at}]: no access, and Mesub will not collect the missed payment. The subscriber can close it[ from {closable_from}], and must do so before subscribing again.',
        // Not resume (refused) and not subscribe (refused until it is closed).
        actions: [CLOSE],
    },
    cancelled_ended: {
        subscriber:
            'This subscription has ended. Close it[ from {closable_from}] to get your deposit back; you need to close it before subscribing to {plan_name} again.',
        merchant:
            "Ended by the subscriber's cancellation. Its subscription account stays open until the subscriber closes it[, from {closable_from}], which they must do before subscribing again.",
        actions: [CLOSE],
    },

    // Cancelled before any payment: during the free trial, or after its first
    // charge failed. A subscription does not say which, so the second sentence
    // is true of both.
    cancelled_trial: {
        subscriber:
            'Cancelled: Mesub will charge you nothing, and you keep access until {access_until}. Resume before {resume_before} to keep your subscription.',
        merchant:
            'Cancelled during the free trial[ on {cancelled_at}]: access runs until {access_until}, and Mesub will charge nothing.',
        actions: [{ ...RESUME, confirm: 'confirm_resume_trial' }],
    },
    cancelled_trial_over: {
        subscriber:
            'Cancelled, and your free trial is over: Mesub took no payment, and you have no access. Subscribe again to come back: there is no new free trial, and {amount} is charged at once. Or close the subscription[ from {closable_from}] to get your deposit back.',
        merchant:
            'Cancelled[ on {cancelled_at}], and the free trial is over: no access, and Mesub took no payment. The subscriber can close it[ from {closable_from}], or subscribe again, with no new free trial: {amount} is then charged at once.',
        actions: [SUBSCRIBE, CLOSE],
    },

    // Stopped
    stopped: {
        subscriber:
            "Your subscription stopped after missed payments, and your access has ended; Mesub will not take payments for it again. Its subscription account stays open on your wallet, so the plan's owner could still charge it: Cancel if you are not coming back.",
        // `{stop_cause}` from `stop_reason` (`STOP_CAUSES`), left out while it is null.
        merchant:
            "Stopped[: {stop_cause}]. Mesub takes nothing more and access is off. The subscription account stays open on chain, and you, as the plan's owner, could still pull from it, until the subscriber cancels and closes it. The subscriber can come back over it.",
        // Subscribing again restarts it, while it is not cancelled on chain,
        // the plan's terms are unchanged and the project has a free seat. A
        // close only once Mesub says it is `closable`: cancelled on chain
        // without Mesub, and past its end.
        actions: [CANCEL_BEHIND, SUBSCRIBE, CLOSE],
    },
    // The wallet closed its subscription authority for good (Mesub-io/backend#394,
    // #402): nobody can charge it again, and it cannot be restarted. Worded
    // from the stopped emails' `authority-closed` variants.
    stopped_authority_closed: {
        subscriber:
            "Your wallet's approval for {token} was closed for good, so no payment can go through for this subscription any more: it has stopped, your access is over, and it cannot be restarted. Close it to get your deposit back; you can then subscribe to {plan_name} again.",
        merchant:
            "Stopped for good: the subscriber's wallet approval for {token} was closed, so nobody can take payments from this subscription any more, you as the plan's owner included, and the subscriber cannot come back over it. They can close it at once to get their deposit back.",
        actions: [CLOSE],
    },
    // Resumed from the wallet, outside Mesub, once the free trial was over: no
    // new terms were signed, so Mesub charges nothing.
    stopped_trial_over: {
        subscriber:
            "Stopped: your free trial was already over when you resumed this subscription from your wallet, so Mesub takes no payment for it. Subscribe again to come back: there is no new free trial, and {amount} is charged at once. If you are not coming back, cancel it, then close it to get your deposit back: until you cancel, the plan's owner could still charge it.",
        merchant:
            "Stopped: the subscriber resumed it from their wallet once the free trial was over, without signing new terms, so Mesub takes no payment for it. The subscription account stays open on chain, and you, as the plan's owner, could still pull from it, until the subscriber cancels it and the current period on chain ends. They can subscribe again, with no new free trial.",
        actions: [SUBSCRIBE, { ...CANCEL, confirm: 'confirm_cancel_stopped' }, CLOSE],
    },
    // Access may run on until a date the merchant chose. No way back is
    // offered: Mesub refuses the subscriber a new checkout (`stopped_by_merchant`)
    // until the merchant lets them back, which this answer does not say.
    stopped_by_merchant: {
        subscriber:
            "{merchant_name} stopped your subscription to {plan_name}: Mesub charges nothing more, but the plan's owner could still charge it until you cancel it. A cancel takes effect when the current period on Solana ends.[ You keep access until {access_until}.] Cancel it, then close it to get your deposit back.",
        merchant:
            "You stopped this subscription: Mesub will not charge it again.[ Access ends on {access_until}.] The subscription account stays open on chain, and you, as the plan's owner, could still pull from it every period, until the subscriber cancels it and the current period on chain ends.",
        actions: [{ ...CANCEL, confirm: 'confirm_cancel_stopped' }, CLOSE_OVER],
    },
    // Then cancelled by the subscriber, for the deposit: `stop_reason` stays
    // `merchant`, no resume is taken, and a new checkout only once let back.
    cancelled_after_stop: {
        subscriber:
            "{merchant_name} stopped your subscription to {plan_name}, and you cancelled it: Mesub will not charge you again.[ You keep access until {access_until}.] The plan's owner could still charge it until its current period on Solana ends. Close it after that[, from {closable_from},] to get your deposit back.",
        merchant:
            "You stopped this subscription, and the subscriber cancelled it: Mesub will not charge it again.[ Access ends on {access_until}.] You, as the plan's owner, could still pull from it until its current period on chain ends. The subscriber cannot resume it, and can subscribe again only if you let them back.",
        actions: [CLOSE_OVER],
    },
    ended_after_stop: {
        subscriber:
            '{merchant_name} stopped your subscription to {plan_name}, and it has ended: nothing more will be charged.',
        merchant: 'Ended, after you stopped it.',
        actions: [CLOSE_OVER],
    },

    // Paused
    paused: {
        subscriber:
            'Paused by {merchant_name}: nothing will be taken, and you keep access until {access_until}.',
        merchant:
            "Paused: your project is over its tier's subscriber limit, so Mesub takes nothing from this subscriber. Access runs to the end of the paid period ({access_until}). Move back up a tier to restart payments.",
        actions: [CANCEL_PAID, UPGRADE],
    },
    paused_access_over: {
        subscriber:
            'Paused by {merchant_name}: nothing is taken, and your access has ended. If {merchant_name} unpauses it, a payment is due at once; Cancel to stop for good.',
        merchant:
            'Paused over your tier limit, and its paid period is over, so access is off. Moving back up a tier makes a payment due at once.',
        actions: [CANCEL, UPGRADE],
    },
    paused_trialing: {
        subscriber:
            'Paused by {merchant_name}: nothing will be charged while it is paused.[ You keep access until {access_until}.]',
        merchant:
            "Paused during its free trial: your project is over its tier's subscriber limit, so Mesub takes nothing from this subscriber.[ Access runs to {access_until}.] Move back up a tier to restart payments.",
        actions: [CANCEL_TRIAL, UPGRADE],
    },
    // As `trialing_over`: the first payment may have landed before the pause.
    paused_trialing_over: {
        subscriber:
            'Paused by {merchant_name}. Your free trial ended on {trial_ends_at}: your first payment of {amount} may already have been taken.[ You keep access until {access_until}.]',
        merchant:
            "Paused over your tier's subscriber limit. The free trial ended on {trial_ends_at}: the first payment of {amount} may have been taken before the pause.[ Access runs to {access_until}.] Move back up a tier to restart payments.",
        actions: [CANCEL_TRIAL, UPGRADE],
    },
    paused_cancelled: {
        subscriber:
            'Cancelled: nothing more will be taken, and you keep access until {access_until}. You can resume before {resume_before}, but it stays paused, with no payment, until {merchant_name} unpauses it.',
        merchant: 'Cancelled while paused over your tier limit; access until {access_until}.',
        actions: [{ ...RESUME, confirm: 'confirm_resume_paused' }],
    },

    // Ended
    ended_closed: {
        subscriber:
            'You closed this subscription, and its deposit is back in your wallet. You can subscribe to {plan_name} again at any time.',
        merchant:
            'Ended: the subscriber closed it and got the deposit back. They can subscribe again.',
        actions: [SUBSCRIBE],
    },
    ended_authority_closed: {
        subscriber:
            "This subscription's account was closed outside Mesub, so it has ended and nothing more can be taken. You can subscribe to {plan_name} again.",
        merchant:
            'Ended: its subscription account was found closed on chain, without Mesub. The subscriber can subscribe again.',
        actions: [SUBSCRIBE],
    },
    ended_plan_removed: {
        subscriber:
            '{merchant_name} removed {plan_name}, so your subscription has ended and nothing more will be taken.',
        // Closed through Mesub since Mesub-io/backend#344.
        merchant:
            "Ended: the plan account was deleted. The subscriber's subscription account may still hold their deposit, which they get back by closing it.",
        actions: [CLOSE_OVER],
    },
    ended_plan_replaced: {
        subscriber:
            '{merchant_name} replaced {plan_name} with another plan, so this subscription has ended and nothing more will be taken.',
        merchant:
            "Ended: another plan now stands at this plan's address, and this subscription was never signed for it.",
        actions: [CLOSE_OVER],
    },
    ended_plan_ended: {
        // `{plan_ends_at}` is the plan's `ends_at`, not on a subscription.
        subscriber:
            '{plan_name} reached its end date[ ({plan_ends_at})], so your subscription has ended and nothing more will be taken.',
        merchant: 'Ended: the plan passed its end date.',
        // Also read off a running row in the minutes before Mesub ends it,
        // which is not `closable` yet: the close shows once it is.
        actions: [CLOSE_OVER],
    },
    ended_unknown: {
        subscriber: 'This subscription has ended, and nothing more will be taken.',
        merchant: 'Ended (before Mesub recorded reasons).',
        actions: [],
    },

    // Checkout and history
    pending: {
        subscriber:
            'Not signed yet. Approve it in your wallet to pay the first {amount} and start the subscription.',
        merchant: 'Checkout started, not signed yet: nothing is on chain and nothing was charged.',
        actions: SIGN,
    },
    // The terms give a free trial: the signature charges nothing.
    pending_trial: {
        subscriber:
            'Not signed yet. Approve it in your wallet to start your {trial_days}-day free trial: you pay nothing now, and your first payment of {amount} comes when the trial ends.',
        merchant:
            'Checkout started with a {trial_days}-day free trial, not signed yet: nothing is on chain and nothing was charged.',
        actions: SIGN,
    },
    expired: {
        subscriber:
            'This checkout was never signed, so nothing was charged. Subscribe again to start.',
        merchant: 'Checkout expired unsigned. Nothing on chain.',
        actions: [SUBSCRIBE],
    },
    failed: {
        subscriber:
            'This subscription did not start: what reached the network was not the transaction prepared for it. If money left your wallet for it, contact {merchant_name}.',
        merchant:
            "Failed: what landed on chain is not what Mesub built (see the submit reason). Check the wallet's transactions before creating a new one.",
        actions: [
            {
                by: 'merchant',
                action: 'retrieve',
                sdk: 'subscriptions.retrieve',
                route: 'GET /v1/subscriptions/:id',
            },
            SUBSCRIBE,
        ],
    },
    superseded: {
        // Hide it from subscribers: the newer row is the one in force.
        subscriber: 'Replaced by your newer subscription to {plan_name}.',
        // `{replaced_at}`, when the newer row was created, is not on this row.
        merchant:
            'An earlier subscription of this wallet, replaced when it subscribed again[ on {replaced_at}]. Read the current one.',
        actions: [
            {
                by: 'merchant',
                action: 'list',
                sdk: 'subscriptions.list',
                route: 'GET /v1/subscriptions',
            },
        ],
    },
    // Bought once (`source` `purchase`): the purchase grants the access, and
    // every sentence below follows its line of `PURCHASE_LINES`. A situation
    // with no key here keeps its own, said after that line too.
    purchase_lifetime: {
        subscriber: 'There is nothing more to pay.',
        merchant: 'They need no subscription.',
        // Not a subscribe: Mesub refuses it (`lifetime_access_held`).
        actions: [],
    },
    purchase_pass: {
        subscriber: 'It does not renew: subscribe if you want to keep access after that.',
        merchant: 'It does not renew on its own.',
        actions: [SUBSCRIBE],
    },
    purchase_running: {
        subscriber:
            'Your subscription is still running too: your next payment of {amount} is on {next_charge_at}. Cancel it if you no longer need it.',
        merchant:
            'Their subscription is still running too: the next payment of {amount} is on {next_charge_at}.',
        actions: [CANCEL_BESIDE_PURCHASE],
    },
    purchase_no_charge: {
        subscriber:
            'Your subscription is still open, and no payment is scheduled for it. Cancel it if you no longer need it.',
        merchant: 'Their subscription is still open, and no payment is scheduled for it.',
        actions: [CANCEL_BESIDE_PURCHASE],
    },
    purchase_paused: {
        subscriber:
            'Your subscription is paused by {merchant_name}: nothing is taken while it is, and payments start again if {merchant_name} unpauses it. Cancel it if you no longer need it.',
        merchant:
            "Their subscription is paused: your project is over its tier's subscriber limit, so Mesub takes nothing from it. Move back up a tier to restart payments.",
        actions: [CANCEL_BESIDE_PURCHASE, UPGRADE],
    },
    // The retry is said whenever one is scheduled: the money leaves with nothing
    // for the subscriber to do. On Free there is usually none.
    purchase_late: {
        subscriber:
            'Your subscription has a late payment of {amount}, but this access does not depend on it.[ Mesub tries to take it again by itself on {next_retry_at}.] Cancel the subscription if you no longer need it. To keep it, make sure your wallet holds {amount}, then pay it now.',
        merchant:
            'Their subscription has a late payment of {amount}, but this access does not depend on it.[ Mesub tries to take it again by itself on {next_retry_at}.]',
        actions: [
            CANCEL_BESIDE_PURCHASE,
            { ...PAY_NOW, until: 'retry_deadline' },
            { ...RETRY, until: 'retry_deadline' },
        ],
    },
    // Neither a retry nor "Pay now" can succeed: neither is offered. "While":
    // an approval put back, for another plan say, lets the next retry through.
    purchase_late_unapproved: {
        subscriber:
            'Your subscription has a late payment of {amount}, which Mesub cannot take while your wallet does not approve Mesub. This access does not depend on it: cancel the subscription.',
        merchant:
            'Their subscription has a late payment of {amount}, which no retry can take while their wallet does not approve Mesub. This access does not depend on it.',
        actions: [CANCEL_BESIDE_PURCHASE],
    },
    purchase_stopped: {
        subscriber:
            "Your subscription has stopped, and Mesub takes nothing more for it. Its account stays open on your wallet, so the plan's owner could still charge it: cancel it, then close it to get your deposit back.",
        merchant:
            "Their subscription has stopped[: {stop_cause}], and Mesub takes nothing more for it. Its account stays open on chain, and you, as the plan's owner, could still pull from it, until they cancel it and the current period on chain ends.",
        actions: [{ ...CANCEL, confirm: 'confirm_cancel_stopped' }, CLOSE_OVER],
    },
    purchase_cancelled: {
        subscriber:
            "Your subscription is cancelled, and Mesub takes nothing more for it.[ The plan's owner could still charge it until {owner_until}.] You can resume it before {resume_before}.",
        merchant:
            "Their subscription is cancelled, and Mesub takes nothing more for it.[ You, as the plan's owner, could still pull from it until {owner_until}.] They can resume it before {resume_before}.",
        actions: [{ ...RESUME, confirm: 'confirm_resume_purchase' }],
    },
    purchase_to_close: {
        subscriber:
            "Mesub takes nothing more for your subscription.[ The plan's owner could still charge it until {owner_until}.] Close it[ from {closable_from}] to get your deposit back.",
        merchant:
            "Mesub takes nothing more for their subscription.[ You, as the plan's owner, could still pull from it until {owner_until}.] They can close it[ from {closable_from}] to get the deposit back.",
        actions: [CLOSE_OVER],
    },
} as const satisfies Record<string, Situation>;

/**
 * What a one-time purchase grants, said before the sentence of the situation
 * when `source` is `purchase`: the access holds whatever the subscription does.
 */
export const PURCHASE_LINES = {
    lifetime: {
        subscriber: 'You have lifetime access to {plan_name}.',
        merchant: 'This customer has lifetime access to {plan_name}, from a one-time purchase.',
    },
    pass: {
        subscriber: 'You have access to {plan_name} until {access_until}, with a pass.',
        merchant: 'This customer has access to {plan_name} until {access_until}, from a pass.',
    },
} as const;

/** The sentences to show before the subscriber signs an action. */
export const CONFIRMATIONS = {
    confirm_cancel_paid:
        'Cancel {plan_name}? Nothing more will be taken, and you keep access until {access_until}.',
    // In place of `confirm_cancel_paid` between the end of the period paid for
    // and the next payment, when a cancel leaves no access. True too of an
    // answer read before that payment landed.
    confirm_cancel_period_over:
        'Cancel {plan_name}? The period you paid for has ended, so this subscription may stop giving access now. Nothing more is charged.',
    confirm_cancel_trial:
        'Cancel {plan_name}? Mesub will charge you nothing[, and you keep access until {access_until}].',
    // In place of `confirm_cancel_trial` once the trial is over.
    confirm_cancel_trial_over:
        'Cancel {plan_name}? Your free trial has ended, so your first payment of {amount} may already have been taken. If it was, you keep access until the end of the period it paid for; if not, this subscription gives no more access.',
    confirm_cancel_stopped:
        "Cancel {plan_name}? Mesub already charges nothing for it. The cancel takes effect when the current period on Solana ends: the plan's owner could still charge it until then. After that, you can close it to get your deposit back.",
    confirm_cancel_behind:
        'Cancel {plan_name}? This subscription then gives no access, and Mesub will not collect the missed payment; you can close it once the current period ends.',
    confirm_resume:
        'Resume {plan_name}? Nothing is taken now; your next payment of {amount} is on {access_until}.',
    // In place of `confirm_resume` when the plan ends before the next payment.
    confirm_resume_ending:
        'Resume {plan_name}? No payment will be taken: the plan ends on {access_until}, before your next payment.',
    confirm_resume_trial:
        'Resume {plan_name}? You pay nothing now; your first payment of {amount} is on {access_until}.',
    // In place of `confirm_resume_trial` when the plan ends before the trial.
    confirm_resume_trial_ending:
        'Resume {plan_name}? No payment will be taken: the plan ends on {access_until}, before your first payment.',
    confirm_resume_paused:
        'Resume {plan_name}? Nothing is taken now, and nothing will be until {merchant_name} unpauses it.',
    confirm_cancel_purchase:
        'Cancel your subscription to {plan_name}? Mesub takes nothing more for it, and you keep the access you bought[ until {access_until}].',
    confirm_resume_purchase:
        'Resume your subscription to {plan_name}? Nothing is taken now; your next payment of {amount} is on {renews_at}, unless the plan ends before.',
    confirm_close:
        'Close {plan_name}? This deletes its subscription account and returns its deposit to your wallet; you can then subscribe again.',
    confirm_close_over:
        'Close {plan_name}? This deletes its subscription account and returns its deposit to your wallet.',
} as const;

/** Shown beside every sentence, which therefore need not repeat it. */
export const ACCESS_LINE = {
    granted: 'Access until {access_until}',
    lifetime: 'Lifetime access',
    denied: 'No access',
} as const;

export type ConfirmationKey = keyof typeof CONFIRMATIONS;

/**
 * A situation of the table, or `unknown`: a status or a reason newer than
 * this release, whose sentences are the access line, true of any situation.
 */
export type SituationKey = keyof typeof SITUATIONS | 'unknown';

export interface ExplainOptions {
    /** What "now" is, for actions open until a date. Defaults to the clock. */
    now?: Date;
    /** What neither `/v1/access` nor a subscription carries, as you show it. */
    names?: {
        /** `{plan_name}`. Defaults to the plan's slug. */
        plan?: string;
        /** `{merchant_name}`: your name, as subscribers know it. */
        merchant?: string;
        /** `{amount}`: the plan's amount with its symbol, such as `9.99 USDC`. */
        amount?: string;
        /** `{token}`: the plan's token symbol, such as `USDC`. */
        token?: string;
    };
    /**
     * How a date is written. Defaults to the ISO 8601 string as Mesub serves
     * it, the same in every locale: pass your own to show local time.
     */
    formatDate?: (iso: string) => string;
}

export interface ExplainedAction {
    by: SituationActor;
    action: SituationActionId;
    sdk?: string;
    route?: string;
    dashboard?: true;
    /** Until when it can be done, as served (ISO 8601). */
    until?: string;
    /** The sentence to show before the subscriber signs it, filled. */
    confirm?: string;
}

export interface Explanation {
    key: SituationKey;
    /** For the subscriber, filled. */
    subscriber: string;
    /** For the merchant, filled. */
    merchant: string;
    /** "Access until …" or "No access", to show beside either sentence. */
    access: string;
    /** What can be done now, by whom. */
    actions: ExplainedAction[];
    /**
     * Placeholders left as `{name}` in a sentence, since nothing gave them a
     * value: pass them in `options.names`, or check the answer's fields.
     */
    missing: string[];
}

/** What `explain` reads: an answer of `/v1/access` or a subscription. */
export type Explainable = AccessAnswer | ServerSubscription;

/**
 * `closed_elsewhere` keeps the situation `authority_closed` had before
 * Mesub-io/backend#476 renamed it, id included: both read as one.
 */
const END_REASONS: Record<EndReason, keyof typeof SITUATIONS> = {
    cancelled: 'cancelled_ended',
    closed: 'ended_closed',
    closed_elsewhere: 'ended_authority_closed',
    authority_closed: 'ended_authority_closed',
    plan_removed: 'ended_plan_removed',
    plan_replaced: 'ended_plan_replaced',
    plan_ended: 'ended_plan_ended',
};

const LATE_REASONS: Record<Exclude<LateReason, 'insufficient_balance'>, keyof typeof SITUATIONS> = {
    approval_revoked: 'unpaid_approval_revoked',
    authority_closed: 'unpaid_authority_closed',
};

/**
 * What `{stop_cause}` reads for each reason that leaves the subscription to
 * come back over. The others have their own situations.
 */
const STOP_CAUSES: Record<
    Exclude<StopReason, 'authority_closed' | 'merchant' | 'trial_over'>,
    string
> = {
    out_of_retries: 'every retry of the missed payment failed',
    retry_deadline_passed: 'the last day to pay the missed payment passed',
};

const BLOCKED_REASONS: Record<BlockedReason, keyof typeof SITUATIONS> = {
    mesub: 'blocked_mesub',
    puller_not_allowed: 'blocked_puller_not_allowed',
    receiver_not_allowed: 'blocked_receiver_not_allowed',
    receiver_account_missing: 'blocked_receiver_account_missing',
    receiver_account_frozen: 'blocked_receiver_account_frozen',
    receiver_account_needs_memo: 'blocked_receiver_account_needs_memo',
    receiver_account_confidential_only: 'blocked_receiver_account_confidential_only',
    mint_gone: 'blocked_mint_gone',
    mint_paused: 'blocked_mint_paused',
    mint_transfer_hook: 'blocked_mint_transfer_hook',
};

/** A key that is its status, whatever else the answer says. */
const BY_STATUS = new Set(['none', 'pending', 'expired', 'failed', 'superseded']);

/** Free is read as a `retry_deadline` set: `/v1` does not serve the tier. */
function isFree(input: Explainable): boolean {
    return input.retry_deadline != null;
}

/** Billed and running: neither parked nor one Mesub never pulls, which `payment_status` says. */
function isBilled(input: Explainable): boolean {
    return input.payment_status !== 'none';
}

/**
 * What a one-time purchase grants, when it is what grants the access: for
 * life, or a pass to `access_until`. The other fields then stay those of the
 * customer's subscription, if any. Null otherwise, and always on a
 * subscription, which does not know what its customer bought.
 */
function boughtOf(input: Explainable): keyof typeof PURCHASE_LINES | null {
    if (!('source' in input) || input.source !== 'purchase' || !input.access) return null;
    return input.access_until == null ? 'lifetime' : 'pass';
}

/** The situation of a customer whose purchase grants the access, whatever their subscription does. */
function boughtSituationAt(
    input: Explainable,
    bought: keyof typeof PURCHASE_LINES,
    now: number,
): SituationKey {
    const status: string = input.status;
    const alone = bought === 'lifetime' ? 'purchase_lifetime' : 'purchase_pass';

    switch (status) {
        case 'none':
        case 'expired':
        case 'failed':
        case 'superseded':
            return alone;
        case 'pending':
            // Mesub refuses the submit to a customer who has it for life.
            if (bought === 'lifetime') return alone;
            return input.trial_days ? 'pending_trial' : 'pending';
        case 'ended': {
            const reason: string | null = input.end_reason ?? null;
            if (input.stop_reason === 'merchant') return 'ended_after_stop';
            if (reason === null) return 'ended_unknown';
            if (!Object.hasOwn(END_REASONS, reason)) return 'unknown';
            const key = END_REASONS[reason as EndReason];
            if (key === 'cancelled_ended') return 'purchase_to_close';
            return key === 'ended_closed' || key === 'ended_authority_closed' ? alone : key;
        }
        case 'cancelled': {
            if (input.stop_reason === 'merchant') return 'cancelled_after_stop';
            // For life, there is nothing to resume for: they would pay for what they own.
            const until = bought === 'pass' && !input.paused ? resumeUntil(input) : null;
            return until !== null && Date.parse(until) > now
                ? 'purchase_cancelled'
                : 'purchase_to_close';
        }
        case 'stopped': {
            const reason: string | null = input.stop_reason ?? null;
            if (reason === 'merchant') return 'stopped_by_merchant';
            if (reason === 'authority_closed') return 'purchase_to_close';
            return reason === null || reason === 'trial_over' || Object.hasOwn(STOP_CAUSES, reason)
                ? 'purchase_stopped'
                : 'unknown';
        }
        case 'active':
        case 'trialing':
        case 'unpaid':
            break;
        default:
            return 'unknown';
    }

    if (input.paused) return 'purchase_paused';

    const blocked: string | null = input.blocked_reason ?? null;
    if (blocked !== null) {
        return Object.hasOwn(BLOCKED_REASONS, blocked)
            ? BLOCKED_REASONS[blocked as BlockedReason]
            : 'unknown';
    }
    if (status !== 'unpaid') {
        return input.next_charge_at == null ? 'purchase_no_charge' : 'purchase_running';
    }

    const late: string | null = input.late_reason ?? null;
    if (late === null || late === 'insufficient_balance') return 'purchase_late';
    return Object.hasOwn(LATE_REASONS, late) ? 'purchase_late_unapproved' : 'unknown';
}

/**
 * Whether it began with a free trial and never paid: the period paid for is
 * null until the first payment. `== null` for an answer cached by an older SDK.
 */
function trialUnpaid(input: Explainable): boolean {
    return input.trial_ends_at != null && input.current_period_end == null;
}

/** Whether its free trial is over at `now`, whatever `status` still reads. */
function trialOver(input: Explainable, now: number): boolean {
    return input.trial_ends_at != null && Date.parse(input.trial_ends_at) <= now;
}

/** Whether the plan ends before the free trial does: access stops there, and nothing is charged. */
function planEndsFirst(input: Explainable): boolean {
    return (
        input.trial_ends_at != null &&
        input.access_until != null &&
        Date.parse(input.access_until) < Date.parse(input.trial_ends_at)
    );
}

/**
 * Until when a cancelled one can be resumed: `resume_until`, null when it no
 * longer can. Absent, from a back older than the field, it is the end of its
 * access, as before the field.
 */
function resumeUntil(input: Explainable): string | null {
    if (input.resume_until !== undefined) return input.resume_until;
    // `access_until` is then the purchase's. One behind on a payment, or whose
    // paid period is over, is refused.
    if (boughtOf(input) !== null) {
        return input.payment_status === 'paid' ? input.current_period_end : null;
    }
    return input.access_until;
}

/** Whether Mesub says that a cancelled one can no longer be resumed at `now`. */
function resumeOver(input: Explainable, now: number): boolean {
    if (input.resume_until === undefined) return false;
    return input.resume_until === null || Date.parse(input.resume_until) <= now;
}

/** Whether the plan ends before the period paid for: no payment follows a resume. */
function planEndsInPeriod(input: Explainable): boolean {
    return (
        input.access_until != null &&
        input.current_period_end != null &&
        Date.parse(input.access_until) < Date.parse(input.current_period_end)
    );
}

/** Whether the last period paid for is over at `now`: a cancel then leaves no access. */
function paidPeriodOver(input: Explainable, now: number): boolean {
    return input.current_period_end != null && Date.parse(input.current_period_end) <= now;
}

/**
 * The confirmation of a cancel while payments are blocked: what was bought
 * stays; past the period paid for, or a free trial, the subscription's access
 * goes. Null when it has none left to lose, or when none of this is known.
 */
function blockedConfirmationOf(input: Explainable, now: number): ConfirmationKey | null {
    if (boughtOf(input) !== null) return 'confirm_cancel_purchase';
    if (!input.access) return null;
    if (trialUnpaid(input)) return trialOver(input, now) ? 'confirm_cancel_trial_over' : null;
    return paidPeriodOver(input, now) ? 'confirm_cancel_period_over' : null;
}

/**
 * The confirmation to show at `now`, null for none: access is promised after
 * a cancel only while a period paid for, or a free trial, still runs, and a
 * first payment is announced only when there will be one.
 */
function confirmationOf(
    key: ConfirmationKey,
    input: Explainable,
    now: number,
): ConfirmationKey | null {
    if (key === 'confirm_cancel_period_over') return blockedConfirmationOf(input, now);
    if (key === 'confirm_cancel_paid' && paidPeriodOver(input, now))
        return 'confirm_cancel_period_over';
    if (key === 'confirm_cancel_trial' && trialOver(input, now)) return 'confirm_cancel_trial_over';
    if (key === 'confirm_resume_trial' && planEndsFirst(input))
        return 'confirm_resume_trial_ending';
    if (key === 'confirm_resume' && planEndsInPeriod(input)) return 'confirm_resume_ending';
    return key;
}

/**
 * Which situation an answer is in, in the canonical order: status first,
 * then paused, then blocked, then the end or late reason. Never throws: a
 * status or a reason this release does not know is `unknown`.
 *
 * A plan's end is read from what it leaves on the answer, which carries no
 * `ends_at`: access with no charge or retry ahead is the last period, and a
 * running status without access is the minutes between the end and the job
 * that ends the row. That one reads as ended already.
 *
 * The clock only tells whether a free trial is over: past its end, an answer
 * read before it promises nothing any more. `explain` takes a `now` for it.
 */
export function situationOf(input: Explainable): SituationKey {
    return situationAt(input, Date.now());
}

/** `situationOf` at `now`, apart: the public one takes an answer alone, so that `map` can call it. */
function situationAt(input: Explainable, now: number): SituationKey {
    const bought = boughtOf(input);
    if (bought !== null) return boughtSituationAt(input, bought, now);

    const status: string = input.status;
    const paused = input.paused === true;

    if (status === 'pending' && input.trial_days) return 'pending_trial';
    if (BY_STATUS.has(status)) return status as SituationKey;

    // Before a pause or a trial is read, whose sentences offer a way back.
    if (input.stop_reason === 'merchant') {
        if (status === 'cancelled') return 'cancelled_after_stop';
        if (status === 'ended') return 'ended_after_stop';
    }

    if (paused && status === 'trialing') {
        return trialOver(input, now) ? 'paused_trialing_over' : 'paused_trialing';
    }
    if (paused && (status === 'active' || status === 'unpaid' || status === 'cancelled')) {
        if (status === 'cancelled') {
            // Its paid period may be over while its period on Solana still runs:
            // no access is left, and Mesub refuses a resume.
            return !input.access || resumeOver(input, now)
                ? 'cancelled_no_resume'
                : 'paused_cancelled';
        }
        return input.access ? 'paused' : 'paused_access_over';
    }

    // Before the plan's end is read off a running row without access: a
    // blocked one loses its access too, and has not ended.
    const blocked: string | null = input.blocked_reason ?? null;
    if (blocked !== null && ['active', 'trialing', 'unpaid'].includes(status)) {
        return Object.hasOwn(BLOCKED_REASONS, blocked)
            ? BLOCKED_REASONS[blocked as BlockedReason]
            : 'unknown';
    }

    switch (status) {
        case 'ended': {
            const reason: string | null = input.end_reason ?? null;
            if (reason === null) return 'ended_unknown';
            return Object.hasOwn(END_REASONS, reason)
                ? END_REASONS[reason as EndReason]
                : 'unknown';
        }
        case 'cancelled':
            if (trialUnpaid(input)) {
                if (!input.access || trialOver(input, now)) return 'cancelled_trial_over';
                return resumeOver(input, now) ? 'cancelled_no_resume' : 'cancelled_trial';
            }
            if (input.access) {
                return resumeOver(input, now) ? 'cancelled_no_resume' : 'cancelled_with_access';
            }
            // Paid up and cut short by the plan's end: it ends as cancelled.
            return input.payment_status === 'paid' ? 'cancelled_ended' : 'cancelled_no_access';
        case 'unpaid': {
            const reason: string | null = input.late_reason ?? null;
            const named = reason !== null && reason !== 'insufficient_balance';
            if (named && !Object.hasOwn(LATE_REASONS, reason)) return 'unknown';
            // On Free a late one has no access and no retry of Mesub's, end or not.
            if (!isFree(input) && isBilled(input) && input.next_retry_at == null) {
                if (!input.access) return 'ended_plan_ended';
                if (input.access_until != null) return 'unpaid_last_period';
            }
            if (reason === null) return 'unpaid_unknown';
            if (reason === 'insufficient_balance') {
                return isFree(input)
                    ? 'unpaid_insufficient_balance_free'
                    : 'unpaid_insufficient_balance_retries';
            }
            return LATE_REASONS[reason as keyof typeof LATE_REASONS];
        }
        case 'active':
            if (!isBilled(input)) return 'active_unbilled';
            if (!input.access) return 'ended_plan_ended';
            return input.access_until != null && input.next_charge_at == null
                ? 'active_last_period'
                : 'active';
        case 'trialing':
            // Nothing is paid yet, so `payment_status` is `none`: that says nothing here.
            if (!input.access) return 'ended_plan_ended';
            if (trialOver(input, now)) return 'trialing_over';
            return planEndsFirst(input) ||
                (input.access_until != null && input.next_charge_at == null)
                ? 'trialing_plan_ending'
                : 'trialing';
        case 'stopped': {
            const reason: string | null = input.stop_reason ?? null;
            if (reason === 'authority_closed') return 'stopped_authority_closed';
            if (reason === 'merchant') return 'stopped_by_merchant';
            if (reason === 'trial_over') return 'stopped_trial_over';
            // A reason newer than this release may not leave it to come back over.
            return reason === null || Object.hasOwn(STOP_CAUSES, reason) ? 'stopped' : 'unknown';
        }
        default:
            return 'unknown';
    }
}

/**
 * The situation of a subscription, in words: one sentence for the
 * subscriber, one for the merchant, the access line, and what each can do
 * now. Takes an answer of `/v1/access` or a subscription as `@mesub/node`
 * returns them. Never throws.
 *
 * ```ts
 * const { subscriber, access, actions } = explain(answer, {
 *     names: { plan: 'Pro', merchant: 'Acme', amount: '9.99 USDC', token: 'USDC' },
 * });
 * ```
 */
export function explain(input: Explainable, options: ExplainOptions = {}): Explanation {
    const now = (options.now ?? new Date()).getTime();
    const key = situationAt(input, now);
    const bought = boughtOf(input);
    const values = valuesOf(input, options, now);
    const missing = new Set<string>();
    const fill = (template: string): string => render(template, values, missing);
    const accessLine = fill(
        bought === 'lifetime'
            ? ACCESS_LINE.lifetime
            : input.access
              ? ACCESS_LINE.granted
              : ACCESS_LINE.denied,
    );

    if (key === 'unknown') {
        return {
            key,
            subscriber: accessLine,
            merchant: accessLine,
            access: accessLine,
            actions: [],
            missing: [...missing],
        };
    }

    const situation: Situation = SITUATIONS[key];
    const tier = isFree(input) ? 'free' : 'retries';
    const pick = (text: SituationText): string => (typeof text === 'string' ? text : text[tier]);
    const actions: ExplainedAction[] = [];

    for (const template of situation.actions) {
        const { until: field, confirm, when, ...rest } = template;
        const action: ExplainedAction = { ...rest };

        // Undefined only on an answer cached by an older SDK: offered, as the table says.
        if (when === 'closable' && input.closable === false) continue;

        if (field !== undefined) {
            const until = field === 'resume_until' ? resumeUntil(input) : input[field];
            if (until != null) {
                if (Date.parse(until) <= now) continue;
                action.until = until;
            }
        }
        if (confirm !== undefined) {
            const said = confirmationOf(confirm, input, now);
            if (said !== null) action.confirm = fill(CONFIRMATIONS[said]);
        }
        actions.push(action);
    }

    // The purchase's line first; the date it gives is not the subscription's.
    const say = (to: SituationActor): string => {
        if (bought === null) return fill(pick(situation[to]));
        const own = { ...values, access_until: undefined };
        return `${fill(PURCHASE_LINES[bought][to])} ${render(pick(situation[to]), own, missing)}`;
    };

    return {
        key,
        subscriber: say('subscriber'),
        merchant: say('merchant'),
        access: accessLine,
        actions,
        missing: [...missing],
    };
}

/**
 * Until when the plan's owner could still charge a cancelled one without
 * Mesub: the end of the period on Solana it was cancelled in, when nothing was
 * paid for that period (`current_period_end`, the end of the last one paid, is
 * behind). Null once that period was paid, or is over.
 */
function ownerUntil(input: Explainable, now: number): string | null {
    if (input.status !== 'cancelled' || input.closable || input.closable_from == null) return null;
    const paid = input.current_period_end;
    return paid != null && Date.parse(paid) > now ? null : input.closable_from;
}

/** Every value a placeholder can take from this answer and these options. */
function valuesOf(
    input: Explainable,
    options: ExplainOptions,
    now: number,
): Record<string, string | undefined> {
    const date = options.formatDate ?? ((iso: string) => iso);
    const asDate = (iso: string | null | undefined) => (iso == null ? undefined : date(iso));
    const asNumber = (n: number | null | undefined) => (n == null ? undefined : String(n));
    const names = options.names ?? {};

    return {
        plan_name: names.plan ?? input.plan ?? undefined,
        merchant_name: names.merchant,
        amount: names.amount,
        token: names.token,
        access_until: asDate(input.access_until),
        // The date Mesub serves; without one, the access date the sentence just gave.
        resume_before:
            input.resume_until === undefined && boughtOf(input) === null
                ? 'then'
                : asDate(resumeUntil(input)),
        by_subscription: boughtOf(input) === null ? '' : undefined,
        renews_at: asDate(input.current_period_end ?? input.trial_ends_at),
        trial_ends_at: asDate(input.trial_ends_at),
        trial_days: asNumber(input.trial_days),
        next_charge_at: asDate(input.next_charge_at),
        next_retry_at: asDate(input.next_retry_at),
        retry_deadline: asDate(input.retry_deadline),
        blocked_since: asDate(input.blocked_since),
        // `/v1/access` only.
        cancelled_at: asDate('cancelled_at' in input ? input.cancelled_at : null),
        // On a subscription only.
        next_retry_number: asNumber('next_retry_number' in input ? input.next_retry_number : null),
        retries_allowed: asNumber('retries_allowed' in input ? input.retries_allowed : null),
        closable_from: asDate(input.closable_from),
        owner_until: asDate(ownerUntil(input, now)),
        stop_cause: stopCauseOf(input.stop_reason),
        // Not served on `/v1` (yet): their segments are left out.
        plan_ends_at: undefined,
        replaced_at: undefined,
    };
}

/** The words of a stop reason this release names, undefined for any other. */
function stopCauseOf(reason: string | null | undefined): string | undefined {
    return reason != null && Object.hasOwn(STOP_CAUSES, reason)
        ? STOP_CAUSES[reason as keyof typeof STOP_CAUSES]
        : undefined;
}

const PLACEHOLDER = /\{([a-z_]+)\}/g;

/**
 * Fills a template: a `[segment]` with a placeholder lacking a value is left
 * out, and a placeholder outside one is kept as `{name}` and noted missing.
 */
function render(
    template: string,
    values: Record<string, string | undefined>,
    missing: Set<string>,
): string {
    const segments = template.replace(/\[([^[\]]*)\]/g, (_, segment: string) =>
        [...segment.matchAll(PLACEHOLDER)].every(([, name]) => values[name!] !== undefined)
            ? segment
            : '',
    );

    return segments.replace(PLACEHOLDER, (whole, name: string) => {
        const value = values[name];
        if (value !== undefined) return value;
        missing.add(name);
        return whole;
    });
}
