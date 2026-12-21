import type { Mesub } from '../src/index.js';
import { FakeMesub, type FakeMesubOptions } from '../src/testing.js';

/**
 * Where the fake once passed what Mesub refuses, or answered otherwise: a
 * merchant's test would pass, and their production fail.
 */

const WALLET = 'SysvarRent111111111111111111111111111111111';
const OTHER = 'SysvarC1ock11111111111111111111111111111111';
const user = { external_id: 'user_42' };
const signed = { transaction: 'AQAAAA==', terms_signature: 'signed' };

function setup(options: FakeMesubOptions = {}) {
    const fake = new FakeMesub({ plans: ['pro'], revalidateAfter: 0, ...options });

    return { fake, client: fake.client() };
}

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
