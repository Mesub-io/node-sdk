import express from 'express';
import request from 'supertest';

import { mesubRoutes } from '../src/express.js';
import { explain, Mesub, MesubError, MesubSubmitError, verifyWebhook } from '../src/index.js';
import { mesubRouteHandlers } from '../src/next.js';
import { handleWidget } from '../src/routes.js';
import { FakeMesub, type FakeMesubOptions, signWebhook } from '../src/testing.js';

/**
 * Free trials, accepted before any Mesub serves them. Each part is read with
 * the trial fields, and as today's Mesub answers it, without them. Every
 * date is counted from now.
 */

const WALLET = 'SysvarRent111111111111111111111111111111111';
const DAY = 24 * 3600 * 1000;
const HEADER = 'Mesub-Client-Features';
const SECRET = 'whsec_bWVzdWItdHJpYWxzLXNwZWMta2V5';
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const signed = { transaction: 'AQAAAA==', terms_signature: 'signed' };
const ada = { kind: 'external_id', value: 'user_ada' } as const;

/** A fake whose `pro` plan has a 7 day trial, and `plain` none. */
function trials(options: FakeMesubOptions = {}) {
    const fake = new FakeMesub({ plans: [{ slug: 'pro', trial_days: 7 }, 'plain'], ...options });

    return { fake, client: fake.client() };
}

/** What the last call the fake received announced. */
const announced = (fake: FakeMesub) => fake.requests.at(-1)?.headers.get(HEADER);

/** A client whose calls are answered by these bodies in turn; an Error is a network failure. */
function answering(...answers: Array<{ status?: number; body: unknown } | Error>) {
    return new Mesub({
        apiKey: 'SUB_test',
        baseUrl: 'https://api.test',
        maxRetries: 0,
        fetch: (async () => {
            const next = answers.shift()!;
            if (next instanceof Error) throw next;
            return Response.json(next.body, { status: next.status ?? 200 });
        }) as typeof globalThis.fetch,
    });
}

const without = <T extends object>(value: T, field: string) =>
    Object.fromEntries(Object.entries(value).filter(([key]) => key !== field));

describe('the fields of a free trial', () => {
    const fake = new FakeMesub();
    const subscription = fake.addSubscription({ wallet: WALLET, plan: 'pro', status: 'trialing' });
    const answer = fake.grant(WALLET, 'pro', {
        status: 'trialing',
        payment_status: 'none',
        trial_ends_at: subscription.trial_ends_at,
    });

    it('reads them on an access answer, a subscription and a plan', async () => {
        const plan = await fake.client().plans.retrieve('pro');
        const client = answering(
            { body: answer },
            { body: subscription },
            { body: { ...plan, trial_days: 7 } },
        );

        await expect(client.access(WALLET, 'pro')).resolves.toEqual(answer);
        await expect(client.subscriptions.retrieve('sub_1')).resolves.toEqual(subscription);
        await expect(client.plans.retrieve('pro')).resolves.toMatchObject({ trial_days: 7 });
    });

    it("reads them as null from today's Mesub, which sends none, all else as sent", async () => {
        const active = fake.addSubscription({ wallet: WALLET, plan: 'pro' });
        const today = without(without(active, 'trial_ends_at'), 'trial_days');
        const plan = without(await fake.client().plans.retrieve('pro'), 'trial_days');
        const access = without(without(fake.grant(WALLET, 'plain'), 'trial_ends_at'), 'trial_days');
        const client = answering({ body: access }, { body: today }, { body: plan });

        await expect(client.access(WALLET, 'plain')).resolves.toEqual({
            ...access,
            trial_ends_at: null,
            trial_days: null,
        });
        await expect(client.subscriptions.retrieve('sub_1')).resolves.toEqual({
            ...today,
            trial_ends_at: null,
            trial_days: null,
        });
        await expect(client.plans.retrieve('pro')).resolves.toEqual({ ...plan, trial_days: null });
    });

    it('refuses one of another type', async () => {
        const plan = await fake.client().plans.retrieve('pro');
        const client = answering(
            { body: { ...subscription, trial_ends_at: 'soon' } },
            { body: { ...plan, trial_days: '7' } },
        );

        await expect(client.subscriptions.retrieve('sub_1')).rejects.toThrow(
            /trial_ends_at is not a date or null/,
        );
        await expect(client.plans.retrieve('pro')).rejects.toThrow(
            /trial_days is not a whole number or null/,
        );
    });
});

