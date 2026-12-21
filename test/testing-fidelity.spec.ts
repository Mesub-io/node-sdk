import type { Mesub, MesubError } from '../src/index.js';
import { FakeMesub, type FakeMesubOptions } from '../src/testing.js';

/**
 * Where the fake once passed what Mesub refuses, or answered otherwise: a
 * merchant's test would pass, and their production fail.
 */

const WALLET = 'SysvarRent111111111111111111111111111111111';
const OTHER = 'SysvarC1ock11111111111111111111111111111111';
const user = { external_id: 'user_42' };
const DAY = 24 * 3600 * 1000;
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const signed = { transaction: 'AQAAAA==', terms_signature: 'signed' };

function setup(options: FakeMesubOptions = {}) {
    const fake = new FakeMesub({ plans: ['pro'], revalidateAfter: 0, ...options });

    return { fake, client: fake.client() };
}

const codeOf = (call: Promise<unknown>) =>
    call.then(
        () => 'accepted',
        (error: MesubError) => `${error.status} ${error.apiCode}`,
    );

const open = (client: Mesub, wallet = WALLET, customer: object = user) =>
    client.subscriptions.create({ plan: 'pro', wallet, ...customer });

async function subscribe(client: Mesub, wallet = WALLET, customer: object = user) {
    const { subscription } = await open(client, wallet, customer);

    return (await client.subscriptions.submit(subscription.id, signed)).subscription;
}

describe('the fake, on a checkout nobody signed yet', () => {
    it('answers it pending, by wallet, external id and email', async () => {
        const { client } = setup();
        const { subscription } = await open(client, WALLET, { ...user, email: 'ada@example.com' });

        for (const customer of [{ wallet: WALLET }, user, { email: 'ada@example.com' }]) {
            await expect(client.access(customer, 'pro')).resolves.toMatchObject({
                status: 'pending',
                subscription_id: subscription.id,
                wallet: WALLET,
                access: false,
                payment_status: 'none',
            });
        }
        await expect(client.accessList(user)).resolves.toMatchObject({
            plans: [{ plan: 'pro', status: 'pending' }],
        });
    });

    it('never stands in for a subscription that runs', async () => {
        const { client } = setup();
        const { id } = await subscribe(client);

        await open(client, OTHER);

        await expect(client.access(user, 'pro')).resolves.toMatchObject({
            status: 'active',
            subscription_id: id,
        });
    });

    it('answers as before it once it expired', async () => {
        const { fake, client } = setup();
        const ada = { external_id: 'ada' };
        const bob = { external_id: 'bob' };
        fake.deny(ada, 'pro', { status: 'ended', end_reason: 'closed' });
        await open(client, WALLET, ada);
        await open(client, WALLET, bob);

        await subscribe(client, WALLET, { external_id: 'eve' });

        await expect(client.access(ada, 'pro')).resolves.toMatchObject({ status: 'ended' });
        await expect(client.access(bob, 'pro')).resolves.toMatchObject({ status: 'none' });
    });

    it('keeps what a purchase grants', async () => {
        const { fake, client } = setup();
        const pass = fake.addOffer({ access_kind: 'pass', access_days: 30 });
        fake.pay((await client.offers.checkout(pass.id, user)).purchase.id);

        await open(client);

        await expect(client.access(user, 'pro')).resolves.toMatchObject({
            status: 'pending',
            access: true,
            source: 'purchase',
            access_until: expect.any(String) as unknown,
        });
    });
});

