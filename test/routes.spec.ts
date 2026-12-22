import express from 'express';
import request from 'supertest';

import { mesubRoutes } from '../src/express.js';
import { Mesub, MesubError } from '../src/index.js';
import { mesubRouteHandlers } from '../src/next.js';
import {
    checkWidgetOptions,
    handleWidget,
    widgetCustomer,
    type WidgetRequest,
} from '../src/routes.js';
import { FakeMesub, type FakeMesubOptions } from '../src/testing.js';

const WALLET = 'SysvarRent111111111111111111111111111111111';
const OTHER_WALLET = 'SysvarC1ock11111111111111111111111111111111';
const JSON_TYPE = 'application/json';
const SIGNATURE =
    '5wHu1qwD4kLDLoREEPBpKvGvhbxWFxFFfr5nQq7dxAsRRDXvHRqpNvfsCvC1qzjWQhqmPtBb8LnZjKmvpehJqSWk';

const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const LOGO = 'https://img.example/bonk.png';

const ada = { kind: 'external_id', value: 'user_ada' } as const;
const bob = { kind: 'external_id', value: 'user_bob' } as const;

function setup(options: Pick<FakeMesubOptions, 'attemptsRoute' | 'plans'> = {}) {
    const fake = new FakeMesub({ plans: ['pro', 'team'], ...options });
    const client = fake.client();
    const call = (
        asked: Parameters<typeof handleWidget>[2],
        req: Partial<WidgetRequest> & { path: string },
        options?: Parameters<typeof handleWidget>[3],
    ) =>
        handleWidget(
            client,
            { method: 'GET', body: undefined, contentType: null, ...req },
            asked,
            options,
        );
    const post = (
        asked: Parameters<typeof handleWidget>[2],
        path: string,
        body?: unknown,
        options?: Parameters<typeof handleWidget>[3],
    ) => call(asked, { method: 'POST', path, body, contentType: JSON_TYPE }, options);

    return { fake, client, call, post };
}

/** A subscription of Ada's, running, as the fake's own subscribe flow leaves it. */
async function subscribed(client: Mesub, externalId = 'user_ada', wallet = WALLET) {
    const created = await client.subscriptions.create({
        plan: 'pro',
        wallet,
        external_id: externalId,
        email: 'ada@example.com',
    });
    await client.subscriptions.submit(created.subscription.id, {
        transaction: created.transaction,
        terms_signature: SIGNATURE,
    });

    return created.subscription.id;
}

const STEPS = [
    'submit',
    'transaction',
    'cancel',
    'cancel/confirm',
    'resume',
    'resume/confirm',
    'close',
    'close/confirm',
    'cancel/submit',
    'resume/submit',
    'close/submit',
] as const;

describe('the widget routes: a plan', () => {
    it('is read by anybody, signed in or not', async () => {
        const { call } = setup();

        const answer = await call(null, { path: '/plans/pro' });

        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({ slug: 'pro', amount_display: '9.99' });
    });

    it('hands on the token and the dollar value of a vouched plan', async () => {
        const { call } = setup();

        const answer = await call(null, { path: '/plans/pro' });

        expect(answer.body).toMatchObject({
            symbol: 'USDC',
            amount_usd: '9.99',
            token: { symbol: 'USDC', name: 'USD Coin', logo_url: null, verified: true },
        });
    });

    it('hands on an unverified token as unverified, with its mint and no symbol', async () => {
        const fake = new FakeMesub({
            plans: [{ slug: 'pro', mint: BONK, token: { name: 'Bonk', logo_url: LOGO } }],
        });

        const answer = await handleWidget(
            fake.client(),
            { method: 'GET', path: '/plans/pro', body: undefined, contentType: null },
            null,
        );

        expect(answer.body).toMatchObject({
            symbol: null,
            mint: BONK,
            amount_usd: null,
            token: { symbol: null, name: 'Bonk', logo_url: LOGO, verified: false },
        });
    });

    it('answers a plan of a Mesub that predates the token as unverified, with no dollar value', async () => {
        const {
            token: _token,
            amount_usd: _usd,
            ...older
        } = await new FakeMesub().client().plans.retrieve('pro');
        const client = new Mesub({
            apiKey: 'SUB_test',
            baseUrl: 'https://api.mesub.test',
            maxRetries: 0,
            fetch: (async () => Response.json({ plans: [older] })) as typeof globalThis.fetch,
        });

        const answer = await handleWidget(
            client,
            { method: 'GET', path: '/plans/pro', body: undefined, contentType: null },
            null,
        );

        expect(answer.body).toEqual({
            ...older,
            amount_usd: null,
            token: { symbol: null, name: null, logo_url: null, verified: false },
        });
    });

    it.each(['/plans/nope', '/plans/..', '/plans/Pro', '/plans/a%2Fb', '/plans/123'])(
        'answers 404 for %s',
        async (path) => {
            const { call, fake } = setup();

            const answer = await call(null, { path });

            expect(answer.status).toBe(404);
            if (path !== '/plans/nope') expect(fake.requests).toEqual([]);
        },
    );

    it('answers 404 for a plan left off the list, without asking Mesub', async () => {
        const { call, fake } = setup();

        const answer = await call(null, { path: '/plans/team' }, { plans: ['pro'] });

        expect(answer.status).toBe(404);
        expect(fake.requests).toEqual([]);
    });
});

describe('the widget routes: plans kept in memory', () => {
    const paths = (fake: FakeMesub) => fake.requests.map((each) => each.path);
    const read = (client: Mesub, slug = 'pro') =>
        handleWidget(
            client,
            { method: 'GET', path: `/plans/${slug}`, body: undefined, contentType: null },
            null,
        );

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('asks Mesub once for a plan read again and again', async () => {
        const { call, fake } = setup();

        for (let each = 0; each < 50; each++) {
            const answer = await call(null, { path: '/plans/pro' });

            expect(answer.status).toBe(200);
            expect(answer.body).toMatchObject({ slug: 'pro', amount_display: '9.99' });
        }
        expect((await call(null, { path: '/plans/team' })).body).toMatchObject({ slug: 'team' });

        expect(paths(fake)).toEqual(['/v1/plans']);
    });

    it('answers 50 made-up slugs 404 with one call at most', async () => {
        const { call, fake } = setup();

        for (let each = 0; each < 50; each++) {
            const answer = await call(null, { path: `/plans/made-up-${each}` });

            expect(answer.status).toBe(404);
            expect(answer.body).toEqual({
                error: { code: 'plan_not_found', message: 'No such plan.' },
            });
        }

        expect(paths(fake)).toEqual(['/v1/plans']);
    });

    it('shares one request between reads made at the same time', async () => {
        const { call, fake } = setup();

        const answers = await Promise.all(
            ['pro', 'team', 'nope', 'pro', 'pro'].map((slug) =>
                call(null, { path: `/plans/${slug}` }),
            ),
        );

        expect(answers.map((answer) => answer.status)).toEqual([200, 200, 404, 200, 200]);
        expect(paths(fake)).toEqual(['/v1/plans']);
    });

    it('asks again once 60 s have passed, and shows what changed', async () => {
        const before = new FakeMesub({ plans: [{ slug: 'pro', amount_display: '9.99' }] });
        const after = new FakeMesub({ plans: [{ slug: 'pro', amount_display: '19.99' }] });
        let mesub = before;
        const client = new Mesub({
            apiKey: before.apiKey,
            baseUrl: before.baseUrl,
            maxRetries: 0,
            fetch: (input, init) => mesub.fetch(input, init),
        });

        await read(client);
        mesub = after;
        vi.advanceTimersByTime(59_999);
        expect((await read(client)).body).toMatchObject({ amount_display: '9.99' });
        expect((await read(client, 'nope')).status).toBe(404);
        expect(paths(before)).toEqual(['/v1/plans']);
        expect(after.requests).toEqual([]);

        vi.advanceTimersByTime(1);
        expect((await read(client)).body).toMatchObject({ amount_display: '19.99' });
        expect((await read(client, 'nope')).status).toBe(404);
        expect(paths(after)).toEqual(['/v1/plans']);
    });

    it.each([
        ['an outage', 'outage' as const, 503, 'unavailable'],
        ['a rate limit', { status: 429, code: 'rate_limited' }, 429, 'rate_limited'],
    ])('never keeps %s', async (_name, failure, status, code) => {
        const { call, fake } = setup();

        fake.fail(failure);
        const failed = await call(null, { path: '/plans/pro' });
        expect(failed.status).toBe(status);
        expect(failed.body).toMatchObject({ error: { code } });
        // An unknown slug is not told apart while the list cannot be read.
        expect((await call(null, { path: '/plans/nope' })).status).toBe(status);

        fake.fail(null);
        expect((await call(null, { path: '/plans/pro' })).status).toBe(200);
        expect(paths(fake)).toEqual(['/v1/plans', '/v1/plans', '/v1/plans']);
    });

    it('never keeps a refused key, thrown rather than answered', async () => {
        const { call, fake } = setup();

        fake.fail({ status: 401, code: 'invalid_api_key' });
        await expect(call(null, { path: '/plans/pro' })).rejects.toMatchObject({
            status: 401,
            apiCode: 'invalid_api_key',
        });

        fake.fail(null);
        expect((await call(null, { path: '/plans/pro' })).status).toBe(200);
        expect(paths(fake)).toEqual(['/v1/plans', '/v1/plans']);
    });

    it('keeps the plans of two clients apart', async () => {
        const ours = new FakeMesub({ plans: [{ slug: 'pro', amount_display: '9.99' }] });
        const theirs = new FakeMesub({ plans: [{ slug: 'pro', amount_display: '49.00' }, 'max'] });
        const [first, second] = [ours.client(), theirs.client()];

        expect((await read(first)).body).toMatchObject({ amount_display: '9.99' });
        expect((await read(second)).body).toMatchObject({ amount_display: '49.00' });
        expect((await read(first)).body).toMatchObject({ amount_display: '9.99' });
        expect((await read(first, 'max')).status).toBe(404);
        expect((await read(second, 'max')).status).toBe(200);

        expect(ours.requests).toHaveLength(1);
        expect(theirs.requests).toHaveLength(1);
        // Another client of the same project has its own.
        await read(ours.client());
        expect(ours.requests).toHaveLength(2);
    });

    it('prices what is pulled next from the list it already read', async () => {
        const { call, fake } = setup();
        const { id } = fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: 'user_ada',
            status: 'active',
            next_charge_at: '2026-11-02T09:00:00.000Z',
        });

        await call(null, { path: '/plans/pro' });
        const first = await call(ada, { path: `/subscriptions/${id}` });
        const second = await call(ada, { path: `/subscriptions/${id}` });

        for (const answer of [first, second]) {
            expect(answer.body).toMatchObject({
                upcoming: [{ kind: 'charge', amount: '9990000', amount_display: '9.99' }],
            });
        }
        expect(paths(fake).filter((path) => path.startsWith('/v1/plans'))).toEqual(['/v1/plans']);
    });

    it('leaves `plans.list` and `plans.retrieve` uncached', async () => {
        const { call, client, fake } = setup();

        await call(null, { path: '/plans/pro' });
        await client.plans.list();
        await client.plans.list();
        await client.plans.retrieve('pro');
        await client.plans.retrieve('pro');
        await expect(client.plans.retrieve('nope')).rejects.toMatchObject({
            code: 'plan_not_found',
        });
        await expect(client.plans.retrieve('nope')).rejects.toMatchObject({
            code: 'plan_not_found',
        });

        expect(paths(fake)).toEqual([
            '/v1/plans',
            '/v1/plans',
            '/v1/plans',
            '/v1/plans/pro',
            '/v1/plans/pro',
            '/v1/plans/nope',
            '/v1/plans/nope',
        ]);
    });
});

