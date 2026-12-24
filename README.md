# @mesub/node

Server-side SDK for [Mesub](https://mesub.io), recurring payments on Solana.

Mesub runs the billing: it holds no funds, pulls each period on the merchant's
behalf, retries, and keeps the record of every attempt. This package is the
part that lives on your servers. It answers **does this customer have access
to this plan?** on every request, and opens subscriptions for your front to
have the wallet sign.

**[Read the docs](https://docs.mesub.io)** for the walkthroughs. This page is
the short version and the reference of the options.

[![npm](https://img.shields.io/npm/v/@mesub/node)](https://www.npmjs.com/package/@mesub/node)

> **Status: early, 0.x.** The API may still change between minor versions:
> `npm update` takes patches (0.1.x), a new minor (0.2.0) takes
> `npm install @mesub/node@latest`. See the
> [board](https://github.com/orgs/Mesub-io/projects/4) for what is next.

## Install

```sh
npm install @mesub/node
```

Node 22 or later. No runtime dependency. Every release is built by GitHub
Actions from a tagged commit and published with a provenance statement:
`npm audit signatures` verifies it.

### Upgrading from 0.1.x to 0.2.0

0.2.0 reads one-time purchases and any event type Mesub adds later. Upgrade
before your project sells its first purchase: 0.1.7 throws `unexpected` on
`events.list()`, `events.retrieve` and webhook verification once a
`purchase.paid` is among the events. For TypeScript users, `event.data` is
the subscription or the purchase until you narrow on `event.type`, and
`event.type` is a string, a newer type being typed too (`UnknownEvent`). What
to change: [CHANGELOG](CHANGELOG.md#upgrading-from-01x).

## How it fits

Your subscribers get no Mesub account. You keep your own login and your own
UI; your server talks to Mesub with the API key, through this package, and
your pages only have the wallet sign. See
[How it works](https://docs.mesub.io/docs/how-it-works).
[The Solana Subscriptions program, explained](https://mesub.io/guides/solana-subscriptions-program)
says what the program does on chain and what it leaves to whoever runs a plan.

| Where                | What                                                                             |
| -------------------- | -------------------------------------------------------------------------------- |
| Your server's `.env` | `MESUB_API_KEY=SUB_...`, the API key, from your dashboard. Read by this package. |
| Your server's `.env` | With webhooks: `MESUB_WEBHOOK_SECRET=whsec_...`, the endpoint's signing secret.  |
| Your pages           | Nothing. No key ever goes to the browser.                                        |

## Gate a route

Your own login says who the user is; Mesub says whether they have access.

```ts
import { Mesub } from '@mesub/node';

const mesub = new Mesub(); // reads MESUB_API_KEY

// Your login sets req.user: declare it once. With Passport, add these fields to Express.User.
declare global {
    namespace Express {
        interface Request {
            user?: { id: string; email?: string };
        }
    }
}

app.get('/api/analytics', yourLogin, async (req, res) => {
    const user = req.user!; // yourLogin answers 401 when nobody is signed in
    if (!(await mesub.hasAccess({ external_id: user.id }, 'pro'))) {
        res.status(402).json({ error: 'The Pro plan is needed.' });
        return;
    }
    res.json(buildAnalytics(user));
});
```

Called like this, `hasAccess` has no time budget: it waits out the client's
timeout and retries, and a 429's `Retry-After` twice, so a rate limit can hold
the route for about two minutes. The guards do the same in one line, within
`guardTimeout` (2 s by default), and answer the refusals themselves (401
nobody signed in, 402 no access, 503 Mesub could not answer about a customer it
never saw):

```ts
// Express
import type { Request } from 'express';
import { requirePlan } from '@mesub/node/express';

const customer = (req: Request) => (req.user ? { external_id: req.user.id } : null);
app.get('/api/analytics', yourLogin, requirePlan('pro', { client: mesub, customer }), handler);
```

```ts
// Next, app/api/analytics/route.ts
import { withMesub } from '@mesub/node/next';
import { mesub } from '@/lib/mesub'; // export const mesub = new Mesub();

export const GET = withMesub(async (request, held) => Response.json(await analytics(held)), {
    plan: 'pro',
    client: mesub,
    customer: async (request) => {
        const session = await yourSession(request);
        return session ? { external_id: session.userId } : null;
    },
});
```

```ts
// Nest
import { Controller, Get, UseGuards } from '@nestjs/common';
import { MesubAccess, type MesubRequest, RequirePlan } from '@mesub/node/nest';
import { mesub } from './mesub'; // export const mesub = new Mesub();

interface AuthedRequest extends MesubRequest {
    user?: { id: string };
}

@Controller('analytics')
@UseGuards(
    YourAuthGuard,
    RequirePlan<AuthedRequest>('pro', {
        client: mesub,
        customer: (req) => (req.user ? { external_id: req.user.id } : null),
    }),
)
export class AnalyticsController {
    @Get()
    list(@MesubAccess() mesub: MesubAccess) {
        return buildAnalytics(mesub.customer);
    }
}
```

Give every guard, the widget routes and your webhook the same client, as
`client: mesub`: the cache is the client's, and a guard given none makes its
own, which your webhook cannot clear.

> **`customer` must come from a session you verified**, never from the request
> itself. A guard reading `req.query.wallet` lets in anyone who types a
> subscriber's address.

A customer is named by exactly one of `external_id` (your own id for them,
[the one to use](#always-send-external_id) when they have an account with you),
`wallet` or `email`. A guard takes one plan, a list of up to three, or a
function of the request. `access` returns the whole answer for a screen, and
`accessList` every plan a customer has anything on.

The answer's `source` says what grants access: `subscription`, or
`purchase` for a paid one-time purchase of the plan, null without access.
A lifetime purchase has `access: true` and `access_until: null`. Older
answers carry no `source`, and a source this release does not know is
handed back as served, like any field it does not name.

A guard reads `access`, never `status`. Access runs past `access_until`
while the renewal goes through, a couple of minutes when nothing is in its
way; never past it on a blocked subscription, nor past a plan's end. On a plan
with an end date (`ends_at` on the plan) `access_until` is never later than
that end: nobody has access past it, the last period being charged in full
all the same. In that last period the
answer has no `next_charge_at`, and a late one no `next_retry_at`, since no
pull is left to run. For a few minutes past the end, `status` can still read
`active` or `unpaid` with `access: false`, until Mesub ends the subscription
(`ended`, `end_reason: 'plan_ended'`).

A charge can also fail for a reason that is not your customer's. The answer
then carries `blocked_since` and `blocked_reason`, both null otherwise:
`mesub` for a cause on Mesub's side, or your plan's own setup by name,
`puller_not_allowed`, `receiver_not_allowed`, `receiver_account_missing`,
`receiver_account_frozen`, `receiver_account_needs_memo` (the receiving token
account requires a memo on every payment in, which Mesub's charges do not
carry: turn it off or choose another receiving wallet),
`receiver_account_confidential_only` (it takes confidential transfers only:
allow plain ones or choose another receiving wallet) or `mint_gone`. Two are
the token issuer's to lift, not yours: `mint_paused` (the issuer paused the
token) and `mint_transfer_hook` (the issuer made its transfers run a program
Mesub does not support yet; otherwise, create a plan with another token).
`status` and `payment_status` do not move for it and Mesub keeps trying; `access` ends at `access_until` if nothing
is collected by then, and comes back with the first charge that goes through,
nothing to sign. On `mint_gone` no charge can go through again, so access does
not come back.

Everything else, the answer's fields, the errors, who to ask about:
[Check access](https://docs.mesub.io/docs/access). What each status means:
[Lifecycle](https://docs.mesub.io/docs/lifecycle).

## When Mesub does not answer

`hasAccess` and the guards do not lock out a paying subscriber for an outage,
nor let a stranger in: they serve the last answer they knew for that customer
and plan, for up to 24 hours (`maxStaleMs`), and `false` or a 503 for one they
never saw. An answer with no charge or retry ahead (cancelled, parked, or in
a plan's last period) stops at its `access_until`; one with a renewal ahead
keeps the fallback, as it was likely paid while Mesub was down. A blocked one
(`blocked_since`) stops at its `access_until` whatever is ahead, as Mesub
does: its retries say nothing of a payment.
`access` throws instead. A guard never holds a request longer than
`guardTimeout`, 2 s by default, a cache store that hangs included: a read not
answered in the first quarter of it is a miss, Mesub is asked with the rest,
and no answer waits for a write. Its 503 carries
the `Retry-After` Mesub sent, 30 s when it sent none. A bad key or an unknown
plan always throws: a broken integration is never read as "not subscribed".

## Show your plans

```ts
const plans = await mesub.plans.list(); // sorted by slug
const pro = await mesub.plans.retrieve('pro');
// pro.amount_display "9.99", pro.symbol "USDC", pro.period_hours 720, pro.available
// pro.token { symbol: "USDC", name: "USD Coin", logo_url, verified: true }, pro.amount_usd "9.99"
```

`available` is false on a plan that is ending and when your project is full:
show "Subscribe" only when it is true. `ends_at` is when a plan ends, null
for one with no end. Nothing is cached.

`symbol` is set only for a mint Mesub vouches for (USDC, USDT, PYUSD).
`token` is what Mesub resolved for any mint: its symbol, name and logo, and
`verified`, true for a vouched mint or one Jupiter marks verified. A symbol is
free text on chain and a fake "USDC" is a known scam: show an unverified token
as unverified and keep `mint` visible. `amount_usd` is the plan's amount in
dollars at the latest price Mesub knows, a decimal string to show beside the
amount, null when it knows none. An attempt's `amount_usd` is priced when it
was attempted, null until then.

## Sell once: offers and checkout links

From 0.2.0. An offer is something sold once, a lifetime access or a pass of so many days,
at a fixed price. It grants the slug of an access, which `access`, `hasAccess`
and the guards answer for, as they do for a plan: one guard covers both.

```ts
const offer = await mesub.offers.create({
    name: 'Pro lifetime',
    access: 'pro', // or new_access: { name: 'Pro' }
    token: 'USDC', // or mint
    amount: '200000000', // 200 USDC, in the token's smallest unit
    access_kind: 'lifetime', // or 'pass' with access_days
});

// One customer's link, on Mesub's checkout page: no Mesub account for them.
const { url, purchase } = await mesub.offers.checkout(offer.id, {
    external_id: user.id, // the access goes to them, whatever wallet pays
    email: user.email, // where the receipt goes; alone, it names the customer
    success_url: 'https://example.com/thanks', // optional
    cancel_url: 'https://example.com/pricing', // optional
});
// Send the customer to `url`.
```

The link never expires, and shows neither the external id nor the email: a
purchase left unpaid 30 minutes expires, and the link opens a fresh one. Once
paid, Mesub mails the buyer a receipt when it knows their email, and your
Owner and Admins a new-sale mail; neither can be turned off.
Asked again for the same customer, `checkout` answers their open purchase
with a new link. Name the customer by `external_id`, or by `email` alone for
one you know by email only (their purchases are then those carrying that email
and no `external_id`); neither throws `invalid_request`, apiCode
`customer_required`. A lifetime offer they already paid throws `conflict`,
apiCode `offer_already_paid`. A pass may be bought again, and stacks: it runs
from the end of their pass of the same access still running, and
`access_until` is that stacked end. A customer holding the access for life,
through any offer of it, cannot buy a pass or another lifetime of it:
`conflict`, apiCode `lifetime_already_held`. Your tier caps the paid
purchases, every offer together: past it, `conflict`, apiCode
`purchase_cap_reached`, until the project moves up a tier. When you change an
offer's price or token, a customer's open purchase opened before is not
reused: `checkout` opens a new one at the new terms.

`offers.list({ access })`, `offers.retrieve(id)`, `offers.update(id, { amount,
... })` (never the payout address; `access`, another access to grant, only
while nobody paid the offer, else `conflict`, apiCode `offer_access_fixed`:
merge the accesses instead), `offers.archive(id)`
(it sells nothing more, paid purchases keep their access) and
`offers.activate(id)` (a stopped or archived offer on sale again, every check
of a new offer run again; one that stops with its plans, in an access with no
live plan: `conflict`, `offer_plans_stopped`) manage them. Your
tier caps the active offers: over it, `forbidden`, `offer_cap_reached`. An
offer's `available` says whether a buyer can pay it now: active, and your
project under the paid purchases its tier allows. Its `logo_url`, set in the
dashboard, is shown at checkout before the project's.

An offer pays your team wallet, or a `payout_address` that wallet approved as
a payee (else `conflict`, `receiver_approval_required`), and never another:
create a new offer to pay elsewhere. It goes on sale only if that wallet has
an account for its token: `conflict`, `receiver_account_missing` (open it from
the dashboard), `receiver_account_frozen` or
`receiver_account_confidential_only` otherwise, on `create` and `activate`
alike. `activate` refuses an offer whose payout is no longer approved with
`receiver_approval_required`.

A plan declines into offers along its ladder: `plans.offerVariants('pro')`
answers the rungs, passes prefilled from the plan's price, and
`plans.createOffers('pro', { variants })` creates up to three, all or none.
`accesses.list()` and `accesses.retrieve(slug)` read each access with the
plans and offers that grant it, and its `aliases`, the slugs of the accesses
merged into it, which still answer for it.

What was bought, `purchases.list` and `purchases.retrieve(id)`:

```ts
// Paid ones only unless `status` says otherwise ('open', 'expired' or 'all').
const { data, has_more } = await mesub.purchases.list({
    external_id: user.id, // one customer's; or email, offer, access, from, to
    limit: 20, // 1 to 100; the next page with starting_after: data.at(-1).id
});
```

Newest first: a paid one by when it was paid, any other by when it was opened.
Each carries the offer's name, the token, and `amount_usd`, what it was worth
when paid. An id your project lacks throws `not_found`, `purchase_not_found`.

Writes are sent once, never retried; reads retry as every read does. Nothing
is cached. A Mesub without offers answers `not_found`.

## Subscribe from your server

Three steps, with the wallet in the middle. The API key never leaves your
server.

```ts
// 1. On your server: Mesub reserves it and builds what the wallet signs.
const { subscription, transaction, terms, costs } = await mesub.subscriptions.create({
    plan: 'pro',
    wallet, // the wallet that signs and pays
    external_id: user.id, // always, when they have an account with you: see below
    email, // optional: where their notices go
});

// 2. In your pages: the wallet signs terms.message, then the transaction,
//    without sending it, before terms.expires_at.

// 3. On your server: Mesub co-signs, sends, and waits for the chain.
const { subscription: now, reason } = await mesub.subscriptions.submit(subscription.id, {
    transaction: signedTransaction,
    terms_signature,
});
if (now.access) {
    // it landed: grant the plan
}
```

`costs` says what leaves the wallet in SOL, in lamports. When Mesub pays the
network fee, that is "0", and `costs.token_fee` is what the wallet pays back
for it in the plan's token, beside the first payment: show it with the price.
When Mesub would have paid and does not (too many failed transactions today,
the Solana deposits it holds, a plan ending within minutes), the transaction
is built for the wallet to pay in SOL, and `sponsor_declined` says why:
`{ reason, message }`, `reason` such as `org_failed` or `plan_ending`. It is
for your code and logs; absent otherwise.

`submit` waits for the chain: up to 130 s by default, which `{ timeout, budget }`
lower for a serverless function. When no answer says what became of it, it
throws a `MesubSubmitError`: read the subscription back with `retrieve` before
creating a new one, since the wallet may have paid. A 503 `unavailable` (too
many submits waiting on your project) says nothing was signed or sent: `submit`
sends the same request again after its `Retry-After`, and past its replays
throws it as is, `retryable`, with `retryAfter`.

### Always send `external_id`

`external_id` lets you find the same customer whatever wallet they pay with,
and keeps one you [stopped](#stop-a-subscriber-and-let-them-back) from
subscribing again with another wallet. Mesub sees only wallets: without it,
another wallet is another customer.

It is your own id for the customer, from a session you verified. Send it with
every checkout when they have an account with you, always the same one:

- **Not their email**: it can change, and the customer is lost with it.
- **Never a fixed value in your code**: all your customers would be the same
  person. One who pays would open the plan to all, and stopping one would keep
  them all out.

It also does two things on another wallet of theirs. A plan's own free trial is
given to them once: without it, once per wallet. And while a payment of theirs
waits for its confirmation, a second checkout is refused with
`network_unavailable`, about 40 seconds at most, so they cannot pay twice. For
a customer with no account, leave it out.

### Sign in time

A transaction lives about half a minute, the terms five:
`transaction_expires_at` says when it should run out, an estimate that errs
early. Have the terms signed first, then ask for the transaction when the
wallet is ready, and after a submit refused with `transaction_expired`:

```ts
const fresh = await mesub.subscriptions.transaction(subscription.id);
// fresh.terms.message is the text the wallet signed: its signature is still good.
// Another text is new terms: have the wallet sign them too.
```

It answers what `create` answers for the same subscription, reserves nothing,
and is refused with `not_awaiting_signature` once the subscription is signed
or expired. Always sign the transaction of the last call.

Two more fields of `create` are your server's to decide, never the browser's:

```ts
await mesub.subscriptions.create({ plan: 'pro', wallet, trial_days: 14 }); // 0 for no free trial
await mesub.subscriptions.create({ plan: 'pro', wallet, reopen: true }); // one you stopped
```

Without `trial_days`, a new subscriber gets the plan's own trial, once per
wallet. A length you ask for, 730 days at most, is given again to a wallet that
closed its subscription, so ask for it once per customer. It is refused with
`trial_not_available` over a stopped subscription the wallet comes back to:
leave it out there. `reopen` lets back a customer you stopped, with this
checkout; to let them come back from your page, call
[`reopen(id)`](#stop-a-subscriber-and-let-them-back) first. When what they
held is not over, the answer has `no_charge_until`: the transaction pays
nothing, and Mesub charges nothing before that date. Say so on your page in
place of a payment. It is null on any other checkout, and absent from an older
Mesub.

A wallet that holds a subscription to the plan made without Mesub is refused
with `transaction_refused`: it cancels and closes that one first.

A `submit` or a confirm that settled nothing answers the subscription with a
`reason`, a sentence for a person, and a `reason_code` for your code
(`transaction_expired`, `nothing_landed`, ...): branch on `reason_code`, and
keep a default branch, since Mesub adds codes. Four come with free trials and
customers you let back:

- `trial_unverified`, on a `submit`: it landed, and Mesub could not read yet
  when the trial started. Send the same submit again in a moment.
- `return_unverified`, on a `submit`: a customer you let back landed, and Mesub
  could not read its dates yet. They must not pay again: send the same submit
  again in a moment.
- `resume_undated`, on a resume near the end of the trial: Mesub does not know
  yet whether it landed in time, and checks again on its own.
- `trial_over`, on a resume too late: Mesub charges nothing, and your customer
  subscribes again to come back.

The signing code, what `create` answers, the refusals:
[Subscribe from your server](https://docs.mesub.io/docs/subscribe).

## Cancel, resume, close, pay now, and payments

Each action is two calls from your server with the wallet in between: your
server builds a transaction, the subscription's own wallet signs and sends it,
your server confirms with the signature.

| To                                          | Build        | Confirm                            |
| ------------------------------------------- | ------------ | ---------------------------------- |
| stop the renewals of a running one          | `cancel(id)` | `confirmCancel(id, { signature })` |
| take a cancellation back before its end     | `resume(id)` | `confirmResume(id, { signature })` |
| close one that is over, and end it for good | `close(id)`  | `confirmClose(id, { signature })`  |

When Mesub paid the subscription's Solana deposit, it pays the network fee of
these transactions too, for any client, and the build answers
`signs_first: 'wallet'` (read any truthy value the same). Handle it wherever
you call these: the wallet signs the transaction without sending it
(`signTransaction`), and your server hands it to
`submitCancel(id, { transaction })`, `submitResume` or `submitClose` instead
of confirming it. Mesub sends it and answers as the confirm does. A wallet
with no SOL can do it; one that sends it itself sees it fail. Without
`signs_first`, sign, send and confirm as above.

Each build says who pays its fee (`fee_paid_by`) and who paid the deposit
and gets it back (`deposit: { paid_by, comes_back_to }`), as every
subscription does once confirmed. Say "your deposit comes back" on
`comes_back_to: 'wallet'`, or when no `deposit` is served (an older Mesub,
where the wallet paid every one): Mesub gets back a deposit it paid, and any
other holder is not the wallet. A `deposit` of null means Mesub knows no
payer: promise the deposit to no one. A resume Mesub
pays for costs the wallet a network fee in the plan's token: its build
carries it as `token_fee`, to show before the wallet signs.

Whether `close` can work now is on every subscription and access answer:
`closable`, and `closable_from`, the date it can when not yet (null when no
date is known: a running one is cancelled first). A subscription stopped
because the wallet closed its approval for good (`stop_reason`
`authority_closed`) can be closed at once, and cannot come back. An access
answer names its subscription in `subscription_id`, so you can act on it
without listing first.

A late payment is paid now in one call, with nothing to sign: `retry(id)`,
shown to your customer as "Pay now". Mesub answers the subscription, still
`unpaid`: the outcome comes with the pull, as the `subscription.renewed` or
`subscription.payment_failed` webhook. It refuses with an `apiCode` when paying
cannot succeed, so no retry is spent for nothing: `insufficient_balance` (top
up first), `retry_cannot_succeed` (the wallet no longer approves it, its token
account is frozen, or its authority is closed), `retry_too_soon` (`retryAfter`
says when). Two refusals are `retryable`: `subscription_changed` (two retries
met, or a pull moved it on) and, on Free, `pull_running` (a pull runs now).
Read the subscription back before you ask again. A 503 (`unavailable`, the
charge could not be queued, or `network_unavailable`) changed nothing, and
`retryAfter` says when to ask again. Sent once, never retried.

### Stop a subscriber, and let them back

You stop a subscriber yourself with `stop`, with nothing to sign. You always
say when their access ends: `now`, or at `period_end`, when the period they
paid for or their free trial is over.

```ts
const { subscription, cut } = await mesub.subscriptions.stop(id, { access: 'now' });
// cut { kind: 'paid', from, until }: the days it took, to refund if you wish; null for none
```

Mesub charges nothing more and refunds nothing. Neither their wallet nor the
same `external_id` subscribes to the plan again (`stopped_by_merchant`), once
cancelled or closed neither, until you let them. Asked again, it answers the
same, and only brings the end of the access forward. It is refused with
`pull_running` while the subscription is being charged, 10 minutes at most:
nothing was written, and `retryAfter` says when to ask again. A checkout they
signed just before stays `pending` until Solana says whether it landed: it is
then stopped, with the days it paid for, or it expires. Until the subscriber
cancels on Solana, the wallet that owns the plan could still charge the
subscription.

You let them back with `reopen`, on your server:

```ts
app.post('/admin/subscriptions/:id/reopen', yourAdminLogin, async (req, res) => {
    const { reopened } = await mesub.subscriptions.reopen(req.params.id);
    res.json({ reopened }); // over how many subscriptions they may come back; 0 once they are back
});
```

It charges nothing and starts nothing: the customer then subscribes again by
themselves, from the widget or your own page, as anybody else. Until they do,
the subscription you stopped has a `reopened_at`. When what they held is not
over, they go on with it and pay nothing at the signature (`no_charge_until`).
It lifts every stop that keeps them out of that plan, on their wallet and on
the same `external_id`, and none of another plan; stop them again, and they are
kept out again. It is refused with `subscription_not_stopped` when you did not
stop that subscription, or when its customer came back over it already.

### Read its state and its payments

```ts
await mesub.subscriptions.retrieve(id);
await mesub.subscriptions.list({ external_id: user.id }); // { data, has_more }
const { data, paid } = await mesub.subscriptions.attempts(id); // its charges, and the total paid
```

`listAll` and `allAttempts` walk every page. The steps, the refusals and what
an attempt carries: [Manage from your server](https://docs.mesub.io/docs/manage).

## Show a subscription's situation

`explain` turns an access answer or a subscription into the words Mesub uses
everywhere: one sentence for the subscriber, one for you, the access line,
and what each of you can do now. Show these rather than your own: a late
payment the wallet cannot fix by adding funds reads differently from one it
can.

```ts
import { explain } from '@mesub/node'; // or '@mesub/node/situations' in a page

const answer = await mesub.access({ external_id: user.id }, 'pro');
const { key, subscriber, access, actions } = explain(answer, {
    names: { plan: 'Pro', merchant: 'Acme', amount: '9.99 USDC', token: 'USDC' },
});
// key "unpaid_approval_revoked"
// subscriber "Mesub could not take your payment of 9.99 USDC: your wallet no longer approves it (...)"
// access "No access"
// actions [{ by: 'subscriber', action: 'cancel', sdk: 'subscriptions.cancel', confirm: 'Cancel Pro? ...' }]
```

`names` fills what neither answer carries; a placeholder left without a value
stays as `{amount}` and is listed in `missing`. Dates are written as Mesub
serves them, in ISO 8601, unless you pass `formatDate`. A status or a reason
newer than this release gives `key: 'unknown'` and the access line, never an
error. A blocked subscription has its own keys, `blocked_mesub` and one per
cause (`blocked_puller_not_allowed`, ..., `blocked_mint_paused`): the
subscriber reads that nothing is theirs to do, you read what to fix, or who
lifts it when the token's issuer does.

When a one-time purchase grants the access (`source: 'purchase'`), both
sentences start with it, "You have lifetime access to Pro." or "You have access
to Pro until (date), with a pass.", then say what the subscription does, if
there is one: still charging, late, stopped, to close. The access line reads
"Lifetime access" for a purchase that never ends. `explain` never offers to
subscribe to someone who bought it for life, which Mesub refuses. Pass it the
answer of `access`, not the subscription, for a customer who may have bought:
a subscription does not know what its customer bought.

`close` is offered only while Mesub says the subscription is `closable`, and
the sentence names `closable_from` when it can be closed later. A
subscription stopped for good (`stop_reason` `authority_closed`) reads
`stopped_authority_closed`: no comeback, only the close.
`@mesub/node/situations` imports nothing of Node, so your pages can use
it too; `SITUATIONS` is the whole table, with `PURCHASE_LINES`.

## Routes for the React widget

[`@mesub/react`](https://github.com/Mesub-io/react-sdk) is optional. It never
talks to Mesub: it calls your server, on routes this package mounts in one
line.

`@mesub/react` 0.2.x works with the routes of `@mesub/node` 0.2.0 and later.
Free trials need `@mesub/react` 0.2.0 and `@mesub/node` 0.3.0.

```ts
// Express, after your own login. Under Nest on Express: the same app.use in main.ts.
import { mesubRoutes } from '@mesub/node/express';

app.use(
    '/api/mesub',
    yourLogin,
    mesubRoutes({
        client: mesub,
        customer: (req) => (req.user ? { external_id: req.user.id } : null),
        email: (req) => req.user?.email,
    }),
);
```

```ts
// Next, app/api/mesub/[...mesub]/route.ts
import { mesubRouteHandlers } from '@mesub/node/next';

export const { GET, POST } = mesubRouteHandlers({
    client: mesub,
    customer: async (request) => {
        const session = await yourSession(request);
        return session ? { external_id: session.userId } : null;
    },
});
```

`customer` names who subscribes: always return an
[`external_id`](#always-send-external_id) when they have an account with you.

Nest on Fastify can use `RequirePlan`, not these routes: they read an Express
request, and every call answers a 500 there.

`trialDays` gives a new subscription another free trial than the plan's, from
your server only: a length sent by the browser is never read.

```ts
mesubRoutes({
    client: mesub,
    customer: (req) => (req.user ? { external_id: req.user.id } : null),
    trialDays: (req) => (req.user?.invited ? 14 : undefined), // undefined: the plan's own
});
```

**Never answer a length for everybody, as `trialDays: () => 14` does.** A
customer who closed their subscription would get another trial each time, and
one who comes back over a stopped subscription could not subscribe at all
(`trial_not_available`). Answer it for new customers only, and undefined for
the others.

**A customer you stopped cannot subscribe from the widget until you let them.**
The routes answer them `stopped_by_merchant`, and never let anybody back
themselves. Call `reopen` from your server first, then the widget works for
them as for anybody else:

```ts
await mesub.subscriptions.reopen(subscriptionId); // your decision, on your server
// They open the widget again and subscribe. No option of the routes to set.
```

Every subscription created is tied to the customer your function returns,
whatever the browser sends; one that is not theirs answers 404. `plans:
['pro', 'team']` keeps the widget to those plans. The browser never gets your
API key, nor the email and the id you gave Mesub.

| Route                                                        | What it does                                |
| ------------------------------------------------------------ | ------------------------------------------- |
| `GET /plans/:slug`                                           | The plan to show. Public.                   |
| `GET /subscriptions`                                         | The customer's subscriptions, 500 at most.  |
| `GET /subscriptions/:id`                                     | One of them, with its payments.             |
| `POST /subscriptions`                                        | Prepares one: terms and a transaction.      |
| `POST /subscriptions/:id/transaction`                        | A fresh transaction for it, and its terms.  |
| `POST /subscriptions/:id/submit`                             | Sends what the wallet signed.               |
| `POST /subscriptions/:id/retry`                              | Pay now: queues the missed charge.          |
| `POST /subscriptions/:id/cancel`, `/resume`, `/close`        | The transaction the wallet signs and sends. |
| `POST /subscriptions/:id/cancel/confirm`, and the two others | Confirms it with its signature.             |
| `POST /subscriptions/:id/cancel/submit`, and the two others  | Sends it, signed only, when Mesub pays.     |
| `GET /offers/:id`                                            | The offer to show. Public.                  |
| `POST /offers/:id/checkout`                                  | The customer's checkout link: `{ url }`.    |
| `GET /purchases`                                             | The customer's paid purchases, 500 at most. |

`GET /plans/:slug` is public, so the routes answer it from your project's
plan list, kept in memory for 60 seconds: one call to Mesub a minute at most,
whatever the slugs asked, and a slug you do not have costs none. A change to a
plan shows there within a minute. `GET /offers/:id` reads the offer list the
same way; an archived offer answers 404, a stopped one `available: false`, as
does an active one once your project took the paid purchases its tier allows.
The project's name and logo come from `mesub.project()`, read as rarely; an
offer's own logo comes first.

Offers sell to a customer named by `external_id`, or by `email` alone: the
checkout then names them by that email, and their purchases are those carrying
it and no `external_id`. One named by wallet gets `400 external_id_required`
from the checkout and the purchases.
`offers: ['offer_id']` keeps the widget to those offers, and `successUrl` and
`cancelUrl`, a string or `(req) => ...`, say where the checkout sends the
customer back:

```ts
mesubRoutes({
    customer: (req) => (req.user ? { external_id: req.user.id } : null),
    email: (req) => req.user?.email, // the receipt
    successUrl: 'https://example.com/thanks',
    cancelUrl: (req) => `https://example.com${req.get('x-page') ?? '/'}`,
});
```

`mesub.plans.list` and `mesub.plans.retrieve`
themselves are never cached.

A refusal is `{ error: { code, message } }`. A 401 always means nobody is
signed in on your site. Mesub refusing your API key (missing, wrong or
rotated) is thrown to your framework, which logs it and answers 500, never
handed to the browser as a 401. The widget's side:
[React widget](https://docs.mesub.io/docs/react).

Under Express, `requirePlan` and `mesubRoutes` hand such an error to
`next(err)`, and Express's own handler answers an error's `status`. So one
Mesub answered with a 4xx (a refused key, an unknown plan) reaches your error
handler as a `MesubError` with the same `code` and `apiCode` and a `status`
of 500, the original, with Mesub's status, as its `cause`: with no error
handler of yours, Express answers 500.

## Webhooks

Mesub posts an event to your endpoint when a subscription changes, signed the
[Standard Webhooks](https://www.standardwebhooks.com) way. Verify the raw body,
never one a JSON parser read and wrote again:

```ts
import { MesubError } from '@mesub/node';

app.post('/webhooks/mesub', express.raw({ type: 'application/json' }), async (req, res) => {
    let event;
    try {
        event = await mesub.webhooks.verify(req.body, req.headers);
    } catch (error) {
        if (!(error instanceof MesubError)) throw error;
        // Not Mesub's, or not now: refuse it.
        if (error.code === 'invalid_webhook') return res.status(400).end();
        // Mesub signed it, but this release cannot read it: update @mesub/node.
        console.error(error);
        return res.status(500).end();
    }

    if (event.test) return res.status(200).end(); // sent from the dashboard
    if (await alreadyHandled(event.delivery_id)) return res.status(200).end();
    // event.type, event.data (the subscription, or the purchase), event.detail
    res.status(200).end();
});
```

In a Next route handler: `await verifyWebhook(await request.text(),
request.headers)`.

Answer 400 only for `invalid_webhook`. An `unexpected` error is a body Mesub
signed that this release cannot read (an event of a type it knows, of another
shape): log it, and answer a 5xx. Mesub then
retries the same body for 3 days, so the event still gets through once you
update `@mesub/node`; a 2xx would lose it. After 3 days of failures, Mesub
disables the endpoint.

To rotate the signing secret, regenerate it on the endpoint's dashboard page
with an overlap (24 hours, rather than stopping it now): the old secret keeps signing beside the new
one until the overlap ends. Every delivery in that window carries two
signatures in `webhook-signature`, space separated, the new secret's first,
and `verify` accepts it when any one matches. `verify` takes one secret, so
there is nothing to hold twice: the old secret keeps verifying until you
deploy the new one as `MESUB_WEBHOOK_SECRET` (or `webhookSecret`), and the new
one verifies from then on. Deploy it before the overlap ends and no delivery
fails. Regenerated with no overlap, the old secret stops at once: deliveries
fail verification until the new secret is deployed, and Mesub retries each
for about 3 days.

`event.delivery_id` is the `webhook-id` header: one per event and per
endpoint, the same on every retry and resend. Drop a delivery you already
handled by it. `event.id` is the event's own, the same for every endpoint:
deduplicate on it across endpoints, and read the event again with
`events.retrieve(event.id)`. Deliveries can arrive out of order: `event.sequence`
numbers one subscription's events 1, 2, 3..., two events of one change
included. Apply them by `sequence`, and skip one lower than the last you
applied for that subscription. An event without `sequence` (written before
Mesub numbered events, or one it could not number) cannot be placed: read the
subscription now with `subscriptions.retrieve` or `access` rather than
applying its `data`.

`event.data` is the subscription as it stood right after the change, however
late the delivery; `event.detail` says what the event is about. A body Mesub
wrote before this shape, and retries as it was sent, is handed back in the
same shape: its detail at the top, and `id`, `network` and `api_version` null.

A one-time purchase sends `purchase.paid` (never its expiry). Its `data` is
the purchase, not a subscription: narrow on `event.type` before reading it.
`data.slug` is the access it grants,
`data.external_id` your customer, `data.access_until` the end of a pass (null
for a lifetime). No `detail`, no `sequence`. `verify` drops the access answers
cached for the buyer on that slug.

```ts
switch (event.type) {
    case 'purchase.paid':
        await grant(event.data.external_id, event.data.slug, event.data.access_until);
        break;
    default:
    // A type newer than this release: its `data` may be neither.
}
```

An event of a type newer than this release (one Mesub added since) is handed
back, never thrown, by `verify`, `events.list` and `events.retrieve`: its id,
type, date, network and version checked, its `data` and `detail` as Mesub
sent them, unchecked, whatever their shape. It is typed `UnknownEvent`
(`UnknownWebhookEvent` from `verify`), `type` a string, `data` and `detail`
`never`: a `case` on a known type keeps that type's `data`, and the default
branch reads nothing from them by mistake. To keep one, widen it first,
`const raw: unknown = event.data`. Update `@mesub/node` to have it typed.
`verify` drops cached access answers for it only when its type starts with
`subscription.` and its `data` names a plan and a customer.

A body sent from the dashboard carries `test: true`, on a made-up subscription
(`sub_test`, `user_123`), whatever its `type`. Change nothing for it: `verify`
keeps the access cache as it is.

A cancellation reaching its end reads `ended` from its `access_until` on. Once
the access events are on, its `subscription.access_revoked` comes at the
expiry, then `subscription.ended` with `end_reason: 'cancelled'` (in `data`
and `detail`) and `detail.changed_at` (the expiry), usually within half an hour. Closing it later
sends `subscription.ended` again, `end_reason: 'closed'`: one subscription can
end twice, so key what you do on `end_reason`, not on the event alone.

`subscription.created` carries `detail.first_payment`, `{ amount, mint,
signature }` of the first payment, or null when Mesub recorded none (a period
paid only in part, which the next charge collects); absent on older events.

`subscription.paused` and `subscription.unpaused` (with the access events)
say a seat was parked because the project holds more subscribers than its tier
allows, and brought back: `data.paused` true or false, the status unchanged.
A parked seat keeps access to the end of its paid period; its
`subscription.access_revoked` comes then, and an `access_granted` follows an
unpause when access had ended.

A `subscription.renewed` can come late, on
a subscription that is no longer `active`. Its `detail.amount_received` is what
the receiver got, `amount` less the fee a Token-2022 mint withholds: book
revenue from it. Null when Mesub does not know it. The events, their bodies and how to
test: [Webhooks](https://docs.mesub.io/docs/webhooks).

`subscription.renewal_upcoming` comes once per period, in its last quarter and
three days before the charge at most. Its detail says whether the wallet, as
Mesub just read it, can pay: a reading, not a promise.

```ts
if (event.type === 'subscription.renewal_upcoming' && !event.detail.can_pay) {
    // renewal_issue: 'balance' (add funds) or 'authority' (the approval is gone)
    await remind(event.data.external_id, event.detail.renewal_issue);
}
```

It changes no access, so `verify` leaves the access cache as it is for it.

### The access cache

`verify` drops what this client cached for the customer of the event, and no
other client's: give your guards the same one (`client: mesub`), or a stop
reaches them up to 5 minutes later. The next check then asks Mesub: under the
plan's slug, and under every access slug this client answered for, since a
guard may ask an access that groups several plans while the event names one.

One case is left, on a store several processes share: the one that takes a
webhook has not answered for that access slug yet. It guards nothing, or it
just started, as a serverless function often has. It then drops the answer
under the plan's slug alone, and the others keep a yes for up to 5 minutes, and
a no for up to 10 seconds; if Mesub is down meanwhile, the yes serves the
outage fallback, for up to `maxStaleMs` (24 hours). To leave no such case,
guard the plans' own slugs, which every subscription event names:
`requirePlan(['pro-monthly', 'pro-yearly'], ...)`. Taking the webhooks in a
process that also guards helps, except right after it starts.

### Drive access from the access events

`subscription.access_granted` and `subscription.access_revoked` are sent
exactly when the access a subscription grants changes, whatever made it
change, a date passing included: the first access, a payment that gives it
back, the end of a cancellation, of a paid period or of the plan. One event
per change, never two; a renewal paid on time, or a resume while the period
runs, sends neither. Keep your customer's access from these two alone; the
other events say why.

**They are off until Mesub turns them on**: Mesub is not sending them yet. Until then,
`hasAccess` (or the guards) stays the way to know, and the other events say
what changed.

```ts
switch (event.type) {
    case 'subscription.access_granted':
    case 'subscription.access_revoked': {
        const { id, access, external_id } = event.data;
        if (event.sequence === undefined) {
            // Cannot be placed: read the state now.
            await setAccess(id, external_id, (await mesub.subscriptions.retrieve(id)).access);
            break;
        }
        // Apply only what is newer than the last event applied for it.
        if (event.sequence <= ((await lastSequence(id)) ?? 0)) break;
        await setAccess(id, external_id, access, event.sequence);
        break;
    }
    // The other events say why: payment_failed, stopped, cancelled...
}
```

**Keep it per subscription, never one yes or no per customer.** A customer who
comes back before their days are over changes subscription and keeps their
access. Mesub then sends two events with the same `detail.changed_at`:
`access_revoked` for the subscription they leave, and `access_granted` for the
one that takes its place. They come in no set order, and `sequence` orders the
events of one subscription only. With one yes or no per customer, an
`access_revoked` that arrives last cuts somebody who has access. Two ways are
right:

- as above, `setAccess` keeps one line per subscription (`event.data.id`), and
  the customer has access while one of their lines says so;
- or ask again, which is what the SDK does: `verify` drops the answers cached
  for that customer on both events, and the next `hasAccess` asks Mesub.

```ts
case 'subscription.access_granted':
case 'subscription.access_revoked': {
    const { external_id, plan } = event.data;
    if (external_id && plan) {
        await setCustomerAccess(external_id, plan, await mesub.hasAccess({ external_id }, plan));
    }
    break;
}
```

`data.access` is true on `access_granted`, false on `access_revoked`.
`event.detail.changed_at` is when access changed: a date that passed with
nothing else happening is that date to the millisecond, even when the event
was written a few seconds later, its `created_at`. `detail.blocked_reason` says
whether charges were held when access changed (`data.blocked_reason`'s words,
null when not). `detail.access_until` is, on `access_revoked`, the date access
ended (null for a stop or a close), and on `access_granted`, for a held
subscription, the date access ends unless a charge lands (null otherwise).
On `access_revoked`, `detail.still_has_access` says whether a paid purchase
of the same access (a lifetime, or a pass still running) keeps the customer's
access all the same, `detail.source` then `purchase`: check it before cutting
a customer who also bought. All are absent on events written before Mesub
added them. `verify` drops the access answers cached for the customer on both.

### Catch up on missed events

Mesub keeps the last 30 days of events, each the very body its webhooks
carried. Read them after an endpoint was down or turned off:

```ts
const { data, has_more, available_since } = await mesub.events.list({
    type: 'subscription.payment_failed', // optional
    subscription: id, // optional
    limit: 100, // 1 to 100, 25 by default
});
for (const event of data) await handle(event); // the same shape as a webhook's, any type

const one = await mesub.events.retrieve(eventId); // the id a webhook body carried
```

Newest first, and within one millisecond by `sequence`, highest first; page
with `starting_after` set to the last id. Events before
`available_since` are not served. An event can appear a moment after its
`created_at`, so when polling, page on until `created_at` is a minute older
than the newest you held, and skip the ids you have seen.

## Errors

Every failure is a `MesubError` with a `status` (the HTTP status, or `null`)
and a stable `code` to branch on:

| `code`            | Meaning                                                                 |
| ----------------- | ----------------------------------------------------------------------- |
| `invalid_request` | 400, e.g. a wallet that is not an address                               |
| `unauthorized`    | 401, an API key Mesub never issued                                      |
| `forbidden`       | 403, e.g. signed terms that expired                                     |
| `plan_not_found`  | 404, no plan of yours under that slug                                   |
| `not_found`       | any other 404 Mesub answered, e.g. an unknown subscription id           |
| `conflict`        | 409, e.g. a wallet already subscribed                                   |
| `rate_limited`    | 429, after the retries, or a quota on create (`pending_cap_reached`)    |
| `unavailable`     | 5xx, a timeout or a network error, after the retries                    |
| `invalid_webhook` | a webhook that fails verification: signature, headers or timestamp      |
| `unexpected`      | any other status, or an answer that is not Mesub's: is `baseUrl` right? |

It also carries `apiCode`, Mesub's own finer code (`already_subscribed`,
`close_too_early`, ...), `retryable`, `retryAfter` in milliseconds, the
parsed `body`, and `requestId`, the id Mesub gave the request
(`Mesub-Request-Id`): log it, and quote it to Mesub support. New codes are added: keep a default branch. Every code:
[Errors](https://docs.mesub.io/reference/errors).

A subscribe (`create`, `transaction`, `submit`) refused with
`subscription_cancelled` also says what to do with the cancelled subscription
in the way: `subscriptionId`, `canResume` (true: resume it instead) and
`closableFrom` (when it can be closed, while that is ahead). `subscriptionId`
is null when that subscription is another customer's on the same wallet. The
widget routes hand the three on to the browser, as `subscription_id`,
`can_resume` and `closable_from` beside `code` and `message`.

A subscribe Mesub would have paid the fee of, refused with `insufficient_sol`,
`sponsor_in_flight` or `sponsor_cap_reached`, may also carry
`sponsorDeclined`, `{ reason, message }`: why Mesub does not pay, for your
logs. The code is still what the customer acts on. Null otherwise.

`pending_cap_reached` is a quota, not a rate: too many subscriptions wait for
a signature. `create` is never retried for it, and `retryAfter` says when the
oldest stops counting, up to an hour. Do not hold a request that long.

Reads time out after 5 s and are retried twice. `create`, `transaction` and
the six manage calls are sent once and never retried.

## Test your integration

`@mesub/node/testing` is a fake Mesub for your own tests: no network, no Mesub
account, and nothing of it in your production bundle.

```ts
import { FakeMesub } from '@mesub/node/testing';

const fake = new FakeMesub();
const mesub = fake.client(); // a real Mesub, wired to the fake

fake.grant({ external_id: 'user_42' }, 'pro');
await mesub.hasAccess({ external_id: 'user_42' }, 'pro'); // true

fake.grantLastPeriod({ external_id: 'user_7' }, 'pro', endsAt); // access until the plan ends
fake.endPlan('pro'); // the end passed: what is held on it ends with plan_ended

fake.grant({ external_id: 'user_9' }, 'pro', {
    blocked_since: new Date().toISOString(), // charges blocked, access still on
    blocked_reason: 'puller_not_allowed',
});

// A plan is in verified USDC unless told: here an unverified token, no symbol, no price.
new FakeMesub({ plans: ['pro', { slug: 'bonk', mint, token: { name: 'Bonk' } }] });

fake.fail('outage'); // every call answers 503, until fail(null)
fake.fail({ status: 503, code: 'unavailable' }); // Retry-After as Mesub: 2 s on submit, 20 s on retry
fake.declineSponsor('org_failed'); // create and transaction carry sponsor_declined; null stops it
fake.fail({ status: 409, code: 'insufficient_sol', details: { sponsor_declined } }); // on the error
const { body, headers } = await fake.webhook('subscription.renewed'); // signed
fake.addEvent('subscription.payment_failed', { subscription: { id } }); // on /v1/events
fake.addEvent('subscription.access_revoked', { subscription: { id }, sequence: 5 });
fake.park(id); // a seat over the tier's cap: paused, no next charge; unpark(id) brings it back
fake.reset(); // between tests
```

Every event the fake signs or serves carries the next `sequence` of its
subscription (`sequence: null` leaves it out). The access events are off by
default, as on Mesub: `new FakeMesub({ accessEvents: true })` raises
`subscription.access_granted` after the `subscription.created` of a submit,
one `sequence` later, an access event after any other change of the fake
that flips access, and `subscription.paused` and `subscription.unpaused` on
`park` and `unpark`. `addEvent` and `webhook` make either type whatever this says.

As on Mesub, a client keeps a yes up to five minutes: a change shows to a new
`fake.client()`, or on the next call with `new FakeMesub({ revalidateAfter: 0 })`.

Hand the fake's client to the guards and the routes, which otherwise build
their own from `MESUB_API_KEY`:

```ts
const mesub = fake.client();
app.get('/api/analytics', yourLogin, requirePlan('pro', { client: mesub, customer }), handler);
app.use('/api/mesub', yourLogin, mesubRoutes({ client: mesub, customer }));
```

Offers, checkouts and accesses answer from what the fake holds, with Mesub's
codes. A purchase is paid by the test, as the chain would:

```ts
const fake = new FakeMesub({ revalidateAfter: 0 });
const mesub = fake.client();
const offer = fake.addOffer(); // a lifetime of 200 USDC granting pro; or { access_kind: 'pass' }
const { purchase } = await mesub.offers.checkout(offer.id, { external_id: 'user_42' });

fake.pay(purchase.id); // paid, raises purchase.paid
await mesub.access({ external_id: 'user_42' }, 'pro'); // access: true, source: 'purchase'
const { body, headers } = await fake.webhook('purchase.paid', { purchase: { id: purchase.id } });

fake.grant({ external_id: 'user_7' }, 'pro', { source: 'purchase' }); // access, no checkout
```

`new FakeMesub({ offerCap: 1 })` refuses an offer past the cap
(`offer_cap_reached`), `purchaseCap: 30` a checkout once that many purchases
are paid (`purchase_cap_reached`), and `checkoutUrl: (purchase) => ...` points the links at
a page of yours, whose purchase `fake.purchases` lists for `pay`.

Pay now refuses as Mesub does, from what the fake holds: a parked seat, a row
not late, a plan past its end, and the wait between two retries, which
depends on `tier` (`dev` by default; `free` also caps a missed period at
three and closes at `retry_deadline`). A taken retry pulls nothing: the row
stays `unpaid`.

```ts
const fake = new FakeMesub({ revalidateAfter: 0 });
const late = fake.addSubscription({ wallet, plan: 'pro', status: 'unpaid' }); // late, retry tomorrow
await fake.client().subscriptions.retry(late.id); // 202, still unpaid
await fake.client().subscriptions.retry(late.id); // retry_too_soon, retryAfter 20 minutes
```

A wallet that holds none of your plan's token is refused a checkout, a free
trial included:

```ts
fake.setTokenAccount(wallet, false); // create and transaction: insufficient_balance
```

`fail()` answers every call, not only the one under test: a route that reads
the subscription before it pays now gets the error on that read. What only
the chain decides (`insufficient_balance`, `retry_cannot_succeed`) is tested
on the SDK call alone, or on a route that makes that one call.

Guards, webhooks, subscribing and managing against it:
[Test your integration](https://docs.mesub.io/docs/testing).

## Options

```ts
new Mesub({
    apiKey, // default: process.env.MESUB_API_KEY
    baseUrl, // default: process.env.MESUB_BASE_URL, then https://api.mesub.io; may carry a path
    headers, // extra headers on every call, e.g. for a proxy
    timeout, // per attempt, ms, default 5000
    maxRetries, // default 2
    fetch, // a custom fetch, e.g. bound to your own agent
    cache, // where answers are kept, default: 10,000 entries in memory
    maxStaleMs, // how long a stale answer serves the outage fallback, default 24 h
    guardTimeout, // the guards' budget for the access check, ms, default 2000
    webhookSecret, // the endpoint's whsec_ secret, default: process.env.MESUB_WEBHOOK_SECRET
});
```

They are checked once, by `new Mesub()`, which throws a `TypeError` naming
the option: a `baseUrl` that is not https (plain http only to `localhost` or
`127.0.0.1`: every call carries the key), an `apiKey` pasted with a character
no HTTP header can carry, a timeout that is not a positive number of
milliseconds, or `maxRetries` or `maxStaleMs` below 0. On an edge runtime
without `process.env` (Cloudflare Workers), pass `apiKey` yourself.

`await mesub.project()` answers `{ id, name, logo_url }`, the project the key
belongs to: the quickest way to check that a key works. A wrong key throws `invalid_api_key`.

Behind a proxy, `baseUrl` may carry a path: every call goes under it
(`https://proxy.example.com/mesub/v1/access`). Add whatever the proxy asks
for, such as a Cloudflare Access service token:

```ts
import { Mesub } from '@mesub/node';

new Mesub({
    baseUrl: 'https://proxy.example.com/mesub',
    headers: {
        'CF-Access-Client-Id': process.env.CF_ACCESS_CLIENT_ID!,
        'CF-Access-Client-Secret': process.env.CF_ACCESS_CLIENT_SECRET!,
    },
});
```

`headers` cannot replace the SDK's own (`Authorization`, `User-Agent`,
`Accept`, `Content-Type`, `Mesub-Version`, `Mesub-Client-Features`).

The memory cache is per process and emptied on restart. A store is three
methods, so Redis is a few lines, and keeps the outage fallback across
restarts and servers:

```ts
import { Redis } from 'ioredis';
import { type AccessAnswer, type AccessList, type CacheStore, Mesub } from '@mesub/node';

// Fails at once while Redis is down, instead of queueing every command.
const redis = new Redis(process.env.REDIS_URL!, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    commandTimeout: 500,
});
redis.on('error', console.error); // without a listener, ioredis logs each one itself

const redisStore: CacheStore<AccessAnswer | AccessList> = {
    get: async (key) => JSON.parse((await redis.get(key)) ?? 'null') ?? undefined,
    set: async (key, entry, ttlMs) => {
        await redis.set(key, JSON.stringify(entry), 'PX', ttlMs);
    },
    delete: async (key) => {
        await redis.del(key);
    },
};

const mesub = new Mesub({ cache: redisStore });
```

When Redis is down, Mesub answers: only the outage fallback is lost. A store
that hangs all the same costs a guard a quarter of its `guardTimeout`,
`access` half a second, and `submit` or `webhooks.verify` one second.

`delete` is what drops a cached no once a subscription lands. It is optional:
a store without it gets that answer rewritten as stale instead, which also
makes the next call ask Mesub.

Keys read `mesub:access:key-<hash>:<plan>:<kind>:<id>`, and
`mesub:access-list:key-<hash>:<kind>:<id>` for `accessList`, so several
projects can share one Redis. `<hash>` is the start of your API key's SHA-256,
never the key itself: it needs no call to Mesub, so a server restarted during
an outage still reads what was cached before. `<kind>` is `wallet`,
`external_id` or `email`; `<id>` is the wallet itself, or for an external id or
an email an HMAC-SHA256 under your API key, so neither is ever stored in
clear. Rotating the API key starts a fresh cache: each customer costs one call
to Mesub, and the old keys expire on their own TTL. So do keys written before
the `<kind>` segment, which are no longer read.

### API version

Every call sends `Mesub-Version: 2026-10-02`, the version of the API this
release was written against, exported as `API_VERSION`. It is pinned per
release and cannot be set, so Mesub can change an answer for newer releases
without breaking one already installed: upgrading the package is what moves
you to a newer version. Mesub reads it. A version Mesub no longer serves is
refused with a 400 (`invalid_request`, `apiCode` `unsupported_version`), and
every call throws, guards included. Mesub keeps a version while releases that
send it are in use.

## Requirements

Node 22 or later. Express, Next and `@nestjs/common` are optional peer
dependencies: install the one you use. There is no runtime dependency.

What CI runs the tests against: Node 22 and 24; Express 5, and Express 4 on
Node 22; Nest 12. `@mesub/node/next` imports nothing from Next, only the Web
`Request` and `Response`, so no Next version is installed to test it.

## Development

```sh
pnpm install
pnpm test          # unit tests, against a fake Mesub
pnpm test:coverage # the same, with v8 coverage of src/ in coverage/index.html
pnpm typecheck
pnpm lint
pnpm build         # dist/, ESM and CJS, with declaration files
pnpm check:exports # every entry resolves through import and require, shares one MesubError,
                   # and the fake Mesub stays in @mesub/node/testing
```

The pre-commit hook lints and checks the format of the staged files; the
pre-push hook runs typecheck, test, build and check:exports. CI runs all of
it on Node 22 and 24, measures coverage on Node 24, fails under 90%, and
keeps the report as the `coverage` artifact of the run.

### Releasing

A version tag on main publishes, once a reviewer approves: see
[RELEASING.md](./RELEASING.md) for the one-time setup and the checklist, and
[CHANGELOG.md](./CHANGELOG.md) for what changed.

### Contract test

`pnpm test` runs against a fake Mesub. The contract test runs the SDK against
the real back instead, to catch the back changing a field, a status or an
error code under the SDK. With the back running locally (`pnpm start:dev` in
Mesub-io/backend):

```sh
# in the backend: write a merchant, a key, its plans and their subscribers
pnpm -s contract:fixture > /tmp/mesub-contract.env

# here
env $(cat /tmp/mesub-contract.env) pnpm test:contract
```

Without `MESUB_CONTRACT_URL` it is skipped, which is why `pnpm test` never
needs a back.

`pnpm test` also holds what the fake serves to the back's own contract,
`openapi/v1.json`, copied to `test/fixtures/openapi-v1.json` from the commit
named in `test/openapi.spec.ts`. When the back's contract moves, copy it
again and move the commit.

The Contract workflow runs it on every push, every morning and by hand (with a
back branch to try): it checks out Mesub-io/backend, starts Postgres and Redis,
migrates, seeds the fixture, starts the API and runs `pnpm test:contract`.
The back is private, so it needs one secret, set once by an admin:

1. `ssh-keygen -t ed25519 -N '' -C node-sdk-contract -f contract_key`
2. Mesub-io/backend, Settings, Deploy keys: add `contract_key.pub`, read-only.
3. Mesub-io/node-sdk, Settings, Secrets and variables, Actions: a repository
   secret `BACKEND_DEPLOY_KEY` holding `contract_key`. Then delete both files.

Without it the job is skipped with a warning. Whoever can push a branch here
can read the back's code through that key.

## License

[MIT](./LICENSE)
