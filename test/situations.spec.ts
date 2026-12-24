import { readFileSync } from 'node:fs';

import {
    type AccessAnswer,
    type Explainable,
    type ServerSubscription,
    type SituationKey,
    SITUATIONS,
    explain,
    situationOf,
} from '../src/index.js';
import * as browser from '../src/situations.js';

const NAMES = { plan: 'Pro', merchant: 'Acme', amount: '9.99 USDC', token: 'USDC' };
const NOW = new Date('2026-10-05T12:00:00.000Z');
const UNTIL = '2026-11-01T12:00:00.000Z';
const RETRY = '2026-10-06T12:00:00.000Z';
const DEADLINE = '2026-10-31T11:58:00.000Z';
/** Where a plan with an end stops access, inside the period paid for. */
const PLAN_END = '2026-10-20T00:00:00.000Z';

function subscription(over: Partial<ServerSubscription> = {}): ServerSubscription {
    return {
        id: 'sub_1',
        status: 'active',
        paused: false,
        end_reason: null,
        late_reason: null,
        stop_reason: null,
        access: true,
        payment_status: 'paid',
        blocked_since: null,
        blocked_reason: null,
        plan: 'pro',
        wallet: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        email: null,
        external_id: null,
        trial_ends_at: null,
        trial_days: null,
        current_period_start: '2026-10-02T12:00:00.000Z',
        current_period_end: UNTIL,
        next_charge_at: UNTIL,
        next_retry_at: null,
        retry_deadline: null,
        next_retry_number: null,
        retries_allowed: null,
        access_until: UNTIL,
        closable: false,
        closable_from: null,
        created_at: '2026-10-02T12:00:00.000Z',
        confirmed_at: '2026-10-02T12:00:00.000Z',
        ...over,
    };
}

function answer(over: Partial<AccessAnswer> = {}): AccessAnswer {
    return {
        wallet: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        plan: 'pro',
        subscription_id: 'sub_1',
        access: true,
        status: 'active',
        paused: false,
        end_reason: null,
        late_reason: null,
        stop_reason: null,
        payment_status: 'paid',
        blocked_since: null,
        blocked_reason: null,
        subscribed_since: '2026-10-02T12:00:00.000Z',
        first_subscribed_at: '2026-10-02T12:00:00.000Z',
        trial_ends_at: null,
        trial_days: null,
        current_period_end: UNTIL,
        cancelled_at: null,
        access_until: UNTIL,
        next_charge_at: UNTIL,
        next_retry_at: null,
        retry_deadline: null,
        closable: false,
        closable_from: null,
        revalidate_after: 60,
        ...over,
    };
}

const LATE = { status: 'unpaid', payment_status: 'late', next_charge_at: null } as const;
/** A free trial that runs until `UNTIL`: nothing paid, so no period paid for. */
const TRIAL = {
    status: 'trialing',
    payment_status: 'none',
    trial_ends_at: UNTIL,
    current_period_end: null,
} as const;
const OVER = { access: false, access_until: null, next_charge_at: null } as const;
const SINCE = '2026-10-04T08:00:00.000Z';
/** How every sentence on a block ends while the access still runs. */
const BLOCKED_SUBSCRIBER = `You keep access until ${UNTIL} if no payment goes through by then. Access comes back on its own with the first payment that goes through.`;
const BLOCKED_MERCHANT = `Access ends on ${UNTIL} if nothing is collected by then. Access comes back with the first payment that goes through, with nothing for the subscriber to sign.`;
/** How a sentence on a gone token ends: no payment can bring access back. */
const NEVER_BACK =
    'No payment can go through on this plan again, so once access ends it does not come back.';
const BY_TOKEN = `Mesub cannot take your payments for Pro for now, because of the token it is paid in, not because of anything you did: there is nothing for you to do or sign, and Mesub keeps trying. ${BLOCKED_SUBSCRIBER}`;
const BY_SETUP = `Mesub cannot take your payments for Pro for now, because of how the plan is set up, not because of anything you did: there is nothing for you to do or sign, and Mesub keeps trying. ${BLOCKED_SUBSCRIBER}`;

function blocked(reason: string, over: Partial<ServerSubscription> = {}): ServerSubscription {
    return subscription({
        blocked_since: SINCE,
        blocked_reason: reason as ServerSubscription['blocked_reason'],
        ...over,
    });
}

interface Case {
    input: Explainable;
    subscriber: string;
    merchant: string;
    actions: string[];
}

/** What a purchase's line says first, for life and for a pass. */
const OWNS = {
    subscriber: 'You have lifetime access to Pro.',
    merchant: 'This customer has lifetime access to Pro, from a one-time purchase.',
};
const PASS_END = '2027-10-01T00:00:00.000Z';
const OWNS_PASS = {
    subscriber: `You have access to Pro until ${PASS_END}, with a pass.`,
    merchant: `This customer has access to Pro until ${PASS_END}, from a pass.`,
};
/** A customer with no subscription on the plan. */
const NO_ROW = {
    wallet: null,
    subscription_id: null,
    payment_status: 'none',
    current_period_end: null,
    next_charge_at: null,
} as const;
const STOPPED = { status: 'stopped', payment_status: 'none', next_charge_at: null } as const;

/**
 * An answer whose access a purchase grants, for life unless `access_until`
 * says otherwise, as Mesub's `withPurchase` writes it: `access`, `source` and
 * `access_until` are the purchase's, every other field the subscription's.
 */
function bought(over: Partial<AccessAnswer>): AccessAnswer {
    return answer({ access_until: null, ...over, access: true, source: 'purchase' });
}