describe('the widget routes: who is asking', () => {
    it.each([
        ['GET', '/subscriptions'],
        ['GET', '/subscriptions/sub_1'],
        ['POST', '/subscriptions'],
        ...STEPS.map((step) => ['POST', `/subscriptions/sub_1/${step}`]),
    ])(
        'answers 401 to %s %s with nobody signed in, and asks Mesub nothing',
        async (method, path) => {
            const { call, fake } = setup();

            const answer = await call(null, { method, path, contentType: JSON_TYPE, body: {} });

            expect(answer.status).toBe(401);
            expect(fake.requests).toEqual([]);
        },
    );

    it.each(STEPS)("answers 404 to %s on another customer's subscription", async (step) => {
        const { client, post, fake } = setup();
        const id = await subscribed(client);
        const before = fake.requests.length;

        const answer = await post(bob, `/subscriptions/${id}/${step}`, {
            signature: SIGNATURE,
            transaction: 'AAAA',
            terms_signature: SIGNATURE,
        });

        expect(answer).toMatchObject({
            status: 404,
            body: { error: { code: 'subscription_not_found' } },
        });
        // One read to learn whose it is, and nothing built or confirmed.
        expect(fake.requests.slice(before).map((each) => `${each.method} ${each.path}`)).toEqual([
            `GET /v1/subscriptions/${id}`,
        ]);
    });

    it.each(STEPS)('answers the same 404 to %s on an id that does not exist', async (step) => {
        const { post } = setup();

        const answer = await post(ada, `/subscriptions/sub_nope/${step}`, { signature: SIGNATURE });

        expect(answer).toMatchObject({
            status: 404,
            body: { error: { code: 'subscription_not_found' } },
        });
    });

    it.each(['..', '.', 'a/b', 'a b', 'x'.repeat(65)])(
        'refuses the id %j before asking Mesub',
        async (id) => {
            const { post, fake } = setup();

            const answer = await post(ada, `/subscriptions/${encodeURIComponent(id)}/cancel`);

            expect(answer.status).toBe(404);
            expect(fake.requests).toEqual([]);
        },
    );

    it('tells customers apart by wallet and by email too', async () => {
        const { client, post } = setup();
        const id = await subscribed(client);

        await expect(
            post({ kind: 'wallet', value: OTHER_WALLET }, `/subscriptions/${id}/cancel`),
        ).resolves.toMatchObject({ status: 404 });
        await expect(
            post({ kind: 'email', value: 'eve@example.com' }, `/subscriptions/${id}/cancel`),
        ).resolves.toMatchObject({ status: 404 });
        await expect(
            post({ kind: 'wallet', value: WALLET }, `/subscriptions/${id}/cancel`),
        ).resolves.toMatchObject({ status: 201 });
    });
});

/**
 * Mesub refusing the merchant's server, not the customer: a 401 handed on
 * reads to `@mesub/react` as "nobody is signed in", and every visitor would
 * get the sign-in screen. Thrown instead, for the framework to log and
 * answer 500.
 */
describe('the widget routes: a broken integration', () => {
    const KEY_REFUSALS = ['missing_api_key', 'invalid_api_key'] as const;
    const ROUTES = [
        ['GET', '/plans/pro'],
        ['GET', '/subscriptions'],
        ['GET', '/subscriptions/sub_1'],
        ['POST', '/subscriptions'],
        ...STEPS.map((step) => ['POST', `/subscriptions/sub_1/${step}`]),
    ] as const;

    it.each(KEY_REFUSALS.flatMap((code) => ROUTES.map(([method, path]) => [code, method, path])))(
        "throws Mesub's 401 %s on %s %s, never answers it 401",
        async (code, method, path) => {
            const { call, fake } = setup();
            fake.fail({ status: 401, code });

            const answer = call(ada, {
                method,
                path,
                contentType: JSON_TYPE,
                body: { plan: 'pro', wallet: WALLET, transaction: 'tx', terms_signature: 'sig' },
            });

            await expect(answer).rejects.toBeInstanceOf(MesubError);
            await expect(answer).rejects.toMatchObject({ status: 401, apiCode: code });
        },
    );

    it('throws a key Mesub never issued or rotated since, and nothing of it reaches an answer', async () => {
        const fake = new FakeMesub({ plans: ['pro'] });
        const rotated = new Mesub({
            apiKey: 'SUB_rotated',
            baseUrl: fake.baseUrl,
            maxRetries: 0,
            fetch: (input, init) => fake.fetch(input, init),
        });

        await expect(
            handleWidget(
                rotated,
                { method: 'GET', path: '/subscriptions', body: undefined, contentType: null },
                ada,
            ),
        ).rejects.toMatchObject({ status: 401, apiCode: 'invalid_api_key' });
    });

    it("throws a refused key on a subscription's payments, never answers it as their error", async () => {
        const { client, fake } = setup();
        const id = await subscribed(client);
        const mesub = fake.client();
        vi.spyOn(mesub.subscriptions, 'retrieve').mockImplementation(async (...args) => {
            const read = await client.subscriptions.retrieve(...args);
            fake.fail({ status: 401, code: 'invalid_api_key' });
            return read;
        });

        await expect(
            handleWidget(
                mesub,
                { method: 'GET', path: `/subscriptions/${id}`, body: undefined, contentType: null },
                ada,
            ),
        ).rejects.toMatchObject({ status: 401, apiCode: 'invalid_api_key' });
    });

    it('throws a 403 that names no code of Mesub: something in front of it turned you away', async () => {
        const mesub = new Mesub({
            apiKey: 'SUB_test',
            maxRetries: 0,
            fetch: async () => new Response('<h1>Forbidden</h1>', { status: 403 }),
        });

        await expect(
            handleWidget(
                mesub,
                { method: 'GET', path: '/subscriptions', body: undefined, contentType: null },
                ada,
            ),
        ).rejects.toMatchObject({ status: 403, apiCode: null });
    });

    it("still hands on Mesub's 403 on what the customer signed", async () => {
        const { client, fake } = setup();
        const id = await subscribed(client);
        const mesub = fake.client();
        vi.spyOn(mesub.subscriptions, 'submit').mockRejectedValue(
            new MesubError('These terms expired. Ask for them again.', {
                status: 403,
                code: 'forbidden',
                apiCode: 'terms_expired',
            }),
        );

        const answer = await handleWidget(
            mesub,
            {
                method: 'POST',
                path: `/subscriptions/${id}/submit`,
                body: { transaction: 'tx', terms_signature: 'sig' },
                contentType: JSON_TYPE,
            },
            ada,
        );

        expect(answer).toEqual({
            status: 403,
            body: {
                error: {
                    code: 'terms_expired',
                    message: 'These terms expired. Ask for them again.',
                },
            },
        });
    });

    it('still answers its own 401 to nobody signed in, asking Mesub nothing', async () => {
        const { call, fake } = setup();
        fake.fail({ status: 401, code: 'invalid_api_key' });

        const answer = await call(null, { path: '/subscriptions' });

        expect(answer).toEqual({
            status: 401,
            body: { error: { code: 'unauthenticated', message: 'Sign in first.' } },
        });
        expect(fake.requests).toEqual([]);
    });
});

