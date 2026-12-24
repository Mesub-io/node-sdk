# Changelog

Every change a merchant using `@mesub/node` can notice. Versions follow
[semver](https://semver.org); while the major is 0, a minor version (0.2.0)
may break the API and a patch (0.1.1) never does. Pull request numbers are
those of Mesub-io/node-sdk.

## 0.3.0 (2026-12-24)

A minor, not a patch: types grow for TypeScript users. Two things in it:

- **Fixes, for every merchant**, from a review of the whole SDK. See Fixes
  below: access that groups several plans, a Redis that is down, Express 4,
  and customers who bought an access once.
- **Free trials, before Mesub opens them.** No Mesub serves one yet: until
  then their fields are null and their events never come. Your server can set
  the trial of one checkout, stop a customer and let them back.

### Upgrading from 0.2.x

- A `switch` over `status`, `stop_reason` or `event.type` that asserts
  `never` in its default branch no longer compiles: handle the new values, or
  keep a plain default.
- An object you type yourself as an `AccessAnswer`, a `ServerSubscription`, a
  `Plan` or a `SubscribeTransaction`, in a test for instance, needs the new
  fields: `trial_ends_at: null` on the first two, `trial_days: null` on all
  four.
- `new Mesub({ headers })` refuses `Mesub-Client-Features`: the SDK sets it.
- A table of yours typed `Record<SituationKey, ...>` or
  `Record<ConfirmationKey, ...>`, for translations for instance, no longer
  compiles until it has the new keys, nor one typed on the keys of
  `ACCESS_LINE`, which gains `lifetime`.
- If you fill the templates of `SITUATIONS` yourself, give `by_subscription`
  the value `''`, unless a purchase grants the access (`source: 'purchase'`).
  Without it, the `blocked_...` sentences lose their last one, on how access
  comes back, with no error. `explain` does it for you.

### Set by your server

For a Mesub that serves free trials and the merchant's stop. An older one
refuses `trial_days` and `reopen` (`invalid_request`) and has no `stop` nor
`reopen(id)`; everything else answers as before.

- `subscriptions.create` takes `trial_days`, the free trial of that checkout in
  whole days (0 for none), and `reopen`, to let back a customer you stopped.
  Both were dropped without a word. A value Mesub would refuse throws a
  `TypeError`, and so does `trialDays`, the name of the widget routes' option.
- `no_charge_until` on what `create` and `transaction` answer: set when a
  customer let back has days left, and Mesub charges nothing before it. Null on
  any other checkout, absent from an older Mesub.
- The widget routes take `trialDays: (req) => number | undefined`. They never
  read it from the browser, and never send `reopen`.
- `subscriptions.stop(id, { access: 'now' | 'period_end' })` stops one of your
  subscribers, and answers `{ subscription, cut }`: the days of access it took.
- `subscriptions.reopen(id)` lets back the customer of a subscription you
  stopped, and answers `{ subscription, reopened }`. They then subscribe again
  by themselves, from the widget too. `subscription_not_stopped` otherwise.
- What `explain` tells you of a subscription you stopped and its subscriber
  cancelled: they can subscribe again only if you let them back.
- The fake Mesub gives a plan's own free trial once to a customer, as Mesub does:
  the same `external_id` on another wallet starts paid.
- What `explain` says of a free trial names who charges nothing: "Mesub will
  charge you nothing", in place of "nothing is charged".
- `reopened_at` on a subscription and on the `data` of its webhooks: since when
  a stopped customer may come back. Absent from an older Mesub.
- `ConfirmReasonCode` names `trial_unverified`, `return_unverified`,
  `trial_over` and `resume_undated`. They were handed on already.
- `FakeMesub` plays these: a length asked for, 730 days at most, a stop, and a
  return with or without days left. With `accessEvents`, a return before the
  days are over raises `access_revoked` for the subscription left and
  `access_granted` for the new one.
- `FakeMesub` says Mesub's own sentences for `trial_client_outdated`,
  `stopped_by_merchant` and a resume once the free trial is over ("Subscribe
  again", with nothing to close first), and answers `resume_undated` as
  `retryable`.
- `fake.setTokenAccount(wallet, false)`: that wallet holds none of the plan's
  token, and is refused with `insufficient_balance`, a free trial included.

### Changes

- Status `trialing` and `trial_ends_at` on an access answer and a
  subscription, `trial_days` on those two, a plan and what `create` and
  `transaction` answer. Null from a Mesub that does not send them.
- Stop reason `merchant`: the merchant stopped the subscription. It stays on
  one the customer cancels or closes afterwards, where `explain` offers no way
  back. The fake refuses its customer a resume or a new checkout, 409
  `stopped_by_merchant`.
- Stop reason `trial_over`: resumed from the wallet once the free trial was
  over. Mesub charges nothing for it.
- `resume_until` on a cancelled subscription and its access answer: until when it can be resumed,
  which can come before `access_until`. Null, it can no longer be resumed;
  absent, Mesub does not say, and it resumes until `access_until` as before.
  `explain` offers a resume until that date only, and says it. The widget
  routes hand the field on as served.
- Events `subscription.trial_ending`, `subscription.trial_converted` and
  `subscription.trial_not_converted`, typed and checked.
  `subscription.trial_ending` leaves the access cache as it is, like
  `subscription.renewal_upcoming`. `subscription.created` may carry
  `detail.trial_ends_at`.
- `submit` returns a subscription read back as `trialing` after a lost answer,
  as it does an `active` or `cancelled` one, instead of throwing a
  `MesubSubmitError`.
- `create`, `transaction`, `cancel`, `resume` and `close` announce
  `signs-first, trial` in `Mesub-Client-Features`. The widget routes announce
  `trial` only when the browser does, in the `features` of the body: an older
  `@mesub/react` is never handed a trial it cannot show.
- `GET /subscriptions/:id` of the widget routes lists the first charge of a
  trial in `upcoming`.
- `explain` has a sentence for a trial not signed yet, running, paused,
  cancelled, over, or cut short by the plan's end, and for a subscription the
  merchant stopped. Once `trial_ends_at` has passed it promises no more that
  nothing is charged, whatever `status` still reads.
- `MesubError` has `shorterTrialDays` and `longerTrialDays`, set on
  `trial_length_unavailable` only.
- `FakeMesub` serves `resume_until` and refuses a later resume. It plays a trial: `plans: [{ slug: 'pro', trial_days: 7 }]`, a
  subscription added as `trialing`, and the three events.

### Fixes

- A customer is let in, or kept out, at once on an access that groups several
  plans. A guard on `pro` kept its cached answer when the subscription was to
  `pro-monthly`: up to 10 seconds refused after paying, up to 5 minutes let
  in after a stop. The README's Webhooks section says the case left.
- A Redis that is down no longer holds your calls when Mesub is well. A guard
  gives its cache a quarter of `guardTimeout`, then asks Mesub, where it
  answered a 503 to every subscriber. `submit` and `webhooks.verify` wait one
  second at most for the cache, where they could wait minutes, and `access`
  half a second. The README's Redis store now fails at once while Redis is
  down: copy its new options.
- The widget routes read the body under Express 4 when a form parser ran before
  them (`express.urlencoded()` with no `express.json()`): subscribing answered
  400, "A plan and a wallet are needed."
- `new Mesub()` refuses an API key no HTTP header can carry (an invisible
  space or a line break pasted with it) with a `TypeError` that never quotes
  it. It read as an outage of Mesub's, and the key could end up in the error.
- `new Mesub({ fetch: globalThis.fetch })` works on Cloudflare Workers.
- `explain` promises no access and no resume on a paused subscription
  cancelled once its paid period was over.
- `explain` announces no payment before a resume when the plan ends first.
- `explain` says from when an ended subscription can be closed, when it cannot
  be yet: `closable_from`, which can come after the end of the access once a
  free trial moved the payments.
- The confirmation of a cancel no longer promises an access the cancel ends.
  Between the end of a period and its renewal, it read "you keep access until"
  a date already past: it now says the period paid for has ended and the
  subscription may stop giving access. The same is said while payments are
  blocked, where no confirmation was given. Past a free trial, it says what
  happens if the first payment was not taken. On a late or stopped
  subscription, it speaks of the subscription's access, not of the customer's,
  who may keep one they bought.
- `explain` reads the one-time purchases (`source: 'purchase'`): the sentences
  start with the access bought, "Lifetime access" is the access line of one
  that never ends, and nothing Mesub refuses is offered. A lifetime buyer
  read "You are not subscribed" and was offered a subscription. New keys
  `purchase_...` in `SITUATIONS`, and `PURCHASE_LINES`.
- README: every guard example takes your own client, the one your webhook
  verifies with, or a stop reaches the guard up to 5 minutes late. The widget
  routes work under Nest on Express, not on Fastify.
- `FakeMesub` answers an open checkout `pending` on `access`, as Mesub: it
  answered `none`.
- `FakeMesub` takes the access away on a cancel while late or stopped, refuses
  the resume, and closes it at `closable_from`, not at once.
- `FakeMesub` keeps what a purchase grants (`source: 'purchase'`, its
  `access_until`) through a cancel or a close of the subscription beside it,
  and past the plan's end: a close, or the plan's end, took the access away.
- `fake.grant(customer, plan, { source: 'purchase' })` answers `status` and
  `payment_status` `none`, as Mesub for a customer with no subscription: it
  answered `active` and `paid`. Give both to play a subscription beside it.
- `FakeMesub` refuses a subscribe Mesub refuses: a `sunset` plan
  (`plan_sunset`), a customer who bought the access for life
  (`lifetime_access_held`).
- `FakeMesub` replaces a stopped subscription its wallet comes back over
  (`superseded`), and keeps its `external_id` and email.
- `FakeMesub` answers `plan_not_found` to a list for a plan it was not given,
  and `payment_status` `none` with no charge ahead on a parked seat.

## 0.2.0 (2026-12-15)

A minor, not a patch: the webhook and event types change for TypeScript
users (#228). Upgrade before your project sells its first one-time purchase:
0.1.7 throws `unexpected` on `events.list()` for any page holding a
`purchase.paid`, on `events.retrieve` of it and on `verify` of its delivery,
since it reads every event's `data` as a subscription.

### Upgrading from 0.1.x

- `event.data` is the subscription or the purchase: narrow on `event.type`
  before reading it. A handler that read `event.data.access` (or `id`,
  `external_id`) without a `case` or an `if` on the type no longer compiles:
  `switch (event.type) { case 'subscription.access_granted': ... }`, as the
  README's examples do.
- `event.type` is a `string` on `WebhookEvent` and `MesubEvent`: a type
  newer than this release is now typed, as `UnknownWebhookEvent` and
  `UnknownEvent`. Narrowing with `case` still gives each known type its own
  `data` and `detail`. Where you wrote `WebhookEvent['type']` or
  `MesubEvent['type']` for the list of known types, write `WebhookEventType`
  or `EventType`, which keep it.
- A `default` branch that asserts `never` (`const _: never = event`) no longer
  compiles: a newer type reaches it, by design. Handle it there: keep it, or
  answer 2xx and skip it.
- Nothing to change at run time: a handler that only reads the types it
  knows keeps working, and stops throwing on the ones it does not.

### Changes

- Any event type, any `data` (#228): `verify`, `events.list` and
  `events.retrieve` hand back an event of a type newer than this release,
  never throw on it, whatever its prefix and whatever its `data` and
  `detail` (an object, a list, null, absent): only its envelope (`id`,
  `object`, `type`, `created_at`, `network`, `api_version`, `sequence`) is
  checked. One new event no longer costs the page it is on. Its `data` and
  `detail` are handed back exactly as sent, nothing filled in; they are typed
  `never`, so a `case` on a known type keeps that type's `data`, and the
  default branch reads nothing from them by mistake. Types `KnownEvent`,
  `KnownWebhookEvent`, `UnknownEvent`, `UnknownWebhookEvent`,
  `SubscriptionEventType`. `verify` drops cached access answers for such an
  event only when its type starts with `subscription.` and its `data` names
  a plan and a customer, as a subscription does. `events.list({ type })`
  takes a type newer than this release too. A page holding something that is
  not an object throws `unexpected` naming it, no longer a `TypeError`.
- The widget routes' offer (`GET /offers/:id`) and purchases
  (`GET /purchases`) carry `mint`, the token's mint, null for SOL: for a
  token off the list, whose `symbol` is null, the only name a buy button can
  show beside the price (Mesub-io/react-sdk#118). A purchase Mesub serves
  without its mint names it from its `asset`.
- `offers.activate(id)` puts a stopped or archived offer on sale again
  (Mesub-io/backend#868), every check of a new offer run again; a stopped one
  that stops with its plans, in an access with no live plan, throws
  `conflict`, `offer_plans_stopped`. Its payout never changes: one no longer
  approved throws `conflict`, `receiver_approval_required`
  (Mesub-io/backend#871). `FakeMesub` serves it under `offerCap`. The
  contract fixture follows the back's `openapi/v1.json` at #871.
- An access carries `aliases`, the slugs of the accesses merged into it,
  which still answer for it. Optional: absent from an older back.
  `FakeMesub` serves it empty.
- An offer carries `logo_url`, its own logo, and `available`, whether a buyer
  can pay it now (active, and the project under the paid purchases its tier
  allows). Both optional: absent from an older back.
- `mesub.project()` answers `{ id, name, logo_url }`, the project's name and
  logo as the checkout page shows them; null from an older back. The widget
  routes take them from there, an offer's own logo first, and their offer
  route answers the offer's `available`.
- `FakeMesub` serves every subscription's `deposit`, as Mesub does since
  Mesub-io/backend#828 (#213): null until the confirmation, then who paid it
  (the wallet, or Mesub with `signsFirst`). The contract fixture follows the
  back's `openapi/v1.json` at that merge.
- Backend lot F: `offers.checkout` documents `purchase_cap_reached` (409,
  `conflict`), the project past the paid purchases its tier allows, and
  `lifetime_already_held` now also refusing a second lifetime of an access
  the customer holds for life through another offer. An open purchase opened
  before an edit of its offer is not reused: the checkout opens a new one at
  the new terms. `FakeMesub` does all three: the option `purchaseCap` (no cap
  by default), the second lifetime refused, and a new open purchase at the
  new price. The contract fixture follows the back's `openapi/v1.json` at that merge.
- `sponsor_declined` (#209): when Mesub would have paid a subscribe's network
  fee and does not (Mesub-io/backend#742), `create` and `transaction` answer
  why, `{ reason, message }`, the transaction built for the wallet to pay,
  and a 409 refusing a subscribe (`insufficient_sol`, `sponsor_in_flight`,
  `sponsor_cap_reached`) carries it as `MesubError.sponsorDeclined`. Optional:
  absent from a back that predates it. Types `SponsorDeclined` and
  `SponsorDeclinedReason`. `FakeMesub.declineSponsor(reason)` serves it on
  subscribe builds, and `fail` takes it in `details`.
- The contract test reads the back's `openapi/v1.json` of otp-v1 (#207).
  `FakeMesub` serves an access answer's `source` on every answer, as Mesub
  does (`subscription` when a subscription grants access, null without
  access), and a cancel, resume or close build's `fee_paid_by` and `deposit`
  when the wallet pays too. A build's `deposit` of null, Mesub knowing no
  payer, is read instead of refused `unexpected`.
- Backend lot E (#205): `offers.checkout` names a customer by `external_id`
  or by `email` alone (neither: `customer_required`); `purchases.list` takes
  an `email` filter; `offers.update` takes `access`, another access while
  nobody paid the offer (`offer_access_fixed` after). A pass's `access_until`
  is its stacked end, and a pass to a lifetime holder of its access answers
  `lifetime_already_held`. `subscription.access_revoked` types
  `detail.still_has_access` and `detail.source`: a purchase may keep the
  access. The widget routes sell to and list the purchases of a customer
  named by email; one named by wallet is still refused
  `external_id_required`. `FakeMesub` does all of it: email checkouts and
  filter, passes stacked by `external_id` else email, `lifetime_already_held`,
  `customer_required`, an unsold offer moved, and `still_has_access` on the
  revocations it raises.
- Purchases (#198): `mesub.purchases.list` (paid ones by default, by
  customer `external_id`, offer, access, status and dates, paged) and
  `purchases.retrieve(id)`, as `/v1/purchases` serves them, with the offer's
  name, the token and `amount_usd`. `FakeMesub` answers both from the
  purchases it holds, with the same filters and paging.
- Widget routes for one-time offers (#198): `GET /offers/:id` (public, an
  archived one 404, a stopped one `available: false`), `POST
/offers/:id/checkout` answering `{ url }` for the signed-in customer, and
  `GET /purchases`, that customer's paid purchases only. New options
  `offers`, `successUrl` and `cancelUrl`. A customer named by wallet is
  refused `400 external_id_required` there.
- One-time offers (#195): `mesub.offers` (`list`, `create`, `retrieve`,
  `update`, `archive`, and `checkout`, a customer's link to pay one by their
  `external_id`), `plans.offerVariants` and `plans.createOffers`, and
  `mesub.accesses` (`list`, `retrieve`), as `/v1` serves them. Writes are sent
  once; a Mesub without offers answers `not_found`.
- `FakeMesub` answers the offer routes (#200): `offers.*`, checkouts,
  `plans.offerVariants` and `createOffers`, and `accesses.*`, with Mesub's
  codes. `addOffer` seeds an offer, `pay` settles a checkout's purchase
  (access with `source: 'purchase'`, and `purchase.paid` raised), `purchases`
  lists them, and the options `offerCap` and `checkoutUrl` set the cap and the
  link. A purchase event's made-up purchase is now `pur_fake_event_...`.
- Purchase webhooks (#196): `verify` reads `purchase.paid`, where 0.1.7 threw
  `unexpected`, typed in `WebhookEvent` (`PurchasePaidEvent`) with the
  purchase in `data`, and drops the answers cached for the buyer on its slug.
  `events.list` and `retrieve` serve them too. `event.data` is now a subscription or a purchase:
  narrow on `event.type` before reading it. `FakeMesub.webhook` and
  `addEvent` make purchase events.
- Ready for one-time purchases: an access answer may carry `source`
  (`AccessSource`, `subscription` or `purchase`, null without access), and a
  lifetime purchase answers `access: true` with `access_until: null`, which
  the outage fallback keeps granting. An answer without `source` reads as
  before; an unknown source or an extra field is handed back as served, never
  `unexpected` (#194).
- Ready for Mesub paying the network fee and fronting the deposit
  (Mesub-io/backend#742), so a wallet with no SOL can subscribe, cancel,
  resume and close. A subscribe's `costs` may carry `rent_fronted`, the
  deposit Mesub fronts and gets back on a close, and `token_fee`, the fee the
  wallet pays back in the plan's token (`TokenFee`); `rent`, `fee` and
  `total` still say what leaves the wallet in SOL, "0" then. Both are
  optional: an answer without them reads as before.
- `cancel`, `resume` and `close` may answer `signs_first: 'wallet'`, on any
  client: Mesub pays the network fee of a subscription whose deposit it paid.
  Handle it wherever you call them: the wallet then signs the transaction
  without sending it, and the new `submitCancel`, `submitResume` and
  `submitClose(id, { transaction })` hand it to Mesub, which sends it and
  answers as the confirms do. A front that sends it itself would see it fail.
  The Express and Next widget routes serve them as
  `POST /subscriptions/:id/cancel/submit` and the two others. `signs_first`
  is read as truthy (`'wallet'`, `true`; null for none). The builds send
  `Mesub-Client-Features: signs-first`, which gates nothing.
- The builds also say who pays their fee, `fee_paid_by` (`wallet` or
  `mesub`), and who paid the deposit and gets it back, `deposit`
  (`{ paid_by, comes_back_to }`); a resume Mesub pays for carries its
  `token_fee`, to show before the wallet signs. A subscription carries its
  `deposit` too, null before it is confirmed (`Deposit`, `DepositHolder`).
  Promise "your deposit comes back" on `comes_back_to: 'wallet'`, and read
  any other holder as not the wallet. All are optional: an answer without
  them reads as before, and no `deposit` means the wallet's, as every
  deposit was before Mesub paid any.
- `FakeMesub({ signsFirst: true })` answers as Mesub does when it paid the
  deposit, and serves the submit routes. It reads `sponsor_unavailable`,
  `sponsor_attempts_reached`, `sponsor_failures_reached` and
  `submit_in_progress` as retryable, as Mesub does.

## 0.1.7 (2026-11-11)

- A subscribe refused with `subscription_cancelled` (`create`, `transaction`,
  `submit`) names the cancelled subscription in the way, as Mesub now sends it
  (Mesub-io/backend#690): `MesubError` carries `subscriptionId`, `canResume`
  (resume it instead) and `closableFrom` (when it can be closed, while that is
  ahead), all null on any other error. `subscriptionId` is null when that
  subscription is another customer's on the same wallet. The Express and Next
  widget routes hand them on to the browser, as `subscription_id`,
  `can_resume` and `closable_from` beside `code` and `message`, and
  `FakeMesub` answers them, for the customer it is for only; `fail()` takes
  them as `details` (#187).

## 0.1.6 (2026-11-09)

- `BlockedReason` names the four causes the API serves that this release did
  not know: `receiver_account_needs_memo` and
  `receiver_account_confidential_only` (the receiving token account refuses a
  plain transfer in, yours to fix), `mint_paused` and `mint_transfer_hook`
  (the token's issuer paused it or gave it a transfer hook, the issuer's to
  lift). `explain()` reads each as its own `blocked_*` situation, with what to
  do and who does it, instead of `unknown` (#181).
- `subscription.renewed`'s detail types `amount_received`, as
  `first_payment` does: what the receiver's account got, `amount` less the fee
  a Token-2022 mint withholds, null when Mesub does not know it. Book revenue
  from it (#183).
- `mesub.project()` answers `{ id }`, the project the API key belongs to
  (`GET /v1/project`): the quickest way to check that a key works.
  `FakeMesub` serves it, as `projectId` (#183).

## 0.1.5 (2026-11-01)

- The README links to
  [the Solana Subscriptions program, explained](https://mesub.io/guides/solana-subscriptions-program):
  what the program does on chain and what it leaves to whoever runs a plan
  (#178). No change to the code.

## 0.1.4 (2026-10-29)

- A redirect from the API is never followed: every call carries the API key,
  and Mesub never redirects. It fails once, as `unexpected`, naming where it
  pointed and asking whether `baseUrl` is the Mesub API (#171).

## 0.1.3 (2026-10-27)

- `new Mesub()` reads its address from `MESUB_BASE_URL` when `baseUrl` is not
  given, then defaults to `https://api.mesub.io`, as the key comes from
  `MESUB_API_KEY`. The helpers' default client (`mesubRoutes`, `requirePlan`,
  `withMesub`, ...) follows it too. Checked like the option; an empty
  variable counts as unset (#169).

## 0.1.2 (2026-10-21)

The changes of 0.1.1, on npm at last: 0.1.1 was tagged but never reached npm,
its release stopped by npm before publishing. Nothing else changed.

## 0.1.1 (2026-10-20, never published to npm)

- An attempt's `amount_received` is typed: what the receiver's account got,
  the `amount` less the fee a Token-2022 mint withholds, null when Mesub does
  not know it (and from a Mesub that predates it). `subscription.created`'s
  `detail.first_payment` carries it too (#163).
- `FakeMesub` and its samples default to mainnet: `network: 'mainnet-beta'`
  and mainnet USDC, the values your production sees. A test that asserted
  `devnet` from the fake now reads `mainnet-beta` (#161).

## 0.1.0 (2026-10-16)

The first version published to npm. Requires Node 22 or later.

### Access

- `new Mesub({ apiKey })`, then `access(customer, plan)` for everything Mesub
  knows about a customer on a plan, `hasAccess` for a yes or no, and `decide`
  for what a guard does with it (#10, #13).
- A customer is a wallet, `{ external_id }` or `{ email }`: an email is
  trimmed and lowercased, an external id trimmed. `accessList(customer)` lists
  every plan they hold in one call. Asked by external id or email, `wallet`
  is null when they hold nothing on that plan (#57).
- Answers are cached for the `revalidate_after` Mesub sends, in memory (an LRU
  of 10 000) or in a store of yours such as Redis, scoped by a hash of the API
  key so projects sharing a store stay apart (#12, #26, #54).
- `CacheStore` gets an optional `delete`, so a store of two methods still
  compiles: the memory store and the README's Redis example implement it. A
  store without it gets an answer it should drop rewritten as stale instead
  (#70).
- When Mesub is down, the last answer is served for up to `maxStaleMs`
  (24 hours by default), never past its `access_until` (#26, #56) unless a
  renewal is ahead. A plan's last period has none, so it stops there (#124).
- A plan with an end date: nobody has access past it, and `access_until` is
  never later than it. In the last period `next_charge_at` is null, and
  `next_retry_at` on a late one, with `next_retry_number` and
  `retries_allowed`; `retry_deadline` can be the plan's end. For a few minutes
  past the end `status` can still read `active` or `unpaid` with
  `access: false`: a guard reads `access`, never `status`. Nothing changes in
  what is accepted: these fields were nullable already (#124).
- The answer carries `blocked_since` and `blocked_reason`, both null unless
  every charge is blocked for a reason that is not the subscriber's
  (Mesub-io/backend#398): `mesub`, or the plan's own setup by name,
  `puller_not_allowed`, `receiver_not_allowed`, `receiver_account_missing`,
  `mint_gone`. `status` and `payment_status` do not move for it; `access`
  ends at `access_until`. A subscription carries both too, from `retrieve`,
  `list`, `submit` and in a webhook's `data`. Read as null from a Mesub that
  predates them; `BlockedReason` is exported (#128).
- The answer carries `paused` (a seat parked over the project's cap: status
  unchanged, nothing charged, access to the end of the paid period) and
  `end_reason`, why an `ended` one ended: `cancelled`, `plan_removed`,
  `plan_replaced`, `plan_ended`, `authority_closed` or `closed`, typed as
  `EndReason`. A `cancelled` subscription reads `ended`, with `end_reason`
  `cancelled`, once its end date passed. An attempt's `outcome` is lowercase,
  like every state on `/v1` (Mesub-io/backend#321): `paid`, `skipped`,
  `rejected` or `blocked`, where `blocked` means nothing was tried, and none of
  it the subscriber's doing. An
  API that predates the two fields is read as `paused: false` and
  `end_reason: null`, and a reason or an outcome newer than this release is
  handed back, not refused (#78).
- The answer carries `late_reason`, why an `unpaid` one is late:
  `insufficient_balance` (adding funds fixes it), `approval_revoked` (it does
  not: Mesub's approval on the token account was revoked or replaced) or
  `authority_closed`, typed as `LateReason`; null on any other status. A
  subscription and a webhook's `data` carry it too. Required: an answer
  without it is refused as `unexpected` (#109).
- Calls for the same answer share one request in flight: while one is out
  for a customer and plan (or a customer's list), `access`, `hasAccess`,
  `decide` and `accessList` wait for its answer, or its error, instead of
  each sending their own. Guards share only with guards (#71).
- `end_reason` can be `closed_elsewhere`: the subscription's account was
  closed outside Mesub (Mesub-io/backend#476). Mesub served
  `authority_closed` for it before; `EndReason` has both, read the same way,
  and the old one goes once no Mesub serves it. `authority_closed` stays a
  `late_reason`, a different fact. An attempt's `reason` is snake case
  (`insufficient_balance`, Mesub-io/backend#475) and stays an open string:
  its JSDoc names the `program_${number}` and `solana_${number}` families.
  Two `apiCode`s are renamed: `plan_deleted` is `plan_removed`, and
  `plan_rebuilt` is `plan_replaced`; branch on both until every Mesub serves
  the new ones (#144).
- The answer carries `subscription_id`, the subscription it is about, to
  `cancel`, `close` or `retry` without listing first (null with `status`
  `none`, Mesub-io/backend#469); `stop_reason`, why a `stopped` one stopped:
  `out_of_retries`, `retry_deadline_passed` or `authority_closed`, typed as
  `StopReason` (Mesub-io/backend#402); `late_reason` on a `stopped` one too,
  for the payment it stopped on; and `closable` and `closable_from`, whether
  the subscriber can close it now to get its deposit back, and from when if
  not yet. A subscription carries `stop_reason`, `closable` and
  `closable_from` too. All are read as null, and `closable` as false, from a
  Mesub that predates them (#146).

### Options

- `new Mesub()` checks its options and throws a `TypeError` naming the wrong
  one: a `baseUrl` that is not https (plain http only to localhost), a
  timeout that is not a finite number of milliseconds above 0, a negative
  `maxRetries` or `maxStaleMs`, a missing API key (#62).
- The check that refused a publishable `PUB_` key is removed: Mesub has no
  such key any more. Any non-empty API key is accepted, and a wrong one is
  answered 401 by Mesub, thrown as `unauthorized` (#96).
- Three options that were taken and then misbehaved now throw a `TypeError`:
  a per-call `timeout` that is not a number of milliseconds above 0 (`NaN`
  or `0` cut the call at once), checked as the client's own before anything
  is sent; a `tolerance` of 0 in `webhooks.verify` and `verifyWebhook` (it
  refused every webhook); a `maxEntries` of `MemoryStore` that is not a whole
  number above 0 (`NaN` left the store unbounded) (#101).
- A `baseUrl` may carry a path, for a proxy: every call is made under it.
  `headers` adds headers to every call, such as a Cloudflare Access service
  token (#63).
- Every call sends `Mesub-Version`, the API version the release was written
  against, exported as `API_VERSION` (#64). Mesub reads it: a version it no
  longer serves is a 400, `unsupported_version` (#135).

### Plans

- `plans.list()` and `plans.retrieve(slug)` read your project's plans for a
  pricing page: price, period, token, and whether each takes new subscribers
  (#84).
- A plan carries `token`, what Mesub resolved for its mint (`symbol`, `name`,
  `logo_url`, `verified`), and `amount_usd`, its amount in dollars at the
  latest price Mesub knows, a decimal string, null when it knows none
  (Mesub-io/backend#433). `verified` is true for a mint Mesub vouches for or
  one Jupiter marks verified. A symbol is free text on chain and a fake
  "USDC" is a known scam: show an unverified token as unverified, with its
  mint; Mesub never serves one under the symbol or name of a vouched
  stablecoin. The top-level `symbol` is unchanged: set only for a vouched
  mint. Read as an unverified token with nothing known and `amount_usd: null`
  from a Mesub that predates them; `PlanToken` is exported (#130).
- A plan slug needs at least one letter, as Mesub requires: `retrieve('123')`
  throws `invalid_request` before anything is sent, the widget routes answer
  `GET /plans/123` 404 without a call, and `mesubRoutes({ plans: ['123'] })`
  throws (#136).

### Guards

- `requirePlan` for Express, `withMesub` for Next route handlers, the
  `RequirePlan` guard and `@MesubAccess()` decorator for NestJS (#15, #16,
  #20).
- Who is asking comes from `customer`, a function of the request returning
  who your own login says is signed in (`{ external_id }`, a wallet or
  `{ email }`, null for nobody, a 401). It is required: a guard built without
  it throws a `TypeError`. The route gets `mesub.customer`, who was asked
  about, and `mesub.wallet`, the wallet that pays as Mesub answered it (#79,
  #87).
- A guard answers within a time budget when Mesub is slow, and answers 503,
  not 402, for a customer it never saw while Mesub fails (#26).
- A guard takes a plan, a list of which any one will do, or a function of the
  request giving either; `mesub.plan` says which one let the request through.
  3 plans at most per guard, each one a call to Mesub; a function runs only
  once `customer` named somebody (#74).
- A guard never retries a 429: it falls back at once, on the last answer it
  knew or a 503 (#71).
- `RequirePlan<YourRequest>(...)` for NestJS: name your request type to read
  `req.user` in `customer` and `onDenied` without a cast (#84).
- An async `onDenied` is awaited: what it throws or rejects with goes where
  an integration error goes, `next(err)` under Express 4 as under 5, thrown
  in Next and Nest. In Nest, an exception it throws after an `await` is the
  one answered, not the default refusal (#73).
- Under Express, an integration error Mesub answered with a 4xx (a refused
  API key, an unknown plan) reaches `next(err)` as a `MesubError` of status
  500 with the same `code` and `apiCode`, the original as its `cause`.
  Express's own error handler answers an error's `status`: without a handler
  of yours, `requirePlan` and `mesubRoutes` answered Mesub's 401 or 404
  (#120).
- During an outage, a blocked subscription (`blocked_since`) keeps the
  fallback only until its `access_until`, as Mesub does: the retry Mesub keeps
  scheduling used to keep it in for up to `maxStaleMs`. A cache store that
  hangs no longer holds a guard: a `get` not answered within `guardTimeout`
  is a miss, and no answer waits for a `set`. A guard's 503 carries the
  `Retry-After` Mesub sent, 30 s only when it sent none, and `Decision` gets
  `retryAfter` (#132).

### Subscribing from your server

- `subscriptions.create`, `submit`, `retrieve`, `list` and `listAll`, over
  `/v1/subscriptions` (#61).
- `subscriptions.transaction(id)` answers a fresh transaction for a
  subscription still `pending`, with the terms it names, over
  `POST /v1/subscriptions/:id/transaction` (Mesub-io/backend#427): what to
  call when the wallet is ready to sign, and after a submit refused with
  `transaction_expired`, rather than `create` again. The terms signature held
  stays good while `terms.message` is the text the wallet signed. Sent once,
  never retried (#128).
- `subscriptions.attempts(id, { limit, starting_after })` answers a
  subscription's own pull attempts, newest first, each with its `id`, `retry`,
  `retry_number`, `retries_allowed` and `period_start`, and `paid`, how many
  were paid and how much since it began, counted by Mesub over all of them.
  `allAttempts` walks every page. A subscription carries `next_retry_number`
  and `retries_allowed`: the retry due at `next_retry_at` and out of how many,
  null when Mesub retries nothing on its own. Both are read as null from a
  Mesub that predates them. Needs Mesub-io/backend#290 (#91).
- An attempt carries `amount_usd`, its amount in dollars at the price of the
  instant it was attempted, a decimal string: null until Mesub priced it, and
  from a Mesub that predates it (Mesub-io/backend#433) (#130).
- `submit` sends the same request again when a send got no answer, three
  sends at most within its `budget`, then reads the subscription back rather
  than guessing its outcome; a `MesubSubmitError` carries what it found (#61).
- Once `submit`, `retrieve` or `list` answer a subscription with access
  (`active`, or `cancelled` before its end), the cached answers that still
  say no for its wallet, external id and email are dropped, for its plan and
  in `accessList`: `hasAccess` right after asks Mesub again (#70).
- A subscription carries `paused` and `end_reason` as `/v1/access` answers
  them, from `retrieve`, `list`, `submit` and in a webhook's `data`, with
  the same defaults from an API that predates them (#78).
- POST requests are never retried blindly, and take a per-call `timeout` and
  `signal` (#58).
- `subscriptions.cancel`, `resume` and `close` build the transaction the
  subscription's wallet signs and sends in your front, and `confirmCancel`,
  `confirmResume` and `confirmClose` settle it by its signature, over
  `/v1/subscriptions/:id` with the API key (Mesub-io/backend#276): no Mesub
  account and nothing of `@mesub/react`. Each is sent once; a confirm waits
  90 s by default and answers the subscription, with Mesub's `reason` when
  nothing changed. A confirm that settled drops every cached access answer
  for that customer on that plan, the yes too (#50).
- A subscription id is checked as Mesub writes them, letters, digits, `-`
  and `_`, 64 at most, before any method builds a path with it: anything else
  throws `invalid_request` and sends nothing. `retrieve('.')` asked the list
  and `cancel('..')` reached `POST /v1/cancel` (#136).
- What `create`, `transaction`, `cancel`, `resume` and `close` answer carries
  `transaction_expires_at`, when `last_valid_block_height` is expected to
  pass, about half a minute ahead (Mesub-io/backend#471): an estimate that
  errs early, for a countdown or to ask for a fresh transaction in time. Null
  from a Mesub that predates it (#146).
- A `submit` or a confirm that settled nothing carries `reason_code` beside
  `reason` (Mesub-io/backend#470): `transaction_expired`, `nothing_landed`,
  `cancellation_not_landed`, ... Branch on it, never on `reason`, which Mesub
  may reword. An open family, typed as `ConfirmReasonCode`: a code newer than
  this release is handed on, and a Mesub that predates it sends `reason`
  alone (#146).

### Situations

- `explain(answer | subscription, { names, now, formatDate })` gives the
  situation's key, a sentence for the subscriber and one for the merchant,
  the access line, and the actions open now (who, the SDK method and route,
  the sentence to show before signing), from the canonical wording agreed
  with the backend. Chosen from `status`, then `paused`, then `end_reason` or
  `late_reason`; Free is read as a `retry_deadline` set. A status or reason
  newer than this release gives `unknown`, never an error. `SITUATIONS` is
  the table, also served by `@mesub/node/situations`, which imports nothing
  of Node so a page can use it (#116).
- Two situations for a plan with an end, read from what the end leaves on
  the answer: `active_last_period` (access with no charge ahead, where
  `active` announced a next payment with no date) and `unpaid_last_period`
  (late, on a tier that retries, with no retry ahead). In the minutes past
  the end, `active` or `unpaid` without access reads `ended_plan_ended`, and
  a paid up cancellation cut short reads `cancelled_ended`, not
  `cancelled_no_access` (#124).
- Five situations for a subscription whose charges are blocked, read before
  the end or late reason on an `active` or `unpaid` one: `blocked_mesub`, and
  `blocked_puller_not_allowed`, `blocked_receiver_not_allowed`,
  `blocked_receiver_account_missing` and `blocked_mint_gone` for the plan's
  setup. The subscriber reads that nothing is theirs to do, the merchant
  what to fix, and both when access ends. A blocked one whose access ended
  no longer reads `ended_plan_ended` (#128).
- `blocked_mint_gone` no longer says access comes back with the first payment
  that goes through: the token no longer exists, so no payment can. Both
  sentences say access does not come back once it ends (#136).
- `pending` offers `transaction` before `submit`
  (`subscriptions.transaction`, `POST /v1/subscriptions/:id/transaction`): a
  fresh transaction when the wallet is ready to sign, or after
  `transaction_expired`. `SituationActionId` gains `transaction` (#136).
- `blocked_reason` can be `receiver_account_frozen`: the token account of the
  wallet that receives the plan's payments is frozen (Mesub-io/backend#395).
  `BlockedReason` has it, and `explain()` reads it as
  `blocked_receiver_account_frozen`: the subscriber reads that nothing is
  theirs to do, the merchant to choose another receiving wallet or ask the
  token's issuer to unfreeze that account (#133).
- `explain()` reads `end_reason` `closed_elsewhere` as
  `ended_authority_closed`, the situation `authority_closed` has: the key
  keeps the old word, so code that branches on it does not change (#144).
- A stopped subscription whose `stop_reason` is `authority_closed` reads
  `stopped_authority_closed`, a new key: nobody can charge it again and it
  cannot be restarted, so the only action is `close`. It read `stopped` and
  offered to subscribe again, which Mesub refuses over it
  (`subscription_stopped`). `stopped` fills `{stop_cause}` from `stop_reason`
  (`out_of_retries`, `retry_deadline_passed`); a stop reason newer than this
  release reads `unknown` (#146).
- `closable` decides `close`: it is offered only where Mesub says the
  subscription can be closed now, and `{closable_from}` dates it in the
  sentence when it cannot yet. `ended_plan_removed`, `ended_plan_replaced`
  and `ended_plan_ended` offer `close` (Mesub closes them since
  Mesub-io/backend#344), with a new confirmation, `confirm_close_over`, that
  does not promise a new subscription; `stopped` offers it once `closable`.
  `ended_plan_removed` no longer tells the merchant that Mesub cannot close
  it (#146).

### Routes for the React widget

- `mesubRoutes` (Express, and Nest through `app.use`) and
  `mesubRouteHandlers` (Next) serve what `@mesub/react` calls: a plan, the
  customer's subscriptions, and each step of subscribing, cancelling, resuming
  and closing. Who is asking comes from your own auth through `customer`; a
  subscription that is not theirs answers 404 (#86).
- `GET /subscriptions/:id` answers one subscription of the customer with what
  Mesub pulls next as `upcoming` (a retry carries `retry_number` and
  `retries_allowed`), its own pull attempts, newest first, as `payments`
  (date, outcome, amount, reason, transaction signature, `retry`,
  `retry_number`, `retries_allowed` and `period_start`, twenty at most), and
  `paid`, the count and the sum Mesub holds for every paid attempt since the
  subscription began. When they cannot be read, both are null and
  `payments_error` says why; the subscription is still answered. From a Mesub
  that does not serve the attempts route yet, the last five are read through
  `/v1/access` as before, with `paid: null`. In `@mesub/node/testing`,
  `fake.setAttempts(id, [...])` gives a subscription its attempts, and
  `attemptsRoute: false` acts as that older Mesub (#89, #91).
- A 2xx from Mesub that the SDK cannot read is answered as a 502
  `unexpected`, no longer with the 2xx it came with (#97).
- The routes read plans from your project's plan list, kept in memory for 60
  seconds per client: `GET /plans/:slug`, which is public, and the price of
  `upcoming` make one call to Mesub a minute at most, whatever the slugs
  asked, and a slug that is not in the list answers 404 `plan_not_found`
  without a call. A change to a plan shows within a minute. A failed read is
  not kept, and `plans.list` and `plans.retrieve` stay uncached (#98).

- `POST /subscriptions/:id/transaction` answers a fresh transaction for the
  signed-in customer's pending subscription, 201 and the body
  `POST /subscriptions` answers; any other customer's is a 404 (#128).
- `GET /plans/:slug` hands on the plan's `token` and `amount_usd`, and each
  of `payments` its `amount_usd`, null from a Mesub that does not price it
  (#130).
- `upcoming` carries `amount_usd`, the plan's amount in dollars at the latest
  price Mesub knows, null when it knows none or the plan could not be read
  (#136).
- `GET /subscriptions` reads the customer's subscriptions by pages of 100 and
  5 pages at most, so one browser request is never more than 5 calls to
  Mesub. It answers `has_more` beside `subscriptions`: true when the customer
  has more than the 500 newest, which are not read (#101).
- A refusal's `message` is Mesub's own only when Mesub worded it (an error
  with an `apiCode`). For any other, the browser reads `Mesub could not
answer this request.`: never the SDK's own message, which may name your
  `baseUrl` or a network error. `payments_error` the same. The `MesubError`
  your server catches is unchanged (#101).
- `mesubRouteHandlers` counts the 64 kB a body may weigh in bytes, as
  `mesubRoutes` does: it answers 413 on a `Content-Length` over it without
  reading, and stops reading at the limit otherwise (#101).
- The routes never hold a browser for Mesub: every read of one request (the
  plan list, a subscription, its attempts, a list, and the read before a
  submit, a cancel, a resume or a close) shares one deadline of 10 s, and a
  429 is handed on at once with its `Retry-After`, never waited out and
  retried. `submit` and the confirms keep their own timeouts, and the same
  methods called from your code keep the client's `timeout` and `maxRetries`
  (#99).
- Mesub refusing your API key (401 `missing_api_key` or `invalid_api_key`),
  or a 403 from something in front of Mesub, is thrown to your framework,
  which logs it and answers 500. It was handed to the browser as a 401, which
  `@mesub/react` reads as "nobody is signed in": every visitor got the
  sign-in screen. The routes' own 401, nobody signed in, is unchanged.

### Webhooks

- `mesub.webhooks.verify(body, headers)`, or `verifyWebhook` without a
  client, checks a webhook Mesub sent (Standard Webhooks): the HMAC-SHA256
  signature over the raw body in constant time, any one of several
  signatures, a timestamp within 5 minutes (`tolerance`). It hands back the
  event, typed by `type`, its subscription and detail checked, and `id`, the
  `webhook-id` to drop duplicates by. The secret is `webhookSecret`,
  `MESUB_WEBHOOK_SECRET` by default, or `secret` per call. A failure throws
  `invalid_webhook`; a verified event that grants access drops the cached no
  (#77).
- `@mesub/node/testing`: `fake.webhook(type)` makes a signed delivery the
  fake's client verifies; `signWebhook` signs a body of your own (#77).
- The fake's `subscription.payment_failed` and `subscription.stopped` carry
  `insufficient_balance`, snake case as Mesub sends it (#144).
- A verified event drops every access answer cached for its customer, the
  yes too: after `subscription.stopped` or `subscription.ended`, `hasAccess`
  says no at once instead of the cached yes for up to five minutes (#84).
- `subscription.renewal_upcoming` is typed: `SubscriptionRenewalUpcomingEvent`,
  whose detail (`RenewalUpcomingDetail`) says whether the coming charge can
  pay and, when it cannot, why (`RenewalIssue`). Its detail is checked,
  `fake.webhook` makes one, and verifying it drops no cached answer: it moves
  no access (#121).
- A webhook sent by hand from the dashboard carries `test: true`, now typed
  on every event. The dashboard sends one for any event type, on a made-up
  subscription. `verify` drops no cached answer for it (#135).
- The README's webhook handler answers 400 only for `invalid_webhook`. For
  `unexpected`, a body Mesub signed that this release cannot read, it logs
  and answers 500: Mesub retries it, and it gets through once you update.
  `id` is documented as the delivery id, one per endpoint. No event comes
  when a cancellation reaches its end, and `subscription.renewed` can come
  late (#135).
- **Breaking.** `event.id` is the event's own id (Mesub-io/backend#482), the
  same for every endpoint and every retry, the one `events.retrieve` takes.
  The `webhook-id` header, which `event.id` was until now, is
  `event.delivery_id`: deduplicate a delivery on it, or an event across
  endpoints on `id`. `event.detail` moved to the top of the event, out of
  `event.data`, which is the subscription alone; the event also carries
  `object`, `network` and `api_version`. A body written before the event
  shape, and kept as it was sent, is handed back in the same shape: its
  detail at the top, and `id`, `network` and `api_version` null (#146).
- `mesub.events.list({ type, subscription, limit, starting_after })` and
  `mesub.events.retrieve(id)` read your project's events of the last 30
  days over `GET /v1/events` (Mesub-io/backend#482), each the very body its
  webhooks carried, to catch up on what an endpoint missed. A page carries
  `available_since`: events before it are not served. Typed as `MesubEvent`
  and `EventList`; a Mesub that predates the route throws a `not_found`
  whose `apiCode` is null (#146).
- `submit` reads a 503 `unavailable` (Mesub-io/backend#505: too many
  submits waiting on the project, nothing signed or sent) as an answer: it
  is replayed after its `Retry-After` as before, but past the replays it is
  thrown as is, `retryable`, with no read back, instead of a
  `MesubSubmitError`, unless an earlier send got no answer. `retry`'s 503
  `unavailable` (the charge could not be queued) now carries `retryAfter`,
  20 s; it is still never sent again (#149).
- `subscription.paused` and `subscription.unpaused` are typed
  (Mesub-io/backend#509): `SubscriptionPausedEvent` and
  `SubscriptionUnpausedEvent`, a seat parked over the tier's cap and brought
  back, `data.paused` saying which. `subscription.ended` gets its own detail,
  `EndedDetail`: `changed_at` and `end_reason: 'cancelled'` (backend#511),
  only when a cancellation reached its end; a
  subscription can now end twice, `cancelled` then `closed`. These come only
  once Mesub turns the access events on. `subscription.created` carries
  `detail.first_payment` (`FirstPayment`: `amount`, `mint`, `signature`), or
  null, sent whatever the flag; absent on older events. All checked (#149).
- Every event carries `sequence` (Mesub-io/backend#502), its place among its
  subscription's events: apply one subscription's events by `sequence`, and
  skip one lower than the last applied. Optional: absent on a body written
  before Mesub numbered events and on one it could not number, which cannot
  be placed (read the subscription instead). One that is not a whole number
  from 1 throws `unexpected` (#149).
- `subscription.access_granted` and `subscription.access_revoked` are typed
  (Mesub-io/backend#507): `SubscriptionAccessGrantedEvent`,
  `SubscriptionAccessRevokedEvent`, and their detail `AccessChangedDetail`,
  `changed_at`, checked to be a date, and since Mesub-io/backend#511
  `blocked_reason` and `access_until`, optional and nullable (absent on an
  older event), checked when present: why charges were held, and the date
  access ended, or on a held grant, ends. Sent exactly when access changes, a date
  passing included, they are the pair to drive access from, ordered by
  `sequence`; `data` carries `access`, `access_until`, `blocked_since` and
  `blocked_reason`. `events.list` takes them as a `type`, and `verify` drops
  the cached answers for their customer. Off until Mesub turns them on
  (#149).
- The README explains rotating the signing secret (Mesub-io/backend#506):
  regenerated with an overlap, each delivery carries the new secret's
  signature and the old one's, and `verify`, which takes one secret, accepts
  either, so deploying the new secret before the overlap ends loses no
  delivery. Nothing changes in the code (#150).

### Testing your integration

- `@mesub/node/testing` exports `FakeMesub`, a fake Mesub behind a `fetch`:
  `grant`, `deny` and `setAccess` set its answers, `client()` gives a real
  `Mesub` wired to it, `fail()` an outage or any error, `requests` what it
  received. Nothing of it reaches the other entries (#65).
- `FakeMesub` answers cancel, resume and close and their confirms, which
  land at once: the subscription and its access answers move, and a step the
  status does not allow is refused with Mesub's code (#50).
- `FakeMesub` models a plan with an end: `grantLastPeriod(customer, plan,
endsAt)` for an answer in its last period, `endPlan(plan)` to end what is
  held on it with `plan_ended`, and an `ends_at` in `plans`. Past its end a
  plan refuses everyone and takes no new subscriber (`plan_ended`), and
  before it no `access_until` or pull is served later than it (#124).
- `FakeMesub` keeps one checkout per customer on a wallet, as Mesub does
  since Mesub-io/backend#311: `create` again for the same plan, wallet and
  customer (`external_id`, else `email`) answers the same subscription,
  another customer gets its own, and once one lands the others on that
  wallet expire and a new `create` is refused `already_subscribed` (#100).
- `FakeMesub` answers `subscriptions.transaction` for a pending
  subscription, with the terms `create` gave it, and refuses any other
  (`not_awaiting_signature`, `plan_ended`, `already_subscribed`). Its access
  answers, subscriptions and webhooks carry `blocked_since` and
  `blocked_reason`, null unless a test sets them (#128).
- `FakeMesub` plans carry `token` and `amount_usd`: USDC, verified and worth
  its `amount_display` by default. A plan declared with a `token` (some of
  its fields are enough) or a null `symbol` is unverified with no symbol and
  no dollar value unless told. An attempt of `setAttempts` is priced `9.99`,
  and not priced when given another `amount` and no `amount_usd` (#130).
- `FakeMesub` serves the `revalidate_after` Mesub does: 10 for a no, and for
  a yes the seconds to its next charge, retry or end, from 10 to 300; a list
  gets its soonest yes, or 10. A client keeps a yes up to five minutes, as
  against Mesub: `new FakeMesub({ revalidateAfter: 0 })` shows every change
  on the next call (#134).
- `FakeMesub` refuses as Mesub does. `create` and `transaction` beside a
  subscription the wallet holds answer by its status: `already_subscribed`,
  `subscription_cancelled` or `payment_pending`. `close` of a stopped
  subscription nobody cancelled answers `subscription_not_cancelled`, and
  one ended with its plan closes. A wallet that is not base58 (32 to 44
  characters) or an invalid email is a 400 `invalid_request` (#134).
- `FakeMesub` lists as Mesub does: no `superseded` subscription, and a 400
  for a `starting_after` it does not hold. An error's `retryable` follows its
  code, true for `subscription_changed` (#134).
- `FakeMesub` serves what Mesub-io/backend serves since #402, #469 to #472
  and #482: `subscription_id` on an answer about a subscription it holds,
  `stop_reason`, `closable` and `closable_from` worked out from what its
  close takes (a test may set them on an answer), `transaction_expires_at`,
  a `Mesub-Request-Id` on every answer and `request_id` in every error body.
  A stopped subscription whose authority closed closes at once, and refuses
  a comeback (`subscription_stopped`). It serves `/v1/events`: what its
  submits and confirms raise, and what `addEvent(type, fields)` records,
  within 30 days and from `eventsSince`. **Breaking:** `fake.webhook()`
  signs the event shape, with an `evt_fake_...` id; its `id` field is the
  event's, and `delivery_id` the `webhook-id` (#146).
- `FakeMesub` numbers each subscription's events from 1 (`sequence`, or
  `sequence: null` in `addEvent` and `webhook` to leave it out; 1 on the
  `test` event) and serves a millisecond's events by it, highest first.
  `addEvent` and `webhook` make `subscription.access_granted` and
  `subscription.access_revoked` with `detail.changed_at`, `blocked_reason` and
  `access_until` worked out from the subscription as Mesub's `accessCauseOf`, the revoked one on
  an ended subscription without access. `new FakeMesub({ accessEvents: true
})` raises `access_granted` after a submit's `created`, as Mesub with its
  `ACCESS_EVENTS` flag on; off by default. Held to Mesub-io/backend
  `openapi/v1.json` at bb1c947 (backend#511, on #509), each webhook against its
  own schema (#149).
- `FakeMesub`: a submit's `subscription.created` tells its `first_payment`,
  the plan's amount and mint; `addEvent` and `webhook` make
  `subscription.paused` (on a paused seat) and `subscription.unpaused`, and
  an `ended` on a cancellation that reached its end carries `changed_at` and
  `end_reason`.
  `park(id)` and `unpark(id)` park a seat and bring it back, raising
  `paused` and `unpaused` with `accessEvents` (#149).
- `FakeMesub` sends `Retry-After` with a 503 on every POST under
  `/v1/subscriptions`, as Mesub must there: 2 s for `unavailable` on submit,
  20 s for `unavailable` on retry, 10 s otherwise, unless the failure names
  one. The spec test holds the fake to the `Retry-After` the spec requires
  (#149).
- `FakeMesub` answers `Mesub-Version` on every answer, errors included, as
  Mesub does, and refuses a version it does not serve, after the key, with a
  400 `unsupported_version`; a call naming none is served. The spec test
  holds every answer to each header the spec marks required (#149).
- `FakeMesub` refuses Pay now as Mesub does: `subscription_paused`,
  `plan_ended`, and `retry_too_soon` with `Retry-After` by the new `tier`
  option (`dev` by default), and on `free` `retry_deadline_passed` and
  `retries_spent`. `fail({ code: 'retry_too_soon' })` sends the tier's wait.
  `addSubscription` dates a row by its `status` (an active one is paid for 30
  days), and refuses a wallet that is not one: a row added then cancelled
  keeps its period. `webhook('test')` is Mesub's test delivery (`test: true`,
  `sub_test`, `user_123`), and `webhook()` carries a subscription the fake
  holds. A submit is refused `plan_ended` past the plan's end and 400 without
  `terms_signature`. A missing key is `missing_api_key`, a list `limit`
  outside 1 to 100 a 400. Ids are each fake's own and start over on
  `reset()`; `signWebhook` names its deliveries `msg_signed_...` (#152).

### Errors

- Every failure is a `MesubError` with a stable `code`, the back's own
  `apiCode`, `retryable`, `status`, `body` and `retryAfter` (#60).
- A `MesubError` carries `requestId`, the id Mesub gave the request, from
  its `Mesub-Request-Id` header, or the error body's `request_id` when a
  proxy dropped the header (Mesub-io/backend#472): log it, and quote it to
  Mesub support. Null when no response came back (#146).
- Every answer is checked against the shape the SDK types before it is used
  or cached; anything else throws `unexpected` (#59).
- `subscriptions.create` checks `costs` field by field, `rent`, `fee` and
  `total`, as it is typed: amounts are whole numbers as strings, and
  `rent.authority` may be null (#101).
- An answer to `subscriptions.retry` it cannot read names
  `POST /v1/subscriptions/:id/retry` and status 202, no longer
  `GET /v1/subscriptions/:id` and 200 (#136).
- Whether a GET is sent again comes from Mesub's `retryable`, or the status
  without one: an `x-should-retry` header, which Mesub never sends, is no
  longer read (#136).
- The docs say when `retryAfter` comes on a 409 (`retry_too_soon`,
  `comeback_period_rolling`), and that `pending_cap_reached` is a quota, not
  a rate. `retry` lists `pull_running` and `subscription_changed`; `close`
  says which subscriptions Mesub closes. The README's snippets compile under
  `strict` (#135).

### Releases and CI

- Published from a version tag on main only, after a reviewer approves the
  `npm` environment, with npm provenance and no npm token stored (#18, #67).
- The contract test runs in CI against a back built from Mesub-io/backend,
  covering `/v1/access` by external id and email, `/v1/subscriptions` and
  `/v1/plans` (#66).
- Coverage is measured in CI, with a 90% floor (#68).
- Tested on Node 22 and 24, Express 4 and 5.
- What `FakeMesub` serves is checked, strictly, against the back's
  `openapi/v1.json`, copied to `test/fixtures` with the commit it came from:
  a field too many or one missing fails without a back running (#146).