/** One case per situation key: the fields that select it, and what it reads. */
const CASES = {
    none: {
        input: answer({ status: 'none', wallet: null, ...OVER, payment_status: 'none' }),
        subscriber: 'You are not subscribed to Pro.',
        merchant: 'This customer has no subscription to Pro.',
        actions: ['subscriber:subscribe'],
    },
    active: {
        input: subscription(),
        subscriber: `Active. Your next payment of 9.99 USDC is on ${UNTIL}.`,
        merchant: `Active and paid up. Next payment of 9.99 USDC on ${UNTIL}.`,
        actions: ['subscriber:cancel'],
    },
    active_unbilled: {
        input: subscription({ payment_status: 'none', next_charge_at: null }),
        subscriber: `Active until ${UNTIL}. No further payment is scheduled.`,
        merchant: `Not billed: this subscription's terms were never signed through Mesub, so Mesub never takes a payment for it. Access ends on ${UNTIL}.`,
        actions: [],
    },
    active_last_period: {
        input: subscription({ next_charge_at: null, access_until: PLAN_END }),
        subscriber: `Active until ${PLAN_END}: Pro is ending, and no further payment will be taken.`,
        merchant: `Active and paid up, in its last period: the plan is ending, so no further payment is taken. Access ends on ${PLAN_END}.`,
        actions: ['subscriber:cancel'],
    },
    unpaid_last_period: {
        input: subscription({
            ...LATE,
            late_reason: 'insufficient_balance',
            access_until: PLAN_END,
        }),
        subscriber: `Your payment of 9.99 USDC is late, and Mesub will not try again on its own: Pro is ending. You keep access until ${PLAN_END}.`,
        merchant: `Payment late, with no retry ahead: the plan ends before the next one. Access continues until ${PLAN_END}, and the subscription ends with the plan.`,
        actions: ['subscriber:retry', 'subscriber:cancel', 'merchant:retry'],
    },
    unpaid_insufficient_balance_retries: {
        input: subscription({
            ...LATE,
            late_reason: 'insufficient_balance',
            next_retry_at: RETRY,
            next_retry_number: 2,
            retries_allowed: 3,
        }),
        subscriber: `Your payment of 9.99 USDC is late because your wallet held too little, and nothing was taken. Add 9.99 USDC to your wallet, then pay it now, with nothing to sign; otherwise Mesub tries again on ${RETRY}. Your subscription stops if no payment goes through by ${UNTIL}.`,
        merchant: `Payment late: the wallet was short. Retry 2 of 3 on ${RETRY}, or sooner by hand, yours or the subscriber's. Access continues until ${UNTIL}; the subscription stops then if every retry fails.`,
        actions: [
            'subscriber:add_funds',
            'subscriber:retry',
            'subscriber:cancel',
            'merchant:retry',
        ],
    },
    unpaid_insufficient_balance_free: {
        input: subscription({
            ...LATE,
            ...OVER,
            late_reason: 'insufficient_balance',
            retry_deadline: DEADLINE,
        }),
        subscriber: `Your payment of 9.99 USDC is late because your wallet held too little, so your access is off. Add 9.99 USDC to your wallet, then pay it now, with nothing to sign, before ${DEADLINE}; if no payment goes through by then, the subscription stops.`,
        merchant: `Payment late: the wallet was short. On Free, Mesub does not retry on its own: you or the subscriber can retry by hand, up to 3 times between you, 10 minutes apart, until ${DEADLINE}. Access is off meanwhile, and it stops after that.`,
        actions: [
            'subscriber:add_funds',
            'subscriber:retry',
            'subscriber:cancel',
            'merchant:retry',
        ],
    },
    unpaid_approval_revoked: {
        input: subscription({ ...LATE, late_reason: 'approval_revoked', next_retry_at: RETRY }),
        subscriber:
            "Mesub could not take your payment of 9.99 USDC: your wallet no longer approves it (the approval was removed, or replaced by another app's). Adding funds will not fix this, and removing the approval did not cancel the subscription: Cancel it if you want to stop.",
        merchant: `Payment late: the subscriber's wallet no longer approves Mesub (removed in the wallet, or replaced by another app's approval). Every retry fails until it is back, and no Mesub route restores it today. It stops on ${UNTIL}.`,
        actions: ['subscriber:cancel'],
    },
    unpaid_authority_closed: {
        input: subscription({ ...LATE, late_reason: 'authority_closed', next_retry_at: RETRY }),
        subscriber:
            "Mesub can no longer take payments for this subscription: your wallet's approval for USDC was closed for good, so adding funds will not help. Cancel it, then close it once its period ends if you want to subscribe again.",
        merchant: `Payment late, for good: the subscriber's subscription authority for USDC was closed (or re-created), so no retry can succeed. It stops on ${UNTIL}, unless the subscriber cancels first.`,
        actions: ['subscriber:cancel'],
    },
    unpaid_unknown: {
        input: subscription({ ...LATE, next_retry_at: RETRY }),
        subscriber:
            'Your wallet refused the payment of 9.99 USDC, so nothing was taken. Check that it still holds 9.99 USDC in USDC and can send it, then pay it now, or Cancel to stop.',
        merchant:
            "Payment late: the network refused the payment for a reason Mesub does not name (for example a frozen USDC account). See the last attempt's reason.",
        actions: ['subscriber:retry', 'subscriber:cancel', 'merchant:retry'],
    },
    cancelled_with_access: {
        input: answer({
            status: 'cancelled',
            next_charge_at: null,
            cancelled_at: '2026-10-04T09:00:00.000Z',
        }),
        subscriber: `Cancelled: nothing more will be taken, and you keep access until ${UNTIL}. Resume before then to keep it going.`,
        merchant: `Cancelled on 2026-10-04T09:00:00.000Z: access runs until ${UNTIL}, and nothing more will be taken.`,
        actions: ['subscriber:resume'],
    },
    cancelled_no_access: {
        input: subscription({
            status: 'cancelled',
            payment_status: 'none',
            ...OVER,
            closable: true,
        }),
        subscriber:
            'Cancelled. Your last payment was missed, so you have no access, and Mesub will not collect it; you can close the subscription to get your deposit back.',
        merchant:
            'Cancelled while behind: no access, and Mesub will not collect the missed payment. The subscriber can close it, and must do so before subscribing again.',
        actions: ['subscriber:close'],
    },
    cancelled_ended: {
        input: subscription({ status: 'ended', end_reason: 'cancelled', ...OVER, closable: true }),
        subscriber:
            'This subscription has ended. Close it to get your deposit back; you need to close it before subscribing to Pro again.',
        merchant:
            "Ended by the subscriber's cancellation. Its subscription account stays open until the subscriber closes it, which they must do before subscribing again.",
        actions: ['subscriber:close'],
    },
    stopped: {
        input: subscription({ status: 'stopped', payment_status: 'none', ...OVER }),
        subscriber:
            "Your subscription stopped after missed payments, and your access has ended; Mesub will not take payments for it again. Its subscription account stays open on your wallet, so the plan's owner could still charge it: Cancel if you are not coming back.",
        merchant:
            "Stopped. Mesub takes nothing more and access is off. The subscription account stays open on chain, and you, as the plan's owner, could still pull from it, until the subscriber cancels and closes it. The subscriber can come back over it.",
        actions: ['subscriber:cancel', 'subscriber:subscribe'],
    },
    stopped_authority_closed: {
        input: subscription({
            status: 'stopped',
            payment_status: 'none',
            ...OVER,
            late_reason: 'authority_closed',
            stop_reason: 'authority_closed',
            closable: true,
        }),
        subscriber:
            "Your wallet's approval for USDC was closed for good, so no payment can go through for this subscription any more: it has stopped, your access is over, and it cannot be restarted. Close it to get your deposit back; you can then subscribe to Pro again.",
        merchant:
            "Stopped for good: the subscriber's wallet approval for USDC was closed, so nobody can take payments from this subscription any more, you as the plan's owner included, and the subscriber cannot come back over it. They can close it at once to get their deposit back.",
        actions: ['subscriber:close'],
    },
    paused: {
        input: subscription({ paused: true, payment_status: 'none', next_charge_at: null }),
        subscriber: `Paused by Acme: nothing will be taken, and you keep access until ${UNTIL}.`,
        merchant: `Paused: your project is over its tier's subscriber limit, so Mesub takes nothing from this subscriber. Access runs to the end of the paid period (${UNTIL}). Move back up a tier to restart payments.`,
        actions: ['subscriber:cancel', 'merchant:upgrade'],
    },
    paused_access_over: {
        input: subscription({
            ...LATE,
            ...OVER,
            paused: true,
            late_reason: 'insufficient_balance',
        }),
        subscriber:
            'Paused by Acme: nothing is taken, and your access has ended. If Acme unpauses it, a payment is due at once; Cancel to stop for good.',
        merchant:
            'Paused over your tier limit, and its paid period is over, so access is off. Moving back up a tier makes a payment due at once.',
        actions: ['subscriber:cancel', 'merchant:upgrade'],
    },
    blocked_mesub: {
        input: answer({ blocked_since: SINCE, blocked_reason: 'mesub' }),
        subscriber: `Mesub cannot take your payments for Pro for now, because of a problem on Mesub's side: there is nothing for you to do or sign, and Mesub keeps trying. ${BLOCKED_SUBSCRIBER}`,
        merchant: `Payments blocked since ${SINCE} by a problem on Mesub's side: nothing to fix on yours, and none of it is the subscriber's doing. Mesub keeps trying. ${BLOCKED_MERCHANT}`,
        actions: ['subscriber:cancel'],
    },
    blocked_puller_not_allowed: {
        input: blocked('puller_not_allowed'),
        subscriber: BY_SETUP,
        merchant: `Payments blocked since ${SINCE} by your plan's setup: Mesub's puller was taken off the plan on chain, so Mesub can take no payment for it. Add Mesub back to the plan's pullers, with the wallet that owns the plan; Mesub keeps trying. ${BLOCKED_MERCHANT}`,
        actions: ['subscriber:cancel'],
    },
    blocked_receiver_not_allowed: {
        input: blocked('receiver_not_allowed'),
        subscriber: BY_SETUP,
        merchant: `Payments blocked since ${SINCE} by your plan's setup: the wallet that receives its payments is not among the plan's destinations on chain. Choose one that is; Mesub keeps trying. ${BLOCKED_MERCHANT}`,
        actions: ['subscriber:cancel'],
    },
    blocked_receiver_account_missing: {
        input: blocked('receiver_account_missing'),
        subscriber: BY_SETUP,
        merchant: `Payments blocked since ${SINCE} by your plan's setup: the wallet that receives its payments has no token account for the plan's token, and nobody else on the plan can be paid. Open that account; Mesub keeps trying. ${BLOCKED_MERCHANT}`,
        actions: ['subscriber:cancel'],
    },
    blocked_receiver_account_frozen: {
        input: blocked('receiver_account_frozen'),
        subscriber: BY_SETUP,
        merchant: `Payments blocked since ${SINCE} by your plan's setup: the token account of the wallet that receives its payments is frozen, so it cannot take payments. Choose another receiving wallet, or ask the token's issuer to unfreeze that account; Mesub keeps trying. ${BLOCKED_MERCHANT}`,
        actions: ['subscriber:cancel'],
    },
    blocked_receiver_account_needs_memo: {
        input: blocked('receiver_account_needs_memo'),
        subscriber: BY_SETUP,
        merchant: `Payments blocked since ${SINCE} by your plan's setup: the token account of the wallet that receives its payments requires a memo on every payment in, which Mesub's charges do not carry. Turn that requirement off for the account, or choose another receiving wallet; Mesub keeps trying. ${BLOCKED_MERCHANT}`,
        actions: ['subscriber:cancel'],
    },
    blocked_receiver_account_confidential_only: {
        input: blocked('receiver_account_confidential_only'),
        subscriber: BY_SETUP,
        merchant: `Payments blocked since ${SINCE} by your plan's setup: the token account of the wallet that receives its payments takes confidential transfers only, and Mesub's charges are plain ones. Allow plain transfers into the account, or choose another receiving wallet; Mesub keeps trying. ${BLOCKED_MERCHANT}`,
        actions: ['subscriber:cancel'],
    },
    blocked_mint_paused: {
        input: blocked('mint_paused'),
        subscriber: BY_TOKEN,
        merchant: `Payments blocked since ${SINCE} by the plan's token: its issuer paused it, so no payment in it can move. Only the issuer can lift the pause, and Mesub charges again once they do. ${BLOCKED_MERCHANT}`,
        actions: ['subscriber:cancel'],
    },
    blocked_mint_transfer_hook: {
        input: blocked('mint_transfer_hook'),
        subscriber: BY_TOKEN,
        merchant: `Payments blocked since ${SINCE} by the plan's token: its issuer made every transfer of it run their own program, which Mesub does not support yet. Mesub charges again if the issuer removes it; otherwise, create a new plan with another token. ${BLOCKED_MERCHANT}`,
        actions: ['subscriber:cancel'],
    },
    blocked_mint_gone: {
        input: blocked('mint_gone'),
        subscriber: `Mesub can no longer take your payments for Pro: the token it is paid in no longer exists. This is not because of anything you did, and there is nothing for you to do or sign. You keep access until ${UNTIL}. ${NEVER_BACK}`,
        merchant: `Payments blocked since ${SINCE} by your plan's setup: the plan's token no longer exists on chain, so nothing can be collected on it. Create a new plan with another token. Access ends on ${UNTIL}. ${NEVER_BACK}`,
        actions: ['subscriber:cancel'],
    },
    paused_cancelled: {
        input: subscription({ status: 'cancelled', paused: true, next_charge_at: null }),
        subscriber: `Cancelled: nothing more will be taken, and you keep access until ${UNTIL}. You can resume before then, but it stays paused, with no payment, until Acme unpauses it.`,
        merchant: `Cancelled while paused over your tier limit; access until ${UNTIL}.`,
        actions: ['subscriber:resume'],
    },
    ended_closed: {
        input: subscription({ status: 'ended', end_reason: 'closed', ...OVER }),
        subscriber:
            'You closed this subscription, and its deposit is back in your wallet. You can subscribe to Pro again at any time.',
        merchant:
            'Ended: the subscriber closed it and got the deposit back. They can subscribe again.',
        actions: ['subscriber:subscribe'],
    },
    ended_authority_closed: {
        input: subscription({ status: 'ended', end_reason: 'closed_elsewhere', ...OVER }),
        subscriber:
            "This subscription's account was closed outside Mesub, so it has ended and nothing more can be taken. You can subscribe to Pro again.",
        merchant:
            'Ended: its subscription account was found closed on chain, without Mesub. The subscriber can subscribe again.',
        actions: ['subscriber:subscribe'],
    },
    ended_plan_removed: {
        input: subscription({
            status: 'ended',
            end_reason: 'plan_removed',
            ...OVER,
            closable: true,
        }),
        subscriber:
            'Acme removed Pro, so your subscription has ended and nothing more will be taken.',
        merchant:
            "Ended: the plan account was deleted. The subscriber's subscription account may still hold their deposit, which they get back by closing it.",
        actions: ['subscriber:close'],
    },
    ended_plan_replaced: {
        input: subscription({
            status: 'ended',
            end_reason: 'plan_replaced',
            ...OVER,
            closable: true,
        }),
        subscriber:
            'Acme replaced Pro with another plan, so this subscription has ended and nothing more will be taken.',
        merchant:
            "Ended: another plan now stands at this plan's address, and this subscription was never signed for it.",
        actions: ['subscriber:close'],
    },
    ended_plan_ended: {
        input: subscription({
            status: 'ended',
            end_reason: 'plan_ended',
            ...OVER,
            closable: true,
        }),
        subscriber:
            'Pro reached its end date, so your subscription has ended and nothing more will be taken.',
        merchant: 'Ended: the plan passed its end date.',
        actions: ['subscriber:close'],
    },
    ended_unknown: {
        input: subscription({ status: 'ended', ...OVER }),
        subscriber: 'This subscription has ended, and nothing more will be taken.',
        merchant: 'Ended (before Mesub recorded reasons).',
        actions: [],
    },
    pending: {
        input: subscription({ status: 'pending', payment_status: 'none', ...OVER }),
        subscriber:
            'Not signed yet. Approve it in your wallet to pay the first 9.99 USDC and start the subscription.',
        merchant: 'Checkout started, not signed yet: nothing is on chain and nothing was charged.',
        actions: ['merchant:transaction', 'merchant:submit'],
    },
    expired: {
        input: subscription({ status: 'expired', payment_status: 'none', ...OVER }),
        subscriber:
            'This checkout was never signed, so nothing was charged. Subscribe again to start.',
        merchant: 'Checkout expired unsigned. Nothing on chain.',
        actions: ['subscriber:subscribe'],
    },
    failed: {
        input: subscription({ status: 'failed', payment_status: 'none', ...OVER }),
        subscriber:
            'This subscription did not start: what reached the network was not the transaction prepared for it. If money left your wallet for it, contact Acme.',
        merchant:
            "Failed: what landed on chain is not what Mesub built (see the submit reason). Check the wallet's transactions before creating a new one.",
        actions: ['merchant:retrieve', 'subscriber:subscribe'],
    },
    superseded: {
        input: subscription({ status: 'superseded', payment_status: 'none', ...OVER }),
        subscriber: 'Replaced by your newer subscription to Pro.',
        merchant:
            'An earlier subscription of this wallet, replaced when it subscribed again. Read the current one.',
        actions: ['merchant:list'],
    },
    pending_trial: {
        input: subscription({ status: 'pending', payment_status: 'none', trial_days: 7, ...OVER }),
        subscriber:
            'Not signed yet. Approve it in your wallet to start your 7-day free trial: you pay nothing now, and your first payment of 9.99 USDC comes when the trial ends.',
        merchant:
            'Checkout started with a 7-day free trial, not signed yet: nothing is on chain and nothing was charged.',
        actions: ['merchant:transaction', 'merchant:submit'],
    },
    trialing: {
        input: subscription({ ...TRIAL, current_period_start: null }),
        subscriber: `Free trial until ${UNTIL}. Your first payment of 9.99 USDC is on ${UNTIL}. Cancel before then and Mesub will charge you nothing.`,
        merchant: `In a free trial until ${UNTIL}. First payment of 9.99 USDC on ${UNTIL}.`,
        actions: ['subscriber:cancel'],
    },
    trialing_plan_ending: {
        input: answer({ ...TRIAL, next_charge_at: null, access_until: PLAN_END }),
        subscriber: `Free trial until ${PLAN_END}: Pro is ending, and no payment will be taken.`,
        merchant: `In a free trial, with no payment to come: the plan ends first. Access ends on ${PLAN_END}.`,
        actions: ['subscriber:cancel'],
    },
    paused_trialing: {
        input: answer({ ...TRIAL, paused: true, next_charge_at: null }),
        subscriber: `Paused by Acme: nothing will be charged while it is paused. You keep access until ${UNTIL}.`,
        merchant: `Paused during its free trial: your project is over its tier's subscriber limit, so Mesub takes nothing from this subscriber. Access runs to ${UNTIL}. Move back up a tier to restart payments.`,
        actions: ['subscriber:cancel', 'merchant:upgrade'],
    },
    cancelled_trial: {
        input: answer({
            ...TRIAL,
            status: 'cancelled',
            cancelled_at: SINCE,
            next_charge_at: null,
        }),
        subscriber: `Cancelled: Mesub will charge you nothing, and you keep access until ${UNTIL}. Resume before then to keep your subscription.`,
        merchant: `Cancelled during the free trial on ${SINCE}: access runs until ${UNTIL}, and Mesub will charge nothing.`,
        actions: ['subscriber:resume'],
    },
    cancelled_trial_over: {
        input: subscription({
            ...TRIAL,
            ...OVER,
            status: 'cancelled',
            trial_ends_at: SINCE,
            closable_from: UNTIL,
        }),
        subscriber: `Cancelled, and your free trial is over: Mesub took no payment, and you have no access. Subscribe again to come back: there is no new free trial, and 9.99 USDC is charged at once. Or close the subscription from ${UNTIL} to get your deposit back.`,
        merchant: `Cancelled, and the free trial is over: no access, and Mesub took no payment. The subscriber can close it from ${UNTIL}, or subscribe again, with no new free trial: 9.99 USDC is then charged at once.`,
        // Not closable yet.
        actions: ['subscriber:subscribe'],
    },
    trialing_over: {
        input: subscription({ ...TRIAL, trial_ends_at: SINCE }),
        subscriber: `Your free trial ended on ${SINCE}: your first payment of 9.99 USDC may already have been taken.`,
        merchant: `The free trial ended on ${SINCE}: the first payment of 9.99 USDC is due, or was just taken. Read the subscription again to know.`,
        actions: ['subscriber:cancel'],
    },
    stopped_trial_over: {
        input: subscription({
            ...TRIAL,
            ...OVER,
            status: 'stopped',
            stop_reason: 'trial_over',
            trial_ends_at: SINCE,
        }),
        subscriber:
            "Stopped: your free trial was already over when you resumed this subscription from your wallet, so Mesub takes no payment for it. Subscribe again to come back: there is no new free trial, and 9.99 USDC is charged at once. If you are not coming back, cancel it, then close it to get your deposit back: until you cancel, the plan's owner could still charge it.",
        merchant:
            "Stopped: the subscriber resumed it from their wallet once the free trial was over, without signing new terms, so Mesub takes no payment for it. The subscription account stays open on chain, and you, as the plan's owner, could still pull from it, until the subscriber cancels it and the current period on chain ends. They can subscribe again, with no new free trial.",
        actions: ['subscriber:subscribe', 'subscriber:cancel'],
    },
    // Paid at day 7, cancelled at day 15, read past day 30: access to day 37.
    cancelled_no_resume: {
        input: subscription({
            status: 'cancelled',
            trial_ends_at: SINCE,
            next_charge_at: null,
            resume_until: null,
            closable_from: UNTIL,
        }),
        subscriber: `Cancelled: nothing more will be taken, and you keep access until ${UNTIL}. It can no longer be resumed. You can close it from ${UNTIL} to get your deposit back.`,
        merchant: `Cancelled: nothing more will be taken. Access runs until ${UNTIL}. The subscriber can no longer resume it, and can close it from ${UNTIL}.`,
        actions: [],
    },
    paused_trialing_over: {
        input: subscription({
            ...TRIAL,
            paused: true,
            ...OVER,
            trial_ends_at: SINCE,
        }),
        subscriber: `Paused by Acme. Your free trial ended on ${SINCE}: your first payment of 9.99 USDC may already have been taken.`,
        merchant: `Paused over your tier's subscriber limit. The free trial ended on ${SINCE}: the first payment of 9.99 USDC may have been taken before the pause. Move back up a tier to restart payments.`,
        actions: ['subscriber:cancel', 'merchant:upgrade'],
    },
    cancelled_after_stop: {
        input: subscription({
            status: 'cancelled',
            stop_reason: 'merchant',
            next_charge_at: null,
            closable_from: UNTIL,
        }),
        subscriber: `Acme stopped your subscription to Pro, and you cancelled it: Mesub will not charge you again. You keep access until ${UNTIL}. The plan's owner could still charge it until its current period on Solana ends. Close it after that, from ${UNTIL}, to get your deposit back.`,
        merchant: `You stopped this subscription, and the subscriber cancelled it: Mesub will not charge it again. Access ends on ${UNTIL}. You, as the plan's owner, could still pull from it until its current period on chain ends. The subscriber cannot resume it, and can subscribe again only if you let them back.`,
        actions: [],
    },
    ended_after_stop: {
        input: subscription({
            ...OVER,
            status: 'ended',
            end_reason: 'cancelled',
            stop_reason: 'merchant',
            closable: true,
        }),
        subscriber:
            'Acme stopped your subscription to Pro, and it has ended: nothing more will be charged.',
        merchant: 'Ended, after you stopped it.',
        actions: ['subscriber:close'],
    },
    stopped_by_merchant: {
        input: subscription({ status: 'stopped', stop_reason: 'merchant', next_charge_at: null }),
        subscriber: `Acme stopped your subscription to Pro: Mesub charges nothing more, but the plan's owner could still charge it until you cancel it. A cancel takes effect when the current period on Solana ends. You keep access until ${UNTIL}. Cancel it, then close it to get your deposit back.`,
        merchant: `You stopped this subscription: Mesub will not charge it again. Access ends on ${UNTIL}. The subscription account stays open on chain, and you, as the plan's owner, could still pull from it every period, until the subscriber cancels it and the current period on chain ends.`,
        actions: ['subscriber:cancel'],
    },
    purchase_lifetime: {
        input: bought({ status: 'none', ...NO_ROW }),
        subscriber: `${OWNS.subscriber} There is nothing more to pay.`,
        merchant: `${OWNS.merchant} They need no subscription.`,
        actions: [],
    },
    purchase_pass: {
        input: bought({ status: 'none', ...NO_ROW, access_until: PASS_END }),
        subscriber: `${OWNS_PASS.subscriber} It does not renew: subscribe if you want to keep access after that.`,
        merchant: `${OWNS_PASS.merchant} It does not renew on its own.`,
        actions: ['subscriber:subscribe'],
    },
    purchase_running: {
        input: bought({}),
        subscriber: `${OWNS.subscriber} Your subscription is still running too: your next payment of 9.99 USDC is on ${UNTIL}. Cancel it if you no longer need it.`,
        merchant: `${OWNS.merchant} Their subscription is still running too: the next payment of 9.99 USDC is on ${UNTIL}.`,
        actions: ['subscriber:cancel'],
    },
    purchase_no_charge: {
        input: bought({ next_charge_at: null }),
        subscriber: `${OWNS.subscriber} Your subscription is still open, and no payment is scheduled for it. Cancel it if you no longer need it.`,
        merchant: `${OWNS.merchant} Their subscription is still open, and no payment is scheduled for it.`,
        actions: ['subscriber:cancel'],
    },
    purchase_paused: {
        input: bought({ paused: true, payment_status: 'none', next_charge_at: null }),
        subscriber: `${OWNS.subscriber} Your subscription is paused by Acme: nothing is taken while it is, and payments start again if Acme unpauses it. Cancel it if you no longer need it.`,
        merchant: `${OWNS.merchant} Their subscription is paused: your project is over its tier's subscriber limit, so Mesub takes nothing from it. Move back up a tier to restart payments.`,
        actions: ['subscriber:cancel', 'merchant:upgrade'],
    },
    purchase_late: {
        input: bought({ ...LATE, late_reason: 'insufficient_balance', next_retry_at: RETRY }),
        subscriber: `${OWNS.subscriber} Your subscription has a late payment of 9.99 USDC, but this access does not depend on it. Mesub tries to take it again by itself on ${RETRY}. Cancel the subscription if you no longer need it. To keep it, make sure your wallet holds 9.99 USDC, then pay it now.`,
        merchant: `${OWNS.merchant} Their subscription has a late payment of 9.99 USDC, but this access does not depend on it. Mesub tries to take it again by itself on ${RETRY}.`,
        actions: ['subscriber:cancel', 'subscriber:retry', 'merchant:retry'],
    },
    purchase_late_unapproved: {
        input: bought({ ...LATE, late_reason: 'approval_revoked', next_retry_at: RETRY }),
        subscriber: `${OWNS.subscriber} Your subscription has a late payment of 9.99 USDC, which Mesub cannot take while your wallet does not approve Mesub. This access does not depend on it: cancel the subscription.`,
        merchant: `${OWNS.merchant} Their subscription has a late payment of 9.99 USDC, which no retry can take while their wallet does not approve Mesub. This access does not depend on it.`,
        actions: ['subscriber:cancel'],
    },
    purchase_stopped: {
        input: bought({ ...STOPPED, stop_reason: 'out_of_retries' }),
        subscriber: `${OWNS.subscriber} Your subscription has stopped, and Mesub takes nothing more for it. Its account stays open on your wallet, so the plan's owner could still charge it: cancel it, then close it to get your deposit back.`,
        merchant: `${OWNS.merchant} Their subscription has stopped: every retry of the missed payment failed, and Mesub takes nothing more for it. Its account stays open on chain, and you, as the plan's owner, could still pull from it, until they cancel it and the current period on chain ends.`,
        actions: ['subscriber:cancel'],
    },
    purchase_cancelled: {
        input: bought({ status: 'cancelled', next_charge_at: null, access_until: PASS_END }),
        subscriber: `${OWNS_PASS.subscriber} Your subscription is cancelled, and Mesub takes nothing more for it. You can resume it before ${UNTIL}.`,
        merchant: `${OWNS_PASS.merchant} Their subscription is cancelled, and Mesub takes nothing more for it. They can resume it before ${UNTIL}.`,
        actions: ['subscriber:resume'],
    },
    purchase_to_close: {
        input: bought({ status: 'cancelled', next_charge_at: null, closable_from: UNTIL }),
        subscriber: `${OWNS.subscriber} Mesub takes nothing more for your subscription. Close it from ${UNTIL} to get your deposit back.`,
        merchant: `${OWNS.merchant} Mesub takes nothing more for their subscription. They can close it from ${UNTIL} to get the deposit back.`,
        actions: [],
    },
} satisfies Record<Exclude<SituationKey, 'unknown'>, Case>;