describe('the widget routes: subscribing', () => {
    it('creates for the customer your auth names, never one the browser names', async () => {
        const { post, fake } = setup();

        const answer = await post(ada, '/subscriptions', {
            plan: 'pro',
            wallet: WALLET,
            external_id: 'user_bob',
            email: 'bob@example.com',
        });

        expect(answer.status).toBe(201);
        expect(answer.body).toMatchObject({
            subscription: { status: 'pending' },
            transaction: expect.any(String),
            terms: { message: expect.any(String) },
        });
        expect(fake.requests.at(-1)?.body).toEqual({
            plan: 'pro',
            wallet: WALLET,
            external_id: 'user_ada',
        });
    });

    it('carries the notices address your server gives', async () => {
        const { post, fake } = setup();

        await post(ada, '/subscriptions', { plan: 'pro', wallet: WALLET }, { email: 'ada@x.co' });

        expect(fake.requests.at(-1)?.body).toMatchObject({ email: 'ada@x.co' });
    });

    it('subscribes a customer named by wallet only for that wallet', async () => {
        const { post, fake } = setup();
        const walletCustomer = { kind: 'wallet', value: WALLET } as const;

        const mismatch = await post(walletCustomer, '/subscriptions', {
            plan: 'pro',
            wallet: OTHER_WALLET,
        });

        expect(mismatch.status).toBe(403);
        expect(fake.requests).toEqual([]);
        await expect(
            post(walletCustomer, '/subscriptions', { plan: 'pro', wallet: WALLET }),
        ).resolves.toMatchObject({ status: 201 });
    });

    it.each([
        ['no plan', { wallet: WALLET }],
        ['no wallet', { plan: 'pro' }],
        ['a plan that is not a slug', { plan: '../x', wallet: WALLET }],
        ['a wallet that is not a string', { plan: 'pro', wallet: 42 }],
        ['a list', ['pro']],
        ['nothing', undefined],
    ])('answers 400 for %s', async (_name, body) => {
        const { post, fake } = setup();

        const answer = await post(ada, '/subscriptions', body);

        expect(answer.status).toBe(400);
        expect(fake.requests).toEqual([]);
    });

    it('answers 404 for a plan left off the list', async () => {
        const { post, fake } = setup();

        const answer = await post(
            ada,
            '/subscriptions',
            { plan: 'team', wallet: WALLET },
            { plans: ['pro'] },
        );

        expect(answer.status).toBe(404);
        expect(fake.requests).toEqual([]);
    });

    it.each([null, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data'])(
        'refuses a POST sent as %s: only JSON, which a plain form cannot send',
        async (contentType) => {
            const { call, fake } = setup();

            const answer = await call(ada, {
                method: 'POST',
                path: '/subscriptions',
                body: { plan: 'pro', wallet: WALLET },
                contentType,
            });

            expect(answer.status).toBe(415);
            expect(fake.requests).toEqual([]);
        },
    );

    it('submits what the wallet signed, and answers without the email and the id', async () => {
        const { client, post } = setup();
        const created = await client.subscriptions.create({
            plan: 'pro',
            wallet: WALLET,
            external_id: 'user_ada',
            email: 'ada@example.com',
        });

        const answer = await post(ada, `/subscriptions/${created.subscription.id}/submit`, {
            transaction: created.transaction,
            terms_signature: SIGNATURE,
        });

        expect(answer.status).toBe(201);
        expect(answer.body).toMatchObject({ subscription: { status: 'active', wallet: WALLET } });
        const text = JSON.stringify(answer.body);
        expect(text).not.toContain('user_ada');
        expect(text).not.toContain('ada@example.com');
    });

    it('answers 400 to a submit with a signature missing', async () => {
        const { client, post } = setup();
        const created = await client.subscriptions.create({
            plan: 'pro',
            wallet: WALLET,
            external_id: 'user_ada',
        });

        const answer = await post(ada, `/subscriptions/${created.subscription.id}/submit`, {
            transaction: created.transaction,
        });

        expect(answer.status).toBe(400);
    });
});

describe('the widget routes: managing', () => {
    it("lists the customer's subscriptions, without the email and the id", async () => {
        const { client, call } = setup();
        const id = await subscribed(client);
        await subscribed(client, 'user_bob', OTHER_WALLET);

        const answer = await call(ada, { path: '/subscriptions' });

        expect(answer.status).toBe(200);
        const { subscriptions } = answer.body as { subscriptions: Array<{ id: string }> };
        expect(subscriptions.map((each) => each.id)).toEqual([id]);
        const text = JSON.stringify(answer.body);
        expect(text).not.toContain('user_ada');
        expect(text).not.toContain('ada@example.com');
    });

    it('answers an empty list to a customer with none', async () => {
        const { call } = setup();

        await expect(call(bob, { path: '/subscriptions' })).resolves.toEqual({
            status: 200,
            body: { subscriptions: [], has_more: false },
        });
    });

    /** A Mesub holding `total` subscriptions of Ada's, served by pages as asked. */
    async function holding(total: number) {
        const { client } = setup();
        const one = await client.subscriptions.retrieve(await subscribed(client));
        const queries: Array<Record<string, string>> = [];
        const paged = new Mesub({
            apiKey: 'SUB_test',
            fetch: async (input) => {
                const query = Object.fromEntries(new URL(String(input)).searchParams);
                queries.push(query);
                const from = query['starting_after'] ? Number(query['starting_after']) + 1 : 0;
                const limit = Number(query['limit'] ?? 20);
                const data = Array.from({ length: Math.min(limit, total - from) }, (_, index) => ({
                    ...one,
                    id: String(from + index),
                }));

                return Response.json({ data, has_more: from + data.length < total });
            },
        });
        const list = () =>
            handleWidget(
                paged,
                { method: 'GET', path: '/subscriptions', body: undefined, contentType: null },
                ada,
            );

        return { list, queries };
    }

    it('reads the list by pages of 100, and says there is no more', async () => {
        const { list, queries } = await holding(230);

        const answer = await list();

        const body = answer.body as { subscriptions: Array<{ id: string }>; has_more: boolean };
        expect(body.subscriptions).toHaveLength(230);
        expect(body.has_more).toBe(false);
        expect(queries.map((query) => [query['limit'], query['starting_after']])).toEqual([
            ['100', undefined],
            ['100', '99'],
            ['100', '199'],
        ]);
    });

    it('stops at 5 pages, and says the list was cut', async () => {
        const { list, queries } = await holding(10_000);

        const answer = await list();

        const body = answer.body as { subscriptions: Array<{ id: string }>; has_more: boolean };
        expect(queries).toHaveLength(5);
        expect(body.subscriptions).toHaveLength(500);
        expect(body.subscriptions.at(-1)!.id).toBe('499');
        expect(body.has_more).toBe(true);
    });

    it('says there is no more for exactly 5 full pages', async () => {
        const { list, queries } = await holding(500);

        const answer = await list();

        expect(queries).toHaveLength(5);
        expect(answer.body).toMatchObject({ has_more: false });
    });

    it('cancels in two steps: a transaction for the wallet, then the confirm', async () => {
        const { client, post } = setup();
        const id = await subscribed(client);

        const built = await post(ada, `/subscriptions/${id}/cancel`);
        expect(built).toMatchObject({
            status: 201,
            body: { transaction: expect.any(String), last_valid_block_height: expect.any(String) },
        });

        const confirmed = await post(ada, `/subscriptions/${id}/cancel/confirm`, {
            signature: SIGNATURE,
        });
        expect(confirmed).toMatchObject({
            status: 201,
            body: { subscription: { id, status: 'cancelled' } },
        });
        expect(JSON.stringify(confirmed.body)).not.toContain('user_ada');
    });

    // Mesub-io/backend#742: Mesub pays the fee, the wallet signs and the server submits.
    it('cancels with signs_first: the transaction signed only, then the submit', async () => {
        const fake = new FakeMesub({ plans: ['pro'], signsFirst: true });
        const client = fake.client();
        const id = await subscribed(client);
        const post = (path: string, body?: unknown) =>
            handleWidget(client, { method: 'POST', path, body, contentType: JSON_TYPE }, ada);

        const built = await post(`/subscriptions/${id}/cancel`, {});
        expect(built).toMatchObject({
            status: 201,
            body: {
                signs_first: 'wallet',
                fee_paid_by: 'mesub',
                deposit: { paid_by: 'mesub', comes_back_to: 'mesub' },
            },
        });

        const submitted = await post(`/subscriptions/${id}/cancel/submit`, {
            transaction: 'AQID',
            signature: SIGNATURE,
        });
        expect(submitted).toMatchObject({
            status: 201,
            body: { subscription: { id, status: 'cancelled' } },
        });
        expect(JSON.stringify(submitted.body)).not.toContain('user_ada');
        expect(fake.requests.at(-1)).toMatchObject({
            method: 'POST',
            path: `/v1/subscriptions/${id}/cancel/submit`,
            body: { transaction: 'AQID' },
        });
    });

    it('answers 400 to a submit with no transaction, and asks Mesub nothing more', async () => {
        const { client, post, fake } = setup();
        const id = await subscribed(client);
        const before = fake.requests.length;

        const answer = await post(ada, `/subscriptions/${id}/resume/submit`, {
            signature: SIGNATURE,
        });

        expect(answer).toMatchObject({ status: 400, body: { error: { code: 'invalid_request' } } });
        expect(fake.requests.slice(before).map((each) => `${each.method} ${each.path}`)).toEqual([
            `GET /v1/subscriptions/${id}`,
        ]);
    });

    it('answers 400 to a confirm with no signature', async () => {
        const { client, post } = setup();
        const id = await subscribed(client);
        await post(ada, `/subscriptions/${id}/cancel`);

        const answer = await post(ada, `/subscriptions/${id}/cancel/confirm`, {});

        expect(answer.status).toBe(400);
    });

    it("hands on Mesub's refusal with its own status and code", async () => {
        const { client, post } = setup();
        const id = await subscribed(client);

        // Running, so not resumable.
        const answer = await post(ada, `/subscriptions/${id}/resume`);

        expect(answer.status).toBe(409);
        expect(answer.body).toMatchObject({ error: { code: 'subscription_not_cancelled' } });
    });

    it('hands on a Retry-After, and never the API key', async () => {
        const { post, fake } = setup();
        fake.fail({ status: 429, code: 'rate_limited', retryAfter: 30 });

        const answer = await post(ada, '/subscriptions', { plan: 'pro', wallet: WALLET });

        expect(answer.status).toBe(429);
        expect(answer.headers).toEqual({ 'Retry-After': '30' });
        expect(JSON.stringify(answer)).not.toContain(fake.apiKey);
    });

    it('answers 502 when Mesub cannot be reached', async () => {
        const { post, fake } = setup();
        fake.fail('outage');

        const answer = await post(ada, '/subscriptions', { plan: 'pro', wallet: WALLET });

        expect([502, 503]).toContain(answer.status);
    });

    it('never tells the browser your baseUrl when what answers there is not Mesub', async () => {
        const mesub = new Mesub({
            apiKey: 'SUB_test',
            baseUrl: 'https://proxy.internal.example/mesub',
            fetch: async () => new Response('<h1>Not Found</h1>', { status: 404 }),
        });
        const read = { method: 'GET', path: '/plans/pro', body: undefined, contentType: null };

        const answer = await handleWidget(mesub, read, null);

        expect(answer.status).toBe(404);
        expect(answer.body).toEqual({
            error: { code: 'unexpected', message: 'Mesub could not answer this request.' },
        });
        // Your server still reads it in full.
        await expect(mesub.plans.retrieve('pro')).rejects.toThrow(
            'is baseUrl (https://proxy.internal.example/mesub) the Mesub API?',
        );
    });

    it('never tells the browser why Mesub could not be reached', async () => {
        const mesub = new Mesub({
            apiKey: 'SUB_test',
            maxRetries: 0,
            fetch: async () => {
                throw new Error('connect ECONNREFUSED 10.0.0.7:8443');
            },
        });
        const read = { method: 'GET', path: '/plans/pro', body: undefined, contentType: null };

        const answer = await handleWidget(mesub, read, null);

        expect(answer.body).toEqual({
            error: { code: 'unavailable', message: 'Mesub could not answer this request.' },
        });
        await expect(mesub.plans.retrieve('pro')).rejects.toThrow('ECONNREFUSED 10.0.0.7:8443');
    });

    it("still hands on Mesub's own message, the one that comes with its code", async () => {
        const mesub = new Mesub({
            apiKey: 'SUB_test',
            fetch: async () =>
                Response.json(
                    {
                        statusCode: 409,
                        error: 'Conflict',
                        message: 'This plan takes no new subscriber.',
                        code: 'plan_unavailable',
                        retryable: false,
                    },
                    { status: 409 },
                ),
        });
        const read = { method: 'GET', path: '/plans/pro', body: undefined, contentType: null };

        const answer = await handleWidget(mesub, read, null);

        expect(answer.body).toEqual({
            error: { code: 'plan_unavailable', message: 'This plan takes no new subscriber.' },
        });
    });

    it.each([
        ['missing a field', () => Response.json({ slug: 'pro' })],
        ['that is not JSON', () => new Response('<html>ok</html>', { status: 200 })],
    ])('answers 502, never 200, to a plan body %s', async (_, answered) => {
        const { fake } = setup();
        const mesub = new Mesub({
            apiKey: fake.apiKey,
            baseUrl: fake.baseUrl,
            maxRetries: 0,
            fetch: () => Promise.resolve(answered()),
        });

        const answer = await handleWidget(
            mesub,
            { method: 'GET', path: '/plans/pro', body: undefined, contentType: null },
            null,
        );

        expect(answer.status).toBe(502);
        expect(answer.body).toMatchObject({ error: { code: 'unexpected' } });
    });

    it('answers 502 to a submit whose 2xx cannot be read', async () => {
        const { client, fake } = setup();
        const created = await client.subscriptions.create({
            plan: 'pro',
            wallet: WALLET,
            external_id: 'user_ada',
        });
        const id = created.subscription.id;
        // The submit answers a 201 of another shape; the read back is the fake's.
        const mesub = new Mesub({
            apiKey: fake.apiKey,
            baseUrl: fake.baseUrl,
            maxRetries: 0,
            fetch: (input, init) =>
                String(input).endsWith('/submit')
                    ? Promise.resolve(Response.json({ ok: true }, { status: 201 }))
                    : fake.fetch(input, init),
        });

        const answer = await handleWidget(
            mesub,
            {
                method: 'POST',
                path: `/subscriptions/${id}/submit`,
                body: { transaction: created.transaction, terms_signature: SIGNATURE },
                contentType: JSON_TYPE,
            },
            ada,
        );

        expect(answer.status).toBe(502);
        expect(answer.body).toMatchObject({ error: { code: 'unexpected' } });
    });

    it.each([
        ['GET', '/nope'],
        ['GET', '/subscriptions/sub_1/cancel'],
        ['GET', '/subscriptions/sub_1/payments'],
        ['POST', '/subscriptions/sub_1/refund'],
        ['POST', '/subscriptions/sub_1/cancel/confirm/again'],
        ['GET', '/'],
    ])('answers 404 to %s %s', async (method, path) => {
        const { call } = setup();

        const answer = await call(ada, { method, path, contentType: JSON_TYPE, body: {} });

        expect(answer.status).toBe(404);
    });

    it.each(['DELETE', 'PUT', 'PATCH'])('answers 405 to %s', async (method) => {
        const { call } = setup();

        await expect(call(ada, { method, path: '/subscriptions' })).resolves.toMatchObject({
            status: 405,
        });
    });
});

// Mesub-io/backend#690: a subscribe refused over a cancelled subscription says which, to resume or close it.
describe('the widget routes: a cancelled subscription in the way', () => {
    const later = () => new Date(Date.now() + 3600 * 1000).toISOString();
    const cancelled = (fake: FakeMesub, externalId = 'user_ada') =>
        fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: externalId,
            status: 'cancelled',
            access_until: later(),
        });

    it('hands on which one, whether to resume it and from when it closes', async () => {
        const { post, fake } = setup();
        const { id, access_until } = cancelled(fake);

        const answer = await post(ada, '/subscriptions', { plan: 'pro', wallet: WALLET });

        expect(answer).toEqual({
            status: 409,
            body: {
                error: {
                    code: 'subscription_cancelled',
                    message: `Your subscription to this plan is cancelled but runs until ${access_until}: resume it instead of subscribing again.`,
                    subscription_id: id,
                    can_resume: true,
                    closable_from: null,
                },
            },
        });
    });

    it("hands on nulls for another customer's, as Mesub sends them", async () => {
        const { post, fake } = setup();
        const { id } = cancelled(fake, 'user_bob');

        const answer = await post(ada, '/subscriptions', { plan: 'pro', wallet: WALLET });

        expect(answer.body).toMatchObject({
            error: {
                code: 'subscription_cancelled',
                subscription_id: null,
                can_resume: false,
                closable_from: null,
            },
        });
        expect(JSON.stringify(answer.body)).not.toContain(id);
    });

    it('hands them on over a fresh transaction too', async () => {
        const { post, fake } = setup();
        const created = await post(ada, '/subscriptions', { plan: 'pro', wallet: WALLET });
        const { subscription } = created.body as { subscription: { id: string } };
        const { id } = cancelled(fake);

        const answer = await post(ada, `/subscriptions/${subscription.id}/transaction`, {});

        expect(answer.body).toMatchObject({
            error: { code: 'subscription_cancelled', subscription_id: id, can_resume: true },
        });
    });

    it('hands on a date it closes from', async () => {
        const { post, fake } = setup();
        fake.fail({
            status: 409,
            code: 'subscription_cancelled',
            message: 'Close it from 2026-12-11T14:00:00.000Z.',
            details: {
                subscription_id: 'sub_9',
                can_resume: false,
                closable_from: '2026-12-11T14:00:00.000Z',
            },
        });

        const answer = await post(ada, '/subscriptions', { plan: 'pro', wallet: WALLET });

        expect(answer.body).toEqual({
            error: {
                code: 'subscription_cancelled',
                message: 'Close it from 2026-12-11T14:00:00.000Z.',
                subscription_id: 'sub_9',
                can_resume: false,
                closable_from: '2026-12-11T14:00:00.000Z',
            },
        });
    });

    it.each([
        ['another refusal', { status: 409, code: 'already_subscribed' }],
        ['a Mesub that does not send them', { status: 409, code: 'subscription_cancelled' }],
    ])('adds nothing on %s', async (_label, failure) => {
        const { post, fake } = setup();
        fake.fail({ ...failure, message: 'No.' });

        const answer = await post(ada, '/subscriptions', { plan: 'pro', wallet: WALLET });

        expect(answer.body).toEqual({ error: { code: failure.code, message: 'No.' } });
    });

    it('adds nothing on another refusal carrying them', async () => {
        const { post, fake } = setup();
        fake.fail({
            status: 409,
            code: 'already_subscribed',
            message: 'No.',
            details: { subscription_id: 'sub_9', can_resume: true, closable_from: null },
        });

        const answer = await post(ada, '/subscriptions', { plan: 'pro', wallet: WALLET });

        expect(answer.body).toEqual({ error: { code: 'already_subscribed', message: 'No.' } });
    });
});