describe('the fake, on a cancel while behind on a payment', () => {
    const confirm = { signature: 'fake' };
    /** Paid until `days` ago, for the 30 days before. */
    const behind = (days: number) => ({
        wallet: WALLET,
        plan: 'pro',
        ...user,
        current_period_start: inDays(-30 - days),
        current_period_end: inDays(-days),
    });

    async function cancelled(
        options: FakeMesubOptions,
        row: Parameters<FakeMesub['addSubscription']>[0],
    ) {
        const { fake, client } = setup(options);
        const { id } = fake.addSubscription(row);
        fake.grant(user, 'pro', { status: 'unpaid', payment_status: 'late' });
        await client.subscriptions.cancel(id);
        const { subscription } = await client.subscriptions.confirmCancel(id, confirm);

        return { fake, client, id, subscription };
    }

    it.each([
        ['late', {}, 'unpaid'],
        ['late on Free', { tier: 'free' }, 'unpaid'],
        ['stopped', {}, 'stopped'],
    ] as const)(
        'takes the access away and refuses a resume: %s',
        async (_label, options, status) => {
            const { client, id, subscription } = await cancelled(options, { ...behind(1), status });

            expect(subscription).toMatchObject({
                status: 'cancelled',
                access: false,
                access_until: null,
                payment_status: 'none',
                resume_until: null,
            });
            await expect(client.hasAccess(user, 'pro')).resolves.toBe(false);
            expect(await codeOf(client.subscriptions.resume(id))).toBe('409 subscription_ended');
        },
    );

    it('closes from the end of the period on chain it was cancelled in, not before', async () => {
        const { client, id, subscription } = await cancelled(
            {},
            { ...behind(1), status: 'unpaid' },
        );
        const over = Date.parse(subscription.closable_from!);

        expect(subscription.closable).toBe(false);
        // Paid until yesterday: the next period ends 29 days from now.
        expect(Math.round((over - Date.now()) / DAY)).toBe(29);
        await expect(client.access(user, 'pro')).resolves.toMatchObject({
            closable: false,
            closable_from: subscription.closable_from,
        });
        expect(await codeOf(client.subscriptions.close(id))).toBe('409 close_too_early');
        await expect(open(client)).rejects.toMatchObject({
            apiCode: 'subscription_cancelled',
            canResume: false,
            closableFrom: subscription.closable_from,
        });

        vi.spyOn(Date, 'now').mockReturnValue(over);
        await expect(client.subscriptions.retrieve(id)).resolves.toMatchObject({
            closable: true,
            closable_from: null,
        });
        expect(await codeOf(client.subscriptions.close(id))).toBe('accepted');
        vi.restoreAllMocks();
    });

    it('counts the periods missed since, however many', async () => {
        const { subscription } = await cancelled({}, { ...behind(40), status: 'stopped' });

        expect(Math.round((Date.parse(subscription.closable_from!) - Date.now()) / DAY)).toBe(20);
    });

    it('says the access was revoked, when it raises the access events', async () => {
        const { client } = await cancelled(
            { accessEvents: true },
            { ...behind(1), status: 'unpaid' },
        );

        const { data } = await client.events.list();
        expect(data.map(({ type }) => type)).toEqual([
            'subscription.access_revoked',
            'subscription.cancelled',
        ]);
    });
});

describe('the fake, on a subscribe Mesub refuses', () => {
    async function buy(fake: FakeMesub, client: Mesub, kind: 'lifetime' | 'pass', customer = {}) {
        const offer = fake.addOffer({
            access_kind: kind,
            access_days: kind === 'pass' ? 30 : null,
        });
        const checkout = await client.offers.checkout(offer.id, { ...user, ...customer });
        fake.pay(checkout.purchase.id);
    }

    it('refuses a customer who bought the access for life, at every step', async () => {
        const { fake, client } = setup();
        const { subscription } = await open(client);
        await buy(fake, client, 'lifetime');
        const { id } = subscription;
        const refused = '409 lifetime_access_held';

        expect(await codeOf(open(client))).toBe(refused);
        expect(await codeOf(client.subscriptions.transaction(id))).toBe(refused);
        expect(await codeOf(client.subscriptions.submit(id, signed))).toBe(refused);
    });

    it('takes a customer with a pass, another one, and one not named by external id', async () => {
        const { fake, client } = setup();
        await buy(fake, client, 'pass', { external_id: 'holds_a_pass' });
        await buy(fake, client, 'lifetime');

        for (const customer of [{ external_id: 'holds_a_pass' }, { external_id: 'bob' }, {}]) {
            expect(await codeOf(open(client, WALLET, customer))).toBe('accepted');
        }
    });

    it('refuses a plan closed to newcomers, before anything else', async () => {
        const { fake, client } = setup({
            plans: [{ slug: 'pro', status: 'sunset', available: false, ends_at: inDays(9) }],
        });
        const row = { wallet: WALLET, plan: 'pro', ...user };
        const waiting = fake.addSubscription({ ...row, status: 'pending' });

        expect(await codeOf(open(client))).toBe('409 plan_sunset');
        expect(await codeOf(client.subscriptions.transaction(waiting.id))).toBe('409 plan_sunset');
        expect(await codeOf(client.subscriptions.submit(waiting.id, signed))).toBe(
            '409 plan_sunset',
        );
        fake.addSubscription(row);
        expect(await codeOf(open(client))).toBe('409 plan_sunset');
    });
});

