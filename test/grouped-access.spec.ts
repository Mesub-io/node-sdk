import {
    type AccessAnswer,
    type AccessList,
    type CacheStore,
    MemoryStore,
    Mesub,
} from '../src/index.js';
import { FakeMesub } from '../src/testing.js';

/**
 * An access groups several plans under its own slug: Mesub answers `pro` for
 * `pro-monthly` and `pro-yearly`, while a subscription and its webhooks name
 * the plan's slug alone. The fake holds one answer per plan, so `pro` is
 * played here: the answer of `pro-monthly`, under the slug asked.
 */

const WALLET = 'SysvarRent111111111111111111111111111111111';
const user = { external_id: 'user_42' };
const signed = { transaction: 'AQAAAA==', terms_signature: 'signed' };

function grouped() {
    const fake = new FakeMesub({ plans: ['pro-monthly', 'pro-yearly'] });
    const asked: string[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
        const url = new URL(String(input));
        const plan = url.searchParams.get('plan');
        if (url.pathname === '/v1/access' && plan !== null) asked.push(plan);
        if (plan !== 'pro') return fake.fetch(input, init);

        url.searchParams.set('plan', 'pro-monthly');
        const response = await fake.fetch(url, init);
        if (!response.ok) return response;
        const answer = (await response.json()) as AccessAnswer;
        return Response.json({ ...answer, plan });
    };
    /** A process of the merchant's, its memory its own unless given a store to share. */
    const process = (cache?: CacheStore<AccessAnswer | AccessList>) =>
        new Mesub({
            apiKey: fake.apiKey,
            baseUrl: fake.baseUrl,
            fetch,
            webhookSecret: fake.webhookSecret,
            maxRetries: 0,
            ...(cache && { cache }),
        });

    return { fake, client: process(), process, asked };
}

/** Subscribes to `pro-monthly` through that client. */
async function subscribe(client: Mesub) {
    const created = await client.subscriptions.create({
        plan: 'pro-monthly',
        wallet: WALLET,
        ...user,
    });

    return (await client.subscriptions.submit(created.subscription.id, signed)).subscription;
}

describe('an access that groups plans', () => {
    it('lets a customer in right after they paid for one of its plans', async () => {
        const { client } = grouped();
        await expect(client.hasAccess(user, 'pro')).resolves.toBe(false);

        await subscribe(client);

        await expect(client.hasAccess(user, 'pro')).resolves.toBe(true);
    });

    it.each(['subscription.stopped', 'subscription.access_revoked'] as const)(
        'keeps them out right after %s',
        async (type) => {
            const { fake, client } = grouped();
            const held = await subscribe(client);
            await expect(client.hasAccess(user, 'pro')).resolves.toBe(true);

            fake.deny(user, 'pro-monthly', { status: 'stopped' });
            const { body, headers } = await fake.webhook(type, {
                subscription: { ...held, status: 'stopped', access: false },
            });
            await client.webhooks.verify(body, headers);

            await expect(client.hasAccess(user, 'pro')).resolves.toBe(false);
        },
    );

    it('keeps a yes another subscription holds, and a no nothing changed', async () => {
        const { fake, client, asked } = grouped();
        const held = await subscribe(client);
        fake.grant(user, 'pro-yearly', { subscription_id: 'sub_yearly' });
        fake.deny({ wallet: WALLET }, 'pro-yearly');
        await client.access(user, 'pro-yearly');
        await client.access({ wallet: WALLET }, 'pro-yearly');
        const calls = asked.length;

        const { body, headers } = await fake.webhook('subscription.stopped', {
            subscription: { ...held, status: 'stopped', access: false },
        });
        await client.webhooks.verify(body, headers);

        await client.access(user, 'pro-yearly');
        await client.access({ wallet: WALLET }, 'pro-yearly');
        expect(asked).toHaveLength(calls);
    });

    describe('two processes sharing a store', () => {
        /** One process filled the store; `second` never asked Mesub anything. */
        async function shared() {
            const { fake, process, asked } = grouped();
            const store = new MemoryStore<AccessAnswer | AccessList>();
            const first = process(store);
            const held = await subscribe(first);
            await first.hasAccess(user, 'pro');
            const stopped = await fake.webhook('subscription.access_revoked', {
                subscription: { ...held, status: 'stopped', access: false },
            });
            const calls = asked.length;

            return { fake, second: process(store), stopped, fromMesub: () => asked.length - calls };
        }

        it.each([
            ['access', (client: Mesub) => client.access(user, 'pro').then((a) => a.access)],
            ['hasAccess', (client: Mesub) => client.hasAccess(user, 'pro')],
            ['a guard', (client: Mesub) => client.decide(user, 'pro').then((d) => d.access)],
        ])('refuses after the webhook what %s served from the store', async (_label, ask) => {
            const { fake, second, stopped, fromMesub } = await shared();
            await expect(ask(second)).resolves.toBe(true);
            expect(fromMesub()).toBe(0);

            fake.deny(user, 'pro-monthly', { status: 'stopped' });
            await second.webhooks.verify(stopped.body, stopped.headers);

            await expect(ask(second)).resolves.toBe(false);
        });

        it('refuses it too when it was served stale, Mesub being down', async () => {
            const { fake, second, stopped } = await shared();
            const now = Date.now();
            vi.spyOn(Date, 'now').mockImplementation(() => now + 3_600_000);
            fake.fail('outage');
            await expect(second.hasAccess(user, 'pro')).resolves.toBe(true);

            vi.restoreAllMocks();
            await second.webhooks.verify(stopped.body, stopped.headers);
            vi.spyOn(Date, 'now').mockImplementation(() => now + 3_600_000);

            await expect(second.hasAccess(user, 'pro')).resolves.toBe(false);
            vi.restoreAllMocks();
        });
    });

    it('asks again for a no under every slug once a purchase is paid', async () => {
        const { fake, client, asked } = grouped();
        await client.hasAccess(user, 'pro-yearly');

        const { body, headers } = await fake.webhook('purchase.paid', {
            purchase: { slug: 'pro', external_id: user.external_id },
        });
        await client.webhooks.verify(body, headers);
        await client.hasAccess(user, 'pro-yearly');

        expect(asked).toEqual(['pro-yearly', 'pro-yearly']);
    });
});