// A fresh transaction (Mesub-io/backend#427): asked when the wallet is ready, or after one expired.
describe('the widget routes: a fresh transaction to sign', () => {
    async function waiting(
        post: ReturnType<typeof setup>['post'],
        asked: Parameters<typeof handleWidget>[2] = ada,
    ) {
        const created = await post(asked, '/subscriptions', { plan: 'pro', wallet: WALLET });

        return created.body as {
            subscription: { id: string };
            transaction: string;
            terms: { message: string; expires_at: string };
        };
    }

    it('answers what subscribing answers, in the same shape, for the same subscription', async () => {
        const { post, fake } = setup();
        const created = await waiting(post);
        const { id } = created.subscription;

        const answer = await post(ada, `/subscriptions/${id}/transaction`, {});

        expect(answer.status).toBe(201);
        expect(answer.headers).toBeUndefined();
        expect(Object.keys(answer.body as object).sort()).toEqual(Object.keys(created).sort());
        expect(answer.body).toEqual({
            subscription: { id, status: 'pending' },
            transaction: expect.any(String),
            last_valid_block_height: expect.any(String),
            transaction_expires_at: expect.any(String),
            costs: {
                rent: { subscription: '0', authority: null, total: '0' },
                fee: { signatures: 2, per_signature: '0', priority: '0', total: '0' },
                total: '0',
            },
            terms: { message: created.terms.message, expires_at: expect.any(String) },
            trial_days: null,
            no_charge_until: null,
        });
        // Theirs first, then the build: with no body, whatever the browser sent.
        expect(fake.requests.slice(-2).map((each) => `${each.method} ${each.path}`)).toEqual([
            `GET /v1/subscriptions/${id}`,
            `POST /v1/subscriptions/${id}/transaction`,
        ]);
        expect(fake.requests.at(-1)?.body).toBeUndefined();
    });

    it.each([
        ['an empty body', {}],
        ['no body', undefined],
        [
            'another wallet and plan',
            { wallet: OTHER_WALLET, plan: 'team', external_id: 'user_bob' },
        ],
        ['a list', ['pro']],
    ])('reads nothing of the body: %s', async (_name, body) => {
        const { post, fake } = setup();
        const { subscription } = await waiting(post);

        const answer = await post(ada, `/subscriptions/${subscription.id}/transaction`, body);

        expect(answer).toMatchObject({ status: 201, body: { subscription } });
        expect(fake.requests.at(-1)?.body).toBeUndefined();
    });

    it('answers it again and again while nothing landed, then lets the submit through', async () => {
        const { post } = setup();
        const { subscription } = await waiting(post);
        const path = `/subscriptions/${subscription.id}`;

        await post(ada, `${path}/transaction`, {});
        const last = await post(ada, `${path}/transaction`, {});
        const landed = await post(ada, `${path}/submit`, {
            transaction: (last.body as { transaction: string }).transaction,
            terms_signature: SIGNATURE,
        });

        expect(last.status).toBe(201);
        expect(landed).toMatchObject({ status: 201, body: { subscription: { status: 'active' } } });
    });

    it.each([
        ['wallet', { kind: 'wallet', value: WALLET }],
        ['email', { kind: 'email', value: 'ada@example.com' }],
    ] as const)('serves a customer named by %s too', async (_kind, asked) => {
        const { post } = setup();
        const { subscription } = await waiting(post, asked);

        await expect(
            post(asked, `/subscriptions/${subscription.id}/transaction`, {}),
        ).resolves.toMatchObject({ status: 201, body: { subscription } });
    });

    it("answers 404 for another customer's, and builds nothing", async () => {
        const { post, fake } = setup();
        const { subscription } = await waiting(post);
        const before = fake.requests.length;

        await expect(
            post(bob, `/subscriptions/${subscription.id}/transaction`, {}),
        ).resolves.toMatchObject({
            status: 404,
            body: { error: { code: 'subscription_not_found' } },
        });
        expect(fake.requests.slice(before).map((each) => each.method)).toEqual(['GET']);
    });

    it("hands on Mesub's refusal of one that awaits no signature", async () => {
        const { client, post } = setup();
        const id = await subscribed(client);

        await expect(post(ada, `/subscriptions/${id}/transaction`, {})).resolves.toMatchObject({
            status: 409,
            body: { error: { code: 'not_awaiting_signature' } },
        });
    });

    it("hands on Mesub's refusal once the plan ended", async () => {
        const { post, fake } = setup();
        const { subscription } = await waiting(post);
        fake.endPlan('pro');

        await expect(
            post(ada, `/subscriptions/${subscription.id}/transaction`, {}),
        ).resolves.toMatchObject({ status: 409, body: { error: { code: 'plan_ended' } } });
    });

    it('hands on a wait Mesub asks for, with its Retry-After', async () => {
        const { post, client } = setup();
        const { subscription } = await waiting(post);
        vi.spyOn(client.subscriptions, 'transaction').mockRejectedValue(
            new MesubError('The period is turning.', {
                status: 409,
                code: 'conflict',
                apiCode: 'comeback_period_rolling',
                retryable: true,
                retryAfter: 90_000,
            }),
        );

        const answer = await post(ada, `/subscriptions/${subscription.id}/transaction`, {});

        expect(answer).toEqual({
            status: 409,
            body: { error: { code: 'comeback_period_rolling', message: 'The period is turning.' } },
            headers: { 'Retry-After': '90' },
        });
    });

    it('refuses a POST a plain form could send, before asking Mesub', async () => {
        const { post, call, fake } = setup();
        const { subscription } = await waiting(post);
        const before = fake.requests.length;

        await expect(
            call(ada, {
                method: 'POST',
                path: `/subscriptions/${subscription.id}/transaction`,
                contentType: 'application/x-www-form-urlencoded',
            }),
        ).resolves.toMatchObject({ status: 415 });
        expect(fake.requests).toHaveLength(before);
    });

    it.each(['transaction/confirm', 'transaction/x', 'transactions'])(
        'answers 404 for %s, which is no step',
        async (step) => {
            const { post, fake } = setup();
            const { subscription } = await waiting(post);
            const before = fake.requests.length;

            const answer = await post(ada, `/subscriptions/${subscription.id}/${step}`, {});

            expect(answer).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });
            expect(fake.requests).toHaveLength(before);
        },
    );

    it('is no GET: that path reads nothing', async () => {
        const { post, call, fake } = setup();
        const { subscription } = await waiting(post);
        const before = fake.requests.length;

        const answer = await call(ada, { path: `/subscriptions/${subscription.id}/transaction` });

        expect(answer.status).toBe(404);
        expect(fake.requests).toHaveLength(before);
    });
});

// Pay now (Mesub-io/backend#354), for @mesub/react's button.
describe('the widget routes: paying a late payment now', () => {
    function late(fake: FakeMesub, wallet = WALLET) {
        return fake.addSubscription({
            wallet,
            plan: 'pro',
            external_id: 'user_ada',
            status: 'unpaid',
            payment_status: 'late',
            access: false,
        });
    }

    it("pays the customer's late subscription, and answers it as shown", async () => {
        const { fake, post } = setup();
        const { id } = late(fake);

        const answer = await post(ada, `/subscriptions/${id}/retry`, {});

        expect(answer.status).toBe(202);
        expect(answer.body).toMatchObject({ subscription: { id, status: 'unpaid' } });
        expect(JSON.stringify(answer.body)).not.toContain('user_ada');
    });

    it("answers 404 for another customer's, before anything is asked of Mesub", async () => {
        const { fake, post } = setup();
        const { id } = late(fake);

        await expect(post(bob, `/subscriptions/${id}/retry`, {})).resolves.toMatchObject({
            status: 404,
            body: { error: { code: 'subscription_not_found' } },
        });
    });

    it("hands on Mesub's refusal with its code", async () => {
        const { client, post } = setup();
        const id = await subscribed(client);

        await expect(post(ada, `/subscriptions/${id}/retry`, {})).resolves.toMatchObject({
            status: 409,
            body: { error: { code: 'subscription_not_late' } },
        });
    });

    it('refuses a POST a plain form could send', async () => {
        const { fake, call } = setup();
        const { id } = late(fake);

        await expect(
            call(ada, {
                method: 'POST',
                path: `/subscriptions/${id}/retry`,
                contentType: 'text/plain',
            }),
        ).resolves.toMatchObject({ status: 415 });
    });
});

