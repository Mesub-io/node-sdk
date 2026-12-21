import { explain, MesubError } from '../src/index.js';
import { FakeMesub } from '../src/testing.js';

const USER = { external_id: 'user_42' };
const PAYEE = 'SysvarRent111111111111111111111111111111111';

async function codeOf(promise: Promise<unknown>) {
    const error = await promise.catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(MesubError);
    return `${(error as MesubError).status} ${(error as MesubError).apiCode}`;
}

describe('FakeMesub, offers', () => {
    describe('addOffer', () => {
        it('seeds a lifetime of 200 USDC granting pro, active', async () => {
            const fake = new FakeMesub();
            const offer = fake.addOffer();

            expect(offer).toMatchObject({
                id: 'offer_fake_1',
                access: { slug: 'pro', name: 'pro' },
                name: 'pro lifetime',
                status: 'active',
                token: 'USDC',
                mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
                decimals: 6,
                amount: '200000000',
                amount_usd: '200',
                access_kind: 'lifetime',
                access_days: null,
                stops_with_plans: true,
            });
            await expect(fake.client().offers.retrieve(offer.id)).resolves.toEqual(offer);
        });

        it('takes a pass, a token and an access given in full', () => {
            const fake = new FakeMesub();

            expect(
                fake.addOffer({
                    access: { slug: 'gold', name: 'Gold' },
                    access_kind: 'pass',
                    token: 'SOL',
                    amount: '1000000000',
                }),
            ).toMatchObject({
                access: { slug: 'gold', name: 'Gold' },
                name: 'Gold 30 days',
                access_days: 30,
                token: 'SOL',
                mint: null,
                token_program: null,
                decimals: 9,
                asset_id: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
                amount_usd: null,
            });
        });

        it('names a plan of plans as its access, by the plan name', () => {
            const fake = new FakeMesub({ plans: [{ slug: 'pro', name: 'Pro' }] });

            expect(fake.addOffer().access).toEqual({ slug: 'pro', name: 'Pro' });
        });
    });

    describe('list, create, retrieve, update, archive', () => {
        it('creates an offer the list and retrieve then answer, newest first', async () => {
            const fake = new FakeMesub();
            const mesub = fake.client();
            const first = fake.addOffer();
            const created = await mesub.offers.create({
                name: 'Gold pass',
                new_access: { name: 'Gold' },
                token: 'USDT',
                amount: '9990000',
                access_kind: 'pass',
                access_days: 7,
            });

            expect(created).toMatchObject({
                id: 'offer_fake_2',
                access: { slug: 'gold', name: 'Gold' },
                description: null,
                token: 'USDT',
                amount_usd: '9.99',
                access_days: 7,
                payout_address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
            });
            await expect(mesub.offers.list()).resolves.toEqual({ offers: [created, first] });
            await expect(mesub.offers.list({ access: 'gold' })).resolves.toEqual({
                offers: [created],
            });
            expect(fake.requests.at(-1)?.query).toEqual({ access: 'gold' });
        });

        it('makes an access named after the offer when none is named, under a free slug', async () => {
            const fake = new FakeMesub({ plans: ['pro'] });

            const offer = await fake.client().offers.create({
                name: 'Pro',
                mint: 'BonkFakeMint1111111111111111111111111111111',
                amount: '5',
                access_kind: 'lifetime',
                payout_address: PAYEE,
            });

            expect(offer).toMatchObject({
                access: { slug: 'pro-2', name: 'Pro' },
                token: null,
                token_program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
                amount_usd: null,
                payout_address: PAYEE,
            });
        });

        it('refuses what Mesub refuses, with its codes', async () => {
            const fake = new FakeMesub({ plans: ['pro'] });
            const mesub = fake.client();
            const base = { name: 'Pro lifetime', token: 'USDC', amount: '1' } as const;

            await expect(
                codeOf(mesub.offers.create({ ...base, access_kind: 'pass' })),
            ).resolves.toBe('400 invalid_request');
            await expect(
                codeOf(mesub.offers.create({ ...base, access_kind: 'lifetime', access_days: 3 })),
            ).resolves.toBe('400 invalid_request');
            await expect(
                codeOf(
                    mesub.offers.create({
                        ...base,
                        access_kind: 'lifetime',
                        access: 'pro',
                        new_access: { name: 'Pro' },
                    }),
                ),
            ).resolves.toBe('400 invalid_request');
            await expect(
                codeOf(mesub.offers.create({ ...base, name: 'Pro 😀', access_kind: 'lifetime' })),
            ).resolves.toBe('400 invalid_request');
            await expect(
                codeOf(
                    mesub.offers.create({
                        name: 'Wrapped',
                        mint: 'So11111111111111111111111111111111111111112',
                        amount: '1',
                        access_kind: 'lifetime',
                    }),
                ),
            ).resolves.toBe('400 token_not_offered');
            await expect(
                codeOf(mesub.offers.create({ ...base, access: 'gold', access_kind: 'lifetime' })),
            ).resolves.toBe('404 access_not_found');
            await expect(codeOf(mesub.offers.retrieve('nope'))).resolves.toBe(
                '404 offer_not_found',
            );
            await expect(codeOf(mesub.offers.list({ access: 'gold' }))).resolves.toBe(
                '400 invalid_request',
            );
        });

        it('caps the active offers with offerCap, an archive freeing a place', async () => {
            const fake = new FakeMesub({ offerCap: 1, tier: 'free' });
            const mesub = fake.client();
            const params = {
                name: 'Pro lifetime',
                access: 'pro',
                token: 'USDC',
                amount: '1',
                access_kind: 'lifetime',
            } as const;
            const offer = await mesub.offers.create(params);

            const refusal = await mesub.offers.create(params).catch((caught: unknown) => caught);
            expect(refusal).toMatchObject({
                status: 403,
                code: 'forbidden',
                apiCode: 'offer_cap_reached',
            });
            expect((refusal as MesubError).message).toContain('FREE tier');

            await mesub.offers.archive(offer.id);
            await expect(mesub.offers.create(params)).resolves.toMatchObject({ status: 'active' });
        });

        it('takes a cap or any refusal through fail()', async () => {
            const fake = new FakeMesub();
            fake.fail({ status: 403, code: 'offer_cap_reached' });

            await expect(
                codeOf(
                    fake.client().offers.create({
                        name: 'Pro',
                        token: 'USDC',
                        amount: '1',
                        access_kind: 'lifetime',
                    }),
                ),
            ).resolves.toBe('403 offer_cap_reached');
        });

        it('moves an unsold offer to another access, the one it leaves gone', async () => {
            const fake = new FakeMesub({ plans: ['pro'] });
            const mesub = fake.client();
            const offer = fake.addOffer({ access: { slug: 'extra', name: 'Extra' } });

            await expect(mesub.offers.update(offer.id, { access: 'pro' })).resolves.toMatchObject({
                access: { slug: 'pro', name: 'pro' },
            });
            expect(fake.requests.at(-1)).toMatchObject({ body: { access: 'pro' } });
            await expect(codeOf(mesub.accesses.retrieve('extra'))).resolves.toBe(
                '404 access_not_found',
            );
            await expect(codeOf(mesub.offers.update(offer.id, { access: 'nope' }))).resolves.toBe(
                '404 access_not_found',
            );
            await expect(
                codeOf(mesub.offers.update(offer.id, { access: 'Not A Slug' })),
            ).resolves.toBe('400 invalid_request');
        });

        it('keeps the access of an offer someone paid: offer_access_fixed', async () => {
            const fake = new FakeMesub({ plans: ['pro', 'team'] });
            const mesub = fake.client();
            const offer = fake.addOffer();
            fake.pay((await mesub.offers.checkout(offer.id, USER)).purchase.id);

            await expect(codeOf(mesub.offers.update(offer.id, { access: 'team' }))).resolves.toBe(
                '409 offer_access_fixed',
            );
            // Its own access again moves nothing.
            await expect(mesub.offers.update(offer.id, { access: 'pro' })).resolves.toMatchObject({
                access: { slug: 'pro' },
            });
        });

        it('updates the terms, and recomputes the price in dollars', async () => {
            const fake = new FakeMesub();
            const mesub = fake.client();
            const offer = fake.addOffer();

            const updated = await mesub.offers.update(offer.id, {
                name: 'Pro forever',
                description: 'All of it.',
                amount: '150000000',
                stops_with_plans: false,
            });

            expect(updated).toMatchObject({
                id: offer.id,
                access: offer.access,
                name: 'Pro forever',
                description: 'All of it.',
                amount: '150000000',
                amount_usd: '150',
                stops_with_plans: false,
            });
            expect(fake.requests.at(-1)).toMatchObject({ method: 'PATCH' });
            await expect(
                mesub.offers.update(offer.id, { description: null, token: 'SOL', amount: '7' }),
            ).resolves.toMatchObject({ description: null, token: 'SOL', amount_usd: null });
            await expect(
                mesub.offers.update(offer.id, { access_kind: 'pass', access_days: 30 }),
            ).resolves.toMatchObject({ access_kind: 'pass', access_days: 30 });
            await expect(
                mesub.offers.update(offer.id, { access_kind: 'lifetime' }),
            ).resolves.toMatchObject({ access_kind: 'lifetime', access_days: null });
        });

        it('refuses an update as Mesub does', async () => {
            const fake = new FakeMesub();
            const mesub = fake.client();
            const offer = fake.addOffer();

            await expect(codeOf(mesub.offers.update(offer.id, { token: 'USDT' }))).resolves.toBe(
                '400 offer_amount_required',
            );
            await expect(
                codeOf(mesub.offers.update(offer.id, { access_kind: 'pass' })),
            ).resolves.toBe('400 invalid_request');
            await expect(codeOf(mesub.offers.update('nope', { name: 'X' }))).resolves.toBe(
                '404 offer_not_found',
            );

            await mesub.offers.checkout(offer.id, USER);
            await expect(
                codeOf(mesub.offers.update(offer.id, { access_kind: 'pass', access_days: 7 })),
            ).resolves.toBe('409 offer_terms_fixed');

            await mesub.offers.archive(offer.id);
            await expect(codeOf(mesub.offers.update(offer.id, { name: 'X' }))).resolves.toBe(
                '409 offer_archived',
            );
        });

        it('archives once, the same answer asked again', async () => {
            const fake = new FakeMesub();
            const mesub = fake.client();
            const offer = fake.addOffer();

            const archived = await mesub.offers.archive(offer.id);
            expect(archived.status).toBe('archived');
            await expect(mesub.offers.archive(offer.id)).resolves.toEqual(archived);
            await expect(codeOf(mesub.offers.archive('nope'))).resolves.toBe('404 offer_not_found');
        });

        it('puts an archived or stopped offer on sale again, under offerCap', async () => {
            const fake = new FakeMesub({ offerCap: 1, tier: 'free' });
            const mesub = fake.client();
            const archived = fake.addOffer({ status: 'archived' });
            const stopped = fake.addOffer({ status: 'stopped', stops_with_plans: false });

            await expect(mesub.offers.activate(archived.id)).resolves.toMatchObject({
                status: 'active',
            });
            await expect(mesub.offers.activate(archived.id)).resolves.toMatchObject({
                status: 'active',
            });
            await expect(codeOf(mesub.offers.activate(stopped.id))).resolves.toBe(
                '403 offer_cap_reached',
            );
            await mesub.offers.archive(archived.id);
            await expect(mesub.offers.activate(stopped.id)).resolves.toMatchObject({
                status: 'active',
            });
            await expect(codeOf(mesub.offers.activate('nope'))).resolves.toBe(
                '404 offer_not_found',
            );
        });

        it('refuses a stopped offer that stops with its plans, until turned off', async () => {
            const fake = new FakeMesub();
            const mesub = fake.client();
            const stopped = fake.addOffer({ status: 'stopped' });

            await expect(codeOf(mesub.offers.activate(stopped.id))).resolves.toBe(
                '409 offer_plans_stopped',
            );
            await expect(
                mesub.offers.update(stopped.id, { stops_with_plans: false }),
            ).resolves.toMatchObject({ status: 'stopped' });
            await expect(mesub.offers.activate(stopped.id)).resolves.toMatchObject({
                status: 'active',
            });
        });
    });

    describe('checkout and pay', () => {
        it('opens a purchase on a made-up link, and answers it again for the same customer', async () => {
            const fake = new FakeMesub();
            const mesub = fake.client();
            const offer = fake.addOffer();

            const first = await mesub.offers.checkout(offer.id, {
                ...USER,
                email: 'ada@example.com',
            });
            expect(first.url).toBe('https://checkout.mesub.test/pay/chk_fake_1');
            expect(first.purchase).toMatchObject({
                id: 'pur_fake_1',
                status: 'open',
                offer_id: offer.id,
                slug: 'pro',
                external_id: 'user_42',
                email: 'ada@example.com',
                wallet: null,
                asset: offer.asset_id,
                amount: '200000000',
                access_kind: 'lifetime',
                access_until: null,
                paid_at: null,
            });

            const again = await mesub.offers.checkout(offer.id, {
                ...USER,
                email: 'ada@example.com',
            });
            expect(again.url).toBe('https://checkout.mesub.test/pay/chk_fake_2');
            expect(again.purchase.id).toBe('pur_fake_1');

            const other = await mesub.offers.checkout(offer.id, USER);
            expect(other.purchase.id).toBe('pur_fake_2');
        });

        it('pays a lifetime: access by external id with source purchase, then offer_already_paid', async () => {
            const fake = new FakeMesub({ plans: ['team'] });
            const mesub = fake.client();
            const offer = fake.addOffer();
            const { purchase } = await mesub.offers.checkout(offer.id, USER);

            const paid = fake.pay(purchase.id);

            expect(paid).toMatchObject({
                status: 'paid',
                wallet: '11111111111111111111111111111111',
                amount_to_merchant: '200000000',
                tx_id: `fake_purchase_${purchase.id}`,
                access_until: null,
            });
            await expect(mesub.access(USER, 'pro')).resolves.toMatchObject({
                access: true,
                source: 'purchase',
                status: 'none',
                access_until: null,
            });
            await expect(mesub.hasAccess(USER, 'pro')).resolves.toBe(true);
            await expect(codeOf(mesub.offers.checkout(offer.id, USER))).resolves.toBe(
                '409 offer_already_paid',
            );
        });

        it('pays a pass for its days, a rebuy running after it', async () => {
            const fake = new FakeMesub({ revalidateAfter: 0 });
            const mesub = fake.client();
            const offer = fake.addOffer({ access_kind: 'pass', access_days: 30 });
            const paidAt = new Date('2026-12-01T00:00:00.000Z');

            const one = await mesub.offers.checkout(offer.id, USER);
            expect(fake.pay(one.purchase.id, { paid_at: paidAt }).access_until).toBe(
                '2026-12-31T00:00:00.000Z',
            );
            const two = await mesub.offers.checkout(offer.id, USER);
            expect(fake.pay(two.purchase.id, { paid_at: paidAt }).access_until).toBe(
                '2027-01-30T00:00:00.000Z',
            );
            await expect(mesub.access(USER, 'pro')).resolves.toMatchObject({
                access: true,
                source: 'purchase',
                access_until: '2027-01-30T00:00:00.000Z',
            });
        });

        it('stacks a pass across the offers of one access, for the same customer only', async () => {
            const fake = new FakeMesub({ revalidateAfter: 0 });
            const mesub = fake.client();
            const month = fake.addOffer({ access_kind: 'pass', access_days: 30 });
            const week = fake.addOffer({ name: 'Pro week', access_kind: 'pass', access_days: 7 });
            const paidAt = new Date('2026-12-01T00:00:00.000Z');

            fake.pay((await mesub.offers.checkout(month.id, USER)).purchase.id, {
                paid_at: paidAt,
            });
            const other = await mesub.offers.checkout(week.id, { external_id: 'user_43' });
            const mine = await mesub.offers.checkout(week.id, USER);

            expect(fake.pay(other.purchase.id, { paid_at: paidAt }).access_until).toBe(
                '2026-12-08T00:00:00.000Z',
            );
            expect(fake.pay(mine.purchase.id, { paid_at: paidAt }).access_until).toBe(
                '2027-01-07T00:00:00.000Z',
            );
        });

        it('sells to a customer named by email alone, apart from the same email under an id', async () => {
            const fake = new FakeMesub({ revalidateAfter: 0 });
            const mesub = fake.client();
            const pass = fake.addOffer({ access_kind: 'pass', access_days: 30 });
            const paidAt = new Date('2026-12-01T00:00:00.000Z');

            const byEmail = await mesub.offers.checkout(pass.id, { email: ' Ada@Example.com' });
            expect(byEmail.purchase).toMatchObject({ external_id: null, email: 'ada@example.com' });
            fake.pay(byEmail.purchase.id, { paid_at: paidAt });
            const byId = await mesub.offers.checkout(pass.id, {
                external_id: 'user_ada',
                email: 'ada@example.com',
            });
            // Another customer: no stacking on the email-only one.
            expect(fake.pay(byId.purchase.id, { paid_at: paidAt }).access_until).toBe(
                '2026-12-31T00:00:00.000Z',
            );
            const again = await mesub.offers.checkout(pass.id, { email: 'ada@example.com' });
            expect(fake.pay(again.purchase.id, { paid_at: paidAt }).access_until).toBe(
                '2027-01-30T00:00:00.000Z',
            );

            await expect(mesub.access({ email: 'ada@example.com' }, 'pro')).resolves.toMatchObject({
                access: true,
                source: 'purchase',
            });
            const listed = await mesub.purchases.list({ email: 'ADA@example.com' });
            expect(listed.data.map((each) => each.id).sort()).toEqual(
                [byEmail.purchase.id, byId.purchase.id, again.purchase.id].sort(),
            );
            expect(fake.requests.at(-1)).toMatchObject({ query: { email: 'ADA@example.com' } });
            await expect(codeOf(mesub.purchases.list({ email: 'not an email' }))).resolves.toBe(
                '400 invalid_request',
            );
        });

        it('refuses a pass to a lifetime holder of its access: lifetime_already_held', async () => {
            const fake = new FakeMesub();
            const mesub = fake.client();
            const lifetime = fake.addOffer();
            const pass = fake.addOffer({ name: 'Pro month', access_kind: 'pass', access_days: 30 });
            fake.pay((await mesub.offers.checkout(lifetime.id, USER)).purchase.id);

            await expect(codeOf(mesub.offers.checkout(pass.id, USER))).resolves.toBe(
                '409 lifetime_already_held',
            );
            await expect(
                mesub.offers.checkout(pass.id, { external_id: 'user_43' }),
            ).resolves.toMatchObject({ purchase: { status: 'open' } });
        });

        it('refuses a second lifetime of the same access: lifetime_already_held', async () => {
            const fake = new FakeMesub();
            const mesub = fake.client();
            const first = fake.addOffer();
            const second = fake.addOffer({ name: 'Pro forever, again' });
            fake.pay((await mesub.offers.checkout(first.id, USER)).purchase.id);

            await expect(codeOf(mesub.offers.checkout(second.id, USER))).resolves.toBe(
                '409 lifetime_already_held',
            );
            await expect(codeOf(mesub.offers.checkout(first.id, USER))).resolves.toBe(
                '409 offer_already_paid',
            );
            await expect(
                mesub.offers.checkout(second.id, { external_id: 'user_43' }),
            ).resolves.toMatchObject({ purchase: { status: 'open' } });
        });

        it('refuses a checkout past purchaseCap: purchase_cap_reached', async () => {
            const fake = new FakeMesub({ purchaseCap: 1 });
            const mesub = fake.client();
            const pass = fake.addOffer({ access_kind: 'pass', access_days: 30 });
            const open = await mesub.offers.checkout(pass.id, USER);
            // An open purchase takes no place: only paid ones count.
            await expect(
                mesub.offers.checkout(pass.id, { external_id: 'user_43' }),
            ).resolves.toMatchObject({ purchase: { status: 'open' } });
            fake.pay(open.purchase.id);

            await expect(codeOf(mesub.offers.checkout(pass.id, USER))).resolves.toBe(
                '409 purchase_cap_reached',
            );
            const uncapped = new FakeMesub();
            const offer = uncapped.addOffer({ access_kind: 'pass', access_days: 30 });
            uncapped.pay((await uncapped.client().offers.checkout(offer.id, USER)).purchase.id);
            await expect(uncapped.client().offers.checkout(offer.id, USER)).resolves.toMatchObject({
                purchase: { status: 'open' },
            });
        });

        it('serves an active offer as not available once purchaseCap is taken', async () => {
            const fake = new FakeMesub({ purchaseCap: 1 });
            const mesub = fake.client();
            const offer = fake.addOffer();
            await expect(mesub.offers.retrieve(offer.id)).resolves.toMatchObject({
                available: true,
            });

            fake.pay((await mesub.offers.checkout(offer.id, USER)).purchase.id);

            await expect(mesub.offers.retrieve(offer.id)).resolves.toMatchObject({
                status: 'active',
                available: false,
            });
            await expect(mesub.offers.list()).resolves.toMatchObject({
                offers: [{ id: offer.id, available: false }],
            });
        });

        it('opens a new purchase at the new price once the offer is edited', async () => {
            const fake = new FakeMesub();
            const mesub = fake.client();
            const offer = fake.addOffer();
            const before = await mesub.offers.checkout(offer.id, USER);
            await mesub.offers.update(offer.id, { amount: '150000000' });

            const after = await mesub.offers.checkout(offer.id, USER);

            expect(after.purchase.id).not.toBe(before.purchase.id);
            expect(after.purchase).toMatchObject({ status: 'open', amount: '150000000' });
            await expect(mesub.offers.checkout(offer.id, USER)).resolves.toMatchObject({
                purchase: { id: after.purchase.id },
            });
        });

        it('leaves a subscription that reaches further, and a lifetime over a pass', async () => {
            const fake = new FakeMesub({ revalidateAfter: 0 });
            const mesub = fake.client();
            const far = new Date(Date.now() + 400 * 24 * 3600 * 1000).toISOString();
            fake.grant(USER, 'pro', { access_until: far });
            const pass = fake.addOffer({ access_kind: 'pass', access_days: 30 });

            fake.pay((await mesub.offers.checkout(pass.id, USER)).purchase.id);
            await expect(mesub.access(USER, 'pro')).resolves.toMatchObject({
                access_until: far,
                status: 'active',
            });

            const lifetime = fake.addOffer({ name: 'Pro for good' });
            fake.pay((await mesub.offers.checkout(lifetime.id, USER)).purchase.id);
            await expect(mesub.access(USER, 'pro')).resolves.toMatchObject({
                source: 'purchase',
                access_until: null,
                status: 'active',
            });
        });

        it('raises purchase.paid, on /v1/events and through webhook', async () => {
            const fake = new FakeMesub();
            const mesub = fake.client();
            const offer = fake.addOffer();
            const paid = (await mesub.offers.checkout(offer.id, USER)).purchase;
            await mesub.offers.checkout(offer.id, { external_id: 'user_7' });

            fake.pay(paid.id);

            const { data } = await mesub.events.list();
            expect(data.map((event) => [event.type, event.data.id])).toEqual([
                ['purchase.paid', paid.id],
            ]);
            await expect(mesub.access({ external_id: 'user_7' }, 'pro')).resolves.toMatchObject({
                access: false,
            });

            const { body, headers } = await fake.webhook('purchase.paid', {
                purchase: { id: paid.id },
            });
            const event = await mesub.webhooks.verify(body, headers);
            expect(event).toMatchObject({
                type: 'purchase.paid',
                data: { id: paid.id, status: 'paid', external_id: 'user_42' },
            });
        });

        it('answers the checkout URL a test chose, and lists its purchases', async () => {
            const fake = new FakeMesub({
                checkoutUrl: (purchase) => `http://localhost:3000/pay/${purchase.id}`,
            });
            const offer = fake.addOffer();
            const { url } = await fake.client().offers.checkout(offer.id, USER);

            expect(url).toBe('http://localhost:3000/pay/pur_fake_1');
            const id = url.split('/').at(-1)!;
            expect(fake.purchases).toMatchObject([{ id, status: 'open' }]);
            fake.pay(id);
            expect(fake.purchases).toMatchObject([{ id, status: 'paid' }]);
        });

        it('throws for a purchase it does not hold, or one not open', async () => {
            const fake = new FakeMesub();
            const offer = fake.addOffer();
            const { purchase } = await fake.client().offers.checkout(offer.id, USER);

            expect(() => fake.pay('pur_nope')).toThrow('holds no purchase pur_nope');
            fake.pay(purchase.id);
            expect(() => fake.pay(purchase.id)).toThrow('is paid, not open');
        });

        it('refuses a checkout as Mesub does', async () => {
            const fake = new FakeMesub();
            const mesub = fake.client();
            const offer = fake.addOffer();
            const stopped = fake.addOffer({ status: 'stopped' });

            await expect(
                codeOf(mesub.offers.checkout(offer.id, { external_id: '' })),
            ).resolves.toBe('400 invalid_request');
            await expect(codeOf(mesub.offers.checkout(offer.id, {}))).resolves.toBe(
                '400 customer_required',
            );
            await expect(
                codeOf(
                    mesub.offers.checkout(offer.id, { ...USER, success_url: 'http://example.com' }),
                ),
            ).resolves.toBe('400 invalid_request');
            await expect(
                mesub.offers.checkout(offer.id, {
                    ...USER,
                    success_url: 'http://localhost:3000/thanks',
                }),
            ).resolves.toMatchObject({ purchase: { status: 'open' } });
            await expect(codeOf(mesub.offers.checkout('nope', USER))).resolves.toBe(
                '404 offer_not_found',
            );
            await expect(codeOf(mesub.offers.checkout(stopped.id, USER))).resolves.toBe(
                '409 offer_stopped',
            );
            await mesub.offers.archive(offer.id);
            await expect(codeOf(mesub.offers.checkout(offer.id, USER))).resolves.toBe(
                '409 offer_archived',
            );
        });
    });

    describe('grant with a purchase source', () => {
        it('answers an access granted by hand, on a slug plans leave out', async () => {
            const fake = new FakeMesub({ plans: ['team'] });
            const mesub = fake.client();

            fake.grant(USER, 'lifetime-club', { source: 'purchase' });

            await expect(mesub.access(USER, 'lifetime-club')).resolves.toMatchObject({
                access: true,
                source: 'purchase',
                access_until: null,
            });
            await expect(codeOf(mesub.access(USER, 'nope'))).resolves.toBe('404 plan_not_found');
        });

        it('has no subscription beside it unless told, so explain says there is nothing to pay', async () => {
            const fake = new FakeMesub();
            const mesub = fake.client();
            const running = { external_id: 'user_running' };

            fake.grant(USER, 'pro', { source: 'purchase' });
            fake.grant(running, 'pro', { source: 'purchase', status: 'active' });

            const answer = await mesub.access(USER, 'pro');
            expect(answer).toMatchObject({ status: 'none', payment_status: 'none' });
            expect(explain(answer).key).toBe('purchase_lifetime');
            expect((await mesub.access(running, 'pro')).status).toBe('active');
        });

        it('is not cut by the end of a plan under the same slug', async () => {
            const past = new Date(Date.now() - 1000).toISOString();
            const fake = new FakeMesub({ plans: [{ slug: 'pro', ends_at: past }] });

            fake.grant(USER, 'pro', { source: 'purchase' });

            await expect(fake.client().hasAccess(USER, 'pro')).resolves.toBe(true);
        });
    });

    describe('accesses', () => {
        it('lists each plan of plans and each access offers made, oldest first', async () => {
            const fake = new FakeMesub({ plans: [{ slug: 'pro', name: 'Pro' }] });
            const mesub = fake.client();
            const lifetime = fake.addOffer();
            const gold = await mesub.offers.create({
                name: 'Gold',
                token: 'USDC',
                amount: '1',
                access_kind: 'lifetime',
            });

            const { accesses } = await mesub.accesses.list();

            expect(accesses).toMatchObject([
                {
                    slug: 'pro',
                    name: 'Pro',
                    plans: [{ slug: 'pro', status: 'active' }],
                    offers: [{ id: lifetime.id, name: 'Pro lifetime', status: 'active' }],
                },
                {
                    slug: 'gold',
                    name: 'Gold',
                    plans: [],
                    offers: [{ id: gold.id, name: 'Gold', status: 'active' }],
                },
            ]);
            await expect(mesub.accesses.retrieve('gold')).resolves.toEqual(accesses[1]);
            await expect(codeOf(mesub.accesses.retrieve('silver'))).resolves.toBe(
                '404 access_not_found',
            );
        });

        it('answers any slug when no plans are given, as for a plan', async () => {
            const fake = new FakeMesub();

            await expect(fake.client().accesses.list()).resolves.toEqual({ accesses: [] });
            await expect(fake.client().accesses.retrieve('pro')).resolves.toMatchObject({
                slug: 'pro',
                plans: [{ slug: 'pro', status: 'active' }],
                offers: [],
            });
        });
    });

    describe('plan offer variants', () => {
        it('answers the ladder of a monthly plan, prefilled, no access until the first', async () => {
            const fake = new FakeMesub({
                plans: [{ slug: 'pro', name: 'Pro', amount: '10000000' }],
            });

            await expect(fake.client().plans.offerVariants('pro')).resolves.toEqual({
                plan: 'pro',
                period_hours: 720,
                access: null,
                token: 'USDC',
                mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
                decimals: 6,
                variants: [
                    {
                        access_kind: 'pass',
                        access_days: 30,
                        name: 'Pro 30 days',
                        amount: '10000000',
                        taken: false,
                    },
                    {
                        access_kind: 'pass',
                        access_days: 365,
                        name: 'Pro 1 year',
                        amount: '120000000',
                        taken: false,
                    },
                    {
                        access_kind: 'lifetime',
                        access_days: null,
                        name: 'Pro lifetime',
                        amount: null,
                        taken: false,
                    },
                ],
            });
        });

        it.each([
            [24, [1, 7, null]],
            [168, [7, 30, null]],
            [8760, [365, null]],
            [72, [3, null]],
            [36, [null]],
        ])('draws the ladder of a plan billed every %i hours', async (hours, days) => {
            const fake = new FakeMesub({ plans: [{ slug: 'pro', period_hours: hours }] });
            const { variants } = await fake.client().plans.offerVariants('pro');

            expect(variants.map((variant) => variant.access_days)).toEqual(days);
        });

        it('creates variants into the plan own access, then marks them taken', async () => {
            const fake = new FakeMesub({ plans: [{ slug: 'pro', name: 'Pro' }] });
            const mesub = fake.client();

            const { offers } = await mesub.plans.createOffers('pro', {
                variants: [
                    { access_kind: 'pass', access_days: 30, amount: '9990000' },
                    { access_kind: 'lifetime', amount: '200000000', name: 'Pro for good' },
                ],
            });

            expect(offers).toMatchObject([
                {
                    name: 'Pro 30 days',
                    access: { slug: 'pro', name: 'Pro' },
                    token: 'USDC',
                    access_days: 30,
                },
                { name: 'Pro for good', access_kind: 'lifetime' },
            ]);
            const ladder = await mesub.plans.offerVariants('pro');
            expect(ladder.access).toEqual({ slug: 'pro', name: 'Pro' });
            expect(ladder.variants.map((variant) => variant.taken)).toEqual([true, false, true]);
            await expect(
                codeOf(
                    mesub.plans.createOffers('pro', {
                        variants: [{ access_kind: 'lifetime', amount: '1' }],
                    }),
                ),
            ).resolves.toBe('409 variant_taken');
        });

        it('refuses as Mesub does', async () => {
            const fake = new FakeMesub({ plans: ['pro'], offerCap: 1 });
            const mesub = fake.client();

            await expect(codeOf(mesub.plans.offerVariants('team'))).resolves.toBe(
                '404 plan_not_found',
            );
            await expect(
                codeOf(
                    mesub.plans.createOffers('team', {
                        variants: [{ access_kind: 'lifetime', amount: '1' }],
                    }),
                ),
            ).resolves.toBe('404 plan_not_found');
            await expect(
                codeOf(
                    mesub.plans.createOffers('pro', {
                        variants: [{ access_kind: 'pass', access_days: 2, amount: '1' }],
                    }),
                ),
            ).resolves.toBe('400 variant_not_on_ladder');
            await expect(
                codeOf(
                    mesub.plans.createOffers('pro', {
                        variants: [{ access_kind: 'lifetime' } as never],
                    }),
                ),
            ).resolves.toBe('400 invalid_request');
            await expect(codeOf(mesub.plans.createOffers('pro', { variants: [] }))).resolves.toBe(
                '400 invalid_request',
            );
            await expect(
                codeOf(
                    mesub.plans.createOffers('pro', {
                        variants: [
                            { access_kind: 'lifetime', amount: '1' },
                            { access_kind: 'pass', access_days: 30, amount: '1' },
                        ],
                    }),
                ),
            ).resolves.toBe('403 offer_cap_reached');
        });
    });

    it('keeps answering a route it does not know as before', async () => {
        const fake = new FakeMesub();
        const response = await fake.fetch(`${fake.baseUrl}/v1/offers/x/refund`, {
            method: 'POST',
            headers: { authorization: `Bearer ${fake.apiKey}` },
        });

        expect(response.status).toBe(404);
        await expect(response.json()).resolves.toMatchObject({ code: 'not_found' });
    });

    it('forgets offers, purchases and accesses on reset, and starts their ids over', async () => {
        const fake = new FakeMesub();
        const offer = fake.addOffer({ access: 'gold' });
        await fake.client().offers.checkout(offer.id, USER);

        fake.reset();

        await expect(fake.client().offers.list()).resolves.toEqual({ offers: [] });
        await expect(fake.client().accesses.list()).resolves.toEqual({ accesses: [] });
        expect(fake.addOffer().id).toBe('offer_fake_1');
    });
});