describe('explain', () => {
    it('has a case for every situation of the table', () => {
        expect(Object.keys(CASES).sort()).toEqual(Object.keys(SITUATIONS).sort());
    });

    it.each(Object.entries(CASES))('reads %s, and fills its sentences', (key, c: Case) => {
        const explained = explain(c.input, { names: NAMES, now: NOW });

        expect(explained.key).toBe(key);
        expect(explained.subscriber).toBe(c.subscriber);
        expect(explained.merchant).toBe(c.merchant);
        expect(explained.actions.map((a) => `${a.by}:${a.action}`)).toEqual(c.actions);
        expect(explained.missing).toEqual([]);
        expect(explained.subscriber + explained.merchant).not.toMatch(/[{}[\]]/);
    });

    it('reads authority_closed, its name before Mesub-io/backend#476, as closed_elsewhere', () => {
        const before = subscription({ status: 'ended', end_reason: 'authority_closed', ...OVER });
        const now = subscription({ status: 'ended', end_reason: 'closed_elsewhere', ...OVER });

        expect(situationOf(before)).toBe('ended_authority_closed');
        expect(explain(before, { names: NAMES, now: NOW })).toEqual(
            explain(now, { names: NAMES, now: NOW }),
        );
    });

    describe('a blocked subscription', () => {
        const REASONS = [
            'mesub',
            'puller_not_allowed',
            'receiver_not_allowed',
            'receiver_account_missing',
            'receiver_account_frozen',
            'receiver_account_needs_memo',
            'receiver_account_confidential_only',
            'mint_gone',
            'mint_paused',
            'mint_transfer_hook',
        ] as const;

        it.each(REASONS)('reads %s as blocked once its access ended, never as ended', (reason) => {
            const over = blocked(reason, OVER);
            const explained = explain(over, { names: NAMES, now: NOW });

            expect(explained.key).toBe(`blocked_${reason}`);
            expect(explained.access).toBe('No access');
            expect(explained.subscriber).not.toContain('You keep access');
            expect(explained.merchant).not.toContain('Access ends on');
            expect(explained.missing).toEqual([]);
            expect(explained.subscriber + explained.merchant).not.toMatch(/[{}[\]]|  /);
        });

        it.each(REASONS.filter((reason) => reason !== 'mint_gone'))(
            'tells both that %s lifts with the first payment that goes through',
            (reason) => {
                const explained = explain(blocked(reason, OVER), { names: NAMES, now: NOW });

                expect(explained.subscriber).toMatch(
                    /Mesub keeps trying\. Access comes back on its own with the first payment that goes through\.$/,
                );
                expect(explained.merchant).toMatch(
                    /\. Access comes back with the first payment that goes through, with nothing for the subscriber to sign\.$/,
                );
            },
        );

        // The issuer's, not the merchant's: the merchant reads who lifts it.
        it.each(['mint_paused', 'mint_transfer_hook'])(
            "tells the merchant that %s is the issuer's to lift",
            (reason) => {
                const explained = explain(blocked(reason), { names: NAMES, now: NOW });

                expect(explained.merchant).toContain("by the plan's token: its issuer");
                expect(explained.merchant).not.toContain("by your plan's setup");
                expect(explained.subscriber).not.toContain('how the plan is set up');
            },
        );

        // The token is closed on chain: Mesub still tries, and no payment can ever land.
        it('never tells either one that access comes back on a gone token', () => {
            for (const input of [blocked('mint_gone'), blocked('mint_gone', OVER)]) {
                const explained = explain(input, { names: NAMES, now: NOW });

                for (const sentence of [explained.subscriber, explained.merchant]) {
                    expect(sentence).not.toMatch(/comes back with|keeps trying/);
                    expect(sentence.endsWith(` ${NEVER_BACK}`)).toBe(true);
                }
            }
        });

        it.each(REASONS)(
            'reads %s on a late one as blocked, whatever its late reason',
            (reason) => {
                for (const late_reason of [
                    'insufficient_balance',
                    'approval_revoked',
                    null,
                ] as const) {
                    const late = blocked(reason, { ...LATE, late_reason, next_retry_at: RETRY });

                    expect(situationOf(late)).toBe(`blocked_${reason}`);
                }
                // On Free too, where a late one has no access.
                const free = blocked(reason, { ...LATE, ...OVER, retry_deadline: DEADLINE });

                expect(situationOf(free)).toBe(`blocked_${reason}`);
            },
        );

        it('reads the same from an access answer and from a subscription', () => {
            for (const reason of REASONS) {
                const fields = { blocked_since: SINCE, blocked_reason: reason };

                expect(explain(answer(fields), { names: NAMES })).toEqual(
                    explain(subscription(fields), { names: NAMES }),
                );
            }
        });

        it('says the blame only where it lies', () => {
            const ours = explain(blocked('mesub'), { names: NAMES });
            const theirs = explain(blocked('puller_not_allowed'), { names: NAMES });

            expect(ours.subscriber).toContain("a problem on Mesub's side");
            expect(ours.merchant).toContain('nothing to fix on yours');
            expect(ours.merchant).not.toContain('setup');
            expect(theirs.subscriber).toContain('because of how the plan is set up');
            expect(theirs.subscriber).not.toContain("Mesub's side");
            expect(theirs.merchant).toContain("by your plan's setup");
            for (const { subscriber } of [ours, theirs]) {
                expect(subscriber).toContain('nothing for you to do or sign');
            }
        });

        it('offers the subscriber a cancel and nothing else, with no promise attached', () => {
            for (const reason of REASONS) {
                expect(explain(blocked(reason), { names: NAMES, now: NOW }).actions).toEqual([
                    {
                        by: 'subscriber',
                        action: 'cancel',
                        sdk: 'subscriptions.cancel',
                        route: 'POST /v1/subscriptions/:id/cancel',
                    },
                ]);
            }
        });

        it('leaves the date out of the merchant sentence when none is served', () => {
            const explained = explain(blocked('mesub', { blocked_since: null }), { names: NAMES });

            expect(explained.merchant).toMatch(/^Payments blocked by a problem on Mesub's side:/);
            expect(explained.missing).toEqual([]);
        });

        it('writes blocked_since with formatDate', () => {
            const explained = explain(blocked('mint_gone'), {
                names: NAMES,
                formatDate: (iso) => iso.slice(0, 10),
            });

            expect(explained.merchant).toContain('Payments blocked since 2026-10-04 by');
            expect(explained.merchant).toContain('Access ends on 2026-11-01.');
        });

        it('reads a reason newer than this release as unknown, with the access line', () => {
            const newer = blocked('fee_payer_asleep');

            expect(situationOf(newer)).toBe('unknown');
            expect(explain(newer).subscriber).toBe(`Access until ${UNTIL}`);
            expect(explain(blocked('toString')).key).toBe('unknown');
        });

        it.each([
            ['cancelled', { status: 'cancelled', next_charge_at: null }, 'cancelled_with_access'],
            ['stopped', { status: 'stopped', ...OVER }, 'stopped'],
            ['ended', { status: 'ended', end_reason: 'plan_ended', ...OVER }, 'ended_plan_ended'],
            ['pending', { status: 'pending', ...OVER }, 'pending'],
            ['paused', { paused: true, payment_status: 'none' }, 'paused'],
        ] as const)('ignores a reason left on a %s one, which is never blocked', (_, over, key) => {
            expect(situationOf(blocked('mesub', over))).toBe(key);
        });

        it('reads an answer without the fields, as an older SDK cached it, as not blocked', () => {
            const { blocked_since: _since, blocked_reason: _reason, ...older } = subscription();

            expect(situationOf(older as ServerSubscription)).toBe('active');
            expect(situationOf({ ...older, ...OVER } as ServerSubscription)).toBe(
                'ended_plan_ended',
            );
        });

        it('still reads a running one without access and without a block as its plan ended', () => {
            expect(situationOf(subscription(OVER))).toBe('ended_plan_ended');
            expect(situationOf(subscription({ ...LATE, ...OVER }))).toBe('ended_plan_ended');
        });
    });

    it('writes the access line beside every sentence', () => {
        expect(explain(subscription()).access).toBe(`Access until ${UNTIL}`);
        expect(explain(subscription({ status: 'stopped', ...OVER })).access).toBe('No access');
    });

    describe('on Free (a retry_deadline set)', () => {
        it.each([
            ['approval_revoked', 'It stops at'],
            ['authority_closed', 'It stops at'],
        ] as const)('says when %s stops by its deadline', (late_reason, stops) => {
            const free = subscription({ ...LATE, ...OVER, late_reason, retry_deadline: DEADLINE });

            expect(explain(free, { names: NAMES }).merchant).toContain(`${stops} ${DEADLINE}`);
            expect(explain(free, { names: NAMES }).missing).toEqual([]);
        });

        it("offers the retries by hand, the subscriber's and the merchant's, only until the deadline", () => {
            const free = subscription({
                ...LATE,
                ...OVER,
                late_reason: 'insufficient_balance',
                retry_deadline: DEADLINE,
            });
            const before = explain(free, { now: NOW }).actions;
            const after = explain(free, { now: new Date(DEADLINE) }).actions;

            expect(before).toContainEqual({
                by: 'subscriber',
                action: 'retry',
                sdk: 'subscriptions.retry',
                route: 'POST /v1/subscriptions/:id/retry',
                until: DEADLINE,
            });
            expect(before).toContainEqual({
                by: 'merchant',
                action: 'retry',
                route: 'POST /merchant/subscriptions/:id/retry',
                dashboard: true,
                until: DEADLINE,
            });
            expect(after.map((a) => `${a.by}:${a.action}`)).toEqual([
                'subscriber:add_funds',
                'subscriber:cancel',
            ]);
        });
    });

    it('offers resume until access_until only, with its confirmation', () => {
        const cancelled = subscription({ status: 'cancelled', next_charge_at: null });

        expect(explain(cancelled, { names: NAMES, now: NOW }).actions).toEqual([
            {
                by: 'subscriber',
                action: 'resume',
                sdk: 'subscriptions.resume',
                route: 'POST /v1/subscriptions/:id/resume',
                until: UNTIL,
                confirm: `Resume Pro? Nothing is taken now; your next payment of 9.99 USDC is on ${UNTIL}.`,
            },
        ]);
        expect(explain(cancelled, { now: new Date(UNTIL) }).actions).toEqual([]);
    });

    it.each([
        [subscription(), 'Cancel Pro? Nothing more will be taken, and you keep access until'],
        [
            subscription({ status: 'stopped', ...OVER }),
            'Cancel Pro? This subscription then gives no access, and Mesub will not collect the missed payment; you can close it once the current period ends.',
        ],
        [
            subscription({ status: 'cancelled', ...OVER, closable: true }),
            'Close Pro? This deletes its subscription account and returns its deposit to your wallet; you can then subscribe again.',
        ],
        [
            subscription({ status: 'ended', end_reason: 'plan_ended', ...OVER, closable: true }),
            'Close Pro? This deletes its subscription account and returns its deposit to your wallet.',
        ],
        [
            subscription({ status: 'cancelled', paused: true }),
            'Resume Pro? Nothing is taken now, and nothing will be until Acme unpauses it.',
        ],
    ])('gives the confirmation the action needs', (input, confirm) => {
        expect(explain(input, { names: NAMES, now: NOW }).actions[0]?.confirm).toContain(confirm);
    });

    // Between the end of a period and the payment of the next, Mesub still serves
    // access, and a cancel there leaves none.
    describe('a cancel once the period paid for is over', () => {
        const PERIOD_OVER =
            'Cancel Pro? The period you paid for has ended, so this subscription may stop giving access now. Nothing more is charged.';
        const TRIAL_OVER =
            'Cancel Pro? Your free trial has ended, so your first payment of 9.99 USDC may already have been taken. If it was, you keep access until the end of the period it paid for; if not, this subscription gives no more access.';
        const ENDED = '2026-10-05T11:59:00.000Z';
        /** As Mesub serves it then: the period behind, its end still the end of access. */
        const renewing = { current_period_end: ENDED, access_until: ENDED, next_charge_at: RETRY };
        const cancelOf = (input: Explainable, now = NOW) =>
            explain(input, { names: NAMES, now }).actions.find((each) => each.action === 'cancel');

        it('promises no access while the next payment is awaited, last period and pause included', () => {
            for (const over of [
                renewing,
                { ...renewing, next_charge_at: null },
                { ...renewing, next_charge_at: null, paused: true, payment_status: 'none' },
            ] as const) {
                expect(cancelOf(subscription(over))?.confirm).toBe(PERIOD_OVER);
                expect(cancelOf(answer({ ...over, source: 'subscription' }))?.confirm).toBe(
                    PERIOD_OVER,
                );
            }
        });

        it('goes by the clock, so an answer read before it promises nothing either', () => {
            const before = new Date(Date.parse(UNTIL) - 1);

            expect(cancelOf(subscription(), before)?.confirm).toContain('you keep access until');
            expect(cancelOf(subscription(), new Date(UNTIL))?.confirm).toBe(PERIOD_OVER);
        });

        it('says so on a blocked one, whose access runs past the period paid for', () => {
            const late = { current_period_end: SINCE };

            expect(cancelOf(blocked('mesub', late))?.confirm).toBe(PERIOD_OVER);
            expect(cancelOf(blocked('mint_gone', { ...LATE, ...late }))?.confirm).toBe(PERIOD_OVER);
            expect(cancelOf(blocked('mesub', { ...TRIAL, trial_ends_at: ENDED }))?.confirm).toBe(
                TRIAL_OVER,
            );
            // No access left to lose, or a trial that still runs: nothing to say.
            for (const over of [{ ...late, ...OVER }, TRIAL]) {
                expect(cancelOf(blocked('mesub', over))).toBeDefined();
                expect(cancelOf(blocked('mesub', over))?.confirm).toBeUndefined();
            }
        });

        it('never tells who keeps the access through a purchase that it stops', () => {
            const kept =
                'Cancel your subscription to Pro? Mesub takes nothing more for it, and you keep the access you bought.';

            for (const over of [
                { ...renewing, access_until: null },
                { ...TRIAL, trial_ends_at: ENDED, access_until: null },
                { current_period_end: ENDED, blocked_reason: 'mesub', blocked_since: SINCE },
            ] as const) {
                expect(cancelOf(bought(over))?.confirm).toBe(kept);
            }
        });
    });

    // `closable` and `closable_from` (Mesub-io/backend#402) decide the close.
    describe('closing', () => {
        const behind = { status: 'cancelled', payment_status: 'none', ...OVER } as const;
        const actionsOf = (input: Explainable) =>
            explain(input, { names: NAMES, now: NOW }).actions.map((each) => each.action);

        it('offers no close while Mesub says it is not closable, and dates it when it can', () => {
            const later = explain(
                subscription({ ...behind, closable: false, closable_from: UNTIL }),
                { names: NAMES, now: NOW },
            );

            expect(later.key).toBe('cancelled_no_access');
            expect(later.actions).toEqual([]);
            expect(later.subscriber).toContain(
                `you can close the subscription from ${UNTIL} to get your deposit back`,
            );
            expect(later.merchant).toContain(`The subscriber can close it from ${UNTIL}, and`);
        });

        it.each([
            ['cancelled_ended', { status: 'ended', end_reason: 'cancelled' }],
            ['ended_plan_removed', { status: 'ended', end_reason: 'plan_removed' }],
            ['stopped_authority_closed', { status: 'stopped', stop_reason: 'authority_closed' }],
        ] as const)('offers %s no close once Mesub says it cannot be', (key, fields) => {
            const input = subscription({ ...OVER, ...fields, closable: false });

            expect(situationOf(input)).toBe(key);
            expect(actionsOf(input)).not.toContain('close');
        });

        it('offers a stopped one the close once Mesub says it is closable', () => {
            const stopped = { status: 'stopped', payment_status: 'none', ...OVER } as const;

            expect(actionsOf(subscription(stopped))).toEqual(['cancel', 'subscribe']);
            expect(actionsOf(subscription({ ...stopped, closable: true }))).toEqual([
                'cancel',
                'subscribe',
                'close',
            ]);
        });

        it('offers the close on an answer cached by an older SDK, without closable', () => {
            const {
                closable: _,
                closable_from: __,
                ...older
            } = subscription({
                ...behind,
            });

            expect(actionsOf(older as ServerSubscription)).toEqual(['close']);
        });

        it('reads closable alike from an access answer', () => {
            const ended = { status: 'ended', end_reason: 'cancelled', ...OVER } as const;

            expect(actionsOf(answer({ ...ended, closable: true }))).toEqual(['close']);
            expect(actionsOf(answer({ ...ended, closable: false }))).toEqual([]);
        });
    });

    describe('a free trial', () => {
        const confirmOf = (input: Explainable) =>
            explain(input, { names: NAMES, now: NOW }).actions[0]?.confirm;

        it('says Mesub charges nothing before a cancel, and the first payment before a resume', () => {
            expect(confirmOf(subscription(TRIAL))).toBe(
                `Cancel Pro? Mesub will charge you nothing, and you keep access until ${UNTIL}.`,
            );
            expect(
                confirmOf(subscription({ ...TRIAL, status: 'cancelled', next_charge_at: null })),
            ).toBe(
                `Resume Pro? You pay nothing now; your first payment of 9.99 USDC is on ${UNTIL}.`,
            );
        });

        it('offers the resume of a cancelled one until its trial ends, never after', () => {
            const cancelled = subscription({
                ...TRIAL,
                status: 'cancelled',
                next_charge_at: null,
            });
            const at = (now: string) =>
                explain(cancelled, { names: NAMES, now: new Date(now) }).actions;

            expect(at(NOW.toISOString())).toMatchObject([{ action: 'resume', until: UNTIL }]);
            expect(at(UNTIL)).toMatchObject([{ action: 'subscribe' }]);
        });

        it('offers no way back after the merchant stopped it, closable or not', () => {
            for (const closable of [false, true]) {
                const { actions } = explain(
                    subscription({ ...OVER, status: 'stopped', stop_reason: 'merchant', closable }),
                    { names: NAMES },
                );
                const offered = actions.map((each) => each.action);

                expect(offered).toEqual(closable ? ['cancel', 'close'] : ['cancel']);
            }
        });

        // Cancelled for the deposit: `stop_reason` stays `merchant`.
        it.each([
            ['in its trial', TRIAL],
            ['after its trial', { ...TRIAL, ...OVER, trial_ends_at: SINCE }],
            ['in a paid period', {}],
            ['with no access left', OVER],
            ['paused', { paused: true }],
        ])('offers no way back once the merchant stopped it: cancelled %s', (_label, over) => {
            for (const closable of [false, true]) {
                for (const status of ['cancelled', 'ended'] as const) {
                    const fields = { ...over, status, stop_reason: 'merchant', closable } as const;
                    const { actions, subscriber } = explain(
                        subscription({
                            ...fields,
                            ...(status === 'ended' && { end_reason: 'cancelled' }),
                        }),
                        { names: NAMES, now: NOW },
                    );

                    expect(actions.map((each) => each.action)).toEqual(closable ? ['close'] : []);
                    expect(subscriber).not.toMatch(/resume|subscribe again/i);
                }
            }
        });

        it('says before a cancel that the plan owner could still charge a stopped one', () => {
            expect(confirmOf(subscription({ status: 'stopped', stop_reason: 'merchant' }))).toBe(
                "Cancel Pro? Mesub already charges nothing for it. The cancel takes effect when the current period on Solana ends: the plan's owner could still charge it until then. After that, you can close it to get your deposit back.",
            );
        });

        it('promises nothing free once the trial is over, whatever the status still reads', () => {
            const ended = { ...TRIAL, trial_ends_at: NOW.toISOString() };
            const reads = [
                ended,
                { ...ended, next_charge_at: null },
                { ...ended, next_charge_at: null, access_until: PLAN_END },
                { ...ended, paused: true },
            ].map((over) => explain(subscription(over), { names: NAMES, now: NOW }));

            for (const { actions } of reads) {
                expect(actions[0]).toMatchObject({
                    action: 'cancel',
                    confirm:
                        'Cancel Pro? Your free trial has ended, so your first payment of 9.99 USDC may already have been taken. If it was, you keep access until the end of the period it paid for; if not, this subscription gives no more access.',
                });
            }
            expect(reads.map(({ key }) => key)).toEqual([
                'trialing_over',
                'trialing_over',
                'trialing_over',
                'paused_trialing_over',
            ]);
            // The sentence and the confirmation say the same.
            for (const { subscriber, merchant } of reads) {
                expect(subscriber).toContain('may already have been taken');
                expect(subscriber + merchant).not.toMatch(/nothing|no payment/i);
            }
            // A moment before, the promise holds.
            const before = new Date(NOW.getTime() - 1);
            expect(explain(subscription(ended), { now: before }).key).toBe('trialing');
        });

        it('takes an answer alone, so that map can call it', () => {
            const over = subscription({ ...TRIAL, trial_ends_at: SINCE });

            expect([over, over].map(situationOf)).toEqual(['trialing_over', 'trialing_over']);
            expect(situationOf).toHaveLength(1);
        });

        it('never says a trial cancelled and over was not charged, only that Mesub took nothing', () => {
            const over = { ...TRIAL, ...OVER, status: 'cancelled', trial_ends_at: SINCE } as const;
            const { subscriber, merchant } = explain(subscription(over), { names: NAMES });

            expect(subscriber).toContain('Mesub took no payment');
            expect(merchant).toContain('Mesub took no payment');
            expect(subscriber + merchant).not.toMatch(/nothing (is|was|will be) charged/);
        });

        it('promises no new subscription before the close of one the merchant stopped', () => {
            const { actions } = explain(
                subscription({ status: 'stopped', stop_reason: 'merchant', closable: true }),
                { names: NAMES },
            );

            expect(actions.find((each) => each.action === 'close')?.confirm).toBe(
                'Close Pro? This deletes its subscription account and returns its deposit to your wallet.',
            );
        });

        it('reads the clock when no now is given', () => {
            const at = (ms: number) => new Date(Date.now() + ms).toISOString();

            expect(situationOf(subscription({ ...TRIAL, trial_ends_at: at(-60_000) }))).toBe(
                'trialing_over',
            );
            expect(
                situationOf(
                    subscription({
                        ...TRIAL,
                        trial_ends_at: at(60_000),
                        access_until: at(60_000),
                    }),
                ),
            ).toBe('trialing');
        });

        it('announces no first payment when the plan ends before the trial', () => {
            const ending = { ...TRIAL, access_until: PLAN_END, next_charge_at: null };

            expect(confirmOf(subscription({ ...ending, status: 'cancelled' }))).toBe(
                `Resume Pro? No payment will be taken: the plan ends on ${PLAN_END}, before your first payment.`,
            );
            // Even with a charge still dated: access stops at the plan's end.
            expect(
                explain(subscription({ ...ending, next_charge_at: UNTIL }), { now: NOW }).key,
            ).toBe('trialing_plan_ending');
        });

        it('writes its dates with formatDate', () => {
            const { subscriber } = explain(subscription(TRIAL), {
                names: NAMES,
                now: NOW,
                formatDate: (iso) => iso.slice(0, 10),
            });

            expect(subscriber).toContain('Free trial until 2026-11-01.');
        });

        it('keeps the usual sentences once it paid', () => {
            const paid = { trial_ends_at: SINCE };

            expect(situationOf(subscription(paid))).toBe('active');
            expect(situationOf(subscription({ ...paid, status: 'cancelled' }))).toBe(
                'cancelled_with_access',
            );
            expect(situationOf(subscription({ ...paid, status: 'cancelled', ...OVER }))).toBe(
                'cancelled_ended',
            );
        });

        // Paid at day 7, cancelled at day 33: access to day 37, its period on chain to day 60.
        it('says from when to close one paid after its trial, over before its period on chain', () => {
            const over = subscription({
                trial_ends_at: '2026-08-29T12:00:00.000Z',
                current_period_end: '2026-09-28T12:00:00.000Z',
                status: 'cancelled',
                ...OVER,
                resume_until: null,
                closable_from: UNTIL,
            });
            const { key, subscriber, merchant, actions } = explain(over, {
                names: NAMES,
                now: NOW,
            });

            expect(key).toBe('cancelled_ended');
            expect(subscriber).toBe(
                `This subscription has ended. Close it from ${UNTIL} to get your deposit back; you need to close it before subscribing to Pro again.`,
            );
            expect(merchant).toBe(
                `Ended by the subscriber's cancellation. Its subscription account stays open until the subscriber closes it, from ${UNTIL}, which they must do before subscribing again.`,
            );
            expect(actions).toEqual([]);
        });

        it('offers the close of a cancelled one once Mesub says it is closable', () => {
            const over = { ...TRIAL, ...OVER, status: 'cancelled' as const, closable: true };

            expect(
                explain(subscription(over), { names: NAMES }).actions.map((each) => each.action),
            ).toEqual(['subscribe', 'close']);
        });

        it('reads the trial of a checkout alike from an access answer', () => {
            const waiting = { status: 'pending', payment_status: 'none', ...OVER } as const;
            const read = (input: Explainable) => explain(input, { names: NAMES });

            expect(read(answer({ ...waiting, trial_days: 7 }))).toEqual(
                read(subscription({ ...waiting, trial_days: 7 })),
            );
            expect(situationOf(answer({ ...waiting, trial_days: 7 }))).toBe('pending_trial');
            expect(situationOf(answer(waiting))).toBe('pending');
        });

        it('reads a blocked one as blocked, and one past its plan end as ended', () => {
            expect(situationOf(blocked('mesub', TRIAL))).toBe('blocked_mesub');
            expect(situationOf(subscription({ ...TRIAL, ...OVER }))).toBe('ended_plan_ended');
        });

        it('says nothing of an access that is off', () => {
            const paused = explain(answer({ ...TRIAL, ...OVER, paused: true }), {
                names: NAMES,
                now: NOW,
            });
            const stopped = explain(
                subscription({ ...OVER, status: 'stopped', stop_reason: 'merchant' }),
                { names: NAMES },
            );

            for (const each of [paused, stopped]) {
                expect(each.access).toBe('No access');
                expect(each.subscriber + each.merchant).not.toMatch(/access (until|ends)/i);
                expect(each.missing).toEqual([]);
            }
            expect(paused.actions[0]?.confirm).toBe('Cancel Pro? Mesub will charge you nothing.');
        });

        it('reads an answer cached by an older SDK, without trial_ends_at, as before', () => {
            const { trial_ends_at: _, ...older } = answer({
                status: 'cancelled',
                current_period_end: null,
            });

            expect(situationOf(older as AccessAnswer)).toBe('cancelled_with_access');
        });
    });

    describe('the end of a resume (resume_until)', () => {
        const CASES_OF = [
            ['a paid one', { status: 'cancelled', next_charge_at: null }, 'cancelled_with_access'],
            ['a trial', { ...TRIAL, status: 'cancelled', next_charge_at: null }, 'cancelled_trial'],
            [
                'a paused one',
                { status: 'cancelled', paused: true, next_charge_at: null },
                'paused_cancelled',
            ],
        ] as const;
        /** The same row, as a subscription and as an access answer. */
        const both = (over: object) => [subscription(over), answer(over)];
        const read = (input: Explainable, now = NOW) => explain(input, { names: NAMES, now });

        it.each(CASES_OF)('says that date, not the one of the access: %s', (_label, over, key) => {
            for (const input of both({ ...over, resume_until: PLAN_END })) {
                const explained = read(input);

                expect(explained.key).toBe(key);
                expect(explained.actions).toMatchObject([{ action: 'resume', until: PLAN_END }]);
                expect(explained.subscriber).toContain(`access until ${UNTIL}`);
                expect(explained.subscriber.toLowerCase()).toContain(
                    `resume before ${PLAN_END.toLowerCase()}`,
                );
                expect(explained.missing).toEqual([]);
            }
        });

        it.each(CASES_OF)('past it, or null, says the access and no resume: %s', (_label, over) => {
            const inputs = [
                ...both({ ...over, resume_until: null }),
                ...both({ ...over, resume_until: NOW.toISOString() }),
            ];

            for (const input of inputs) {
                const { key, subscriber, actions } = read(input);

                expect(key).toBe('cancelled_no_resume');
                expect(actions).toEqual([]);
                expect(subscriber).toContain(`you keep access until ${UNTIL}`);
                expect(subscriber).not.toMatch(/resume before/i);
            }
        });

        it.each(CASES_OF)(
            'absent, resumes until the end of the access: %s',
            (_label, over, key) => {
                for (const input of both(over)) {
                    const explained = read(input);

                    expect(explained.key).toBe(key);
                    expect(explained.actions).toMatchObject([{ action: 'resume', until: UNTIL }]);
                    expect(explained.subscriber).toMatch(/resume before then/i);
                }
            },
        );

        it('changes nothing after the merchant stopped it', () => {
            const stopped = { status: 'cancelled', stop_reason: 'merchant', resume_until: null };

            for (const input of both(stopped)) {
                expect(read(input).key).toBe('cancelled_after_stop');
            }
        });
    });

    it('announces no payment after a resume when the plan ends before the next one', () => {
        const cancelled = { status: 'cancelled', next_charge_at: null } as const;
        const confirmOf = (access_until: string) =>
            explain(answer({ ...cancelled, access_until }), { names: NAMES, now: NOW }).actions[0]
                ?.confirm;

        expect(confirmOf(PLAN_END)).toBe(
            `Resume Pro? No payment will be taken: the plan ends on ${PLAN_END}, before your next payment.`,
        );
        expect(confirmOf(UNTIL)).toBe(
            `Resume Pro? Nothing is taken now; your next payment of 9.99 USDC is on ${UNTIL}.`,
        );
    });

    // Paused past the period it paid for, then cancelled: Mesub refuses the resume.
    it('promises no access nor resume on a paused one cancelled once its access was over', () => {
        const over = {
            ...OVER,
            status: 'cancelled',
            paused: true,
            payment_status: 'none',
        } as const;

        for (const input of [
            answer({ ...over, closable_from: UNTIL }),
            subscription({ ...over, closable_from: UNTIL }),
        ]) {
            const explained = explain(input, { names: NAMES, now: NOW });

            expect(explained.key).toBe('cancelled_no_resume');
            expect(explained.subscriber).toBe(
                `Cancelled: nothing more will be taken. It can no longer be resumed. You can close it from ${UNTIL} to get your deposit back.`,
            );
            expect(explained.actions).toEqual([]);
            expect(explained.missing).toEqual([]);
        }
    });

    describe('an access bought once (source purchase)', () => {
        const NONE = { ...OVER, payment_status: 'none' } as const;
        /** What Mesub serves of a subscription in each state, before the purchase is laid over it. */
        const ROWS: Record<string, Partial<AccessAnswer>> = {
            none: { status: 'none', ...NO_ROW },
            pending: { status: 'pending', ...NONE },
            failed: { status: 'failed', ...NONE },
            active: {},
            trialing: { ...TRIAL },
            'in its last period': { next_charge_at: null },
            paused: { paused: true, payment_status: 'none', next_charge_at: null },
            blocked: { blocked_reason: 'receiver_account_frozen', blocked_since: SINCE },
            'blocked for good': { blocked_reason: 'mint_gone', blocked_since: SINCE },
            late: { ...LATE, late_reason: 'insufficient_balance', next_retry_at: RETRY },
            'late on Free': { ...LATE, ...OVER, retry_deadline: DEADLINE },
            'late, approval gone': { ...LATE, late_reason: 'approval_revoked' },
            stopped: { ...STOPPED, stop_reason: 'out_of_retries' },
            'stopped for good': { ...STOPPED, stop_reason: 'authority_closed', closable: true },
            'stopped by the merchant': { ...STOPPED, stop_reason: 'merchant' },
            cancelled: { status: 'cancelled', next_charge_at: null },
            'cancelled while late': { status: 'cancelled', ...NONE, closable_from: UNTIL },
            'cancelled after a stop': { status: 'cancelled', ...NONE, stop_reason: 'merchant' },
            'cancelled and over': {
                status: 'ended',
                end_reason: 'cancelled',
                ...NONE,
                closable: true,
            },
            closed: { status: 'ended', end_reason: 'closed', ...NONE },
            'closed elsewhere': { status: 'ended', end_reason: 'closed_elsewhere', ...NONE },
            'ended with its plan': { status: 'ended', end_reason: 'plan_ended', ...NONE },
            'removed with its plan': { status: 'ended', end_reason: 'plan_removed', ...NONE },
            superseded: { status: 'superseded', ...NONE },
        };
        const read = (input: AccessAnswer) => explain(input, { names: NAMES, now: NOW });

        it.each(Object.entries(ROWS))('says it before a subscription %s', (_label, row) => {
            for (const [owns, line, access_until] of [
                [OWNS, 'Lifetime access', null],
                [OWNS_PASS, `Access until ${PASS_END}`, PASS_END],
            ] as const) {
                const { key, subscriber, merchant, access, actions, missing } = read(
                    bought({ ...row, access_until }),
                );
                const said = `${subscriber} ${merchant} ${actions.map((a) => a.confirm).join(' ')}`;

                expect(key).not.toBe('unknown');
                expect(access).toBe(line);
                expect(subscriber.startsWith(`${owns.subscriber} `)).toBe(true);
                expect(merchant.startsWith(`${owns.merchant} `)).toBe(true);
                expect(missing).toEqual([]);
                expect(said).not.toMatch(/[{}[\]]/);
                // Nobody who keeps the access reads that they lost it, or will.
                expect(said).not.toMatch(
                    /not subscribed|no subscription to|access (is|has|ends|comes|runs)|no access/i,
                );
            }
        });

        it('never offers for life what Mesub refuses, or what they own already', () => {
            for (const [label, row] of Object.entries(ROWS)) {
                const offered = read(bought(row)).actions.map((each) => each.action);

                // `lifetime_access_held`, on a create, a transaction and a submit.
                for (const action of ['subscribe', 'transaction', 'submit', 'resume']) {
                    expect(offered, label).not.toContain(action);
                }
            }
        });

        it('offers a resume by the dates of the subscription, never by those of the pass', () => {
            const pass = {
                status: 'cancelled',
                next_charge_at: null,
                access_until: PASS_END,
            } as const;
            const resumeOf = (over: Partial<AccessAnswer>) =>
                read(bought({ ...pass, ...over })).actions.find((each) => each.action === 'resume');

            expect(resumeOf({})).toMatchObject({
                until: UNTIL,
                confirm: `Resume your subscription to Pro? Nothing is taken now; your next payment of 9.99 USDC is on ${UNTIL}, unless the plan ends before.`,
            });
            expect(resumeOf({ resume_until: PLAN_END })).toMatchObject({ until: PLAN_END });
            // Refused by Mesub: behind on a payment, its period over, or its resume.
            expect(resumeOf({ payment_status: 'none' })).toBeUndefined();
            expect(resumeOf({ current_period_end: SINCE })).toBeUndefined();
            expect(resumeOf({ resume_until: null })).toBeUndefined();
            expect(resumeOf({ paused: true })).toBeUndefined();
        });

        it('says before a cancel that the purchase stays, dated for a pass only', () => {
            const confirmOf = (over: Partial<AccessAnswer>) =>
                read(bought(over)).actions.find((each) => each.action === 'cancel')?.confirm;

            expect(confirmOf({})).toBe(
                'Cancel your subscription to Pro? Mesub takes nothing more for it, and you keep the access you bought.',
            );
            expect(confirmOf({ access_until: PASS_END })).toBe(
                `Cancel your subscription to Pro? Mesub takes nothing more for it, and you keep the access you bought until ${PASS_END}.`,
            );
        });

        it('announces to both the retry Mesub makes by itself, and none when none is scheduled', () => {
            const late = { ...LATE, late_reason: 'insufficient_balance' } as const;
            const told = (over: Partial<AccessAnswer>) => {
                const { subscriber, merchant } = read(bought({ ...late, ...over }));

                return [subscriber, merchant].map((said) =>
                    /Mesub tries .*? on [^ ]+Z\./.exec(said),
                );
            };
            const retry = `Mesub tries to take it again by itself on ${RETRY}.`;

            expect(told({ next_retry_at: RETRY }).map((each) => each?.[0])).toEqual([retry, retry]);
            expect(told({ late_reason: null, next_retry_at: RETRY })[0]?.[0]).toBe(retry);
            // On Free, but for a retry by hand that runs; and once the plan ends first.
            expect(told({ retry_deadline: DEADLINE })).toEqual([null, null]);
            expect(told({ retry_deadline: DEADLINE, next_retry_at: RETRY })[0]?.[0]).toBe(retry);
            expect(told({})).toEqual([null, null]);
            // Every retry fails while the approval is gone: no date to announce.
            expect(told({ late_reason: 'approval_revoked', next_retry_at: RETRY })).toEqual([
                null,
                null,
            ]);
        });

        it("says the plan's owner could still charge one cancelled in a period nobody paid", () => {
            const cancelled = {
                status: 'cancelled',
                next_charge_at: null,
                closable_from: UNTIL,
            } as const;
            const behind = {
                ...cancelled,
                payment_status: 'none',
                current_period_end: SINCE,
            } as const;
            const { subscriber, merchant } = read(bought(behind));

            expect(subscriber).toBe(
                `${OWNS.subscriber} Mesub takes nothing more for your subscription. The plan's owner could still charge it until ${UNTIL}. Close it from ${UNTIL} to get your deposit back.`,
            );
            expect(merchant).toBe(
                `${OWNS.merchant} Mesub takes nothing more for their subscription. You, as the plan's owner, could still pull from it until ${UNTIL}. They can close it from ${UNTIL} to get the deposit back.`,
            );
            // In a free trial, nothing was paid either: said before the resume too.
            const trial = read(
                bought({
                    ...cancelled,
                    ...TRIAL,
                    status: 'cancelled',
                    resume_until: UNTIL,
                    access_until: PASS_END,
                }),
            );
            expect(trial.key).toBe('purchase_cancelled');
            expect(trial.subscriber).toContain(
                `owner could still charge it until ${UNTIL}. You can`,
            );
            // Paid for the period it was cancelled in, or over: no charge is possible.
            for (const over of [cancelled, { ...behind, closable: true, closable_from: null }]) {
                expect(read(bought(over)).subscriber).not.toContain('could still charge');
            }
        });

        it('keeps what to fix on a blocked one, without a word on an access to lose', () => {
            const { subscriber, merchant } = read(
                bought({ blocked_reason: 'receiver_account_frozen', blocked_since: SINCE }),
            );

            expect(subscriber).toMatch(
                /there is nothing for you to do or sign, and Mesub keeps trying\.$/,
            );
            expect(merchant).toMatch(
                /ask the token's issuer to unfreeze that account; Mesub keeps trying\.$/,
            );
        });

        it('reads the subscription when it is what grants the access, or when nothing does', () => {
            expect(situationOf(answer({ source: 'subscription' }))).toBe('active');
            expect(situationOf(answer({ source: null, status: 'none', ...OVER }))).toBe('none');
            // A pass that ended grants nothing: Mesub serves `source` null.
            expect(situationOf({ ...bought({ status: 'none' }), access: false })).toBe('none');
        });

        it('reads a reason newer than this release as unknown, with its access line', () => {
            const explained = read(bought({ ...STOPPED, stop_reason: 'newer' as never }));

            expect(explained).toMatchObject({ key: 'unknown', subscriber: 'Lifetime access' });
        });
    });

    describe('a stopped subscription', () => {
        const stopped = { status: 'stopped', payment_status: 'none', ...OVER } as const;

        it.each([
            ['out_of_retries', 'Stopped: every retry of the missed payment failed. Mesub takes'],
            [
                'retry_deadline_passed',
                'Stopped: the last day to pay the missed payment passed. Mesub takes',
            ],
            [null, 'Stopped. Mesub takes'],
        ] as const)('says why it stopped on %s', (stop_reason, merchant) => {
            const explained = explain(subscription({ ...stopped, stop_reason }), { names: NAMES });

            expect(explained.key).toBe('stopped');
            expect(explained.merchant.startsWith(merchant)).toBe(true);
            expect(explained.missing).toEqual([]);
        });

        // Today it proposed to subscribe again, which Mesub cannot do over it.
        it('never offers a comeback once the authority closed for good, only the close', () => {
            const explained = explain(
                subscription({ ...stopped, stop_reason: 'authority_closed', closable: true }),
                { names: NAMES },
            );

            expect(explained.key).toBe('stopped_authority_closed');
            expect(explained.actions).toEqual([
                {
                    by: 'subscriber',
                    action: 'close',
                    sdk: 'subscriptions.close',
                    route: 'POST /v1/subscriptions/:id/close',
                    confirm:
                        'Close Pro? This deletes its subscription account and returns its deposit to your wallet; you can then subscribe again.',
                },
            ]);
        });

        it('reads a stop reason newer than this release as unknown', () => {
            const explained = explain(
                subscription({ ...stopped, stop_reason: 'plan_owner_said_so' as never }),
            );

            expect(explained.key).toBe('unknown');
            expect(explained.actions).toEqual([]);
        });

        it('takes a stop reason named like an object key for none it knows', () => {
            expect(
                situationOf(subscription({ ...stopped, stop_reason: 'toString' as never })),
            ).toBe('unknown');
        });
    });

    it('names the plan by its slug, and keeps a placeholder nothing filled', () => {
        const explained = explain(subscription());
        const none = explain(answer({ status: 'none', ...OVER }));

        expect(explained.subscriber).toBe(`Active. Your next payment of {amount} is on ${UNTIL}.`);
        expect(explained.missing).toEqual(['amount']);
        expect(none.subscriber).toBe('You are not subscribed to pro.');
        expect(none.missing).toEqual([]);
    });

    it('writes dates with formatDate when given', () => {
        const explained = explain(subscription(), {
            names: NAMES,
            formatDate: (iso) => iso.slice(0, 10),
        });

        expect(explained.subscriber).toBe(
            'Active. Your next payment of 9.99 USDC is on 2026-11-01.',
        );
        expect(explained.access).toBe('Access until 2026-11-01');
    });

    describe('reads an answer of /v1/access and a subscription alike', () => {
        it('the same situation from both', () => {
            const late = {
                ...LATE,
                late_reason: 'insufficient_balance',
                next_retry_at: RETRY,
            } as const;
            const fromAnswer = explain(answer(late), { names: NAMES });
            const fromSubscription = explain(subscription(late), { names: NAMES });

            expect(fromAnswer.key).toBe('unpaid_insufficient_balance_retries');
            expect(fromAnswer.subscriber).toBe(fromSubscription.subscriber);
        });

        it('leaves out the retry count, which only a subscription carries', () => {
            const late = {
                ...LATE,
                late_reason: 'insufficient_balance',
                next_retry_at: RETRY,
            } as const;

            expect(explain(answer(late), { names: NAMES }).merchant).toContain(
                `Retry on ${RETRY}, or sooner by hand`,
            );
            expect(explain(answer(late), { names: NAMES }).missing).toEqual([]);
        });

        it('leaves out cancelled_at, which only an answer carries', () => {
            const cancelled = subscription({ status: 'cancelled', next_charge_at: null });

            expect(explain(cancelled).merchant).toBe(
                `Cancelled: access runs until ${UNTIL}, and nothing more will be taken.`,
            );
        });

        it('reads an answer cached by an older SDK, without paused or retry_deadline', () => {
            const old = answer({
                ...LATE,
                late_reason: 'insufficient_balance',
                next_retry_at: RETRY,
            }) as Partial<AccessAnswer>;
            delete old.paused;
            delete old.retry_deadline;

            expect(explain(old as AccessAnswer).key).toBe('unpaid_insufficient_balance_retries');
        });
    });

    describe('on a plan with an end', () => {
        it('never announces a payment once no charge is ahead', () => {
            const last = explain(answer({ next_charge_at: null, access_until: PLAN_END }), {
                names: NAMES,
            });

            expect(last.key).toBe('active_last_period');
            expect(last.subscriber + last.merchant).not.toMatch(/next payment/i);
            expect(last.access).toBe(`Access until ${PLAN_END}`);
            expect(last.missing).toEqual([]);
        });

        it.each([['approval_revoked'], ['authority_closed'], [null]] as const)(
            'reads a late one no retry is ahead for as its last period (%s)',
            (reason) => {
                const late = { ...LATE, late_reason: reason, access_until: PLAN_END } as const;

                expect(situationOf(answer(late))).toBe('unpaid_last_period');
                expect(situationOf(subscription(late))).toBe('unpaid_last_period');
            },
        );

        it('keeps a late one with a retry ahead as it was', () => {
            const late = {
                ...LATE,
                late_reason: 'insufficient_balance',
                next_retry_at: RETRY,
                access_until: PLAN_END,
            } as const;

            expect(situationOf(answer(late))).toBe('unpaid_insufficient_balance_retries');
        });

        // The minutes between the plan's end and the job that ends the row.
        it.each([
            ['active', { status: 'active' }],
            ['unpaid', { ...LATE, late_reason: 'insufficient_balance' }],
        ] as const)('reads %s with no access as ended, never as paying', (_, over) => {
            const explained = explain(answer({ ...over, ...OVER }), { names: NAMES });

            expect(explained.key).toBe('ended_plan_ended');
            expect(explained.subscriber).toBe(
                'Pro reached its end date, so your subscription has ended and nothing more will be taken.',
            );
            expect(explained.access).toBe('No access');
            expect(explained.actions).toEqual([]);
            expect(situationOf(subscription({ ...over, ...OVER }))).toBe('ended_plan_ended');
        });

        it('reads a paid up cancellation the end cut short as ended, not as behind', () => {
            const cut = subscription({ status: 'cancelled', ...OVER });

            expect(situationOf(cut)).toBe('cancelled_ended');
            expect(explain(cut, { names: NAMES }).subscriber).not.toMatch(/missed/);
        });

        it('keeps a late Free one, whose access is off before any end, as it was', () => {
            const free = answer({
                ...LATE,
                ...OVER,
                late_reason: 'insufficient_balance',
                retry_deadline: PLAN_END,
            });

            expect(situationOf(free)).toBe('unpaid_insufficient_balance_free');
        });

        // Late on a tier that retries, then moved down to Free: the retry is still dated.
        it('keeps a late one without access as late while a retry is dated', () => {
            const late = { ...LATE, ...OVER, late_reason: 'insufficient_balance' } as const;

            expect(situationOf(answer({ ...late, next_retry_at: RETRY }))).toBe(
                'unpaid_insufficient_balance_retries',
            );
        });

        it('keeps an answer with no date at all as active', () => {
            expect(situationOf(answer({ next_charge_at: null, access_until: null }))).toBe(
                'active',
            );
        });
    });

    describe('never throws on what this release does not know', () => {
        it.each([
            ['a status', { status: 'frozen' }],
            ['an end reason', { status: 'ended', end_reason: 'merged', ...OVER }],
            ['a late reason', { ...LATE, late_reason: 'frozen_account' }],
            ['a paused status', { status: 'frozen', paused: true }],
        ])('reads %s it does not know as unknown, with the access line', (_, over) => {
            const input = subscription(over as unknown as Partial<ServerSubscription>);
            const explained = explain(input, { names: NAMES });
            const line = input.access ? `Access until ${UNTIL}` : 'No access';

            expect(explained).toEqual({
                key: 'unknown',
                subscriber: line,
                merchant: line,
                access: line,
                actions: [],
                missing: [],
            });
        });

        it('does not take a reason named like an object key for one it knows', () => {
            const input = subscription({
                status: 'ended',
                end_reason: 'toString' as never,
                ...OVER,
            });

            expect(explain(input).key).toBe('unknown');
        });
    });
});

describe('@mesub/node/situations', () => {
    it('exports what the root exports', () => {
        expect(browser.explain).toBe(explain);
        expect(browser.SITUATIONS).toBe(SITUATIONS);
    });

    // A page loads it: nothing of Node, and no code of the client, may come with it.
    it('imports types only', () => {
        const source = readFileSync(new URL('../src/situations.ts', import.meta.url), 'utf8');
        const imports = source.match(/^import .*$/gm) ?? [];

        expect(imports.length).toBeGreaterThan(0);
        for (const line of imports) expect(line).toMatch(/^import type /);
        expect(source).not.toMatch(/\brequire\(|\bprocess\.|\bBuffer\b|node:/);
    });
});