describe('resume_until', () => {
    const row = () =>
        new FakeMesub().addSubscription({ wallet: WALLET, plan: 'pro', status: 'cancelled' });

    it('tells absent from null: neither a subscription nor an answer is filled in', async () => {
        const base = without(row(), 'resume_until');
        const answer = without(
            new FakeMesub().grant(WALLET, 'pro', { status: 'cancelled', access_until: inDays(5) }),
            'resume_until',
        );
        const until = inDays(3);
        const client = answering(
            ...[base, { ...base, resume_until: null }, { ...base, resume_until: until }].map(
                (body) => ({ body }),
            ),
        );
        const access = (body: object) =>
            answering({ body }).access(WALLET, 'pro') as Promise<object>;

        expect(await client.subscriptions.retrieve('s')).not.toHaveProperty('resume_until');
        expect(await client.subscriptions.retrieve('s')).toHaveProperty('resume_until', null);
        expect(await client.subscriptions.retrieve('s')).toHaveProperty('resume_until', until);
        expect(await access(answer)).not.toHaveProperty('resume_until');
        expect(await access({ ...answer, resume_until: null })).toHaveProperty(
            'resume_until',
            null,
        );
        await expect(access({ ...answer, resume_until: 'soon' })).rejects.toThrow(
            /resume_until is not a date or null/,
        );
    });

    it.each([['absent'], [null], [inDays(3)]])(
        'reaches the browser as Mesub served it: %s',
        async (until) => {
            const fields = until === 'absent' ? {} : { resume_until: until };
            const body = {
                ...without(row(), 'resume_until'),
                external_id: 'user_ada',
                ...fields,
            };
            const client = answering({ body: { data: [body], has_more: false } });

            const listed = await handleWidget(
                client,
                { method: 'GET', path: '/subscriptions', body: undefined, contentType: null },
                ada,
            );
            const [shown] = (listed.body as { subscriptions: object[] }).subscriptions;

            expect(Object.entries(shown!).filter(([key]) => key === 'resume_until')).toEqual(
                Object.entries(fields),
            );
        },
    );
});

describe('a submit whose answer was lost', () => {
    const lost = () => new TypeError('fetch failed');
    const row = (status: 'trialing' | 'pending') =>
        new FakeMesub().addSubscription({ wallet: WALLET, plan: 'pro', status });
    /** One send only: the budget leaves no room for a replay. */
    const submit = (client: Mesub) =>
        client.subscriptions.submit('sub_1', signed, { budget: 1_000 });

    it('answers the subscription read back as trialing: it landed', async () => {
        const subscription = row('trialing');

        await expect(submit(answering(lost(), { body: subscription }))).resolves.toEqual({
            subscription,
        });
    });

    it('still throws on one read back as pending', async () => {
        const error = await submit(answering(lost(), { body: row('pending') })).catch(
            (caught: unknown) => caught,
        );

        expect(error).toBeInstanceOf(MesubSubmitError);
    });
});

describe('what a direct call announces', () => {
    it('says trial on every call that builds a transaction', async () => {
        const { fake, client } = trials();
        const { subscription, trial_days } = await client.subscriptions.create({
            plan: 'pro',
            wallet: WALLET,
        });
        const seen = [announced(fake)];

        await client.subscriptions.transaction(subscription.id);
        seen.push(announced(fake));
        await client.subscriptions.submit(subscription.id, signed);
        const onSubmit = announced(fake);
        for (const action of ['cancel', 'resume', 'close'] as const) {
            await client.subscriptions[action](subscription.id).catch(() => null);
            seen.push(announced(fake));
        }

        expect(trial_days).toBe(7);
        expect(seen).toEqual(Array(5).fill('signs-first, trial'));
        expect(onSubmit).toBeNull();
    });

    it('leaves the header to the SDK: no option of the client sets it', () => {
        expect(() => new Mesub({ apiKey: 'SUB_test', headers: { [HEADER]: 'trial' } })).toThrow(
            /cannot set/,
        );
    });
});

