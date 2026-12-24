import express from 'express';
import request from 'supertest';

import { mesubRoutes } from '../src/express.js';
import { type ConfirmReasonCode, MemoryStore, Mesub } from '../src/index.js';
import { mesubRouteHandlers } from '../src/next.js';
import type { WidgetRoutesOptions } from '../src/routes.js';
import { FakeMesub, type FakeMesubOptions } from '../src/testing.js';
import { coded, json, mockFetch } from './helpers.js';

/**
 * What a merchant's server decides of a free trial and of a stop: the length
 * of a checkout's trial, a customer let back, a subscriber stopped. Every
 * date is counted from now.
 */

const WALLET = 'SysvarRent111111111111111111111111111111111';
const OTHER = 'SysvarC1ock11111111111111111111111111111111';
const DAY = 24 * 3600 * 1000;
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const signed = { transaction: 'AQAAAA==', terms_signature: 'signed' };
const checkout = { plan: 'pro', wallet: WALLET };

/** A fake whose `pro` plan has a 7 day trial, and `plain` none. */
function trials(options: FakeMesubOptions = {}) {
    const fake = new FakeMesub({
        plans: [{ slug: 'pro', trial_days: 7 }, 'plain'],
        revalidateAfter: 0,
        ...options,
    });

    return { fake, client: fake.client() };
}

/** A client on these answers, never retrying. */
function answering(...answers: Parameters<typeof mockFetch>) {
    const { fetch, calls } = mockFetch(...answers);
    const client = new Mesub({
        apiKey: 'sk_test',
        baseUrl: 'https://api.test',
        maxRetries: 0,
        fetch,
    });

    return { client, calls };
}

const bodyOf = (fake: FakeMesub) => fake.requests.at(-1)?.body;

describe('subscriptions.create, on what your server decides', () => {
    it.each([
        ['a length', { trial_days: 14 }, { trial_days: 14 }],
        ['no trial', { trial_days: 0 }, { trial_days: 0 }],
        ['a customer let back', { reopen: true }, { reopen: true }],
        ['neither, said', { trial_days: undefined, reopen: false }, { reopen: false }],
        ['neither', {}, {}],
    ])('sends %s', async (_label, given, sent) => {
        const { fake, client } = trials();

        await client.subscriptions.create({ ...checkout, ...given });

        expect(bodyOf(fake)).toEqual({ ...checkout, ...sent });
    });

    it.each([-1, 1.5, Number.NaN, '7', null])(
        'refuses a trial of %s before anything is sent: JSON would lose some of them',
        async (trial_days) => {
            const { fake, client } = trials();

            await expect(
                client.subscriptions.create({ ...checkout, trial_days: trial_days as number }),
            ).rejects.toThrow(TypeError);
            expect(fake.requests).toEqual([]);
        },
    );

    it('refuses a reopen that is no boolean, and the name the widget option has', async () => {
        const { fake, client } = trials();
        const create = (given: object) => client.subscriptions.create({ ...checkout, ...given });

        await expect(create({ reopen: 'true' })).rejects.toThrow(/reopen must be true or false/);
        // Dropped, it would start the plan's trial, or charge at once.
        await expect(create({ trialDays: 14 })).rejects.toThrow(
            'subscriptions.create takes `trial_days`, not `trialDays`.',
        );
        expect(fake.requests).toEqual([]);
    });
});

describe('no_charge_until', () => {
    const answer = async () => {
        const created = await trials().client.subscriptions.create(checkout);
        const { no_charge_until: _, ...older } = created as typeof created & {
            no_charge_until?: unknown;
        };

        return older;
    };

    it.each(['create', 'transaction'] as const)(
        'is read on %s as sent, and left absent when absent',
        async (route) => {
            const older = await answer();
            const until = inDays(20);
            const { client } = answering(
                json(201, { ...older, no_charge_until: until }),
                json(201, { ...older, no_charge_until: null }),
                json(201, older),
                json(201, { ...older, no_charge_until: 'soon' }),
            );
            const ask = () =>
                route === 'create'
                    ? client.subscriptions.create(checkout)
                    : client.subscriptions.transaction('sub_1');

            const dated: string | null | undefined = (await ask()).no_charge_until;
            expect(dated).toBe(until);
            expect(await ask()).toHaveProperty('no_charge_until', null);
            expect(await ask()).toEqual(older);
            await expect(ask()).rejects.toThrow(/no_charge_until is not a date or null/);
        },
    );
});