describe('the fake, on a wallet coming back over a stopped subscription', () => {
    const contact = { ...user, email: 'ada@example.com' };

    function stopped() {
        const { fake, client } = setup();
        const row = { wallet: WALLET, plan: 'pro', ...contact };
        const { id } = fake.addSubscription({ ...row, status: 'stopped' });

        return { fake, client, id };
    }

    it('replaces it, and lists the new one alone', async () => {
        const { client, id } = stopped();

        const back = await subscribe(client);

        await expect(client.subscriptions.retrieve(id)).resolves.toMatchObject({
            status: 'superseded',
            stop_reason: null,
            access: false,
        });
        const { data } = await client.subscriptions.list({ wallet: WALLET });
        expect(data.map((each) => [each.id, each.status])).toEqual([[back.id, 'active']]);
        const { data: events } = await client.events.list({ type: 'subscription.created' });
        expect(events[0]!.detail).toMatchObject({ previous_id: id });
    });

    it('keeps the customer the call does not name', async () => {
        const { client } = stopped();

        const back = await subscribe(client, WALLET, {});

        expect(back).toMatchObject(contact);
        await expect(client.hasAccess(user, 'pro')).resolves.toBe(true);
    });

    it('takes the customer the call names, the other one keeping no access', async () => {
        const { client } = stopped();

        const back = await subscribe(client, WALLET, { external_id: 'bob' });

        expect(back).toMatchObject({ external_id: 'bob', email: contact.email });
        await expect(client.access({ external_id: 'bob' }, 'pro')).resolves.toMatchObject({
            access: true,
        });
        await expect(client.access(user, 'pro')).resolves.toMatchObject({
            access: false,
            status: 'superseded',
        });
    });

    it('replaces nothing on a first subscribe', async () => {
        const { client } = setup();
        await subscribe(client);

        const { data } = await client.events.list();
        expect(data[0]!.detail).not.toHaveProperty('previous_id');
    });
});

describe('the fake, on a list for a plan the project lacks', () => {
    it('answers plan_not_found, not an empty page', async () => {
        const { client } = setup();
        await subscribe(client);

        expect(await codeOf(client.subscriptions.list({ ...user, plan: 'prro' }))).toBe(
            '404 plan_not_found',
        );
        await expect(client.subscriptions.list({ ...user, plan: 'pro' })).resolves.toMatchObject({
            data: [{ plan: 'pro' }],
        });
    });

    it('serves the rows of a plan it no longer has, and any slug when none was named', async () => {
        const { fake, client } = setup();
        fake.addSubscription({ wallet: WALLET, plan: 'old', ...user });
        const any = new FakeMesub().client();

        await expect(client.subscriptions.list({ ...user, plan: 'old' })).resolves.toMatchObject({
            data: [{ plan: 'old' }],
        });
        await expect(any.subscriptions.list({ ...user, plan: 'prro' })).resolves.toMatchObject({
            data: [],
        });
    });
});

describe('the fake, on a parked seat', () => {
    it('reads payment_status none while it is, and what it was once back', async () => {
        const { fake, client } = setup();
        const { id } = await subscribe(client);

        expect(fake.park(id)).toMatchObject({ payment_status: 'none', access: true });
        await expect(client.access(user, 'pro')).resolves.toMatchObject({
            paused: true,
            payment_status: 'none',
        });
        expect(fake.unpark(id)).toMatchObject({ payment_status: 'paid' });

        const late = fake.addSubscription({ wallet: OTHER, plan: 'pro', status: 'unpaid' });
        fake.park(late.id);
        expect(fake.unpark(late.id)).toMatchObject({
            payment_status: 'late',
            next_charge_at: null,
        });
    });

    it('announces no charge once resumed, until it is brought back', async () => {
        const { fake, client } = setup();
        const { id, next_charge_at } = await subscribe(client);
        const confirm = { signature: 'fake' };
        fake.park(id);
        await client.subscriptions.cancel(id);
        await client.subscriptions.confirmCancel(id, confirm);

        await client.subscriptions.resume(id);
        const { subscription } = await client.subscriptions.confirmResume(id, confirm);

        expect(subscription).toMatchObject({
            status: 'active',
            paused: true,
            next_charge_at: null,
        });
        expect(fake.unpark(id)).toMatchObject({ next_charge_at, payment_status: 'paid' });
    });
});