describe('what the widget routes announce', () => {
    const customer = () => ({ external_id: 'user_ada' });
    const body = { plan: 'pro', wallet: WALLET };

    /** What `@mesub/react` 0.2.0 sends in `features` (`CLIENT_FEATURES` of its `src/api.ts`). */
    const REACT = ['signs-first', 'trial'];

    const post = (client: Mesub, path: string, fields: object = {}) =>
        handleWidget(
            client,
            { method: 'POST', path, body: fields, contentType: 'application/json' },
            ada,
        );

    it.each([
        ['nothing, as before 0.1.6', undefined],
        ['what 0.1.6 sends', ['signs-first']],
        ['null', null],
        ['a string', 'trial'],
        ['an object', { trial: true, 0: 'trial', length: 1 }],
        ['an empty list', []],
        ['near words', ['Trial', ' trial', 'trials', 'signs-first, trial']],
        ['a nested list', [['trial']]],
        ['a list not all of words', ['trial', 1]],
        ['a huge list', [...Array<string>(5_000).fill('x'), 'trial']],
    ])('never announces trial for a browser that sent %s', async (_label, features) => {
        const { fake, client } = trials();

        const answer = await post(client, '/subscriptions', { ...body, features });

        expect(announced(fake)).toBe('signs-first');
        // Handed on as Mesub's refusal, never a charge in place of the trial.
        expect(answer).toMatchObject({
            status: 409,
            body: { error: { code: 'trial_client_outdated' } },
        });
        await expect(
            post(client, '/subscriptions', { plan: 'plain', wallet: WALLET, features }),
        ).resolves.toMatchObject({ status: 201 });
    });

    it('announces trial for the body @mesub/react sends, and hands on nothing of the list', async () => {
        const { fake, client } = trials();

        const created = await post(client, '/subscriptions', { ...body, features: REACT });
        expect(created).toMatchObject({ status: 201, body: { trial_days: 7 } });
        expect(announced(fake)).toBe('signs-first, trial');
        expect(fake.requests.at(-1)?.body).toEqual({ ...body, external_id: 'user_ada' });

        const { id } = (created.body as { subscription: { id: string } }).subscription;
        await expect(
            post(client, `/subscriptions/${id}/transaction`, { features: REACT }),
        ).resolves.toMatchObject({ status: 201, body: { trial_days: 7 } });
        expect(announced(fake)).toBe('signs-first, trial');

        await post(client, '/subscriptions', { ...body, features: ['x\r\nX-Evil: 1', 'trial'] });
        expect(announced(fake)).toBe('signs-first, trial');
    });

    it.each(['transaction', 'cancel', 'resume', 'close'])(
        'follows the browser on %s too',
        async (step) => {
            const { fake, client } = trials();
            const { id } = fake.addSubscription({
                wallet: WALLET,
                plan: 'pro',
                external_id: 'user_ada',
                status: step === 'transaction' ? 'pending' : 'trialing',
            });

            await post(client, `/subscriptions/${id}/${step}`);
            const silent = announced(fake);
            await post(client, `/subscriptions/${id}/${step}`, { features: REACT });

            expect(silent).toBe('signs-first');
            expect(announced(fake)).toBe('signs-first, trial');
        },
    );

    it.each([
        ['says so in its body', { features: REACT }, {}, 201, 'signs-first, trial'],
        ['says so in a header only', {}, { [HEADER]: 'trial' }, 409, 'signs-first'],
    ])(
        'under Express and Next, a browser that %s',
        async (_label, fields, headers: Record<string, string>, status, expected) => {
            const sent = { ...body, ...fields };

            const onExpress = trials();
            const app = express();
            app.use('/api/mesub', mesubRoutes({ client: onExpress.client, customer }));
            await request(app)
                .post('/api/mesub/subscriptions')
                .set(headers)
                .send(sent)
                .expect(status);

            const onNext = trials();
            const response = await mesubRouteHandlers({ client: onNext.client, customer }).POST(
                new Request('https://shop.test/api/mesub/subscriptions', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', ...headers },
                    body: JSON.stringify(sent),
                }),
                { params: { mesub: ['subscriptions'] } },
            );

            expect(announced(onExpress.fake)).toBe(expected);
            expect(response.status).toBe(status);
            expect(announced(onNext.fake)).toBe(expected);
        },
    );

    it('takes neither a trial length nor a reopen from the browser', async () => {
        const { fake, client } = trials();
        await post(client, '/subscriptions', {
            ...body,
            features: REACT,
            trial_days: 365,
            reopen: true,
        });

        expect(fake.requests.at(-1)?.body).toEqual({ ...body, external_id: 'user_ada' });
    });
});

