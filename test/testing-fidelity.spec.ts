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
