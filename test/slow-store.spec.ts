import { type AccessAnswer, type AccessList, type CacheStore, Mesub } from '../src/index.js';
import { FakeMesub } from '../src/testing.js';

/**
 * A Redis that is down, as the README's store shows it: the client queues its
 * commands and answers none, for as long as it takes to reconnect. Mesub is
 * well: every call must answer, and none after more than its bound.
 */

const WALLET = 'SysvarRent111111111111111111111111111111111';
const user = { external_id: 'user_42' };
const signed = { transaction: 'AQAAAA==', terms_signature: 'signed' };

const never = () => new Promise<never>(() => {});
const hanging: CacheStore<AccessAnswer | AccessList> = { get: never, set: never, delete: never };

function setup(cache = hanging, options: { guardTimeout?: number } = {}) {
    const fake = new FakeMesub({ plans: ['pro'] });
    fake.grant(user, 'pro');
    const client = new Mesub({
        apiKey: fake.apiKey,
        baseUrl: fake.baseUrl,
        fetch: fake.fetch,
        webhookSecret: fake.webhookSecret,
        cache,
        ...options,
    });

    return { fake, client };
}

/** Kept real: the cache keys are hashed off the fake clock. */
const realSetTimeout = globalThis.setTimeout;
const breathe = () => new Promise((resolve) => realSetTimeout(resolve, 2));

/** What `call` gives, and how long it took on the fake clock, to 200 ms. */
async function timed<T>(call: Promise<T>) {
    await breathe();
    const from = Date.now();
    let took: number | undefined;
    const settled = call.finally(() => (took = Date.now() - from));
    for (let spent = 0; took === undefined && spent < 60_000; spent += 50) {
        await vi.advanceTimersByTimeAsync(50);
        await breathe();
    }
    if (took === undefined) throw new Error('no answer within a minute');

    return { value: await settled, took };
}

function expectAbout(took: number, ms: number) {
    expect(took).toBeGreaterThanOrEqual(ms);
    expect(took).toBeLessThanOrEqual(ms + 200);
}

describe('a store that hangs', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it('leaves a guard the time to ask Mesub, and lets a subscriber in', async () => {
        const { client } = setup();

        const { value, took } = await timed(client.decide(user, 'pro'));

        expect(value).toMatchObject({ access: true, stale: false });
        expectAbout(took, 500);
    });

    it('takes a quarter of the guard timeout, whatever it is', async () => {
        const { client } = setup(hanging, { guardTimeout: 1_000 });

        const { value, took } = await timed(client.decide(user, 'pro'));

        expect(value.access).toBe(true);
        expectAbout(took, 250);
    });

    it('answers access, hasAccess and accessList within half a second', async () => {
        const { client } = setup();

        for (const call of [
            () => client.access(user, 'pro'),
            () => client.hasAccess(user, 'pro'),
            () => client.accessList(user),
        ]) {
            expectAbout((await timed<unknown>(call())).took, 500);
        }
    });

    it('answers a submit within a second: the customer has paid', async () => {
        const { client } = setup();
        const { subscription } = await client.subscriptions.create({ plan: 'pro', wallet: WALLET });

        const { value, took } = await timed(client.subscriptions.submit(subscription.id, signed));

        expect(value.subscription.status).toBe('active');
        expectAbout(took, 1_000);
    });

    it('answers a verified webhook within a second, inside the 10 s Mesub gives it', async () => {
        const { fake, client } = setup();
        const { body, headers } = await fake.webhook('subscription.renewed');

        const { value, took } = await timed(client.webhooks.verify(body, headers));

        expect(value.type).toBe('subscription.renewed');
        expectAbout(took, 1_000);
    });

    it('waits once for a list, not once per subscription', async () => {
        const { fake, client } = setup();
        for (let row = 0; row < 20; row += 1) {
            fake.addSubscription({ wallet: WALLET, plan: 'pro' });
        }

        const { value, took } = await timed(client.subscriptions.list({ wallet: WALLET }));

        expect(value.data).toHaveLength(20);
        expectAbout(took, 1_000);
    });

    it('still drops the answer when the store comes back late', async () => {
        const deleted: string[] = [];
        const late = 5_000;
        const slow: CacheStore<AccessAnswer | AccessList> = {
            get: () =>
                new Promise((resolve) =>
                    setTimeout(resolve, late, {
                        value: { access: false, plans: [], revalidate_after: 60 },
                        freshUntil: Infinity,
                        keepUntil: Infinity,
                    }),
                ),
            set: () => {},
            delete: (key) => void deleted.push(key),
        };
        const { client } = setup(slow);
        const { subscription } = await client.subscriptions.create({ plan: 'pro', wallet: WALLET });

        await timed(client.subscriptions.submit(subscription.id, signed));
        expect(deleted).toEqual([]);
        await vi.advanceTimersByTimeAsync(late);
        await breathe();
        await vi.advanceTimersByTimeAsync(late);

        expect(deleted).toHaveLength(2);
    });
});