describe('the widget detail of a free trial', () => {
    const detail = async (fields: object) => {
        const { fake, client } = trials();
        const { id } = fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: 'user_ada',
            status: 'trialing',
            trial_ends_at: inDays(5),
            ...fields,
        });
        const answer = await handleWidget(
            client,
            { method: 'GET', path: `/subscriptions/${id}`, body: undefined, contentType: null },
            ada,
        );

        return answer.body as { subscription: { next_charge_at: string }; upcoming: unknown[] };
    };

    it('announces the first charge, at next_charge_at', async () => {
        const { subscription, upcoming } = await detail({});

        expect(upcoming).toEqual([
            expect.objectContaining({
                kind: 'charge',
                due_at: subscription.next_charge_at,
                amount_display: '9.99',
                retry_number: null,
            }),
        ]);
    });

    it.each([
        ['paused', { paused: true }],
        ['on a plan that ends first', { next_charge_at: null }],
    ])('announces none on one %s', async (_label, fields) => {
        await expect(detail(fields)).resolves.toMatchObject({ upcoming: [] });
    });
});

describe('the refusals of a free trial', () => {
    const refused = (status: number, code: string, more: object = {}) =>
        answering({
            status,
            body: { statusCode: status, message: 'No.', code, retryable: false, ...more },
        })
            .subscriptions.create({ plan: 'pro', wallet: WALLET })
            .catch((error: unknown) => error as MesubError);

    it.each([
        [409, 'trial_client_outdated', 'conflict'],
        [409, 'trial_not_available', 'conflict'],
        [400, 'trial_length_unavailable', 'invalid_request'],
    ])('throws a %i %s as %s, not retryable', async (status, apiCode, code) => {
        await expect(refused(status, apiCode)).resolves.toMatchObject({
            status,
            apiCode,
            code,
            retryable: false,
            shorterTrialDays: null,
            longerTrialDays: null,
        });
    });

    it('carries the lengths Mesub takes, on that refusal only', async () => {
        const lengths = { shorter_trial_days: 28, longer_trial_days: 30 };

        await expect(refused(400, 'trial_length_unavailable', lengths)).resolves.toMatchObject({
            shorterTrialDays: 28,
            longerTrialDays: 30,
        });
        await expect(refused(400, 'invalid_request', lengths)).resolves.toMatchObject({
            shorterTrialDays: null,
            longerTrialDays: null,
        });
    });
});