describe('the widget routes: one subscription in full', () => {
    const DAY = 24 * 3600 * 1000;
    const at = (daysAgo: number) => new Date(Date.UTC(2026, 9, 1) - daysAgo * DAY).toISOString();
    const calls = (fake: FakeMesub, from = 0) =>
        fake.requests.slice(from).map((each) => `${each.method} ${each.path}`);

    interface Detail {
        subscription: Record<string, unknown>;
        payments: Array<Record<string, unknown>> | null;
        paid: { count: number; amount: string } | null;
        payments_error: { code: string; message: string } | null;
        upcoming: Array<Record<string, unknown>>;
    }

    const SOON = '2026-11-01T09:00:00.000Z';
    const LATER = '2026-11-03T09:00:00.000Z';

    /** A subscription of Ada's in that state, and what its detail answers. */
    async function detailOf(
        fields: Record<string, unknown>,
        options?: Parameters<typeof setup>[0],
    ) {
        const { call, fake } = setup(options);
        const { id } = fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: 'user_ada',
            ...fields,
        });

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect(answer.status).toBe(200);
        return { body: answer.body as Detail, fake, id };
    }

    it('announces the next charge of a running one, at the price of its plan', async () => {
        const { body } = await detailOf({ status: 'active', next_charge_at: SOON });

        expect(body.upcoming).toEqual([
            {
                kind: 'charge',
                due_at: SOON,
                amount: '9990000',
                amount_display: '9.99',
                amount_usd: '9.99',
                retry_number: null,
                retries_allowed: null,
            },
        ]);
    });

    it("carries the plan's dollar estimate, and null when Mesub knows no price", async () => {
        const priced = await detailOf(
            { status: 'active', next_charge_at: SOON },
            { plans: [{ slug: 'pro', amount_usd: '10.02' }] },
        );
        const unpriced = await detailOf(
            { status: 'active', next_charge_at: SOON },
            { plans: [{ slug: 'pro', amount_usd: null }] },
        );

        expect(priced.body.upcoming).toMatchObject([{ amount_usd: '10.02' }]);
        expect(unpriced.body.upcoming).toMatchObject([{ amount_usd: null }]);
    });

    it('announces the next retry of a late one, as a retry', async () => {
        const { body } = await detailOf({
            status: 'unpaid',
            payment_status: 'late',
            next_retry_at: SOON,
            next_retry_number: 2,
            retries_allowed: 3,
            // Not a pull: never read for a late one.
            next_charge_at: LATER,
        });

        expect(body.upcoming).toEqual([
            {
                kind: 'retry',
                due_at: SOON,
                amount: '9990000',
                amount_display: '9.99',
                amount_usd: '9.99',
                retry_number: 2,
                retries_allowed: 3,
            },
        ]);
    });

    it('announces a retry without its number when Mesub does not say which', async () => {
        const { body } = await detailOf({
            status: 'unpaid',
            payment_status: 'late',
            next_retry_at: SOON,
            next_retry_number: null,
            retries_allowed: null,
        });

        expect(body.upcoming).toMatchObject([
            { kind: 'retry', due_at: SOON, retry_number: null, retries_allowed: null },
        ]);
    });

    it('never numbers a charge, whatever the subscription carries', async () => {
        const { body } = await detailOf({
            status: 'active',
            next_charge_at: SOON,
            next_retry_number: 1,
            retries_allowed: 3,
        });

        expect(body.upcoming).toMatchObject([
            { kind: 'charge', retry_number: null, retries_allowed: null },
        ]);
    });

    it('announces nothing for a late one on Free, and hands on its deadline as it is', async () => {
        const { body, fake, id } = await detailOf({
            status: 'unpaid',
            payment_status: 'late',
            access: false,
            next_retry_at: null,
            retry_deadline: SOON,
        });

        expect(body.upcoming).toEqual([]);
        expect(body.subscription).toMatchObject({ retry_deadline: SOON, next_retry_at: null });
        // No entry, so no price to read.
        expect(calls(fake).sort()).toEqual([
            `GET /v1/subscriptions/${id}`,
            `GET /v1/subscriptions/${id}/attempts`,
        ]);
    });

    it('announces a retry on Free while one is due before the deadline', async () => {
        const { body } = await detailOf({
            status: 'unpaid',
            next_retry_at: SOON,
            retry_deadline: LATER,
        });

        expect(body.upcoming).toMatchObject([{ kind: 'retry', due_at: SOON }]);
    });

    it.each([
        ['a cancelled', { status: 'cancelled', access_until: SOON }],
        ['a stopped', { status: 'stopped', access: false }],
        ['an ended', { status: 'ended', end_reason: 'cancelled', access: false }],
        ['a superseded', { status: 'superseded', access: false }],
        ['a pending', { status: 'pending', access: false, confirmed_at: null }],
        ['an expired', { status: 'expired', access: false, confirmed_at: null }],
        ['a failed', { status: 'failed', access: false, confirmed_at: null }],
        ['a status newer than this release for', { status: 'frozen' }],
        ['a parked active', { status: 'active', paused: true }],
        ['a parked unpaid', { status: 'unpaid', paused: true }],
    ])('announces nothing for %s one, whatever dates it carries', async (_name, fields) => {
        const { body, fake } = await detailOf({
            ...fields,
            next_charge_at: SOON,
            next_retry_at: SOON,
        });

        expect(body.upcoming).toEqual([]);
        expect(calls(fake)).not.toContain('GET /v1/plans');
    });

    it.each([
        ['active', { status: 'active', next_charge_at: null, next_retry_at: SOON }],
        ['unpaid', { status: 'unpaid', next_retry_at: null, next_charge_at: SOON }],
    ])('announces nothing for an %s one with no date of its own', async (_name, fields) => {
        const { body } = await detailOf(fields);

        expect(body.upcoming).toEqual([]);
    });

    it.each([
        ['Mesub no longer has', { plan: 'gone' }],
        ['without a slug', { plan: null }],
    ])('announces the charge without an amount for a plan %s', async (_name, fields) => {
        const { body } = await detailOf({ next_charge_at: SOON, ...fields });

        expect(body.upcoming).toEqual([
            {
                kind: 'charge',
                due_at: SOON,
                amount: null,
                amount_display: null,
                amount_usd: null,
                retry_number: null,
                retries_allowed: null,
            },
        ]);
    });

    it('announces the charge without an amount when Mesub refuses the plan alone', async () => {
        const { fake } = setup();
        const { id } = fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: 'user_ada',
            confirmed_at: at(30),
            next_charge_at: SOON,
        });
        fake.setAttempts(id, [{ attempted_at: at(30) }]);
        const mesub = new Mesub({
            apiKey: fake.apiKey,
            baseUrl: fake.baseUrl,
            maxRetries: 0,
            fetch: (input, init) =>
                String(input).endsWith('/v1/plans')
                    ? Promise.resolve(
                          Response.json(
                              { statusCode: 500, code: 'internal_error', message: 'Broken.' },
                              { status: 500 },
                          ),
                      )
                    : fake.fetch(input, init),
        });

        const answer = await handleWidget(
            mesub,
            { method: 'GET', path: `/subscriptions/${id}`, body: undefined, contentType: null },
            ada,
        );

        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({
            upcoming: [{ kind: 'charge', due_at: SOON, amount: null, amount_display: null }],
            // The payments were read all the same.
            payments: [{ outcome: 'paid' }],
            payments_error: null,
        });
    });

    it('reads the price of a plan the widget is kept off: the subscription is theirs', async () => {
        const { call, fake } = setup();
        const { id } = fake.addSubscription({
            wallet: WALLET,
            plan: 'team',
            external_id: 'user_ada',
            next_charge_at: SOON,
        });

        const answer = await call(ada, { path: `/subscriptions/${id}` }, { plans: ['pro'] });

        expect((answer.body as Detail).upcoming).toMatchObject([{ amount: '9990000' }]);
    });

    it('answers the subscription and its own payments, newest first, with what it paid', async () => {
        const { client, call, fake } = setup();
        const id = await subscribed(client);
        fake.setAttempts(id, [
            { attempted_at: at(30), signature: 'sig_first', period_start: at(30) },
            {
                attempted_at: at(0),
                signature: 'sig_last',
                retry: true,
                retry_number: 2,
                retries_allowed: 3,
                period_start: at(0),
            },
            {
                attempted_at: at(1),
                outcome: 'rejected',
                reason: 'insufficient_balance',
                signature: 'sig_rejected',
                retry: true,
                retry_number: 1,
                retries_allowed: 3,
            },
            { attempted_at: at(2), outcome: 'skipped', reason: 'program_4', signature: null },
        ]);
        const before = fake.requests.length;

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect(answer.status).toBe(200);
        const body = answer.body as Detail;
        expect(body.subscription).toMatchObject({ id, status: 'active', wallet: WALLET });
        expect(body.payments).toEqual([
            {
                attempted_at: at(0),
                outcome: 'paid',
                amount: '9990000',
                amount_usd: '9.99',
                reason: null,
                signature: 'sig_last',
                retry: true,
                retry_number: 2,
                retries_allowed: 3,
                period_start: at(0),
            },
            {
                attempted_at: at(1),
                outcome: 'rejected',
                amount: '9990000',
                amount_usd: '9.99',
                reason: 'insufficient_balance',
                signature: 'sig_rejected',
                retry: true,
                retry_number: 1,
                retries_allowed: 3,
                period_start: null,
            },
            {
                attempted_at: at(2),
                outcome: 'skipped',
                amount: '9990000',
                amount_usd: '9.99',
                reason: 'program_4',
                signature: null,
                retry: false,
                retry_number: null,
                retries_allowed: null,
                period_start: null,
            },
            {
                attempted_at: at(30),
                outcome: 'paid',
                amount: '9990000',
                amount_usd: '9.99',
                reason: null,
                signature: 'sig_first',
                retry: false,
                retry_number: null,
                retries_allowed: null,
                period_start: at(30),
            },
        ]);
        expect(body.paid).toEqual({ count: 2, amount: '19980000' });
        expect(body.payments_error).toBeNull();
        // Read by its own id: /v1/access is not asked.
        expect(calls(fake, before).sort()).toEqual([
            'GET /v1/plans',
            `GET /v1/subscriptions/${id}`,
            `GET /v1/subscriptions/${id}/attempts`,
        ]);
        expect(fake.requests.at(-1)?.query ?? {}).not.toHaveProperty('wallet');
    });

    it('never carries the email, the external id nor the API key', async () => {
        const { client, call, fake } = setup();
        const id = await subscribed(client);
        fake.setAttempts(id, [{}]);

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        const text = JSON.stringify(answer);
        expect(text).not.toContain('user_ada');
        expect(text).not.toContain('ada@example.com');
        expect(text).not.toContain(fake.apiKey);
        expect(answer.body).not.toHaveProperty('subscription.email');
        expect(answer.body).not.toHaveProperty('subscription.external_id');
    });

    it('answers an empty list for a subscription nothing was pulled for yet', async () => {
        const { client, call } = setup();
        const id = await subscribed(client);

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect(answer.body).toMatchObject({
            payments: [],
            paid: { count: 0, amount: '0' },
            payments_error: null,
        });
    });

    it.each([
        ['wallet', { kind: 'wallet', value: WALLET }],
        ['external id', ada],
        ['email', { kind: 'email', value: 'ada@example.com' }],
    ] as const)('is read by its customer named by %s', async (_name, asked) => {
        const { client, call, fake } = setup();
        const id = await subscribed(client);
        fake.setAttempts(id, [{ attempted_at: at(0) }]);

        const answer = await call(asked, { path: `/subscriptions/${id}` });

        expect(answer.status).toBe(200);
        expect((answer.body as Detail).payments).toHaveLength(1);
    });

    it.each([
        ['wallet', { kind: 'wallet', value: OTHER_WALLET }],
        ['external id', bob],
        ['email', { kind: 'email', value: 'eve@example.com' }],
    ] as const)(
        'answers 404 to another customer named by %s, without reading its payments',
        async (_name, asked) => {
            const { client, call, fake } = setup();
            const id = await subscribed(client);
            fake.setAttempts(id, [{ signature: 'sig_secret' }]);
            const before = fake.requests.length;

            const theirs = await call(asked, { path: `/subscriptions/${id}` });
            const unknown = await call(asked, { path: '/subscriptions/sub_nope' });

            expect(theirs).toMatchObject({
                status: 404,
                body: { error: { code: 'subscription_not_found' } },
            });
            // Identical to an id nobody holds.
            expect(theirs).toEqual(unknown);
            expect(JSON.stringify(theirs)).not.toContain('sig_secret');
            expect(calls(fake, before)).toEqual([
                `GET /v1/subscriptions/${id}`,
                'GET /v1/subscriptions/sub_nope',
            ]);
        },
    );

    it.each(['..', '.', 'a b', 'a.b', 'x'.repeat(65)])(
        'refuses the id %j before asking Mesub',
        async (id) => {
            const { call, fake } = setup();

            const answer = await call(ada, { path: `/subscriptions/${encodeURIComponent(id)}` });

            expect(answer).toMatchObject({
                status: 404,
                body: { error: { code: 'subscription_not_found' } },
            });
            expect(fake.requests).toEqual([]);
        },
    );

    it('hands on an outcome newer than this release, and the total as Mesub counted it', async () => {
        const { client, call, fake } = setup();
        const id = await subscribed(client);
        fake.setAttempts(id, [
            { attempted_at: at(0), outcome: 'REFUNDED' as never, reason: 'made-up' },
            { attempted_at: at(1), outcome: 'blocked', signature: null },
            { attempted_at: at(2), amount: '5000000' },
        ]);

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect(answer.status).toBe(200);
        const body = answer.body as Detail;
        expect(body.payments?.map((each) => each['outcome'])).toEqual([
            'REFUNDED',
            'blocked',
            'paid',
        ]);
        expect(body.paid).toEqual({ count: 1, amount: '5000000' });
    });

    it('serves the first page and the total of all, past the page and past a float', async () => {
        const { client, call, fake } = setup();
        const id = await subscribed(client);
        fake.setAttempts(id, [
            { attempted_at: at(0), amount: '18446744073709551615' },
            ...Array.from({ length: 24 }, (_, n) => ({ attempted_at: at(n + 1), amount: '1' })),
        ]);

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        const body = answer.body as Detail;
        expect(body.payments).toHaveLength(20);
        // Mesub's own count, not a sum of the twenty shown.
        expect(body.paid).toEqual({ count: 25, amount: '18446744073709551639' });
    });

    it('hands on the total exactly as Mesub answered it', async () => {
        const { client, fake } = setup();
        const id = await subscribed(client);
        fake.setAttempts(id, [{}]);
        const mesub = fake.client();
        vi.spyOn(mesub.subscriptions, 'attempts').mockResolvedValue({
            data: [],
            has_more: true,
            paid: { count: 7, amount: '123' },
        });

        const answer = await handleWidget(
            mesub,
            { method: 'GET', path: `/subscriptions/${id}`, body: undefined, contentType: null },
            ada,
        );

        expect(answer.body).toMatchObject({ payments: [], paid: { count: 7, amount: '123' } });
    });

    it('hands on what each payment was worth in dollars, null for one not priced', async () => {
        const { client, call, fake } = setup();
        const id = await subscribed(client);
        fake.setAttempts(id, [
            { attempted_at: at(2) },
            { attempted_at: at(1), amount: '30000000000', amount_usd: '0.41' },
            { attempted_at: at(0), amount: '30000000000' },
        ]);

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect((answer.body as Detail).payments).toMatchObject([
            { amount: '30000000000', amount_usd: null },
            { amount: '30000000000', amount_usd: '0.41' },
            { amount: '9990000', amount_usd: '9.99' },
        ]);
    });

    it('hands the browser only the fields it knows of an attempt', async () => {
        const { client, call, fake } = setup();
        const id = await subscribed(client);
        fake.setAttempts(id, [{ detail: 'Program log: internal' } as never]);

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect(JSON.stringify(answer.body)).not.toContain('internal');
        expect(Object.keys((answer.body as Detail).payments![0]!).sort()).toEqual([
            'amount',
            'amount_usd',
            'attempted_at',
            'outcome',
            'period_start',
            'reason',
            'retries_allowed',
            'retry',
            'retry_number',
            'signature',
        ]);
    });

    it('serves a superseded subscription its own payments, never those of the one that replaced it', async () => {
        const { client, call, fake } = setup();
        const old = fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: 'user_ada',
            status: 'superseded',
            access: false,
            payment_status: 'none',
            created_at: at(90),
            confirmed_at: at(90),
        });
        fake.setAttempts(old.id, [
            { attempted_at: at(90), signature: 'sig_old_1' },
            { attempted_at: at(60), signature: 'sig_old_2' },
        ]);
        const current = await subscribed(client);
        fake.setAttempts(current, [{ signature: 'sig_current' }]);

        const answer = await call(ada, { path: `/subscriptions/${old.id}` });

        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({
            subscription: { id: old.id, status: 'superseded' },
            payments: [{ signature: 'sig_old_2' }, { signature: 'sig_old_1' }],
            paid: { count: 2, amount: '19980000' },
            payments_error: null,
        });
        expect(JSON.stringify(answer.body)).not.toContain('sig_current');
        // The current one gets its own, and its own total.
        const mine = (await call(ada, { path: `/subscriptions/${current}` })).body as Detail;
        expect(mine.payments).toMatchObject([{ signature: 'sig_current' }]);
        expect(mine.paid).toEqual({ count: 1, amount: '9990000' });
    });

    it('serves an ended subscription what it paid, with nothing in force on that plan', async () => {
        const { call, fake } = setup();
        const { id } = fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: 'user_ada',
            status: 'ended',
            access: false,
        });
        fake.setAttempts(id, [{ attempted_at: at(40) }]);
        fake.deny(WALLET, 'pro');

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect(answer.body).toMatchObject({
            payments: [{ attempted_at: at(40) }],
            paid: { count: 1, amount: '9990000' },
            payments_error: null,
        });
    });

    it.each(['pending', 'expired', 'failed'] as const)(
        'answers a %s checkout what Mesub holds for it: nothing, or a payment',
        async (status) => {
            const { call, fake } = setup();
            const { id } = fake.addSubscription({
                wallet: WALLET,
                plan: 'pro',
                external_id: 'user_ada',
                status,
                access: false,
                confirmed_at: null,
            });

            const empty = await call(ada, { path: `/subscriptions/${id}` });

            expect(empty).toMatchObject({
                status: 200,
                body: { payments: [], paid: { count: 0, amount: '0' }, payments_error: null },
            });
            expect(calls(fake)).toEqual([
                `GET /v1/subscriptions/${id}`,
                `GET /v1/subscriptions/${id}/attempts`,
            ]);

            // A comeback left failed after it paid keeps that payment.
            fake.setAttempts(id, [{}]);
            const paid = await call(ada, { path: `/subscriptions/${id}` });
            expect((paid.body as Detail).paid).toEqual({ count: 1, amount: '9990000' });
        },
    );

    it('reads the payments of a plan that has no slug, by the subscription id', async () => {
        const { call, fake } = setup();
        const { id } = fake.addSubscription({
            wallet: WALLET,
            plan: null as never,
            external_id: 'user_ada',
        });

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect(answer).toMatchObject({
            status: 200,
            body: { payments: [], paid: { count: 0, amount: '0' }, payments_error: null },
        });
        expect(calls(fake)).toEqual([
            `GET /v1/subscriptions/${id}`,
            `GET /v1/subscriptions/${id}/attempts`,
        ]);
    });

    it("hands on Mesub's refusal of the subscription, never the API key", async () => {
        const { client, call, fake } = setup();
        const id = await subscribed(client);
        fake.fail({ status: 429, code: 'rate_limited', retryAfter: 30 });

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect(answer).toMatchObject({
            status: 429,
            body: { error: { code: 'rate_limited' } },
            headers: { 'Retry-After': '30' },
        });
        expect(JSON.stringify(answer)).not.toContain(fake.apiKey);
    });

    it.each([
        [{ status: 429, code: 'rate_limited' }, 'rate_limited'],
        [{ status: 500, code: 'internal_error' }, 'internal_error'],
        [{ status: 404, code: 'plan_not_found' }, 'plan_not_found'],
        // Not the subscription's own 404: it was read.
        [{ status: 404, code: 'subscription_not_found' }, 'subscription_not_found'],
    ])(
        'still answers the subscription when its payments are refused: %j',
        async (failure, code) => {
            const { client, fake } = setup();
            const id = await subscribed(client);
            fake.setAttempts(id, [{}]);
            // The subscription is read, then Mesub fails.
            const mesub = fake.client();
            vi.spyOn(mesub.subscriptions, 'retrieve').mockImplementation(async (...args) => {
                const read = await client.subscriptions.retrieve(...args);
                fake.fail(failure);
                return read;
            });

            const answer = await handleWidget(
                mesub,
                { method: 'GET', path: `/subscriptions/${id}`, body: undefined, contentType: null },
                ada,
            );

            expect(answer.status).toBe(200);
            expect(answer.body).toMatchObject({
                subscription: { id },
                payments: null,
                paid: null,
                payments_error: { code, message: expect.any(String) },
                // The date is the subscription's own; the price could not be read.
                upcoming: [{ kind: 'charge', amount: null, amount_display: null }],
            });
            expect(JSON.stringify(answer)).not.toContain(fake.apiKey);
            // A refusal is no missing route: the older way is not tried.
            expect(calls(fake)).not.toContain('GET /v1/access');
        },
    );

    it('still answers the subscription when Mesub cannot be reached for its payments', async () => {
        const { client, fake } = setup();
        const id = await subscribed(client);
        const read = await client.subscriptions.retrieve(id);
        const mesub = fake.client();
        vi.spyOn(mesub.subscriptions, 'retrieve').mockResolvedValue(read);
        fake.fail('outage');

        const answer = await handleWidget(
            mesub,
            { method: 'GET', path: `/subscriptions/${id}`, body: undefined, contentType: null },
            ada,
        );

        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({ payments: null, paid: null, payments_error: {} });
    });

    it('never tells the browser why its payments could not be read, short of a word of Mesub', async () => {
        const { client } = setup();
        const id = await subscribed(client);
        const read = await client.subscriptions.retrieve(id);
        const mesub = new Mesub({
            apiKey: 'SUB_test',
            maxRetries: 0,
            fetch: async () => {
                throw new Error('connect ECONNREFUSED 10.0.0.7:8443');
            },
        });
        vi.spyOn(mesub.subscriptions, 'retrieve').mockResolvedValue(read);

        const answer = await handleWidget(
            mesub,
            { method: 'GET', path: `/subscriptions/${id}`, body: undefined, contentType: null },
            ada,
        );

        expect(answer.body).toMatchObject({
            payments_error: {
                code: 'unavailable',
                message: 'Mesub could not answer this request.',
            },
        });
    });

    it('throws what is not a refusal of Mesub: a bug, never an answer', async () => {
        const { client, fake } = setup();
        const id = await subscribed(client);
        const mesub = fake.client();
        vi.spyOn(mesub.subscriptions, 'attempts').mockRejectedValue(new RangeError('boom'));

        await expect(
            handleWidget(
                mesub,
                { method: 'GET', path: `/subscriptions/${id}`, body: undefined, contentType: null },
                ada,
            ),
        ).rejects.toThrow(RangeError);
    });

    it('answers 502 or 503 when Mesub cannot be reached at all', async () => {
        const { call, fake } = setup();
        fake.fail('outage');

        const answer = await call(ada, { path: '/subscriptions/sub_1' });

        expect([502, 503]).toContain(answer.status);
    });
});