describe('trialDays of the widget routes', () => {
    type Options = Partial<WidgetRoutesOptions<unknown>>;
    const customer = () => ({ external_id: 'user_ada' });
    const browser = { ...checkout, features: ['signs-first', 'trial'] };

    /** One browser request under Express, and the same under Next. */
    const servers: Array<[string, typeof onExpress]> = [
        ['Express', onExpress],
        ['Next', onNext],
    ];
    async function onExpress(client: Mesub, options: Options, path: string, body: object) {
        const app = express();
        app.use('/api/mesub', mesubRoutes({ client, customer, ...options }));
        // Express hands what the routes throw to this, as your own handler would get it.
        app.use(
            (
                _error: unknown,
                _req: express.Request,
                res: express.Response,
                _next: express.NextFunction,
            ) => void res.status(500).json({}),
        );
        const { status } = await request(app).post(`/api/mesub${path}`).send(body);

        return status;
    }
    async function onNext(client: Mesub, options: Options, path: string, body: object) {
        const { POST } = mesubRouteHandlers({ client, customer, ...options });
        const { status } = await POST(
            new Request(`https://shop.test/api/mesub${path}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            }),
            { params: { mesub: path.split('/').filter(Boolean) } },
        ).catch(() => ({ status: 500 }));

        return status;
    }

    describe.each(servers)('under %s', (_name, post) => {
        it('sends what the function answers, never what the browser says', async () => {
            for (const [trialDays, sent] of [
                [() => 14, { trial_days: 14 }],
                [async () => 0, { trial_days: 0 }],
                [() => undefined, {}],
                [undefined, {}],
            ] as const) {
                const { fake, client } = trials();
                const options = trialDays === undefined ? {} : { trialDays };
                const body = { ...browser, trial_days: 365, trialDays: 365, reopen: true };

                await expect(post(client, options, '/subscriptions', body)).resolves.toBe(201);
                expect(bodyOf(fake)).toEqual({ ...checkout, external_id: 'user_ada', ...sent });
            }
        });

        it('asks it of a new checkout only, with the request', async () => {
            const { fake, client } = trials();
            const { id } = fake.addSubscription({ ...checkout, external_id: 'user_ada' });
            const trialDays = vi.fn<(request: unknown) => number>(() => 14);

            await post(client, { trialDays }, `/subscriptions/${id}/cancel`, browser);
            expect(trialDays).not.toHaveBeenCalled();
            await post(client, { trialDays }, '/subscriptions', { ...browser, wallet: OTHER });
            expect(trialDays).toHaveBeenCalledTimes(1);
            expect(trialDays.mock.calls[0]![0]).toHaveProperty('method', 'POST');
        });

        it('reaches your error handler on a length that is none, nothing sent', async () => {
            const { fake, client } = trials();
            const trialDays = () => '14' as unknown as number;

            await expect(post(client, { trialDays }, '/subscriptions', browser)).resolves.toBe(500);
            expect(fake.requests).toEqual([]);
        });
    });

    it('is a function: a number is refused when the routes are built', () => {
        const options = { customer, trialDays: 14 as unknown as () => number };

        expect(() => mesubRoutes(options)).toThrow(/trialDays/);
        expect(() => mesubRouteHandlers(options)).toThrow(/trialDays/);
    });
});

describe('subscriptions.stop', () => {
    const row = () => {
        const { fake } = trials();

        return fake.addSubscription({ ...checkout, status: 'stopped', stop_reason: 'merchant' });
    };
    const cut = { kind: 'paid', from: inDays(0), until: inDays(12) } as const;

    it('posts when the access ends, and answers the days it took', async () => {
        const subscription = row();
        const { client, calls } = answering(
            json(200, { subscription, cut }),
            json(200, { subscription, cut: null }),
        );

        await expect(client.subscriptions.stop('sub_1', { access: 'now' })).resolves.toEqual({
            subscription,
            cut,
        });
        await expect(client.subscriptions.stop('sub_1', { access: 'period_end' })).resolves.toEqual(
            { subscription, cut: null },
        );

        expect(calls.map(({ url, init }) => [init.method, url.pathname, init.body])).toEqual([
            ['POST', '/v1/subscriptions/sub_1/stop', '{"access":"now"}'],
            ['POST', '/v1/subscriptions/sub_1/stop', '{"access":"period_end"}'],
        ]);
    });

    it('throws pull_running once, retryable, with when to ask again', async () => {
        const { client, calls } = answering(
            coded(409, 'pull_running', 'Ask again.', true, { 'retry-after': '30' }),
        );

        await expect(client.subscriptions.stop('sub_1', { access: 'now' })).rejects.toMatchObject({
            code: 'conflict',
            apiCode: 'pull_running',
            retryable: true,
            retryAfter: 30_000,
        });
        expect(calls).toHaveLength(1);
    });

    it.each([
        ['no cut', { cut: undefined }, 'cut is missing'],
        ['a cut with no date', { cut: { kind: 'paid', from: inDays(0) } }, 'cut.until is missing'],
        ['no subscription', { subscription: undefined }, 'subscription is missing'],
    ])('throws unexpected on an answer with %s', async (_label, over, problem) => {
        const { client } = answering(json(200, { subscription: row(), cut, ...over }));

        await expect(client.subscriptions.stop('sub_1', { access: 'now' })).rejects.toMatchObject({
            code: 'unexpected',
            message: expect.stringContaining(problem),
        });
    });

    it('says a Mesub without the route has none, not that the id is unknown', async () => {
        const { client } = answering(
            json(404, { statusCode: 404, message: 'Cannot POST /v1/subscriptions/sub_1/stop' }),
            coded(404, 'subscription_not_found', 'No subscription of yours under that id.'),
        );
        const stop = () => client.subscriptions.stop('sub_1', { access: 'now' });

        await expect(stop()).rejects.toMatchObject({
            code: 'not_found',
            apiCode: null,
            message: 'This Mesub does not serve POST /v1/subscriptions/:id/stop yet.',
        });
        await expect(stop()).rejects.toMatchObject({ apiCode: 'subscription_not_found' });
    });

    it('drops the yes a client keeps: the next call is refused', async () => {
        const { fake } = trials({ revalidateAfter: 300 });
        const client = fake.client({ cache: new MemoryStore() });
        const { subscription } = await client.subscriptions.create({
            ...checkout,
            external_id: 'user_ada',
        });
        await client.subscriptions.submit(subscription.id, signed);
        await expect(client.hasAccess({ external_id: 'user_ada' }, 'pro')).resolves.toBe(true);

        await client.subscriptions.stop(subscription.id, { access: 'now' });

        await expect(client.hasAccess({ external_id: 'user_ada' }, 'pro')).resolves.toBe(false);
    });
});

describe('subscriptions.reopen', () => {
    const row = (over: object = {}) => {
        const { fake } = trials();
        const subscription = fake.addSubscription({
            ...checkout,
            status: 'stopped',
            stop_reason: 'merchant',
        });

        return { ...subscription, reopened_at: inDays(0), ...over };
    };

    it('posts with no body, and answers over how many they may come back', async () => {
        const subscription = row();
        const { client, calls } = answering(json(200, { subscription, reopened: 2 }));

        await expect(client.subscriptions.reopen('sub_1')).resolves.toEqual({
            subscription,
            reopened: 2,
        });
        expect(calls.map(({ url, init }) => [init.method, url.pathname, init.body])).toEqual([
            ['POST', '/v1/subscriptions/sub_1/reopen', undefined],
        ]);
    });

    it('throws what Mesub refuses, once, and an answer of another shape', async () => {
        const { client, calls } = answering(
            coded(409, 'subscription_not_stopped', 'You did not stop this subscription.', false),
            json(404, { statusCode: 404, message: 'Cannot POST /v1/subscriptions/sub_1/reopen' }),
            json(200, { subscription: row() }),
            json(200, { subscription: row({ reopened_at: 'soon' }), reopened: 1 }),
        );
        const reopen = () => client.subscriptions.reopen('sub_1');

        await expect(reopen()).rejects.toMatchObject({
            status: 409,
            apiCode: 'subscription_not_stopped',
            retryable: false,
        });
        await expect(reopen()).rejects.toMatchObject({
            code: 'not_found',
            message: 'This Mesub does not serve POST /v1/subscriptions/:id/reopen yet.',
        });
        await expect(reopen()).rejects.toThrow(/reopened is missing/);
        await expect(reopen()).rejects.toThrow(/subscription.reopened_at/);
        expect(calls).toHaveLength(4);
    });

    it('leaves reopened_at out of a Mesub that does not serve it', async () => {
        const { reopened_at: _reopenedAt, ...older } = row();
        const { client } = answering(json(200, older), json(200, row({ reopened_at: null })));

        await expect(client.subscriptions.retrieve('sub_1')).resolves.not.toHaveProperty(
            'reopened_at',
        );
        await expect(client.subscriptions.retrieve('sub_1')).resolves.toHaveProperty(
            'reopened_at',
            null,
        );
    });
});

describe('a stop in the fake', () => {
    it('takes the days left at once, and says which', async () => {
        const { fake, client } = trials({ accessEvents: true });
        const trial = fake.addSubscription({ ...checkout, status: 'trialing' });
        const paid = fake.addSubscription({ plan: 'pro', wallet: OTHER });
        const now = { access: 'now' } as const;

        for (const [{ id, access_until }, kind] of [
            [trial, 'trial'],
            [paid, 'paid'],
        ] as const) {
            const until = access_until;
            const { subscription, cut } = await client.subscriptions.stop(id, now);

            expect(subscription).toMatchObject({
                status: 'stopped',
                stop_reason: 'merchant',
                access: false,
                access_until: null,
                payment_status: 'none',
                next_charge_at: null,
            });
            expect(cut).toEqual({ kind, from: expect.any(String), until });
            // Asked again, the same answer.
            await expect(client.subscriptions.stop(id, now)).resolves.toEqual({
                subscription,
                cut,
            });
        }
        await expect(client.access(OTHER, 'pro')).resolves.toMatchObject({
            access: false,
            status: 'stopped',
            stop_reason: 'merchant',
        });
        const { data } = await client.events.list();
        expect(data.map(({ type, detail }) => [type, 'reason' in detail && detail.reason])).toEqual(
            [
                ['subscription.access_revoked', expect.anything()],
                ['subscription.stopped', 'merchant'],
                ['subscription.trial_not_converted', 'merchant'],
                ['subscription.access_revoked', expect.anything()],
                ['subscription.stopped', 'merchant'],
            ],
        );
    });

    it('leaves the access to the end of what was paid, then only brings it forward', async () => {
        const { fake, client } = trials();
        const { id, access_until } = fake.addSubscription(checkout);
        const stop = (access: 'now' | 'period_end') => client.subscriptions.stop(id, { access });

        await expect(stop('period_end')).resolves.toMatchObject({
            subscription: { status: 'stopped', access: true, access_until },
            cut: null,
        });
        const { cut } = await stop('now');
        expect(cut).toMatchObject({ kind: 'paid', until: access_until });
        await expect(stop('period_end')).resolves.toMatchObject({
            subscription: { access: false },
            cut,
        });
    });

    it('keeps a cancelled one cancelled, with no resume left', async () => {
        const { fake, client } = trials();
        const { id, access_until } = fake.addSubscription({ ...checkout, status: 'cancelled' });

        await expect(
            client.subscriptions.stop(id, { access: 'period_end' }),
        ).resolves.toMatchObject({
            subscription: {
                status: 'cancelled',
                stop_reason: 'merchant',
                access_until,
                resume_until: null,
            },
        });
        await expect(client.subscriptions.resume(id)).rejects.toMatchObject({
            apiCode: 'stopped_by_merchant',
        });
    });

    it('expires the open checkouts of its customer, on any wallet, and no other', async () => {
        const { fake, client } = trials();
        const { id } = fake.addSubscription({ ...checkout, external_id: 'user_ada' });
        const open = async (wallet: string, external_id: string) =>
            (await client.subscriptions.create({ plan: 'pro', wallet, external_id })).subscription
                .id;
        const theirs = await open(OTHER, 'user_ada');
        const another = await open(OTHER, 'user_bob');

        await client.subscriptions.stop(id, { access: 'now' });

        await expect(client.subscriptions.retrieve(theirs)).resolves.toMatchObject({
            status: 'expired',
        });
        await expect(client.subscriptions.retrieve(another)).resolves.toMatchObject({
            status: 'pending',
        });
    });

    it.each(['pending', 'expired', 'ended', 'superseded'] as const)(
        'refuses a %s one: nothing to stop',
        async (status) => {
            const { fake, client } = trials();
            const { id } = fake.addSubscription({ ...checkout, status });

            await expect(client.subscriptions.stop(id, { access: 'now' })).rejects.toMatchObject({
                status: 409,
                apiCode: 'subscription_not_active',
            });
        },
    );

    it('refuses an access it does not know, and dates a retryable refusal', async () => {
        const { fake, client } = trials();
        const { id } = fake.addSubscription(checkout);
        const stop = (access: string) => client.subscriptions.stop(id, { access: access as 'now' });

        await expect(stop('later')).rejects.toMatchObject({
            status: 400,
            apiCode: 'invalid_request',
        });
        fake.fail({ status: 409, code: 'pull_running' });
        await expect(stop('now')).rejects.toMatchObject({ retryable: true, retryAfter: 30_000 });
    });
});

describe('a customer let back in the fake', () => {
    const customer = { ...checkout, external_id: 'user_ada' };

    /** Express with the widget routes for `user_ada`, on that client. */
    function widget(client: Mesub) {
        const app = express();
        app.use(express.json());
        app.use(mesubRoutes({ client, customer: () => ({ external_id: 'user_ada' }) }));
        return () =>
            request(app)
                .post('/subscriptions')
                .set('Mesub-Client-Features', 'trial')
                .send({ plan: 'pro', wallet: WALLET, features: ['trial'] });
    }

    it('comes back by the widget, with no reopen, once the merchant let them', async () => {
        const { fake, client } = trials();
        const { id, access_until } = fake.addSubscription(customer);
        const subscribe = widget(client);
        await client.subscriptions.stop(id, { access: 'now' });
        const refused = await subscribe();
        expect([refused.status, refused.body.error.code]).toEqual([409, 'stopped_by_merchant']);

        const first = await client.subscriptions.reopen(id);
        expect(first).toMatchObject({
            subscription: { status: 'stopped', access: false, reopened_at: expect.any(String) },
            reopened: 1,
        });
        // Asked again, the same answer.
        await expect(client.subscriptions.reopen(id)).resolves.toEqual(first);

        // The days they paid for are not paid again.
        const { status, body } = await subscribe();
        expect([status, body.no_charge_until]).toEqual([201, access_until]);
        const { subscription } = await client.subscriptions.submit(body.subscription.id, signed);
        expect(subscription).toMatchObject({ status: 'active', reopened_at: null, access_until });
        await expect(client.subscriptions.retrieve(id)).resolves.toMatchObject({
            status: 'superseded',
            reopened_at: null,
        });
        await expect(client.subscriptions.reopen(id)).rejects.toMatchObject({
            status: 409,
            apiCode: 'subscription_not_stopped',
        });
    });

    it('lifts the stops of that customer on that plan alone, used once they are back', async () => {
        const { fake, client } = trials();
        const stopped = { status: 'stopped', stop_reason: 'merchant' } as const;
        const one = fake.addSubscription({ ...customer, ...stopped });
        const two = fake.addSubscription({ ...customer, ...stopped, wallet: OTHER });
        const plain = fake.addSubscription({ ...customer, ...stopped, plan: 'plain' });
        const reopenedAt = async (id: string) =>
            (await client.subscriptions.retrieve(id)).reopened_at;

        await expect(client.subscriptions.reopen(one.id)).resolves.toMatchObject({ reopened: 2 });
        await expect(reopenedAt(two.id)).resolves.toEqual(expect.any(String));
        await expect(reopenedAt(plain.id)).resolves.toBeNull();

        const { subscription } = await client.subscriptions.create(customer);
        await client.subscriptions.submit(subscription.id, signed);
        await expect(client.subscriptions.reopen(two.id)).resolves.toMatchObject({
            subscription: { reopened_at: null },
            reopened: 0,
        });
    });

    it('is kept out again when stopped again before they come back', async () => {
        const { fake, client } = trials();
        const { id } = fake.addSubscription(customer);
        await client.subscriptions.stop(id, { access: 'now' });
        await client.subscriptions.reopen(id);

        await expect(client.subscriptions.stop(id, { access: 'now' })).resolves.toMatchObject({
            subscription: { reopened_at: null },
        });
        await expect(client.subscriptions.create(customer)).rejects.toMatchObject({
            apiCode: 'stopped_by_merchant',
        });
    });

    it('subscribes again rather than resume, and lets nobody back you did not stop', async () => {
        const { fake, client } = trials();
        const { id } = fake.addSubscription({ ...customer, status: 'cancelled' });

        await expect(client.subscriptions.reopen(id)).rejects.toMatchObject({
            status: 409,
            apiCode: 'subscription_not_stopped',
            retryable: false,
        });
        await client.subscriptions.stop(id, { access: 'period_end' });
        await client.subscriptions.reopen(id);
        await expect(client.subscriptions.resume(id)).rejects.toMatchObject({
            apiCode: 'subscription_stopped',
            message: expect.stringContaining('Choose Subscribe'),
        });
    });

    it('moves the access from one subscription to the next, one event for each', async () => {
        const { fake, client } = trials({ accessEvents: true });
        const { id } = fake.addSubscription(customer);
        await client.subscriptions.stop(id, { access: 'period_end' });
        await client.subscriptions.reopen(id);
        const { subscription } = await client.subscriptions.create(customer);
        await client.subscriptions.submit(subscription.id, signed);

        const { data } = await client.events.list();
        const flips = data.filter(({ type }) => type.startsWith('subscription.access_'));
        expect(new Set(flips.map(({ type, data: row }) => `${type} ${row.id}`))).toEqual(
            new Set([
                `subscription.access_revoked ${id}`,
                `subscription.access_granted ${subscription.id}`,
            ]),
        );
        const dates = flips.map(({ detail }) => (detail as { changed_at: string }).changed_at);
        expect(new Set(dates).size).toBe(1);
        // As a webhook handler should: the customer has it while one of theirs does.
        await expect(client.hasAccess({ external_id: 'user_ada' }, 'pro')).resolves.toBe(true);
    });
});

describe('a trial and a return your server decides, in the fake', () => {
    it('gives the length asked for, or none, and keeps it to the signature', async () => {
        for (const trial_days of [14, 0]) {
            const { client } = trials();
            const created = await client.subscriptions.create({ ...checkout, trial_days });
            const { id } = created.subscription;
            const fresh = await client.subscriptions.transaction(id);
            const { subscription } = await client.subscriptions.submit(id, signed);
            const expected = trial_days || null;

            expect([created.trial_days, fresh.trial_days]).toEqual([expected, expected]);
            expect(subscription).toMatchObject({
                status: trial_days ? 'trialing' : 'active',
                trial_days: expected,
            });
        }
    });

    it('gives 730 days at most, and says so as Mesub does', async () => {
        const { client } = trials();
        const ask = (trial_days: number) =>
            client.subscriptions.create({ ...checkout, trial_days });

        await expect(ask(731)).rejects.toMatchObject({
            status: 400,
            apiCode: 'trial_length_unavailable',
            shorterTrialDays: 730,
            longerTrialDays: null,
            message: expect.stringContaining('a free trial lasts 730 days at most.'),
        });
        await expect(ask(730)).resolves.toMatchObject({ trial_days: 730 });
    });

    it('gives a second trial when asked to, but never over a stopped subscription', async () => {
        const { fake, client } = trials();
        const closed = { ...checkout, status: 'ended', end_reason: 'closed' } as const;
        fake.addSubscription(closed);
        fake.addSubscription({ plan: 'pro', wallet: OTHER, status: 'stopped' });
        const back = (wallet: string, trial_days?: number) =>
            client.subscriptions.create({ plan: 'pro', wallet, trial_days });

        await expect(back(WALLET)).resolves.toMatchObject({ trial_days: null });
        await expect(back(WALLET, 14)).resolves.toMatchObject({ trial_days: 14 });
        await expect(back(OTHER, 14)).rejects.toMatchObject({
            status: 409,
            apiCode: 'trial_not_available',
            retryable: false,
        });
        await expect(back(OTHER, 0)).resolves.toMatchObject({ trial_days: null });
    });

    it.each([
        ['a paid period', {}, 'active', 'paid'],
        ['a free trial', { status: 'trialing', trial_days: 7 } as const, 'trialing', 'none'],
    ])('lets a customer back into %s: nothing charged before its end', async (...given) => {
        const [, over, status, payment_status] = given;
        const { fake, client } = trials();
        const customer = { ...checkout, external_id: 'user_ada' };
        const { id, access_until } = fake.addSubscription({ ...customer, ...over });
        await client.subscriptions.stop(id, { access: 'now' });
        const back = (reopen?: boolean) => client.subscriptions.create({ ...customer, reopen });

        await expect(back()).rejects.toMatchObject({ apiCode: 'stopped_by_merchant' });
        const created = await back(true);
        expect(created).toMatchObject({ trial_days: null, no_charge_until: access_until });
        // The stop stands until the checkout is signed.
        await expect(back()).rejects.toMatchObject({ apiCode: 'stopped_by_merchant' });
        const next = created.subscription.id;
        await expect(client.subscriptions.transaction(next)).resolves.toMatchObject({
            no_charge_until: access_until,
        });

        const { subscription } = await client.subscriptions.submit(next, signed);
        expect(subscription).toMatchObject({
            status,
            payment_status,
            access: true,
            access_until,
            next_charge_at: access_until,
            stop_reason: null,
        });
        await expect(client.subscriptions.retrieve(id)).resolves.toMatchObject({
            status: 'superseded',
        });
        const { data } = await client.events.list({ type: 'subscription.created' });
        expect(data[0]!.detail).toMatchObject({ first_payment: null, previous_id: id });
    });

    it('charges one let back with nothing left, and lifts the stop for good', async () => {
        const { fake, client } = trials();
        const customer = { ...checkout, external_id: 'user_ada' };
        fake.addSubscription({ ...customer, status: 'stopped', stop_reason: 'merchant' });
        const { subscription, no_charge_until } = await client.subscriptions.create({
            ...customer,
            reopen: true,
        });
        const back = await client.subscriptions.submit(subscription.id, signed);

        expect(no_charge_until).toBeNull();
        expect(back.subscription).toMatchObject({ status: 'active', payment_status: 'paid' });
        // On another wallet too: refused before, for the same external_id.
        await expect(
            client.subscriptions.create({ ...customer, wallet: OTHER }),
        ).resolves.toMatchObject({ subscription: { status: 'pending' } });
    });

    it('waits for the end of what was paid once the subscription is closed', async () => {
        const { fake, client } = trials();
        fake.addSubscription({
            ...checkout,
            status: 'ended',
            end_reason: 'closed',
            stop_reason: 'merchant',
            current_period_end: inDays(5),
        });

        await expect(
            client.subscriptions.create({ ...checkout, reopen: true }),
        ).rejects.toMatchObject({ status: 409, apiCode: 'subscription_stopped' });
    });

    it('changes nothing for a customer nobody stopped', async () => {
        const { client } = trials();

        await expect(
            client.subscriptions.create({ ...checkout, reopen: true }),
        ).resolves.toMatchObject({ trial_days: 7, no_charge_until: null });
    });
});

describe("the plan's own trial, once to a customer", () => {
    /** Ada, whose free trial of the plan is running on a first wallet. */
    async function adaOnTrial() {
        const { client } = trials();
        const ada = { ...checkout, external_id: 'user_ada' };
        const { subscription, trial_days } = await client.subscriptions.create(ada);
        expect(trial_days).toBe(7);
        await client.subscriptions.submit(subscription.id, signed);

        return { client, elsewhere: { ...ada, wallet: OTHER } };
    }

    it('starts paid on another wallet of the same external_id', async () => {
        const { client, elsewhere } = await adaOnTrial();

        await expect(client.subscriptions.create(elsewhere)).resolves.toMatchObject({
            trial_days: null,
        });
    });

    it('is given to somebody else, to nobody named, and to who you ask one for', async () => {
        const { client, elsewhere } = await adaOnTrial();
        const { external_id: _, ...unnamed } = elsewhere;

        for (const [body, trial_days] of [
            [{ ...elsewhere, external_id: 'user_bob' }, 7],
            [unnamed, 7],
            [{ ...elsewhere, trial_days: 14 }, 14],
        ] as const)
            await expect(client.subscriptions.create(body)).resolves.toMatchObject({ trial_days });
    });
});

describe("the fake's words, as Mesub's", () => {
    /** Mesub's own sentences (backend `checkout/trial.ts`, `lifecycle/leave.service.ts`). */
    it('on a page that cannot show a trial', async () => {
        const { fake } = trials();
        const response = await fake.fetch(`${fake.baseUrl}/v1/subscriptions`, {
            method: 'POST',
            headers: { authorization: `Bearer ${fake.apiKey}` },
            body: JSON.stringify(checkout),
        });

        await expect(response.json()).resolves.toMatchObject({
            code: 'trial_client_outdated',
            message:
                "This app cannot start this plan's free trial yet, so nothing was signed or charged. Contact the merchant. (For the developer: the trial needs @mesub/node 0.3.0 and @mesub/react 0.2.0, or `trial` in Mesub-Client-Features.)",
        });
    });

    it('on a resume once the trial is over: subscribe again, nothing to close first', async () => {
        const { fake, client } = trials();
        const over = {
            status: 'cancelled',
            access: false,
            access_until: null,
            current_period_start: null,
            current_period_end: null,
        } as const;
        const trial = fake.addSubscription({
            ...checkout,
            ...over,
            confirmed_at: inDays(-8),
            trial_ends_at: inDays(-1),
        });
        const paid = fake.addSubscription({ ...checkout, ...over, wallet: OTHER });

        await expect(client.subscriptions.resume(trial.id)).rejects.toMatchObject({
            apiCode: 'subscription_ended',
            message:
                'Your free trial has ended, so this subscription cannot be resumed. Subscribe again to come back.',
        });
        await expect(client.subscriptions.resume(paid.id)).rejects.toMatchObject({
            apiCode: 'subscription_ended',
            message: expect.stringContaining('Close it, then subscribe again.'),
        });
    });

    it('on a wallet with no account for the token, trial or not, until it has one', async () => {
        const { fake, client } = trials();
        const { subscription } = await client.subscriptions.create(checkout);
        fake.setTokenAccount(WALLET, false);
        const refused = { status: 409, apiCode: 'insufficient_balance', retryable: false };
        const noAccount =
            "This wallet has no account for this plan's token yet, so its free trial cannot start. Receive any amount of that token in this wallet, then try again.";

        await expect(client.subscriptions.create(checkout)).rejects.toMatchObject({
            ...refused,
            message: noAccount,
        });
        await expect(client.subscriptions.transaction(subscription.id)).rejects.toMatchObject(
            refused,
        );
        await expect(
            client.subscriptions.create({ plan: 'plain', wallet: WALLET }),
        ).rejects.toMatchObject({
            ...refused,
            message: 'You need 9.99 to pay the first period, and this wallet holds 0.',
        });
        await expect(
            client.subscriptions.create({ plan: 'pro', wallet: OTHER }),
        ).resolves.toMatchObject({ trial_days: 7 });
        // Refused before anything is reserved: only the first checkout stands.
        const { data } = await client.subscriptions.list({ wallet: WALLET });
        expect(data.map(({ id }) => id)).toEqual([subscription.id]);

        fake.setTokenAccount(WALLET, true);
        await expect(client.subscriptions.create(checkout)).resolves.toMatchObject({
            trial_days: 7,
        });
    });
});

describe('the reason codes of a free trial', () => {
    /** The codes the type names, without the open end that takes any string. */
    type Named<T> = T extends string ? (string extends T ? never : T) : never;

    it('names those of a landing not read yet, a trial over and a resume not dated', async () => {
        const codes: Array<Named<ConfirmReasonCode>> = [
            'trial_unverified',
            'return_unverified',
            'trial_over',
            'resume_undated',
        ];
        const { fake } = trials();
        const subscription = fake.addSubscription({ ...checkout, status: 'cancelled' });

        for (const reason_code of codes) {
            const settled = { subscription, reason: 'Said by Mesub.', reason_code };
            const { client } = answering(json(201, settled));
            await expect(
                client.subscriptions.confirmResume(subscription.id, { signature: 'fake' }),
            ).resolves.toEqual(settled);
        }
    });

    it('answers resume_undated on a resume as retryable, in the fake too', async () => {
        const { fake, client } = trials();
        fake.fail({ status: 409, code: 'resume_undated' });

        await expect(client.subscriptions.resume('sub_1')).rejects.toMatchObject({
            apiCode: 'resume_undated',
            retryable: true,
        });
    });
});