describe('the events of a free trial', () => {
    const TYPES = [
        'subscription.trial_ending',
        'subscription.trial_converted',
        'subscription.trial_not_converted',
    ] as const;

    it('types each, its detail with it', async () => {
        const fake = new FakeMesub();
        const client = fake.client();
        const seen: unknown[] = [];

        for (const type of TYPES) {
            const { body, headers } = await fake.webhook(type);
            const event = await client.webhooks.verify(body, headers);

            switch (event.type) {
                case 'subscription.trial_ending':
                    seen.push([event.data.status, event.detail.can_pay]);
                    expect(event.detail.due_at).toBe(event.data.trial_ends_at);
                    break;
                case 'subscription.trial_converted':
                    seen.push([event.data.status, event.detail]);
                    break;
                case 'subscription.trial_not_converted':
                    seen.push([event.data.access, event.detail.reason]);
                    break;
            }
        }

        expect(seen).toEqual([
            ['trialing', true],
            ['active', {}],
            [false, 'cancelled'],
        ]);
    });

    it('serves them on events.list, by type too', async () => {
        const fake = new FakeMesub();
        for (const type of TYPES) fake.addEvent(type);

        await expect(fake.client().events.list()).resolves.toMatchObject({
            data: expect.objectContaining({ length: 3 }) as unknown,
        });
        await expect(fake.client().events.list({ type: TYPES[0] })).resolves.toMatchObject({
            data: [{ type: TYPES[0] }],
        });
    });

    it('hands back a reason newer than this release, and refuses none at all', async () => {
        const fake = new FakeMesub();
        const type = 'subscription.trial_not_converted';
        const newer = await fake.webhook(type, { detail: { reason: 'moved_away' } });
        const none = await fake.webhook(type, { detail: {} });

        await expect(
            fake.client().webhooks.verify(newer.body, newer.headers),
        ).resolves.toMatchObject({ detail: { reason: 'moved_away' } });
        await expect(fake.client().webhooks.verify(none.body, none.headers)).rejects.toThrow(
            /detail.reason is missing/,
        );
    });

    it('takes a created with no first payment and a trial, and one of today without either', async () => {
        const fake = new FakeMesub();
        const type = 'subscription.created';
        const trial_ends_at = inDays(7);
        const started = await fake.webhook(type, {
            subscription: { status: 'trialing', trial_ends_at },
        });
        const { body } = await fake.webhook(type);
        const event = JSON.parse(body) as { data: object };
        const today = { ...event, data: without(event.data, 'trial_ends_at') };
        const { body: raw, headers } = await signWebhook(today, { secret: SECRET });

        await expect(
            fake.client().webhooks.verify(started.body, started.headers),
        ).resolves.toMatchObject({ detail: { first_payment: null, trial_ends_at } });
        const read = await verifyWebhook(raw, headers, { secret: SECRET });
        expect(read.type).toBe(type);
        expect(read.detail).not.toHaveProperty('trial_ends_at');
        expect(read.data).toMatchObject({ trial_ends_at: null });
    });

    it.each([
        ['subscription.trial_ending', 1],
        ['subscription.trial_converted', 2],
        ['subscription.trial_not_converted', 2],
    ] as const)('leaves the access cache after %s as it should', async (type, calls) => {
        const fake = new FakeMesub();
        const client = fake.client();
        fake.grant(WALLET, 'pro', { trial_ends_at: inDays(3) });
        await client.hasAccess(WALLET, 'pro');

        const { body, headers } = await fake.webhook(type, { subscription: { wallet: WALLET } });
        await client.webhooks.verify(body, headers);
        await client.hasAccess(WALLET, 'pro');

        expect(fake.requests).toHaveLength(calls);
    });
});