/**
 * A merchant who upgrades the SDK before Mesub serves
 * `GET /v1/subscriptions/:id/attempts`: the route answers 404 `not_found`,
 * and payments are read as before, through `/v1/access`, without a total.
 */
describe('the widget routes: one subscription, from a Mesub without the attempts route', () => {
    const DAY = 24 * 3600 * 1000;
    const at = (daysAgo: number) => new Date(Date.UTC(2026, 9, 1) - daysAgo * DAY).toISOString();
    const calls = (fake: FakeMesub, from = 0) =>
        fake.requests.slice(from).map((each) => `${each.method} ${each.path}`);
    const older = () => setup({ attemptsRoute: false });

    it('still answers its last payments, newest first, with no total and no retry told', async () => {
        const { client, call, fake } = older();
        const id = await subscribed(client);
        fake.setAttempts(id, [
            { attempted_at: at(30), signature: 'sig_first' },
            { attempted_at: at(0), signature: 'sig_last', retry: true, retry_number: 1 },
            { attempted_at: at(1), outcome: 'skipped', reason: 'program_4', signature: null },
        ]);
        const before = fake.requests.length;

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({
            subscription: { id },
            payments: [
                {
                    attempted_at: at(0),
                    outcome: 'paid',
                    amount: '9990000',
                    reason: null,
                    signature: 'sig_last',
                    // /v1/access prices nothing.
                    amount_usd: null,
                    retry: null,
                    retry_number: null,
                    retries_allowed: null,
                    period_start: null,
                },
                { attempted_at: at(1), outcome: 'skipped', retry: null },
                { attempted_at: at(30), signature: 'sig_first', retry: null },
            ],
            // Five attempts at most are no total: none is made up.
            paid: null,
            payments_error: null,
        });
        expect(calls(fake, before).sort()).toEqual([
            'GET /v1/access',
            'GET /v1/plans',
            `GET /v1/subscriptions/${id}`,
            `GET /v1/subscriptions/${id}/attempts`,
        ]);
        expect(fake.requests.find((each) => each.path === '/v1/access')?.query).toEqual({
            wallet: WALLET,
            plan: 'pro',
            attempts: 'true',
        });
    });

    it('answers an empty list for one nothing was pulled for yet', async () => {
        const { client, call } = older();
        const id = await subscribed(client);

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect(answer.body).toMatchObject({ payments: [], paid: null, payments_error: null });
    });

    it('does not serve the payments of a newer subscription on the same wallet and plan', async () => {
        const { client, call, fake } = older();
        const old = fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: 'user_ada',
            status: 'superseded',
            access: false,
            payment_status: 'none',
            created_at: at(90),
            confirmed_at: at(90),
        });
        const current = await subscribed(client);
        fake.setAttempts(current, [{ signature: 'sig_current' }]);

        const answer = await call(ada, { path: `/subscriptions/${old.id}` });

        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({
            subscription: { id: old.id, status: 'superseded' },
            payments: null,
            paid: null,
            payments_error: { code: 'not_the_current_subscription' },
        });
        expect(JSON.stringify(answer.body)).not.toContain('sig_current');
        const mine = await call(ada, { path: `/subscriptions/${current}` });
        expect((mine.body as { payments: unknown[] }).payments).toHaveLength(1);
    });

    it('does not serve payments when Mesub answers about nothing on that plan', async () => {
        const { call, fake } = older();
        const { id } = fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: 'user_ada',
            status: 'ended',
            access: false,
        });

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect(answer.body).toMatchObject({
            payments: null,
            paid: null,
            payments_error: { code: 'not_the_current_subscription' },
        });
    });

    it.each(['pending', 'expired', 'failed'] as const)(
        'answers no payment for a %s checkout, without asking /v1/access',
        async (status) => {
            const { call, fake } = older();
            const { id } = fake.addSubscription({
                wallet: WALLET,
                plan: 'pro',
                external_id: 'user_ada',
                status,
                access: false,
                confirmed_at: null,
            });

            const answer = await call(ada, { path: `/subscriptions/${id}` });

            expect(answer).toMatchObject({ status: 200, body: { payments: [], paid: null } });
            expect(calls(fake)).not.toContain('GET /v1/access');
        },
    );

    it('answers without payments for a plan that has no slug', async () => {
        const { call, fake } = older();
        const { id } = fake.addSubscription({
            wallet: WALLET,
            plan: null as never,
            external_id: 'user_ada',
        });

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect(answer).toMatchObject({
            status: 200,
            body: { payments: null, paid: null, payments_error: { code: 'plan_without_slug' } },
        });
        expect(calls(fake)).not.toContain('GET /v1/access');
    });

    it('still answers the subscription when /v1/access is refused too', async () => {
        const { client, fake } = older();
        const id = await subscribed(client);
        fake.setAttempts(id, [{}]);
        const mesub = fake.client();
        vi.spyOn(mesub, 'access').mockImplementation(async () => {
            fake.fail({ status: 429, code: 'rate_limited' });
            return client.access(WALLET, 'pro', { attempts: true });
        });

        const answer = await handleWidget(
            mesub,
            { method: 'GET', path: `/subscriptions/${id}`, body: undefined, contentType: null },
            ada,
        );

        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({
            subscription: { id },
            payments: null,
            paid: null,
            payments_error: { code: 'rate_limited' },
        });
    });

    it('answers 404 to another customer without reading anything more', async () => {
        const { client, call, fake } = older();
        const id = await subscribed(client);
        fake.setAttempts(id, [{ signature: 'sig_secret' }]);
        const before = fake.requests.length;

        const theirs = await call(bob, { path: `/subscriptions/${id}` });

        expect(theirs).toMatchObject({
            status: 404,
            body: { error: { code: 'subscription_not_found' } },
        });
        expect(JSON.stringify(theirs)).not.toContain('sig_secret');
        expect(calls(fake, before)).toEqual([`GET /v1/subscriptions/${id}`]);
    });

    it('announces a retry without its number: an older Mesub does not say which', async () => {
        const { call, fake } = older();
        const { id } = fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: 'user_ada',
            status: 'unpaid',
            payment_status: 'late',
            next_retry_at: '2026-11-01T09:00:00.000Z',
            next_retry_number: null,
            retries_allowed: null,
        });

        const answer = await call(ada, { path: `/subscriptions/${id}` });

        expect(answer.body).toMatchObject({
            upcoming: [{ kind: 'retry', retry_number: null, retries_allowed: null }],
        });
    });
});