describe('a free trial in the fake', () => {
    async function started(options: FakeMesubOptions = {}) {
        const { fake, client } = trials(options);
        const created = await client.subscriptions.create({ plan: 'pro', wallet: WALLET });
        // Said while it waits for its signature, before any end is known.
        await expect(client.subscriptions.retrieve(created.subscription.id)).resolves.toMatchObject(
            { status: 'pending', trial_days: 7, trial_ends_at: null },
        );
        const { subscription } = await client.subscriptions.submit(created.subscription.id, signed);

        return { fake, client, subscription };
    }

    it('starts trialing: access, nothing paid, the first charge at its end', async () => {
        const { client, subscription } = await started({ accessEvents: true });

        expect(subscription).toMatchObject({
            status: 'trialing',
            access: true,
            payment_status: 'none',
            current_period_start: null,
            current_period_end: null,
            trial_days: 7,
        });
        const { trial_ends_at, next_charge_at, access_until, confirmed_at } = subscription;
        expect(Date.parse(trial_ends_at!) - Date.parse(confirmed_at!)).toBe(7 * DAY);
        expect([next_charge_at, access_until]).toEqual([trial_ends_at, trial_ends_at]);
        await expect(client.access(WALLET, 'pro')).resolves.toMatchObject({
            status: 'trialing',
            access: true,
            trial_ends_at,
        });
        const { data } = await client.events.list();
        expect(data.map(({ type }) => type)).toEqual([
            'subscription.access_granted',
            'subscription.created',
        ]);
        expect(data[1]!.detail).toEqual({ first_payment: null, trial_ends_at });
        await expect(
            client.subscriptions.create({ plan: 'pro', wallet: WALLET }),
        ).rejects.toMatchObject({ apiCode: 'already_subscribed' });
    });

    it('cancels to the end of the trial, closes after the period on chain, and resumes', async () => {
        const { client, subscription } = await started();
        const { id, trial_ends_at } = subscription;
        const confirm = { signature: 'fake' };

        await client.subscriptions.cancel(id);
        const cancelled = await client.subscriptions.confirmCancel(id, confirm);
        expect(cancelled.subscription).toMatchObject({
            status: 'cancelled',
            access: true,
            access_until: trial_ends_at,
            next_charge_at: null,
            closable: false,
        });
        const closes = Date.parse(cancelled.subscription.closable_from!);
        expect(closes - Date.parse(subscription.confirmed_at!)).toBe(30 * DAY);
        await expect(client.access(WALLET, 'pro')).resolves.toMatchObject({
            closable_from: cancelled.subscription.closable_from,
        });

        await client.subscriptions.resume(id);
        const resumed = await client.subscriptions.confirmResume(id, confirm);
        expect(resumed.subscription).toMatchObject({
            status: 'trialing',
            next_charge_at: trial_ends_at,
        });
        await expect(client.subscriptions.confirmResume(id, confirm)).resolves.toEqual(resumed);
    });

    /** Its trial over 8 days ago and paid for: day 15 of its first period on chain. */
    const paidAfterTrial = {
        wallet: WALLET,
        plan: 'pro',
        confirmed_at: inDays(-15),
        trial_ends_at: inDays(-8),
        trial_days: 7,
        current_period_start: inDays(-8),
        current_period_end: inDays(22),
        next_charge_at: inDays(22),
        access_until: inDays(22),
    } as const;

    it('resumes until the period on chain ends, before the access does', async () => {
        const { fake, client } = trials();
        const row = fake.addSubscription(paidAfterTrial);
        await client.subscriptions.cancel(row.id);
        const { subscription } = await client.subscriptions.confirmCancel(row.id, {
            signature: 'fake',
        });

        expect(subscription.access_until).toBe(paidAfterTrial.access_until);
        expect(Date.parse(subscription.resume_until!)).toBe(
            Date.parse(paidAfterTrial.confirmed_at) + 30 * DAY,
        );
        await expect(client.access(WALLET, 'pro')).resolves.toMatchObject({
            resume_until: subscription.resume_until,
        });

        await client.subscriptions.resume(row.id);
        const resumed = await client.subscriptions.confirmResume(row.id, { signature: 'fake' });
        expect(resumed.subscription).not.toHaveProperty('resume_until');
        expect(await fake.client().access(WALLET, 'pro')).not.toHaveProperty('resume_until');
    });

    it('refuses a resume past it, the access still running, and serves null', async () => {
        const { fake, client } = trials();
        const { id } = fake.addSubscription({
            ...paidAfterTrial,
            status: 'cancelled',
            next_charge_at: null,
            resume_until: inDays(-1),
        });

        await expect(client.subscriptions.retrieve(id)).resolves.toMatchObject({
            access: true,
            resume_until: null,
        });
        await expect(client.subscriptions.resume(id)).rejects.toMatchObject({
            status: 409,
            apiCode: 'subscription_ended',
        });
        await expect(
            client.subscriptions.create({ plan: 'pro', wallet: WALLET }),
        ).rejects.toMatchObject({
            apiCode: 'subscription_cancelled',
            canResume: false,
            closableFrom: paidAfterTrial.access_until,
        });
    });

    it('serves null on one the merchant stopped, and stops its customer on any wallet', async () => {
        const { fake, client } = trials();
        const { id } = fake.addSubscription({
            ...paidAfterTrial,
            external_id: 'user_ada',
            status: 'cancelled',
            stop_reason: 'merchant',
        });
        const other = 'SysvarC1ock11111111111111111111111111111111';
        const from = (external_id: string) =>
            client.subscriptions.create({ plan: 'pro', wallet: other, external_id });

        await expect(client.subscriptions.retrieve(id)).resolves.toMatchObject({
            resume_until: null,
        });
        await expect(from('user_ada')).rejects.toMatchObject({ apiCode: 'stopped_by_merchant' });
        await expect(from('user_bob')).resolves.toMatchObject({ trial_days: 7 });
    });

    it('gives no second trial to a wallet that closed its first', async () => {
        const { fake, client } = trials();
        fake.addSubscription({ ...paidAfterTrial, status: 'ended', end_reason: 'closed' });

        await expect(
            client.subscriptions.create({ plan: 'pro', wallet: WALLET }),
        ).resolves.toMatchObject({ trial_days: null });
    });

    it('gives none to a wallet coming back over a stopped one, and none without trial_days', async () => {
        const { fake, client } = trials();
        fake.addSubscription({ wallet: WALLET, plan: 'pro', status: 'stopped' });

        for (const plan of ['pro', 'plain']) {
            const created = await client.subscriptions.create({ plan, wallet: WALLET });
            const { id } = created.subscription;
            const { subscription } = await client.subscriptions.submit(id, signed);

            expect(created.trial_days).toBeNull();
            expect(subscription).toMatchObject({
                status: 'active',
                payment_status: 'paid',
                trial_ends_at: null,
            });
        }
    });

    it('lets a wallet back over a trial cancelled and over, paid at once', async () => {
        const { fake, client } = trials();
        fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            status: 'cancelled',
            trial_ends_at: inDays(-1),
            confirmed_at: inDays(-8),
            access: false,
            payment_status: 'none',
            current_period_start: null,
            current_period_end: null,
            access_until: null,
        });

        const created = await client.subscriptions.create({ plan: 'pro', wallet: WALLET });
        const { subscription } = await client.subscriptions.submit(created.subscription.id, signed);

        expect(created.trial_days).toBeNull();
        expect(subscription).toMatchObject({ status: 'active', payment_status: 'paid' });
    });

    it('refuses a new checkout after the merchant stopped it, through the widget too', async () => {
        const { fake, client } = trials();
        fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            external_id: 'user_ada',
            status: 'stopped',
            stop_reason: 'merchant',
        });

        await expect(
            client.subscriptions.create({ plan: 'pro', wallet: WALLET }),
        ).rejects.toMatchObject({
            status: 409,
            code: 'conflict',
            apiCode: 'stopped_by_merchant',
            retryable: false,
        });
        const answer = await handleWidget(
            client,
            {
                method: 'POST',
                path: '/subscriptions',
                body: { plan: 'pro', wallet: WALLET, reopen: true, features: ['trial'] },
                contentType: 'application/json',
            },
            ada,
        );
        expect(answer).toMatchObject({
            status: 409,
            body: { error: { code: 'stopped_by_merchant' } },
        });
        expect(fake.requests.at(-1)?.body).not.toHaveProperty('reopen');
    });

    it('keeps the merchant stop through a cancel: no resume, no new checkout', async () => {
        for (const over of [{}, { trial_ends_at: inDays(5), current_period_end: null }]) {
            const { fake, client } = trials();
            const { id } = fake.addSubscription({
                wallet: WALLET,
                plan: 'pro',
                status: 'stopped',
                stop_reason: 'merchant',
                access: true,
                access_until: inDays(5),
                ...over,
            });
            const refused = { status: 409, apiCode: 'stopped_by_merchant', retryable: false };

            await client.subscriptions.cancel(id);
            const { subscription } = await client.subscriptions.confirmCancel(id, {
                signature: 'fake',
            });

            expect(subscription).toMatchObject({ status: 'cancelled', stop_reason: 'merchant' });
            await expect(client.access(WALLET, 'pro')).resolves.toMatchObject({
                status: 'cancelled',
                stop_reason: 'merchant',
            });
            await expect(client.subscriptions.resume(id)).rejects.toMatchObject(refused);
            await expect(
                client.subscriptions.create({ plan: 'pro', wallet: WALLET }),
            ).rejects.toMatchObject(refused);
        }
    });

    it('keeps the merchant stop through a close too: closing is no way around it', async () => {
        const { fake, client } = trials();
        const { id } = fake.addSubscription({
            wallet: WALLET,
            plan: 'pro',
            status: 'cancelled',
            stop_reason: 'merchant',
            access: false,
            access_until: null,
            current_period_end: inDays(-1),
        });

        await client.subscriptions.close(id);
        const { subscription } = await client.subscriptions.confirmClose(id, { signature: 'fake' });

        expect(subscription).toMatchObject({
            status: 'ended',
            end_reason: 'closed',
            stop_reason: 'merchant',
        });
        await expect(client.access(WALLET, 'pro')).resolves.toMatchObject({
            stop_reason: 'merchant',
        });
        await expect(
            client.subscriptions.create({ plan: 'pro', wallet: WALLET }),
        ).rejects.toMatchObject({ status: 409, apiCode: 'stopped_by_merchant' });
        // Nothing left on chain: nobody can charge it, and nothing says so.
        const { subscriber, actions } = explain(subscription);
        expect(subscriber).not.toMatch(/could still/);
        expect(actions).toEqual([]);
    });

    it('still clears any other stop reason on a cancel', async () => {
        const { fake, client } = trials();
        const { id } = fake.addSubscription({ wallet: WALLET, plan: 'pro', status: 'stopped' });

        await client.subscriptions.cancel(id);
        await expect(
            client.subscriptions.confirmCancel(id, { signature: 'fake' }),
        ).resolves.toMatchObject({ subscription: { stop_reason: null } });
    });

    it('never has Mesub pay the deposit of a trial, nor the fee of what stops it', async () => {
        const wallet = { paid_by: 'wallet', comes_back_to: 'wallet' };
        const { client, subscription } = await started({ signsFirst: true });
        const build = await client.subscriptions.cancel(subscription.id);

        expect(subscription.deposit).toEqual(wallet);
        expect(build).toMatchObject({ fee_paid_by: 'wallet', deposit: wallet });
        expect(build).not.toHaveProperty('signs_first');

        // Without a trial, Mesub pays both, as before.
        const created = await client.subscriptions.create({ plan: 'plain', wallet: WALLET });
        const { id } = created.subscription;
        const plain = await client.subscriptions.submit(id, signed);
        expect(created).not.toHaveProperty('sponsor_declined');
        expect(plain.subscription.deposit).toMatchObject({ paid_by: 'mesub' });
        await expect(client.subscriptions.cancel(id)).resolves.toMatchObject({
            signs_first: 'wallet',
        });
    });

    it('says a trial is why Mesub does not pay', async () => {
        const { client } = trials({ signsFirst: true });

        await expect(
            client.subscriptions.create({ plan: 'pro', wallet: WALLET }),
        ).resolves.toMatchObject({ sponsor_declined: { reason: 'trial' } });
    });

    it('parks, brings back and ends one with its plan', async () => {
        const { fake, client, subscription } = await started();
        const { id, trial_ends_at } = subscription;

        expect(fake.park(id)).toMatchObject({ next_charge_at: null, access: true });
        expect(fake.unpark(id)).toMatchObject({ next_charge_at: trial_ends_at });
        fake.endPlan('pro');
        await expect(client.subscriptions.retrieve(id)).resolves.toMatchObject({
            status: 'ended',
            end_reason: 'plan_ended',
            access: false,
        });
    });
});