describe('the widget routes: your auth', () => {
    it('reads who is asking, normalised, sync or async', async () => {
        await expect(widgetCustomer({}, () => ({ external_id: ' u1 ' }))).resolves.toEqual({
            kind: 'external_id',
            value: 'u1',
        });
        await expect(widgetCustomer({}, async () => WALLET)).resolves.toEqual({
            kind: 'wallet',
            value: WALLET,
        });
        await expect(widgetCustomer({}, () => null)).resolves.toBeNull();
        await expect(widgetCustomer({}, () => undefined)).resolves.toBeNull();
    });

    it.each([{}, { external_id: 'a', email: 'b@c.co' }, '', { external_id: '  ' }, 42])(
        'throws for %j: a broken integration, never a customer',
        async (named) => {
            await expect(widgetCustomer({}, () => named as never)).rejects.toThrow(TypeError);
        },
    );

    it('refuses to be built without customer, or with plans that are not slugs', () => {
        expect(() => checkWidgetOptions({} as never)).toThrow(TypeError);
        expect(() => checkWidgetOptions({ customer: 'me' } as never)).toThrow(TypeError);
        expect(() => checkWidgetOptions({ customer: () => null, plans: ['Pro!'] })).toThrow(
            TypeError,
        );
        expect(() => checkWidgetOptions({ customer: () => null, plans: ['123'] })).toThrow(
            TypeError,
        );
        expect(() => checkWidgetOptions({ customer: () => null, plans: ['pro'] })).not.toThrow();
        expect(() => checkWidgetOptions({ customer: () => null, plans: ['pro-2'] })).not.toThrow();
    });
});

describe('mesubRoutes for Express', () => {
    function app(customer: () => unknown, parse = false) {
        const fake = new FakeMesub({ plans: ['pro'] });
        const server = express();
        if (parse) server.use(express.json());
        server.use(
            '/api/mesub',
            mesubRoutes({ client: fake.client(), customer: customer as never }),
        );
        server.use(
            (
                error: unknown,
                _req: express.Request,
                res: express.Response,
                _next: express.NextFunction,
            ) => {
                const thrown =
                    error instanceof TypeError
                        ? 'type'
                        : error instanceof MesubError
                          ? error.apiCode
                          : 'other';

                res.status(500).json({ thrown });
            },
        );

        return { fake, server };
    }

    it.each([false, true])(
        'subscribes under its mount point, express.json() mounted: %s',
        async (parse) => {
            const { server, fake } = app(() => ({ external_id: 'user_ada' }), parse);

            const response = await request(server)
                .post('/api/mesub/subscriptions')
                .send({ plan: 'pro', wallet: WALLET });

            expect(response.status).toBe(201);
            expect(response.headers['cache-control']).toBe('no-store');
            expect(fake.requests.at(-1)?.body).toMatchObject({ external_id: 'user_ada' });
        },
    );

    it('hands out a fresh transaction under its mount point', async () => {
        const { server } = app(() => ({ external_id: 'user_ada' }));
        const created = await request(server)
            .post('/api/mesub/subscriptions')
            .send({ plan: 'pro', wallet: WALLET });
        const { id } = (created.body as { subscription: { id: string } }).subscription;

        const response = await request(server)
            .post(`/api/mesub/subscriptions/${id}/transaction`)
            .send({});

        expect(response.status).toBe(201);
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.body).toMatchObject({
            subscription: { id, status: 'pending' },
            transaction: expect.any(String),
            terms: { message: expect.any(String) },
        });
    });

    it('serves a plan with nobody signed in, without asking who is', async () => {
        const customer = vi.fn(() => null);
        const { server } = app(customer);

        const response = await request(server).get('/api/mesub/plans/pro').expect(200);

        expect(customer).not.toHaveBeenCalled();
        // Its token and dollar value reach the browser.
        expect(response.body).toMatchObject({
            amount_usd: '9.99',
            token: { symbol: 'USDC', name: 'USD Coin', logo_url: null, verified: true },
        });
    });

    it('answers 401 with nobody signed in', async () => {
        const { server } = app(() => null);

        await request(server).get('/api/mesub/subscriptions').expect(401);
    });

    it.each(['missing_api_key', 'invalid_api_key'])(
        "hands Mesub's 401 %s to next(err), never to the browser as a 401",
        async (code) => {
            const { server, fake } = app(() => ({ external_id: 'user_ada' }));
            fake.fail({ status: 401, code });

            const response = await request(server).get('/api/mesub/subscriptions');

            expect(response.status).toBe(500);
            expect(response.body).toEqual({ thrown: code });
        },
    );

    // Express 4's `express.urlencoded()` leaves `{}` on a JSON body it did not read.
    describe('behind a parser that skipped the body', () => {
        function behind(...before: express.RequestHandler[]) {
            const server = express();
            for (const each of before) server.use(each);
            server.use((req, _res, next) => {
                (req as { body?: unknown }).body ??= {};
                next();
            });
            const client = new FakeMesub({ plans: ['pro'] }).client();
            server.use(
                '/api/mesub',
                mesubRoutes({ client, customer: () => ({ external_id: 'user_ada' }) }),
            );

            return request(server).post('/api/mesub/subscriptions');
        }
        const slow: express.RequestHandler = (_req, _res, next) => setTimeout(next, 5);

        it.each([
            ['a form parser', [express.urlencoded({ extended: false })]],
            ['nothing else', []],
            ['a login that takes a moment', [slow]],
        ])('reads it itself: %s', async (_label, before) => {
            await behind(...before)
                .send({ plan: 'pro', wallet: WALLET })
                .expect(201);
        });

        it('refuses an empty one as before, read or not', async () => {
            await behind().set('Content-Type', JSON_TYPE).expect(400);
            await behind().send({}).expect(400);
            await behind(express.json()).send({}).expect(400);
        });
    });

    // #120: with no error handler of the app's own, Express must not answer Mesub's status.
    describe('with no error handler', () => {
        function bare() {
            const fake = new FakeMesub({ plans: ['pro'] });
            const server = express();
            server.use(
                '/api/mesub',
                mesubRoutes({
                    client: fake.client(),
                    customer: () => ({ external_id: 'user_ada' }),
                }),
            );

            return { fake, server };
        }

        it.each([
            ['GET', '/plans/pro'],
            ['GET', '/subscriptions'],
            ['POST', '/subscriptions'],
        ] as const)('answers 500 to %s %s when Mesub refuses the API key', async (method, path) => {
            const { fake, server } = bare();
            fake.fail({ status: 401, code: 'invalid_api_key' });

            const asked = request(server);
            const response = await (method === 'GET'
                ? asked.get(`/api/mesub${path}`)
                : asked.post(`/api/mesub${path}`).send({ plan: 'pro', wallet: WALLET }));

            expect(response.status).toBe(500);
            expect(response.body).not.toHaveProperty('error');
        });

        it('hands an error handler a MesubError of status 500, the original as its cause', async () => {
            const { fake, server } = bare();
            const seen: unknown[] = [];
            server.use(
                (
                    error: unknown,
                    _req: express.Request,
                    res: express.Response,
                    _next: express.NextFunction,
                ) => {
                    seen.push(error);
                    res.status(500).end();
                },
            );
            fake.fail({ status: 401, code: 'invalid_api_key' });

            await request(server).get('/api/mesub/subscriptions').expect(500);

            const [error] = seen as [MesubError];
            expect(error).toBeInstanceOf(MesubError);
            expect(error).toMatchObject({
                status: 500,
                code: 'unauthorized',
                apiCode: 'invalid_api_key',
            });
            expect(error.cause).toBeInstanceOf(MesubError);
            expect(error.cause).toMatchObject({ status: 401, apiCode: 'invalid_api_key' });
        });
    });

    it('answers 404 itself to a path it does not serve, never through next()', async () => {
        const { server } = app(() => ({ external_id: 'user_ada' }));
        const after = vi.fn((_req: express.Request, res: express.Response) => {
            res.status(404).json({ yours: true });
        });
        server.use(after);

        const response = await request(server).get('/api/mesub/nope').expect(404);

        expect(response.body).toEqual({ error: { code: 'not_found', message: 'Nothing here.' } });
        expect(after).not.toHaveBeenCalled();
    });

    it('answers 400 to a body that is not JSON, and 415 to a form', async () => {
        const { server } = app(() => ({ external_id: 'user_ada' }));

        await request(server)
            .post('/api/mesub/subscriptions')
            .set('Content-Type', JSON_TYPE)
            .send('{nope')
            .expect(400);
        await request(server)
            .post('/api/mesub/subscriptions')
            .type('form')
            .send({ plan: 'pro', wallet: WALLET })
            .expect((response) => expect([400, 415]).toContain(response.status));
    });

    it('answers 413 to a body too large', async () => {
        const { server } = app(() => ({ external_id: 'user_ada' }));

        await request(server)
            .post('/api/mesub/subscriptions')
            .set('Content-Type', JSON_TYPE)
            .send(JSON.stringify({ plan: 'pro', wallet: 'x'.repeat(70_000) }))
            .expect(413);
    });

    it('serves one subscription with its payments, and 404 for one not theirs', async () => {
        let user = 'user_ada';
        const { server, fake } = app(() => ({ external_id: user }), true);
        const id = await subscribed(fake.client());
        fake.setAttempts(id, [{ signature: 'sig_1' }]);

        const response = await request(server).get(`/api/mesub/subscriptions/${id}`);

        expect(response.status).toBe(200);
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.body).toMatchObject({
            subscription: { id },
            payments: [{ outcome: 'paid', signature: 'sig_1' }],
            upcoming: [{ kind: 'charge', amount: '9990000', amount_display: '9.99' }],
            paid: { count: 1, amount: '9990000' },
            payments_error: null,
        });
        expect(response.text).not.toContain('user_ada');

        user = 'user_bob';
        const theirs = await request(server).get(`/api/mesub/subscriptions/${id}`);
        expect(theirs.status).toBe(404);
        expect(theirs.body).toEqual({
            error: { code: 'subscription_not_found', message: expect.any(String) },
        });
    });

    it('answers 401 to one subscription with nobody signed in, 404 to an id that is none', async () => {
        const signedOut = app(() => null);
        await request(signedOut.server).get('/api/mesub/subscriptions/sub_1').expect(401);
        expect(signedOut.fake.requests).toEqual([]);

        const { server, fake } = app(() => ({ external_id: 'user_ada' }));
        await request(server).get('/api/mesub/subscriptions/a%20b').expect(404);
        await request(server).get('/api/mesub/subscriptions/..%2Faccess').expect(404);
        expect(fake.requests).toEqual([]);
    });

    it('forwards a broken customer to next(err)', async () => {
        const { server } = app(() => ({ external_id: 'a', email: 'b@c.co' }));

        const response = await request(server).get('/api/mesub/subscriptions');

        expect(response.status).toBe(500);
        expect(response.body).toEqual({ thrown: 'type' });
    });

    it('refuses to be built without customer', () => {
        expect(() => mesubRoutes({} as never)).toThrow(TypeError);
    });
});

describe('mesubRoutes for Express: a cancelled subscription in the way', () => {
    it('hands the browser which one, as Mesub named it', async () => {
        const fake = new FakeMesub({ plans: ['pro'] });
        const server = express();
        server.use(
            '/api/mesub',
            mesubRoutes({ client: fake.client(), customer: () => ({ external_id: 'user_ada' }) }),
        );
        const { id } = fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: 'user_ada',
            status: 'cancelled',
            access_until: new Date(Date.now() + 3600 * 1000).toISOString(),
        });

        const response = await request(server)
            .post('/api/mesub/subscriptions')
            .send({ plan: 'pro', wallet: WALLET });

        expect(response.status).toBe(409);
        expect(response.body).toMatchObject({
            error: {
                code: 'subscription_cancelled',
                subscription_id: id,
                can_resume: true,
                closable_from: null,
            },
        });
    });
});

describe('mesubRouteHandlers for Next', () => {
    function handlers(customer: (request: Request) => unknown) {
        const fake = new FakeMesub({ plans: ['pro'] });

        return {
            fake,
            ...mesubRouteHandlers({ client: fake.client(), customer: customer as never }),
        };
    }

    const context = (...mesub: string[]) => ({ params: Promise.resolve({ mesub }) });
    const json = (body: unknown) =>
        new Request('https://shop.test/api/mesub/x', {
            method: 'POST',
            headers: { 'content-type': JSON_TYPE },
            body: JSON.stringify(body),
        });

    it('hands the browser a cancelled subscription in the way, as Mesub named it', async () => {
        const { POST, fake } = handlers(() => ({ external_id: 'user_ada' }));
        const { id, access_until } = fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: 'user_ada',
            status: 'cancelled',
            access_until: new Date(Date.now() + 3600 * 1000).toISOString(),
        });

        const response = await POST(
            json({ plan: 'pro', wallet: WALLET }),
            context('subscriptions'),
        );

        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({
            error: {
                code: 'subscription_cancelled',
                message: `Your subscription to this plan is cancelled but runs until ${access_until}: resume it instead of subscribing again.`,
                subscription_id: id,
                can_resume: true,
                closable_from: null,
            },
        });
    });

    it("hands the browser nulls for another customer's", async () => {
        const { POST, fake } = handlers(() => ({ external_id: 'user_ada' }));
        const { id } = fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: 'user_bob',
            status: 'cancelled',
            access_until: new Date(Date.now() + 3600 * 1000).toISOString(),
        });

        const response = await POST(
            json({ plan: 'pro', wallet: WALLET }),
            context('subscriptions'),
        );
        const text = await response.text();

        expect(JSON.parse(text)).toMatchObject({
            error: { subscription_id: null, can_resume: false, closable_from: null },
        });
        expect(text).not.toContain(id);
    });

    it('subscribes through the catch-all segment', async () => {
        const { POST, fake } = handlers(() => ({ external_id: 'user_ada' }));

        const response = await POST(
            json({ plan: 'pro', wallet: WALLET }),
            context('subscriptions'),
        );

        expect(response.status).toBe(201);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(fake.requests.at(-1)?.body).toMatchObject({ external_id: 'user_ada' });
    });

    it('hands out a fresh transaction through the catch-all segment', async () => {
        const { POST } = handlers(() => ({ external_id: 'user_ada' }));
        const created = await POST(json({ plan: 'pro', wallet: WALLET }), context('subscriptions'));
        const { id } = ((await created.json()) as { subscription: { id: string } }).subscription;

        const response = await POST(json({}), context('subscriptions', id, 'transaction'));

        expect(response.status).toBe(201);
        expect(response.headers.get('cache-control')).toBe('no-store');
        await expect(response.json()).resolves.toMatchObject({
            subscription: { id, status: 'pending' },
            transaction: expect.any(String),
        });
    });

    it('reads params given as a plain object too, as before Next 15', async () => {
        const { GET } = handlers(() => null);

        const response = await GET(new Request('https://shop.test/api/mesub/plans/pro'), {
            params: { mesub: ['plans', 'pro'] },
        });

        expect(response.status).toBe(200);
        // Its token and dollar value reach the browser.
        expect(await response.json()).toMatchObject({
            amount_usd: '9.99',
            token: { symbol: 'USDC', verified: true },
        });
    });

    it('answers 401 with nobody signed in, 400 to a body that is not JSON', async () => {
        const { GET, POST } = handlers(() => null);

        expect(
            (await GET(new Request('https://shop.test/x'), context('subscriptions'))).status,
        ).toBe(401);
        const broken = new Request('https://shop.test/x', {
            method: 'POST',
            headers: { 'content-type': JSON_TYPE },
            body: '{nope',
        });
        expect((await POST(broken, context('subscriptions'))).status).toBe(400);
    });

    /** A POST whose body comes in those chunks, and how many of them were asked for. */
    function streamed(chunks: Iterable<Uint8Array>, headers: Record<string, string> = {}) {
        const each = chunks[Symbol.iterator]();
        const seen = { pulls: 0, cancelled: false };
        const body = new ReadableStream<Uint8Array>(
            {
                pull(controller) {
                    seen.pulls++;
                    const next = each.next();
                    if (next.done) controller.close();
                    else controller.enqueue(next.value);
                },
                cancel() {
                    seen.cancelled = true;
                },
            },
            { highWaterMark: 0 },
        );
        const request = new Request('https://shop.test/api/mesub/x', {
            method: 'POST',
            headers: { 'content-type': JSON_TYPE, ...headers },
            body,
            duplex: 'half',
        } as RequestInit);

        return { request, seen };
    }

    function* forever(chunk: Uint8Array) {
        for (;;) yield chunk;
    }

    it('counts the 64 kB in bytes, not in characters', async () => {
        const { POST, fake } = handlers(() => ({ external_id: 'user_ada' }));
        // 30 000 characters, 90 000 bytes.
        const heavy = json({ plan: 'pro', wallet: '€'.repeat(30_000) });

        const response = await POST(heavy, context('subscriptions'));

        expect(response.status).toBe(413);
        expect(await response.json()).toEqual({
            error: { code: 'payload_too_large', message: 'The body is too large.' },
        });
        expect(fake.requests).toHaveLength(0);
    });

    it('takes a body of exactly 64 kB', async () => {
        const { POST } = handlers(() => ({ external_id: 'user_ada' }));
        const empty = JSON.stringify({ plan: 'pro', wallet: WALLET, pad: '' }).length;
        const full = json({ plan: 'pro', wallet: WALLET, pad: 'x'.repeat(64 * 1024 - empty) });

        expect((await POST(full, context('subscriptions'))).status).toBe(201);
    });

    it('refuses on Content-Length alone, reading nothing', async () => {
        const { POST } = handlers(() => ({ external_id: 'user_ada' }));
        const { request, seen } = streamed(forever(new Uint8Array(1024)), {
            'content-length': String(64 * 1024 + 1),
        });

        expect((await POST(request, context('subscriptions'))).status).toBe(413);
        expect(seen.pulls).toBe(0);
    });

    it('stops reading at the limit when no Content-Length says it', async () => {
        const { POST } = handlers(() => ({ external_id: 'user_ada' }));
        const { request, seen } = streamed(forever(new Uint8Array(16 * 1024)));

        expect((await POST(request, context('subscriptions'))).status).toBe(413);
        // Four chunks fill the 64 kB, the fifth passes it.
        expect(seen.pulls).toBe(5);
        expect(seen.cancelled).toBe(true);
    });

    it('reads a body whose characters are cut across chunks', async () => {
        const { POST, fake } = handlers(() => ({ external_id: 'user_ada' }));
        const bytes = new TextEncoder().encode(
            JSON.stringify({ plan: 'pro', wallet: `${WALLET}é€` }),
        );
        const { request } = streamed(Array.from(bytes, (byte) => Uint8Array.of(byte)));

        // Read whole: Mesub gets the wallet as sent, and refuses it as no
        // base58 address, a 400 the route hands on.
        expect((await POST(request, context('subscriptions'))).status).toBe(400);
        expect(fake.requests.at(-1)?.body).toMatchObject({ wallet: `${WALLET}é€` });
    });

    it('serves one subscription with its payments, and 404 for one not theirs', async () => {
        let user: string | null = 'user_ada';
        const { GET, fake } = handlers(() => (user ? { external_id: user } : null));
        const id = await subscribed(fake.client());
        fake.setAttempts(id, [{ signature: 'sig_1' }, { outcome: 'blocked', signature: null }]);
        const get = () => GET(new Request('https://shop.test/x'), context('subscriptions', id));

        const response = await get();

        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        const text = await response.text();
        expect(JSON.parse(text)).toMatchObject({
            subscription: { id },
            payments: [{ signature: 'sig_1' }, { outcome: 'blocked' }],
            upcoming: [{ kind: 'charge', due_at: expect.any(String), amount: '9990000' }],
            paid: { count: 1, amount: '9990000' },
        });
        expect(text).not.toContain('user_ada');

        user = 'user_bob';
        expect((await get()).status).toBe(404);
        user = null;
        const before = fake.requests.length;
        expect((await get()).status).toBe(401);
        expect(fake.requests).toHaveLength(before);
    });

    it('refuses an id that is none through the catch-all, asking Mesub nothing', async () => {
        const { GET, fake } = handlers(() => ({ external_id: 'user_ada' }));

        const response = await GET(
            new Request('https://shop.test/x'),
            context('subscriptions', '../access'),
        );

        expect(response.status).toBe(404);
        expect(fake.requests).toEqual([]);
    });

    it('cannot be walked out of its mount by a segment', async () => {
        const { GET, fake } = handlers(() => ({ external_id: 'user_ada' }));

        const response = await GET(
            new Request('https://shop.test/x'),
            context('plans', '../access'),
        );

        expect(response.status).toBe(404);
        expect(fake.requests).toEqual([]);
    });

    it.each(['missing_api_key', 'invalid_api_key'])(
        "throws Mesub's 401 %s, for Next to log and answer 500, never a 401",
        async (code) => {
            const { GET, POST, fake } = handlers(() => ({ external_id: 'user_ada' }));
            fake.fail({ status: 401, code });

            await expect(
                GET(new Request('https://shop.test/x'), context('subscriptions')),
            ).rejects.toMatchObject({ status: 401, apiCode: code });
            await expect(
                POST(json({ plan: 'pro', wallet: WALLET }), context('subscriptions')),
            ).rejects.toMatchObject({ status: 401, apiCode: code });
        },
    );

    it('throws a broken customer, for Next to log', async () => {
        const { GET } = handlers(() => '');

        await expect(
            GET(new Request('https://shop.test/x'), context('subscriptions')),
        ).rejects.toThrow(TypeError);
    });
});
