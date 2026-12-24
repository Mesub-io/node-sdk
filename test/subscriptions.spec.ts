import {
    type AccessAnswer,
    type AccessList,
    type CacheStore,
    type ConfirmResult,
    type ListParams,
    MemoryStore,
    Mesub,
    MesubError,
    MesubSubmitError,
    type ServerSubscription,
    type SubscriptionAttempt,
    type WalletTransaction,
} from '../src/index.js';
import { type FetchCall, coded, json, mockFetch, nest } from './helpers.js';

const WALLET = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const SIGNATURE = '5'.repeat(88);
/** A wire transaction the wallet signed and did not send, base64. */
const SIGNED = 'AQID';

function subscription(overrides: Partial<ServerSubscription> = {}): ServerSubscription {
    return {
        id: 'sub_1',
        status: 'active',
        paused: false,
        end_reason: null,
        late_reason: null,
        stop_reason: null,
        access: true,
        payment_status: 'paid',
        blocked_since: null,
        blocked_reason: null,
        plan: 'pro',
        wallet: WALLET,
        email: 'a@b.co',
        external_id: 'cus_42',
        trial_ends_at: null,
        trial_days: null,
        current_period_start: '2026-10-02T12:00:00.000Z',
        current_period_end: '2026-11-01T12:00:00.000Z',
        next_charge_at: '2026-11-01T12:00:00.000Z',
        next_retry_at: null,
        retry_deadline: null,
        next_retry_number: null,
        retries_allowed: null,
        access_until: '2026-11-01T12:00:00.000Z',
        closable: false,
        closable_from: null,
        created_at: '2026-10-02T11:58:00.000Z',
        confirmed_at: '2026-10-02T12:00:03.000Z',
        ...overrides,
    };
}

const pending = () =>
    subscription({
        status: 'pending',
        access: false,
        payment_status: 'none',
        trial_ends_at: null,
        trial_days: null,
        current_period_start: null,
        current_period_end: null,
        next_charge_at: null,
        access_until: null,
        confirmed_at: null,
    });

function mesub(fetch: typeof globalThis.fetch) {
    return new Mesub({ apiKey: 'sk_test', baseUrl: 'https://api.test', fetch });
}

function settle<T>(promise: Promise<T>) {
    return promise.then(
        (value) => ({ value, error: undefined }),
        (error: unknown) => ({ value: undefined, error: error as MesubError }),
    );
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('subscriptions.create', () => {
    const answer = {
        subscription: { id: 'sub_1', status: 'pending' },
        transaction: 'AQAAAA==',
        last_valid_block_height: '312345678',
        transaction_expires_at: '2026-10-02T12:00:30.000Z',
        costs: {
            rent: { subscription: '2039280', authority: null, total: '2039280' },
            fee: { signatures: 2, per_signature: '5000', priority: '0', total: '10000' },
            total: '2049280',
        },
        terms: { message: 'Mesub: the terms...', expires_at: '2026-10-02T12:05:00.000Z' },
        trial_days: null,
    };

    const { costs } = answer;

    it('takes the rent of an authority to open, as one that is null', async () => {
        const opened = {
            ...answer,
            costs: { ...costs, rent: { ...costs.rent, authority: '1002240', total: '3041520' } },
        };
        const { fetch } = mockFetch(json(201, opened));

        await expect(
            mesub(fetch).subscriptions.create({ plan: 'pro', wallet: WALLET }),
        ).resolves.toEqual(opened);
    });

    // Mesub-io/backend#742: Mesub pays the fee, and fronts the deposit.
    const sponsored = {
        ...answer,
        costs: {
            rent: { subscription: '0', authority: null, total: '0' },
            fee: { signatures: 2, per_signature: '0', priority: '0', total: '0' },
            total: '0',
            rent_fronted: { subscription: '2039280', authority: '1002240', total: '3041520' },
            token_fee: {
                amount: '10000',
                mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
                symbol: 'USDC',
                decimals: 6,
            },
        },
    };

    // Mesub-io/backend#742: Mesub would have paid, and says why it does not.
    const declined = {
        ...answer,
        sponsor_declined: {
            reason: 'org_failed',
            message:
                'Mesub cannot pay the network fee of more subscriptions for this merchant today: too many of their transactions failed. Nothing was signed or sent.',
        },
    };

    it('takes why Mesub does not pay the fee, built for the wallet to pay', async () => {
        const newer = { ...declined, sponsor_declined: { reason: 'later_reason', message: 'M.' } };
        const { fetch } = mockFetch(json(201, declined), json(201, newer));
        const client = mesub(fetch);

        await expect(client.subscriptions.create({ plan: 'pro', wallet: WALLET })).resolves.toEqual(
            declined,
        );
        // An open family: a reason newer than this release is handed on.
        await expect(client.subscriptions.transaction('sub_1')).resolves.toEqual(newer);
    });

    it('takes the deposit Mesub fronts and the fee in the token, when Mesub pays', async () => {
        const nullFee = { ...sponsored, costs: { ...sponsored.costs, token_fee: null } };
        const { fetch } = mockFetch(json(201, sponsored), json(201, nullFee));
        const client = mesub(fetch);

        await expect(client.subscriptions.create({ plan: 'pro', wallet: WALLET })).resolves.toEqual(
            sponsored,
        );
        await expect(client.subscriptions.create({ plan: 'pro', wallet: WALLET })).resolves.toEqual(
            nullFee,
        );
    });

    it('posts the plan, wallet, email and external id, and answers what to sign', async () => {
        const { fetch, calls } = mockFetch(json(201, answer));

        const created = await mesub(fetch).subscriptions.create({
            plan: 'pro',
            wallet: WALLET,
            email: 'a@b.co',
            external_id: 'cus_42',
        });

        expect(created).toEqual(answer);
        expect(calls[0]!.url.href).toBe('https://api.test/v1/subscriptions');
        expect(calls[0]!.init.method).toBe('POST');
        expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
            plan: 'pro',
            wallet: WALLET,
            email: 'a@b.co',
            external_id: 'cus_42',
        });
    });

    it('sends nothing but the fields Mesub takes', async () => {
        const { fetch, calls } = mockFetch(json(201, answer));
        const params = { plan: 'pro', wallet: WALLET, extra: 'no' };

        await mesub(fetch).subscriptions.create(params);

        expect(calls[0]!.init.body).toBe(`{"plan":"pro","wallet":"${WALLET}"}`);
    });

    it('throws a refusal at once, with its code and when to come back, never retried', async () => {
        const { fetch } = mockFetch(
            json(
                429,
                {
                    statusCode: 429,
                    error: 'Too Many Requests',
                    message: 'Too many subscriptions are waiting for a signature in this project.',
                    code: 'pending_cap_reached',
                    retryable: true,
                },
                { 'retry-after': '1800' },
            ),
        );

        const { error } = await settle(
            mesub(fetch).subscriptions.create({ plan: 'pro', wallet: WALLET }),
        );

        expect(error).toBeInstanceOf(MesubError);
        expect(error).toMatchObject({
            status: 429,
            code: 'rate_limited',
            apiCode: 'pending_cap_reached',
            retryAfter: 1_800_000,
        });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['no transaction', { ...answer, transaction: undefined }, 'transaction is missing'],
        [
            'terms without an expiry',
            { ...answer, terms: { message: 'Mesub: the terms...' } },
            'terms.expires_at is missing',
        ],
        [
            'a subscription without an id',
            { ...answer, subscription: { status: 'pending' } },
            'subscription.id is missing',
        ],
        [
            'costs without a total',
            { ...answer, costs: { ...costs, total: undefined } },
            'costs.total is missing',
        ],
        [
            'costs without rent',
            { ...answer, costs: { ...costs, rent: undefined } },
            'costs.rent is missing',
        ],
        [
            'a fee that is no object',
            { ...answer, costs: { ...costs, fee: '10000' } },
            'costs.fee is not an object',
        ],
        [
            'a rent as a number',
            { ...answer, costs: { ...costs, rent: { ...costs.rent, subscription: 2039280 } } },
            'costs.rent.subscription is not a whole number as a string',
        ],
        [
            'no word of the authority rent',
            { ...answer, costs: { ...costs, rent: { subscription: '1', total: '1' } } },
            'costs.rent.authority is missing',
        ],
        [
            'an authority rent that is no amount',
            { ...answer, costs: { ...costs, rent: { ...costs.rent, authority: 'none' } } },
            'costs.rent.authority is not a whole number as a string or null',
        ],
        [
            'signatures as a string',
            { ...answer, costs: { ...costs, fee: { ...costs.fee, signatures: '2' } } },
            'costs.fee.signatures is not a whole number',
        ],
        [
            'a fee without its priority',
            { ...answer, costs: { ...costs, fee: { ...costs.fee, priority: undefined } } },
            'costs.fee.priority is missing',
        ],
        [
            'a fronted deposit that is no object',
            { ...sponsored, costs: { ...sponsored.costs, rent_fronted: '3041520' } },
            'costs.rent_fronted is not an object',
        ],
        [
            'a fronted deposit without its total',
            {
                ...sponsored,
                costs: {
                    ...sponsored.costs,
                    rent_fronted: { subscription: '2039280', authority: null },
                },
            },
            'costs.rent_fronted.total is missing',
        ],
        [
            'a token fee as a number',
            {
                ...sponsored,
                costs: {
                    ...sponsored.costs,
                    token_fee: { ...sponsored.costs.token_fee, amount: 10000 },
                },
            },
            'costs.token_fee.amount is not a whole number as a string',
        ],
        [
            'a token fee that is no object',
            { ...sponsored, costs: { ...sponsored.costs, token_fee: '0.01' } },
            'costs.token_fee is not an object or null',
        ],
        [
            'a declined sponsor that is no object',
            { ...declined, sponsor_declined: 'org_failed' },
            'sponsor_declined is not an object',
        ],
        [
            'a declined sponsor without its message',
            { ...declined, sponsor_declined: { reason: 'org_failed' } },
            'sponsor_declined.message is missing',
        ],
        [
            'a declined sponsor whose reason is no string',
            { ...declined, sponsor_declined: { reason: 3, message: 'M.' } },
            'sponsor_declined.reason is not a string',
        ],
    ])('throws unexpected on an answer with %s', async (_label, body, problem) => {
        const { fetch } = mockFetch(json(201, body));

        await expect(
            mesub(fetch).subscriptions.create({ plan: 'pro', wallet: WALLET }),
        ).rejects.toMatchObject({
            status: 201,
            code: 'unexpected',
            message: `Mesub answered POST /v1/subscriptions with an answer this SDK cannot read: ${problem}.`,
        });
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});

// A fresh transaction by id (Mesub-io/backend#427): what follows `transaction_expired`.
describe('subscriptions.transaction', () => {
    const answer = {
        subscription: { id: 'sub_1', status: 'pending' },
        transaction: 'AgAAAA==',
        last_valid_block_height: '312345900',
        transaction_expires_at: '2026-10-02T12:00:30.000Z',
        costs: {
            rent: { subscription: '2039280', authority: null, total: '2039280' },
            fee: { signatures: 2, per_signature: '5000', priority: '0', total: '10000' },
            total: '2049280',
        },
        terms: { message: 'Mesub: the terms...', expires_at: '2026-10-02T12:05:00.000Z' },
        trial_days: null,
    };

    it('posts to the subscription with no body, and answers what to sign', async () => {
        const { fetch, calls } = mockFetch(json(201, answer));

        await expect(mesub(fetch).subscriptions.transaction('sub_1')).resolves.toEqual(answer);
        expect(calls[0]!.init.method).toBe('POST');
        expect(calls[0]!.url.href).toBe('https://api.test/v1/subscriptions/sub_1/transaction');
        expect(calls[0]!.init.body).toBeUndefined();
    });

    it('reads an answer from a back that predates transaction_expires_at as null', async () => {
        const { transaction_expires_at: _, ...older } = answer;
        const { fetch } = mockFetch(json(201, older));

        await expect(mesub(fetch).subscriptions.transaction('sub_1')).resolves.toEqual({
            ...older,
            transaction_expires_at: null,
        });
    });

    it('refuses an id that could rewrite the path, sending nothing', async () => {
        const { fetch } = mockFetch(json(201, answer));

        await expect(mesub(fetch).subscriptions.transaction('sub/1?x')).rejects.toMatchObject({
            status: null,
            code: 'invalid_request',
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it.each(['', undefined, 7])('asks nothing of Mesub for the id %j', async (id) => {
        const { fetch } = mockFetch();

        await expect(mesub(fetch).subscriptions.transaction(id as string)).rejects.toMatchObject({
            code: 'invalid_request',
            status: null,
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('hands back the terms as served, so a held signature can be compared to them', async () => {
        const renewed = { ...answer, terms: { ...answer.terms, message: 'Mesub: new terms...' } };
        const { fetch } = mockFetch(json(201, answer), json(201, renewed));
        const client = mesub(fetch);

        const first = await client.subscriptions.transaction('sub_1');
        const second = await client.subscriptions.transaction('sub_1');

        expect(first.terms.message).toBe(answer.terms.message);
        expect(second.terms.message).not.toBe(first.terms.message);
    });

    it.each([
        [404, 'subscription_not_found', 'not_found'],
        [409, 'not_awaiting_signature', 'conflict'],
        [409, 'plan_sunset', 'conflict'],
        [409, 'plan_removed', 'conflict'],
        [409, 'plan_replaced', 'conflict'],
        // Their names before Mesub-io/backend#476.
        [409, 'plan_deleted', 'conflict'],
        [409, 'plan_rebuilt', 'conflict'],
        [409, 'plan_ended', 'conflict'],
        [409, 'insufficient_balance', 'conflict'],
        [409, 'receiver_account_missing', 'conflict'],
        [409, 'plan_mismatch', 'conflict'],
        [409, 'already_subscribed', 'conflict'],
        [409, 'subscription_cancelled', 'conflict'],
        [409, 'payment_pending', 'conflict'],
        [409, 'subscription_stopped', 'conflict'],
        [409, 'subscription_terms_changed', 'conflict'],
        [409, 'comeback_in_flight', 'conflict'],
        [409, 'comeback_landed', 'conflict'],
        [409, 'transaction_refused', 'conflict'],
    ])('throws a %s %s as Mesub said it', async (status, apiCode, code) => {
        const { fetch } = mockFetch(coded(status, apiCode, 'No.'));

        const { error } = await settle(mesub(fetch).subscriptions.transaction('sub_1'));

        expect(error).toBeInstanceOf(MesubError);
        expect(error).toMatchObject({ status, code, apiCode, retryable: false });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    // Mesub-io/backend#690: what a subscribe refused over a cancelled subscription adds.
    const CANCELLED = {
        statusCode: 409,
        error: 'Conflict',
        message:
            'Your cancelled subscription to this plan must be closed first: close it from 2026-12-11T14:00:00.000Z, then subscribe again.',
        code: 'subscription_cancelled',
        retryable: false,
        request_id: 'req_7Hq2LxVb9TzK4mWc1RpN6sYd',
        subscription_id: 'sub_9',
        can_resume: false,
        closable_from: '2026-12-11T14:00:00.000Z',
    };

    it.each([
        [
            'create',
            (client: Mesub): Promise<unknown> =>
                client.subscriptions.create({ plan: 'pro', wallet: WALLET }),
        ],
        ['transaction', (client: Mesub) => client.subscriptions.transaction('sub_1')],
        [
            'submit',
            (client: Mesub) =>
                client.subscriptions.submit('sub_1', {
                    transaction: 'AQ==',
                    terms_signature: SIGNATURE,
                }),
        ],
    ])('reads on %s the cancelled subscription a 409 names', async (_label, call) => {
        const { fetch } = mockFetch(json(409, CANCELLED));

        const { error } = await settle(call(mesub(fetch)));

        expect(error).toBeInstanceOf(MesubError);
        expect(error).toMatchObject({
            status: 409,
            code: 'conflict',
            apiCode: 'subscription_cancelled',
            subscriptionId: 'sub_9',
            canResume: false,
            closableFrom: '2026-12-11T14:00:00.000Z',
        });
    });

    const SPONSOR_DECLINED = {
        reason: 'org_failed',
        message:
            'Mesub cannot pay the network fee of more subscriptions for this merchant today: too many of their transactions failed. Nothing was signed or sent.',
    };

    it.each([
        ['create', 'insufficient_sol'],
        ['transaction', 'sponsor_in_flight'],
        ['submit', 'sponsor_cap_reached'],
    ] as const)('reads on %s why Mesub does not pay, beside %s', async (call, apiCode) => {
        const { fetch } = mockFetch(
            json(409, {
                statusCode: 409,
                error: 'Conflict',
                message: 'The wallet holds too little SOL.',
                code: apiCode,
                retryable: false,
                sponsor_declined: SPONSOR_DECLINED,
            }),
        );
        const client = mesub(fetch);
        const signed = { transaction: 'AQ==', terms_signature: SIGNATURE };

        const { error } = await settle<unknown>(
            call === 'create'
                ? client.subscriptions.create({ plan: 'pro', wallet: WALLET })
                : call === 'transaction'
                  ? client.subscriptions.transaction('sub_1')
                  : client.subscriptions.submit('sub_1', signed),
        );

        expect(error).toBeInstanceOf(MesubError);
        expect(error).toMatchObject({
            status: 409,
            code: 'conflict',
            apiCode,
            sponsorDeclined: SPONSOR_DECLINED,
            subscriptionId: null,
        });
    });

    it.each([
        ['a Mesub that does not send it', coded(409, 'insufficient_sol', 'No.')],
        [
            'one that is no object',
            json(409, { code: 'insufficient_sol', sponsor_declined: 'org_failed' }),
        ],
        [
            'one without its message',
            json(409, { code: 'insufficient_sol', sponsor_declined: { reason: 'org_failed' } }),
        ],
        [
            'one whose reason is no string',
            json(409, { code: 'insufficient_sol', sponsor_declined: { reason: 1, message: 'M.' } }),
        ],
    ])('leaves sponsorDeclined null on %s', async (_label, response) => {
        const { fetch } = mockFetch(response);

        const { error } = await settle(mesub(fetch).subscriptions.transaction('sub_1'));

        expect(error).toMatchObject({ status: 409, sponsorDeclined: null });
    });

    it("reads nulls when the cancelled subscription is another customer's", async () => {
        const { fetch } = mockFetch(
            json(409, { ...CANCELLED, subscription_id: null, closable_from: null }),
        );

        const { error } = await settle(mesub(fetch).subscriptions.transaction('sub_1'));

        expect(error).toMatchObject({ subscriptionId: null, canResume: false, closableFrom: null });
    });

    it.each([
        ['another code', coded(409, 'already_subscribed', 'No.')],
        ['another code carrying them', json(409, { ...CANCELLED, code: 'already_subscribed' })],
        ['a Mesub that does not send them', coded(409, 'subscription_cancelled', 'No.')],
        [
            'fields of the wrong type',
            json(409, { ...CANCELLED, subscription_id: 9, can_resume: 'no', closable_from: 1 }),
        ],
    ])('leaves them null on %s', async (_label, response) => {
        const { fetch } = mockFetch(response);

        const { error } = await settle(mesub(fetch).subscriptions.transaction('sub_1'));

        expect(error).toMatchObject({ subscriptionId: null, canResume: null, closableFrom: null });
    });

    // Sent once like `create`: the caller decides when the wallet is ready for another.
    it.each([
        [409, 'comeback_period_rolling', { 'retry-after': '90' }, 90_000],
        [429, 'rate_limited', { 'retry-after': '12' }, 12_000],
        [503, 'network_unavailable', { 'retry-after': '10' }, 10_000],
        [503, 'unavailable', {}, null],
    ])('never sends again after a retryable %s %s', async (status, apiCode, headers, wait) => {
        const { fetch } = mockFetch(
            coded(status, apiCode, 'Later.', true, headers),
            json(201, answer),
        );

        const { error } = await settle(mesub(fetch).subscriptions.transaction('sub_1'));

        expect(error).toMatchObject({ status, apiCode, retryable: true, retryAfter: wait });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('never sends again after a network error', async () => {
        const { fetch } = mockFetch(new TypeError('fetch failed'), json(201, answer));

        const { error } = await settle(mesub(fetch).subscriptions.transaction('sub_1'));

        expect(error).toMatchObject({ status: null });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('passes the signal on, and rejects with its reason', async () => {
        const { fetch } = mockFetch('hang');
        const controller = new AbortController();
        const reason = new Error('the visitor left');

        const pending = settle(
            mesub(fetch).subscriptions.transaction('sub_1', { signal: controller.signal }),
        );
        controller.abort(reason);

        expect((await pending).error).toBe(reason);
    });

    it.each([
        ['no transaction', { ...answer, transaction: undefined }, 'transaction is missing'],
        ['no terms', { ...answer, terms: undefined }, 'terms is missing'],
        [
            'terms without a message',
            { ...answer, terms: { expires_at: answer.terms.expires_at } },
            'terms.message is missing',
        ],
        [
            'terms that expire on no date',
            { ...answer, terms: { ...answer.terms, expires_at: 'soon' } },
            'terms.expires_at is not a date',
        ],
        [
            'a block height as a number',
            { ...answer, last_valid_block_height: 312345900 },
            'last_valid_block_height is not a string',
        ],
        [
            'an expiry that is no date',
            { ...answer, transaction_expires_at: 'soon' },
            'transaction_expires_at is not a date or null',
        ],
        ['no costs', { ...answer, costs: undefined }, 'costs is missing'],
        ['a subscription alone', subscription(), 'subscription is missing'],
    ])(
        'throws unexpected on an answer with %s, naming its route',
        async (_label, body, problem) => {
            const { fetch } = mockFetch(json(201, body));

            await expect(mesub(fetch).subscriptions.transaction('sub_1')).rejects.toMatchObject({
                status: 201,
                code: 'unexpected',
                message: `Mesub answered POST /v1/subscriptions/:id/transaction with an answer this SDK cannot read: ${problem}.`,
            });
            expect(fetch).toHaveBeenCalledTimes(1);
        },
    );

    it('leaves the access cache alone: nothing landed', async () => {
        const store = new MemoryStore<AccessAnswer | AccessList>();
        const drop = vi.spyOn(store, 'delete');
        const { fetch } = mockFetch(json(201, answer));

        await new Mesub({
            apiKey: 'sk_test',
            baseUrl: 'https://api.test',
            fetch,
            cache: store,
        }).subscriptions.transaction('sub_1');

        expect(drop).not.toHaveBeenCalled();
    });
});

describe('subscriptions.submit', () => {
    const signed = { transaction: 'AQAAAA==', terms_signature: SIGNATURE };
    const SENT = JSON.stringify(signed);
    const unavailable = (headers: Record<string, string> = { 'retry-after': '10' }) =>
        coded(503, 'network_unavailable', 'The Solana network did not answer.', true, headers);

    /** The submits sent, by body: always the same one. */
    const posts = (calls: FetchCall[]) =>
        calls.filter(({ init }) => init.method === 'POST').map(({ init }) => init.body);

    it('posts the signed transaction and terms, and answers what settled', async () => {
        const { fetch, calls } = mockFetch(json(201, { subscription: subscription() }));

        const result = await mesub(fetch).subscriptions.submit('sub_1', signed);

        expect(result).toEqual({ subscription: subscription() });
        expect(calls[0]!.url.href).toBe('https://api.test/v1/subscriptions/sub_1/submit');
        expect(calls[0]!.init.method).toBe('POST');
        expect(JSON.parse(calls[0]!.init.body as string)).toEqual(signed);
    });

    it("answers Mesub's own pending with its reason", async () => {
        const reason = 'The transaction expired before it landed.';
        const { fetch } = mockFetch(json(201, { subscription: pending(), reason }));

        const result = await mesub(fetch).subscriptions.submit('sub_1', signed);

        expect(result).toEqual({ subscription: pending(), reason });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('refuses an id that could rewrite the path, sending nothing', async () => {
        const { fetch } = mockFetch(json(201, { subscription: subscription() }));

        await expect(mesub(fetch).subscriptions.submit('a/b?c', signed)).rejects.toMatchObject({
            status: null,
            code: 'invalid_request',
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('throws a refusal as is, without reading back or sending again', async () => {
        const { fetch } = mockFetch(
            json(403, {
                message: 'Ask for the terms of this subscription again.',
                code: 'terms_used',
                retryable: false,
            }),
        );

        const { error } = await settle(mesub(fetch).subscriptions.submit('sub_1', signed));

        expect(error).toMatchObject({ status: 403, apiCode: 'terms_used' });
        expect(error).not.toBeInstanceOf(MesubSubmitError);
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    // Mesub-io/backend#505: too many submits waiting, nothing signed or sent.
    describe('a 503 unavailable, the seats busy', () => {
        const busy = () =>
            coded(503, 'unavailable', 'Too many subscriptions are being submitted.', true, {
                'retry-after': '2',
            });

        it('sends the same request again after its Retry-After, and answers that', async () => {
            const { fetch, calls } = mockFetch(busy(), json(201, { subscription: subscription() }));
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));

            await vi.advanceTimersByTimeAsync(1_999);
            expect(fetch).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);

            expect((await result).value).toEqual({ subscription: subscription() });
            expect(posts(calls)).toEqual([SENT, SENT]);
        });

        it('throws it as is once the replays run out, reading nothing back', async () => {
            const { fetch, calls } = mockFetch(busy(), busy(), busy());
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));
            await vi.runAllTimersAsync();

            const { error } = await result;
            expect(error).not.toBeInstanceOf(MesubSubmitError);
            expect(error).toMatchObject({
                status: 503,
                code: 'unavailable',
                apiCode: 'unavailable',
                retryable: true,
                retryAfter: 2_000,
            });
            expect(posts(calls)).toEqual([SENT, SENT, SENT]);
            expect(calls.every(({ init }) => init.method === 'POST')).toBe(true);
        });

        it('still reads back when an earlier send got no answer', async () => {
            const { fetch } = mockFetch(
                new TypeError('fetch failed'),
                busy(),
                busy(),
                json(200, pending()),
            );
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));
            await vi.runAllTimersAsync();

            const { error } = await result;
            expect(error).toBeInstanceOf(MesubSubmitError);
            expect(error).toMatchObject({ code: 'unavailable', subscription: pending() });
        });
    });

    describe('an answer it cannot read', () => {
        it.each([
            ['no subscription', { reason: 'x' }],
            [
                'a subscription without a status',
                { subscription: { ...subscription(), status: undefined } },
            ],
            ['a reason that is not a string', { subscription: pending(), reason: 7 }],
        ])('with %s is read back, never sent again', async (_label, body) => {
            const { fetch, calls } = mockFetch(json(201, body), json(200, subscription()));

            const result = await mesub(fetch).subscriptions.submit('sub_1', signed);

            // The row may be active: it is, so it is answered, not an error.
            expect(result).toEqual({ subscription: subscription() });
            expect(posts(calls)).toHaveLength(1);
            expect(calls[1]!.init.method).toBe('GET');
            expect(calls[1]!.url.pathname).toBe('/v1/subscriptions/sub_1');
        });

        it('throws unexpected with what it read back when that is not active', async () => {
            const body = { subscription: { id: 'sub_1' } };
            const { fetch, calls } = mockFetch(json(201, body), json(200, pending()));

            const { error } = await settle(mesub(fetch).subscriptions.submit('sub_1', signed));

            expect(error).toBeInstanceOf(MesubSubmitError);
            expect(error).toMatchObject({
                status: 201,
                code: 'unexpected',
                retryable: false,
                subscription: pending(),
                sends: 1,
                body,
            });
            expect(error!.message).toBe(
                'Mesub answered POST /v1/subscriptions/:id/submit with an answer this SDK ' +
                    'cannot read: subscription.status is missing. The subscription read back ' +
                    'is pending: read it again with retrieve before creating anew.',
            );
            expect(posts(calls)).toHaveLength(1);
        });

        it('reads back a 2xx that is not JSON too', async () => {
            const { fetch, calls } = mockFetch(
                new Response('<html>ok</html>', { status: 201 }),
                json(200, subscription()),
            );

            const result = await mesub(fetch).subscriptions.submit('sub_1', signed);

            expect(result).toEqual({ subscription: subscription() });
            expect(posts(calls)).toHaveLength(1);
        });
    });

    // Safe since Mesub-io/backend#190 and #202: the same transaction and terms
    // signature are answered from the chain, never co-signed again.
    describe('when a send gets no answer', () => {
        it('sends the same request again after the Retry-After, and answers that', async () => {
            const { fetch, calls } = mockFetch(
                unavailable(),
                json(201, { subscription: subscription() }),
            );
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));

            await vi.advanceTimersByTimeAsync(9_999);
            expect(fetch).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);

            expect((await result).value).toEqual({ subscription: subscription() });
            expect(posts(calls)).toEqual([SENT, SENT]);
            expect(calls[1]!.url.pathname).toBe('/v1/subscriptions/sub_1/submit');
        });

        it('waits the Retry-After Mesub asks for', async () => {
            const { fetch } = mockFetch(
                unavailable({ 'retry-after': '3' }),
                json(201, { subscription: subscription() }),
            );
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));

            await vi.advanceTimersByTimeAsync(2_999);
            expect(fetch).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);

            expect((await result).value).toEqual({ subscription: subscription() });
        });

        it('waits 10 s when Mesub names no wait, as after a network error', async () => {
            const { fetch } = mockFetch(
                new TypeError('fetch failed'),
                nest(502, 'Bad Gateway'),
                json(201, { subscription: subscription() }),
            );
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));

            await vi.advanceTimersByTimeAsync(9_999);
            expect(fetch).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(fetch).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(10_000);

            expect((await result).value).toEqual({ subscription: subscription() });
            expect(fetch).toHaveBeenCalledTimes(3);
        });

        it("answers a replay's pending with Mesub's reason", async () => {
            const reason = 'The transaction expired before it landed.';
            const { fetch } = mockFetch(
                unavailable(),
                json(201, { subscription: pending(), reason }),
            );
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));
            await vi.runAllTimersAsync();

            expect((await result).value).toEqual({ subscription: pending(), reason });
        });

        it('keeps the request id of the last send that got a response', async () => {
            const { fetch } = mockFetch(
                coded(503, 'network_unavailable', 'Try again.', true, {
                    'Mesub-Request-Id': 'req_7Hq2LxVb9TzK4mWc1RpN6sYd',
                }),
                'hang',
                'hang',
                json(200, pending()),
            );
            const result = settle(
                mesub(fetch).subscriptions.submit('sub_1', signed, {
                    timeout: 10_000,
                    budget: 60_000,
                }),
            );
            await vi.runAllTimersAsync();

            expect((await result).error).toMatchObject({
                status: 503,
                requestId: 'req_7Hq2LxVb9TzK4mWc1RpN6sYd',
                sends: 3,
            });
        });

        it('replays an error Mesub marks retryable, then reads back', async () => {
            const { fetch, calls } = mockFetch(
                coded(500, 'internal_error', 'Something broke.', true),
                coded(409, 'subscription_changed', 'Ask again.', true),
                json(201, { subscription: subscription() }),
            );
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));
            await vi.runAllTimersAsync();

            expect((await result).value).toEqual({ subscription: subscription() });
            expect(posts(calls)).toEqual([SENT, SENT, SENT]);
        });

        it('sends three times at most, then throws with what it read back', async () => {
            const { fetch, calls } = mockFetch('hang', 'hang', 'hang', json(200, pending()));
            const result = settle(
                mesub(fetch).subscriptions.submit('sub_1', signed, {
                    timeout: 10_000,
                    budget: 60_000,
                }),
            );
            await vi.runAllTimersAsync();
            const { error } = await result;

            expect(error).toBeInstanceOf(MesubSubmitError);
            expect(error).toBeInstanceOf(MesubError);
            expect(error).toMatchObject({
                status: null,
                code: 'unavailable',
                retryable: true,
                subscription: pending(),
                sends: 3,
            });
            expect(error!.message).toBe(
                'Mesub never said what became of the submit, sent 3 times: Mesub did not answer ' +
                    'within 10000 ms. The subscription read back is pending: read it again ' +
                    'with retrieve before creating anew.',
            );
            expect(posts(calls)).toEqual([SENT, SENT, SENT]);
            expect(calls[3]!.init.method).toBe('GET');
            expect(fetch).toHaveBeenCalledTimes(4);
        });

        it('keeps to 120 s by default: 90 s, a 10 s wait, and what is left', async () => {
            const { fetch } = mockFetch('hang', 'hang', json(200, pending()));
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));

            await vi.advanceTimersByTimeAsync(99_999);
            expect(fetch).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(fetch).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(19_999);
            expect(fetch).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(1);
            const { error } = await result;

            // Cut at the budget: no third send, the read back instead.
            expect(error).toMatchObject({ code: 'unavailable', subscription: pending(), sends: 2 });
            expect(fetch).toHaveBeenCalledTimes(3);
        });

        it.each([Number.NaN, 0])(
            'refuses a timeout of %s by its name, sending nothing',
            async (timeout) => {
                const { fetch } = mockFetch();
                const client = mesub(fetch);

                await expect(
                    client.subscriptions.submit('sub_1', signed, { timeout }),
                ).rejects.toThrow(
                    new TypeError(
                        `timeout must be a number of milliseconds, above 0, 2147483647 at most, not ${timeout}.`,
                    ),
                );
                await expect(
                    client.subscriptions.confirmCancel(
                        'sub_1',
                        { signature: SIGNATURE },
                        { timeout },
                    ),
                ).rejects.toThrow(TypeError);
                await expect(client.subscriptions.retrieve('sub_1', { timeout })).rejects.toThrow(
                    TypeError,
                );
                expect(fetch).not.toHaveBeenCalled();
            },
        );

        it('takes a timeout and a budget of the call', async () => {
            const { fetch } = mockFetch(
                new TypeError('fetch failed'),
                new TypeError('fetch failed'),
                json(200, pending()),
            );
            const result = settle(
                mesub(fetch).subscriptions.submit('sub_1', signed, { budget: 15_000 }),
            );
            await vi.runAllTimersAsync();

            // Sent at 0 and 10 s: a third at 20 s would be past the budget.
            expect((await result).error).toMatchObject({ sends: 2, subscription: pending() });
        });

        it.each([0, -1, Number.NaN, Infinity])(
            'refuses a budget of %s, sending nothing',
            async (budget) => {
                const { fetch } = mockFetch();

                await expect(
                    mesub(fetch).subscriptions.submit('sub_1', signed, { budget }),
                ).rejects.toBeInstanceOf(TypeError);
                expect(fetch).not.toHaveBeenCalled();
            },
        );

        it('does not wait a Retry-After that outlasts the budget', async () => {
            const { fetch } = mockFetch(
                unavailable({ 'retry-after': '200' }),
                json(200, pending()),
            );
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));
            await vi.advanceTimersByTimeAsync(0);

            expect((await result).error).toMatchObject({
                status: 503,
                code: 'unavailable',
                apiCode: 'network_unavailable',
                retryAfter: 200_000,
                sends: 1,
            });
            expect(fetch).toHaveBeenCalledTimes(2);
        });

        it('answers what it read back when that landed', async () => {
            const { fetch } = mockFetch(
                'hang',
                'hang',
                'hang',
                json(200, subscription({ status: 'cancelled' })),
            );
            const result = settle(
                mesub(fetch).subscriptions.submit('sub_1', signed, {
                    timeout: 1_000,
                    budget: 60_000,
                }),
            );
            await vi.runAllTimersAsync();

            expect((await result).value).toEqual({
                subscription: subscription({ status: 'cancelled' }),
            });
        });

        it('reads back a 5xx Mesub marks not retryable, without sending it again', async () => {
            const { fetch, calls } = mockFetch(
                coded(500, 'internal_error', 'Something broke.', false),
                json(200, pending()),
            );

            const { error } = await settle(mesub(fetch).subscriptions.submit('sub_1', signed));

            expect(error).toMatchObject({ status: 500, subscription: pending(), sends: 1 });
            expect(posts(calls)).toHaveLength(1);
        });

        it('throws with a null subscription when the read back fails too', async () => {
            const failure = new TypeError('fetch failed');
            const { fetch } = mockFetch(failure, failure, failure, failure, failure, failure);
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));
            await vi.runAllTimersAsync();
            const { error } = await result;

            expect(error).toBeInstanceOf(MesubSubmitError);
            expect(error).toMatchObject({ code: 'unavailable', subscription: null, sends: 3 });
            expect(error!.message).toMatch(/Reading the subscription back failed too: /);
            expect((error!.cause as MesubError).cause).toBe(failure);
        });

        it("throws Mesub's refusal of a replay as is", async () => {
            const { fetch } = mockFetch(
                unavailable(),
                coded(409, 'transaction_expired', 'This transaction expired before it was sent.'),
            );
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));
            await vi.runAllTimersAsync();
            const { error } = await result;

            expect(error).not.toBeInstanceOf(MesubSubmitError);
            expect(error).toMatchObject({ status: 409, apiCode: 'transaction_expired' });
            expect(fetch).toHaveBeenCalledTimes(2);
        });

        // The first send may have been co-signed, and the row has moved on
        // since: the merchant gets the row, not a bare 409.
        it('reads back a replay refused as not awaiting a signature', async () => {
            const refusal = () =>
                coded(
                    409,
                    'not_awaiting_signature',
                    'This subscription is not waiting for a signature.',
                );
            const expired = subscription({
                status: 'expired',
                access: false,
                payment_status: 'none',
                access_until: null,
                confirmed_at: null,
            });
            const { fetch, calls } = mockFetch(
                'hang',
                refusal(),
                json(200, expired),
                'hang',
                refusal(),
                json(200, subscription()),
            );
            const options = { timeout: 1_000 };

            const first = settle(mesub(fetch).subscriptions.submit('sub_1', signed, options));
            await vi.runAllTimersAsync();
            const { error } = await first;

            expect(error).toBeInstanceOf(MesubSubmitError);
            expect(error).toMatchObject({
                status: 409,
                code: 'conflict',
                apiCode: 'not_awaiting_signature',
                retryable: false,
                subscription: expired,
                sends: 2,
            });
            expect(error!.message).toBe(
                'This subscription is not waiting for a signature. The subscription read ' +
                    'back is expired: read it again with retrieve before creating anew.',
            );
            expect(posts(calls)).toEqual([SENT, SENT]);

            // Landed after all: answered.
            const second = settle(mesub(fetch).subscriptions.submit('sub_1', signed, options));
            await vi.runAllTimersAsync();
            expect((await second).value).toEqual({ subscription: subscription() });
        });

        it('throws not awaiting a signature as is when no send was lost', async () => {
            const { fetch } = mockFetch(
                coded(409, 'not_awaiting_signature', 'Not waiting for a signature.'),
            );

            const { error } = await settle(mesub(fetch).subscriptions.submit('sub_1', signed));

            expect(error).not.toBeInstanceOf(MesubSubmitError);
            expect(error).toMatchObject({ status: 409, apiCode: 'not_awaiting_signature' });
            expect(fetch).toHaveBeenCalledTimes(1);
        });

        it('throws a retryable refusal as is when every send got one', async () => {
            const limited = () => coded(429, 'rate_limited', 'Slow down.', true);
            const { fetch } = mockFetch(limited(), limited(), limited());
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));
            await vi.runAllTimersAsync();
            const { error } = await result;

            // Nothing was done: no read back.
            expect(error).not.toBeInstanceOf(MesubSubmitError);
            expect(error).toMatchObject({ status: 429, code: 'rate_limited' });
            expect(fetch).toHaveBeenCalledTimes(3);
        });

        it('throws a return refused while its period turns at once, with when to build again', async () => {
            const turning = coded(
                409,
                'comeback_period_rolling',
                "This subscription's billing period is turning. Ask again in 150 seconds.",
                true,
                { 'Retry-After': '150' },
            );
            const { fetch } = mockFetch(turning);
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));
            await vi.runAllTimersAsync();
            const { error } = await result;

            // The same transaction would not pass after the wait: not sent again.
            expect(error).not.toBeInstanceOf(MesubSubmitError);
            expect(error).toMatchObject({
                status: 409,
                apiCode: 'comeback_period_rolling',
                retryable: true,
                retryAfter: 150_000,
            });
            expect(fetch).toHaveBeenCalledTimes(1);
        });

        it('reads back when that refusal follows a send that got no answer', async () => {
            const turning = coded(409, 'comeback_period_rolling', 'Turning.', true);
            const { fetch } = mockFetch(unavailable(), turning, json(200, pending()));
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));
            await vi.runAllTimersAsync();
            const { error } = await result;

            // The lost send may have been co-signed: the row says, no third send.
            expect(error).toMatchObject({ code: 'unavailable', subscription: pending(), sends: 2 });
        });

        it('reads back when a retryable refusal follows a send that got no answer', async () => {
            const limited = () => coded(429, 'rate_limited', 'Slow down.', true);
            const { fetch } = mockFetch(unavailable(), limited(), limited(), json(200, pending()));
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));
            await vi.runAllTimersAsync();

            const { error } = await result;

            // The last answer's fields, the last send's error as the cause.
            expect(error).toMatchObject({
                status: 429,
                code: 'unavailable',
                apiCode: 'rate_limited',
                retryable: true,
                subscription: pending(),
                sends: 3,
            });
            expect((error!.cause as MesubError).apiCode).toBe('rate_limited');
        });

        it('keeps the last response it got when later sends got none', async () => {
            const { fetch } = mockFetch(unavailable(), 'hang', 'hang', json(200, pending()));
            const result = settle(
                mesub(fetch).subscriptions.submit('sub_1', signed, {
                    timeout: 1_000,
                    budget: 60_000,
                }),
            );
            await vi.runAllTimersAsync();
            const { error } = await result;

            expect(error).toMatchObject({
                status: 503,
                code: 'unavailable',
                apiCode: 'network_unavailable',
                retryAfter: 10_000,
                sends: 3,
            });
            expect(error!.cause).toMatchObject({ status: null, code: 'unavailable' });
            expect(error!.message).toMatch(
                /^Mesub never said what became of the submit, sent 3 times: Mesub did not answer within 1000 ms\. /,
            );
        });
    });

    // A submit never takes longer than its budget plus 10 s: 130 s by default.
    describe('the read back', () => {
        it('gives up 10 s after the budget, retries included', async () => {
            const { fetch } = mockFetch('hang', 'hang', 'hang', 'hang', 'hang');
            const started = Date.now();
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));
            await vi.runAllTimersAsync();
            const { error } = await result;

            expect(error).toMatchObject({ code: 'unavailable', subscription: null, sends: 2 });
            expect(Date.now() - started).toBe(130_000);
        });

        it('waits no Retry-After past those 10 s', async () => {
            const busy = () => coded(503, 'unavailable', 'Busy.', true, { 'retry-after': '30' });
            const { fetch } = mockFetch('hang', 'hang', busy(), json(200, pending()));
            const started = Date.now();
            const result = settle(mesub(fetch).subscriptions.submit('sub_1', signed));
            await vi.runAllTimersAsync();
            const { error } = await result;

            expect(error).toMatchObject({ subscription: null });
            expect(Date.now() - started).toBe(120_000);
            expect(fetch).toHaveBeenCalledTimes(3);
        });
    });

    describe('an abort', () => {
        it('stops a send, with no read back', async () => {
            const controller = new AbortController();
            const { fetch } = mockFetch('hang', json(200, subscription()));
            const result = settle(
                mesub(fetch).subscriptions.submit('sub_1', signed, { signal: controller.signal }),
            );

            controller.abort();
            await vi.runAllTimersAsync();

            expect((await result).error).toMatchObject({ name: 'AbortError' });
            expect(fetch).toHaveBeenCalledTimes(1);
        });

        it('stops the wait before a replay, sending nothing more', async () => {
            const controller = new AbortController();
            const { fetch } = mockFetch(unavailable(), json(201, { subscription: subscription() }));
            const result = settle(
                mesub(fetch).subscriptions.submit('sub_1', signed, { signal: controller.signal }),
            );

            await vi.advanceTimersByTimeAsync(5_000);
            controller.abort();
            await vi.runAllTimersAsync();

            expect((await result).error).toMatchObject({ name: 'AbortError' });
            expect(fetch).toHaveBeenCalledTimes(1);
        });

        it('stops the read back', async () => {
            const controller = new AbortController();
            const { fetch } = mockFetch(json(201, { subscription: { id: 'sub_1' } }), 'hang');
            const result = settle(
                mesub(fetch).subscriptions.submit('sub_1', signed, { signal: controller.signal }),
            );

            await vi.advanceTimersByTimeAsync(0);
            controller.abort();
            await vi.runAllTimersAsync();

            expect((await result).error).toMatchObject({ name: 'AbortError' });
            expect(fetch).toHaveBeenCalledTimes(2);
        });
    });
});

const ACTIONS = ['cancel', 'resume', 'close'] as const;
type Action = (typeof ACTIONS)[number];

/** The method that builds each action's transaction, and the one that confirms it. */
const build = (client: Mesub, action: Action, id = 'sub_1', options = {}) =>
    client.subscriptions[action](id, options);
const confirm = (
    client: Mesub,
    action: Action,
    id = 'sub_1',
    params = { signature: SIGNATURE },
    options = {},
): Promise<ConfirmResult> =>
    ({
        cancel: () => client.subscriptions.confirmCancel(id, params, options),
        resume: () => client.subscriptions.confirmResume(id, params, options),
        close: () => client.subscriptions.confirmClose(id, params, options),
    })[action]();

describe.each(ACTIONS)('subscriptions.%s', (action) => {
    const unsigned: WalletTransaction = {
        transaction: 'AQAAAA==',
        last_valid_block_height: '312345678',
        transaction_expires_at: '2026-10-02T12:00:30.000Z',
    };
    const route = `POST /v1/subscriptions/:id/${action}`;

    it('posts to the subscription with no body, and answers what the wallet signs', async () => {
        const { fetch, calls } = mockFetch(json(201, unsigned));

        await expect(build(mesub(fetch), action)).resolves.toEqual(unsigned);

        expect(calls[0]!.url.href).toBe(`https://api.test/v1/subscriptions/sub_1/${action}`);
        expect(calls[0]!.init.method).toBe('POST');
        expect(calls[0]!.init.body).toBeUndefined();
        expect(new Headers(calls[0]!.init.headers).get('authorization')).toBe('Bearer sk_test');
    });

    // Mesub-io/backend#742: Mesub pays the fee, the wallet only signs.
    it('answers signs_first when Mesub pays the fee, as true, a string or null', async () => {
        const first = { ...unsigned, signs_first: true };
        const worded = { ...unsigned, signs_first: 'wallet' };
        const nulled = { ...unsigned, signs_first: null };
        const { fetch } = mockFetch(json(201, first), json(201, worded), json(201, nulled));
        const client = mesub(fetch);

        await expect(build(client, action)).resolves.toEqual(first);
        await expect(build(client, action)).resolves.toEqual(worded);
        await expect(build(client, action)).resolves.toEqual(nulled);
    });

    it('says what this release can do on the build, and only there', async () => {
        const { fetch, calls } = mockFetch(
            json(201, unsigned),
            json(201, { subscription: subscription() }),
        );
        const client = mesub(fetch);
        const features = (index: number) =>
            new Headers(calls[index]!.init.headers).get('mesub-client-features');

        await build(client, action);
        await confirm(client, action);

        expect(features(0)).toBe('signs-first, trial');
        expect(features(1)).toBeNull();
    });

    // Mesub-io/backend#742, final: who pays the fee and the deposit, and a resume's fee.
    it('answers who pays the fee and the deposit, and the token fee', async () => {
        const sponsored = {
            ...unsigned,
            signs_first: 'wallet',
            fee_paid_by: 'mesub',
            deposit: { paid_by: 'mesub', comes_back_to: 'mesub' },
            token_fee: { amount: '10000', mint: 'Mint', symbol: 'USDC', decimals: 6 },
        };
        const third = {
            ...unsigned,
            fee_paid_by: 'wallet',
            deposit: { paid_by: 'team', comes_back_to: 'team' },
        };
        // Null when Mesub knows no payer: the deposit is promised to no one.
        const unknown = { ...unsigned, fee_paid_by: 'wallet', deposit: null };
        const { fetch } = mockFetch(json(201, sponsored), json(201, third), json(201, unknown));
        const client = mesub(fetch);

        await expect(build(client, action)).resolves.toEqual(sponsored);
        // A holder this release does not name is handed on, as "not the wallet".
        await expect(build(client, action)).resolves.toEqual(third);
        await expect(build(client, action)).resolves.toEqual(unknown);
    });

    it.each([
        [
            'a deposit with no word of who gets it back',
            { deposit: { paid_by: 'mesub' } },
            'deposit.comes_back_to is missing',
        ],
        [
            'a token fee as a number',
            { token_fee: { amount: 1, mint: 'M', symbol: null, decimals: 6 } },
            'token_fee.amount is not a whole number as a string',
        ],
        ['a fee payer that is no string', { fee_paid_by: true }, 'fee_paid_by is not a string'],
    ])('throws unexpected on a build with %s', async (_label, extra, problem) => {
        const { fetch } = mockFetch(json(201, { ...unsigned, ...extra }));

        await expect(build(mesub(fetch), action)).rejects.toMatchObject({
            code: 'unexpected',
            message: `Mesub answered ${route} with an answer this SDK cannot read: ${problem}.`,
        });
    });

    it('refuses an id that could rewrite the path, sending nothing', async () => {
        const { fetch } = mockFetch(json(201, unsigned));

        await expect(build(mesub(fetch), action, 'a/b c')).rejects.toMatchObject({
            status: null,
            code: 'invalid_request',
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('refuses an empty id, sending nothing', async () => {
        const { fetch } = mockFetch();

        await expect(build(mesub(fetch), action, '')).rejects.toMatchObject({
            status: null,
            code: 'invalid_request',
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it.each([
        [401, 'invalid_api_key', 'unauthorized', false],
        [403, 'forbidden', 'forbidden', false],
        [404, 'subscription_not_found', 'not_found', false],
        [409, 'subscription_not_active', 'conflict', false],
        [409, 'subscription_not_cancelled', 'conflict', false],
        [409, 'close_too_early', 'conflict', false],
        [429, 'rate_limited', 'rate_limited', true],
        [503, 'network_unavailable', 'unavailable', true],
    ])('throws a %i %s as %s, never sent again', async (status, apiCode, code, retryable) => {
        const { fetch } = mockFetch(
            coded(status, apiCode, 'Refused.', retryable, { 'retry-after': '7' }),
        );

        const { error } = await settle(build(mesub(fetch), action));

        expect(error).toBeInstanceOf(MesubError);
        expect(error).toMatchObject({ status, code, apiCode, retryable, retryAfter: 7_000 });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('is not sent again after a network error', async () => {
        const { fetch } = mockFetch(new TypeError('fetch failed'), json(201, unsigned));

        const { error } = await settle(build(mesub(fetch), action));

        expect(error).toMatchObject({ status: null, code: 'unavailable' });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("gives up at the client's timeout, and at the call's when it has one", async () => {
        const { fetch } = mockFetch('hang', 'hang');
        const client = mesub(fetch);

        const byDefault = settle(build(client, action));
        await vi.advanceTimersByTimeAsync(4_999);
        expect(fetch).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect((await byDefault).error).toMatchObject({ status: null, code: 'unavailable' });

        const shorter = settle(build(client, action, 'sub_1', { timeout: 1_000 }));
        await vi.advanceTimersByTimeAsync(1_000);
        expect((await shorter).error).toMatchObject({ status: null, code: 'unavailable' });
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('stops on an abort', async () => {
        const controller = new AbortController();
        const { fetch } = mockFetch('hang');
        const result = settle(build(mesub(fetch), action, 'sub_1', { signal: controller.signal }));

        controller.abort();
        await vi.runAllTimersAsync();

        expect((await result).error).toMatchObject({ name: 'AbortError' });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['no transaction', { last_valid_block_height: '1' }, 'transaction is missing'],
        [
            'a block height that is a number',
            { ...unsigned, last_valid_block_height: 312345678 },
            'last_valid_block_height is not a string',
        ],
        [
            'an expiry that is no date',
            { ...unsigned, transaction_expires_at: 30 },
            'transaction_expires_at is not a date or null',
        ],
        ['a list', [], 'the body is not an object'],
        ['a subscription instead', subscription(), 'transaction is missing'],
        [
            'signs_first as a number',
            { ...unsigned, signs_first: 1 },
            'signs_first is not a boolean, a string or null',
        ],
    ])('throws unexpected on an answer with %s', async (_label, body, problem) => {
        const { fetch } = mockFetch(json(201, body));

        await expect(build(mesub(fetch), action)).rejects.toMatchObject({
            status: 201,
            code: 'unexpected',
            message: `Mesub answered ${route} with an answer this SDK cannot read: ${problem}.`,
        });
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});

describe.each([
    ['confirmCancel', 'cancel', subscription({ status: 'cancelled', next_charge_at: null })],
    ['confirmResume', 'resume', subscription()],
    [
        'confirmClose',
        'close',
        subscription({ status: 'ended', end_reason: 'closed', access: false, access_until: null }),
    ],
] as const)('subscriptions.%s', (_method, action, settled) => {
    const route = `POST /v1/subscriptions/:id/${action}/confirm`;

    it("posts the wallet's signature, and answers what settled", async () => {
        const { fetch, calls } = mockFetch(json(201, { subscription: settled }));

        await expect(confirm(mesub(fetch), action)).resolves.toEqual({ subscription: settled });

        expect(calls[0]!.url.href).toBe(
            `https://api.test/v1/subscriptions/sub_1/${action}/confirm`,
        );
        expect(calls[0]!.init.method).toBe('POST');
        expect(calls[0]!.init.body).toBe(`{"signature":"${SIGNATURE}"}`);
    });

    it('sends nothing but the signature', async () => {
        const { fetch, calls } = mockFetch(json(201, { subscription: settled }));
        const params = { signature: SIGNATURE, wallet: WALLET };

        await confirm(mesub(fetch), action, 'sub_1', params);

        expect(calls[0]!.init.body).toBe(`{"signature":"${SIGNATURE}"}`);
    });

    it("answers the subscription as it was, with Mesub's reason, when nothing landed", async () => {
        const body = {
            subscription: subscription(),
            reason: 'The transaction failed on chain.',
            reason_code: 'transaction_failed',
        };
        const { fetch } = mockFetch(json(201, body));

        await expect(confirm(mesub(fetch), action)).resolves.toEqual(body);
    });

    // reason_code since Mesub-io/backend#470: an older back sends reason alone,
    // and a code newer than this release is handed on.
    it('takes a reason without a code, and a code this release does not know', async () => {
        const older = { subscription: subscription(), reason: 'The transaction failed on chain.' };
        const newer = { ...older, reason_code: 'chain_on_fire' };
        const { fetch } = mockFetch(json(201, older), json(201, newer));
        const client = mesub(fetch);

        await expect(confirm(client, action)).resolves.toEqual(older);
        await expect(confirm(client, action)).resolves.toEqual(newer);
    });

    it('refuses an id that could rewrite the path, and an empty one', async () => {
        const { fetch } = mockFetch(json(201, { subscription: settled }));
        const client = mesub(fetch);

        await expect(confirm(client, action, 'a/b')).rejects.toMatchObject({
            code: 'invalid_request',
        });
        await expect(confirm(client, action, '')).rejects.toMatchObject({
            code: 'invalid_request',
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it.each([
        [400, 'nothing_to_confirm', 'invalid_request', false],
        [401, 'invalid_api_key', 'unauthorized', false],
        [403, 'forbidden', 'forbidden', false],
        [404, 'subscription_not_found', 'not_found', false],
        [409, 'subscription_not_active', 'conflict', false],
        [429, 'rate_limited', 'rate_limited', true],
        [503, 'network_unavailable', 'unavailable', true],
    ])('throws a %i %s as %s, never sent again', async (status, apiCode, code, retryable) => {
        const { fetch } = mockFetch(
            coded(status, apiCode, 'Refused.', retryable, { 'retry-after': '10' }),
        );

        const { error } = await settle(confirm(mesub(fetch), action));

        expect(error).toBeInstanceOf(MesubError);
        expect(error).not.toBeInstanceOf(MesubSubmitError);
        expect(error).toMatchObject({ status, code, apiCode, retryable, retryAfter: 10_000 });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('waits 90 s for the chain by default, and is not sent again', async () => {
        const { fetch } = mockFetch('hang', json(201, { subscription: settled }));
        const result = settle(confirm(mesub(fetch), action));

        await vi.advanceTimersByTimeAsync(89_999);
        expect(fetch).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);

        expect((await result).error).toMatchObject({ status: null, code: 'unavailable' });
        await vi.runAllTimersAsync();
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('takes a timeout of the call', async () => {
        const { fetch } = mockFetch('hang');
        const result = settle(
            confirm(mesub(fetch), action, 'sub_1', { signature: SIGNATURE }, { timeout: 2_000 }),
        );

        await vi.advanceTimersByTimeAsync(2_000);

        expect((await result).error).toMatchObject({ status: null, code: 'unavailable' });
    });

    it('stops on an abort', async () => {
        const controller = new AbortController();
        const { fetch } = mockFetch('hang');
        const result = settle(
            confirm(
                mesub(fetch),
                action,
                'sub_1',
                { signature: SIGNATURE },
                { signal: controller.signal },
            ),
        );

        controller.abort();
        await vi.runAllTimersAsync();

        expect((await result).error).toMatchObject({ name: 'AbortError' });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['no subscription', {}, 'subscription is missing'],
        ['a bare subscription', settled, 'subscription is missing'],
        [
            'a subscription without a wallet',
            { subscription: { ...settled, wallet: undefined } },
            'subscription.wallet is missing',
        ],
        [
            'a reason that is not a string',
            { subscription: settled, reason: 3 },
            'reason is not a string',
        ],
        [
            'a reason code that is not a string',
            { subscription: settled, reason: 'Nothing landed.', reason_code: 3 },
            'reason_code is not a string',
        ],
    ])('throws unexpected on an answer with %s', async (_label, body, problem) => {
        const { fetch } = mockFetch(json(201, body));

        await expect(confirm(mesub(fetch), action)).rejects.toMatchObject({
            status: 201,
            code: 'unexpected',
            message: `Mesub answered ${route} with an answer this SDK cannot read: ${problem}.`,
        });
        // Not read back, unlike a submit: the same confirm can be sent again.
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('reads a missing paused and end_reason as false and null', async () => {
        const { paused: _paused, end_reason: _reason, ...older } = subscription();
        const { fetch } = mockFetch(json(201, { subscription: older }));

        const result = await confirm(mesub(fetch), action);

        expect(result.subscription).toMatchObject({ paused: false, end_reason: null });
    });
});

/** The method that submits each action's transaction, signed only (Mesub-io/backend#742). */
const submitSigned = (
    client: Mesub,
    action: Action,
    id = 'sub_1',
    params = { transaction: SIGNED },
    options = {},
): Promise<ConfirmResult> =>
    ({
        cancel: () => client.subscriptions.submitCancel(id, params, options),
        resume: () => client.subscriptions.submitResume(id, params, options),
        close: () => client.subscriptions.submitClose(id, params, options),
    })[action]();

describe.each([
    ['submitCancel', 'cancel', subscription({ status: 'cancelled', next_charge_at: null })],
    ['submitResume', 'resume', subscription()],
    [
        'submitClose',
        'close',
        subscription({ status: 'ended', end_reason: 'closed', access: false, access_until: null }),
    ],
] as const)('subscriptions.%s', (_method, action, settled) => {
    const route = `POST /v1/subscriptions/:id/${action}/submit`;

    it('posts the signed transaction, and answers what settled', async () => {
        const { fetch, calls } = mockFetch(json(201, { subscription: settled }));

        await expect(submitSigned(mesub(fetch), action)).resolves.toEqual({
            subscription: settled,
        });

        expect(calls[0]!.url.href).toBe(`https://api.test/v1/subscriptions/sub_1/${action}/submit`);
        expect(calls[0]!.init.method).toBe('POST');
        expect(calls[0]!.init.body).toBe(`{"transaction":"${SIGNED}"}`);
    });

    it('sends nothing but the transaction', async () => {
        const { fetch, calls } = mockFetch(json(201, { subscription: settled }));
        const params = { transaction: SIGNED, signature: SIGNATURE };

        await submitSigned(mesub(fetch), action, 'sub_1', params);

        expect(calls[0]!.init.body).toBe(`{"transaction":"${SIGNED}"}`);
    });

    it("answers the subscription as it was, with Mesub's reason, when nothing settled", async () => {
        const body = {
            subscription: subscription(),
            reason: 'The subscription changed while the transaction was sent.',
            reason_code: 'subscription_changed',
        };
        const { fetch } = mockFetch(json(201, body));

        await expect(submitSigned(mesub(fetch), action)).resolves.toEqual(body);
    });

    it('refuses an id that could rewrite the path, and an empty one', async () => {
        const { fetch } = mockFetch(json(201, { subscription: settled }));
        const client = mesub(fetch);

        await expect(submitSigned(client, action, 'a/b')).rejects.toMatchObject({
            code: 'invalid_request',
        });
        await expect(submitSigned(client, action, '')).rejects.toMatchObject({
            code: 'invalid_request',
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it.each([
        [400, 'not_our_transaction', 'invalid_request', false],
        [400, 'sponsor_refused', 'invalid_request', false],
        [409, 'transaction_used', 'conflict', false],
        [409, 'transaction_expired', 'conflict', false],
        [409, 'submit_in_progress', 'conflict', true],
        [429, 'sponsor_attempts_reached', 'rate_limited', true],
        [429, 'sponsor_failures_reached', 'rate_limited', true],
        [503, 'sponsor_unavailable', 'unavailable', true],
        [503, 'network_unavailable', 'unavailable', true],
    ])('throws a %i %s as %s, never sent again', async (status, apiCode, code, retryable) => {
        const { fetch } = mockFetch(
            coded(status, apiCode, 'Refused.', retryable, { 'retry-after': '10' }),
        );

        const { error } = await settle(submitSigned(mesub(fetch), action));

        expect(error).toBeInstanceOf(MesubError);
        expect(error).not.toBeInstanceOf(MesubSubmitError);
        expect(error).toMatchObject({ status, code, apiCode, retryable, retryAfter: 10_000 });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('waits 90 s for the chain by default, and is not sent again', async () => {
        const { fetch } = mockFetch('hang', json(201, { subscription: settled }));
        const result = settle(submitSigned(mesub(fetch), action));

        await vi.advanceTimersByTimeAsync(89_999);
        expect(fetch).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);

        expect((await result).error).toMatchObject({ status: null, code: 'unavailable' });
        await vi.runAllTimersAsync();
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('throws unexpected on an answer it cannot read', async () => {
        const { fetch } = mockFetch(json(201, settled));

        await expect(submitSigned(mesub(fetch), action)).rejects.toMatchObject({
            status: 201,
            code: 'unexpected',
            message: `Mesub answered ${route} with an answer this SDK cannot read: subscription is missing.`,
        });
    });
});

// Pay now (Mesub-io/backend#354): no transaction, the outcome comes with the pull.
describe('subscriptions.retry', () => {
    it('posts once and answers the subscription, still late', async () => {
        const late = subscription({ status: 'unpaid', payment_status: 'late', access: false });
        const { fetch, calls } = mockFetch(json(202, late));

        await expect(mesub(fetch).subscriptions.retry('sub_1')).resolves.toEqual(late);
        expect(calls[0]!.init.method).toBe('POST');
        expect(calls[0]!.url.href).toBe('https://api.test/v1/subscriptions/sub_1/retry');
    });

    it('names its own route and status on an answer it cannot read', async () => {
        const { fetch } = mockFetch(json(202, { id: 'sub_1' }));

        await expect(mesub(fetch).subscriptions.retry('sub_1')).rejects.toMatchObject({
            status: 202,
            code: 'unexpected',
            message:
                'Mesub answered POST /v1/subscriptions/:id/retry with an answer this SDK cannot read: status is missing.',
        });
    });

    // A second send is a second retry: on Free, one of three.
    it.each([
        [409, 'retry_too_soon', true],
        [409, 'pull_running', true],
        [429, 'rate_limited', true],
        [503, 'unavailable', true],
    ])('never sends again after a %s %s', async (status, code, retryable) => {
        const { fetch } = mockFetch(
            json(status, { statusCode: status, message: 'No.', code, retryable }),
            json(202, subscription()),
        );

        await expect(mesub(fetch).subscriptions.retry('sub_1')).rejects.toMatchObject({
            status,
            apiCode: code,
        });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['unavailable', '20', 20_000],
        ['network_unavailable', '10', 10_000],
    ])('hands back the Retry-After of a 503 %s', async (code, header, wait) => {
        const { fetch } = mockFetch(coded(503, code, 'Not now.', true, { 'retry-after': header }));

        await expect(mesub(fetch).subscriptions.retry('sub_1')).rejects.toMatchObject({
            status: 503,
            apiCode: code,
            retryable: true,
            retryAfter: wait,
        });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("carries Mesub's reason when paying cannot succeed", async () => {
        const { fetch } = mockFetch(
            json(409, {
                statusCode: 409,
                message:
                    'You need 9.99 USDC to pay the missed period, and this wallet holds 1 USDC.',
                code: 'insufficient_balance',
                retryable: false,
            }),
        );

        await expect(mesub(fetch).subscriptions.retry('sub_1')).rejects.toMatchObject({
            code: 'conflict',
            apiCode: 'insufficient_balance',
            retryable: false,
        });
    });
});

describe('subscriptions.retrieve', () => {
    it('gets one subscription by id', async () => {
        const expired = subscription({ status: 'expired', access: false, access_until: null });
        const { fetch, calls } = mockFetch(json(200, expired));

        await expect(mesub(fetch).subscriptions.retrieve('sub_1')).resolves.toEqual(expired);
        expect(calls[0]!.init.method).toBe('GET');
        expect(calls[0]!.url.href).toBe('https://api.test/v1/subscriptions/sub_1');
    });

    // Mesub-io/backend#742: who paid the deposit, null before the confirmation.
    it('reads who paid the deposit, null before the confirmation, and absent from an older back', async () => {
        const paid = subscription({ deposit: { paid_by: 'mesub', comes_back_to: 'mesub' } });
        const unconfirmed = subscription({ deposit: null });
        const { fetch } = mockFetch(
            json(200, paid),
            json(200, unconfirmed),
            json(200, subscription()),
            json(200, subscription({ deposit: { paid_by: 'mesub' } as never })),
        );
        const client = mesub(fetch);

        await expect(client.subscriptions.retrieve('sub_1')).resolves.toEqual(paid);
        await expect(client.subscriptions.retrieve('sub_1')).resolves.toEqual(unconfirmed);
        await expect(client.subscriptions.retrieve('sub_1')).resolves.not.toHaveProperty('deposit');
        await expect(client.subscriptions.retrieve('sub_1')).rejects.toMatchObject({
            code: 'unexpected',
            message: expect.stringContaining('deposit.comes_back_to is missing'),
        });
    });

    it("carries Mesub's code on an unknown id", async () => {
        const { fetch } = mockFetch(
            json(404, {
                statusCode: 404,
                error: 'Not Found',
                message: 'No subscription of yours under that id.',
                code: 'subscription_not_found',
                retryable: false,
            }),
        );

        await expect(mesub(fetch).subscriptions.retrieve('nope')).rejects.toMatchObject({
            status: 404,
            code: 'not_found',
            apiCode: 'subscription_not_found',
            retryable: false,
        });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('reads a missing retry_deadline as null, from a back that predates it', async () => {
        const { retry_deadline: _, ...older } = subscription();
        const { fetch } = mockFetch(
            json(200, older),
            json(200, { data: [older], has_more: false }),
        );
        const client = mesub(fetch);

        await expect(client.subscriptions.retrieve('sub_1')).resolves.toEqual(subscription());
        await expect(client.subscriptions.list({ wallet: WALLET })).resolves.toEqual({
            data: [subscription()],
            has_more: false,
        });
    });

    // Served since Mesub-io/backend#398: a back from before still answers.
    it('reads missing blocked fields as null, from a back that predates them', async () => {
        const { blocked_since: _, blocked_reason: __, ...older } = subscription();
        const { fetch } = mockFetch(
            json(200, older),
            json(200, { data: [older], has_more: false }),
        );
        const client = mesub(fetch);

        await expect(client.subscriptions.retrieve('sub_1')).resolves.toEqual(subscription());
        await expect(client.subscriptions.list({ wallet: WALLET })).resolves.toEqual({
            data: [subscription()],
            has_more: false,
        });
    });

    // Served since Mesub-io/backend#402: a back from before still answers.
    it('reads missing stop_reason, closable and closable_from, from a back that predates them', async () => {
        const {
            stop_reason: _,
            closable: __,
            closable_from: ___,
            ...older
        } = subscription({ closable: false });
        const { fetch } = mockFetch(json(200, older));

        await expect(mesub(fetch).subscriptions.retrieve('sub_1')).resolves.toEqual(
            subscription({ stop_reason: null, closable: false, closable_from: null }),
        );
    });

    it('hands on a stop reason newer than this release, and refuses a closable that is not a boolean', async () => {
        const newer = subscription({
            status: 'stopped',
            access: false,
            stop_reason: 'plan_owner_said_so' as never,
        });
        const { fetch } = mockFetch(
            json(200, newer),
            json(200, subscription({ closable: 'yes' as never })),
        );
        const client = mesub(fetch);

        await expect(client.subscriptions.retrieve('sub_1')).resolves.toEqual(newer);
        await expect(client.subscriptions.retrieve('sub_1')).rejects.toMatchObject({
            code: 'unexpected',
            message: expect.stringContaining('closable is not a boolean'),
        });
    });

    it.each([
        'mesub',
        'puller_not_allowed',
        'receiver_not_allowed',
        'receiver_account_missing',
        'receiver_account_frozen',
        'receiver_account_needs_memo',
        'receiver_account_confidential_only',
        'mint_gone',
        'mint_paused',
        'mint_transfer_hook',
        'not_known_yet',
    ])('hands back a subscription blocked by %s, its status unmoved', async (blocked_reason) => {
        const blocked = subscription({
            blocked_since: '2026-10-04T08:00:00.000Z',
            blocked_reason: blocked_reason as never,
        });
        const { fetch } = mockFetch(json(200, blocked));

        await expect(mesub(fetch).subscriptions.retrieve('sub_1')).resolves.toEqual(blocked);
    });

    // Served since Mesub-io/backend#236: a back from before still answers.
    it('reads a missing paused as false and a missing end_reason as null', async () => {
        const { paused: _, end_reason: __, ...older } = subscription();
        const { fetch } = mockFetch(
            json(200, older),
            json(200, { data: [older], has_more: false }),
            json(201, { subscription: older }),
        );
        const client = mesub(fetch);

        await expect(client.subscriptions.retrieve('sub_1')).resolves.toEqual(subscription());
        await expect(client.subscriptions.list({ wallet: WALLET })).resolves.toEqual({
            data: [subscription()],
            has_more: false,
        });
        await expect(
            client.subscriptions.submit('sub_1', {
                transaction: 'dHg=',
                terms_signature: SIGNATURE,
            }),
        ).resolves.toEqual({ subscription: subscription() });
    });

    it.each([
        'cancelled',
        'plan_removed',
        'plan_replaced',
        'plan_ended',
        'closed_elsewhere',
        'authority_closed',
        'closed',
    ] as const)('takes an ended subscription whose end_reason is %s', async (end_reason) => {
        const ended = subscription({
            status: 'ended',
            end_reason,
            access: false,
            payment_status: 'none',
            access_until: null,
            next_charge_at: null,
        });
        const { fetch } = mockFetch(
            json(200, ended),
            json(200, { data: [ended], has_more: false }),
        );
        const client = mesub(fetch);

        await expect(client.subscriptions.retrieve('sub_1')).resolves.toEqual(ended);
        await expect(client.subscriptions.list({ wallet: WALLET })).resolves.toEqual({
            data: [ended],
            has_more: false,
        });
    });

    // A plan with an end (Mesub-io/backend#362): no pull is dated once the
    // end leaves none to run, and for minutes past it the status still runs.
    it.each([
        ['in its last period', subscription({ next_charge_at: null })],
        [
            'late with no retry ahead',
            subscription({
                status: 'unpaid',
                payment_status: 'late',
                late_reason: 'insufficient_balance',
                next_charge_at: null,
                next_retry_at: null,
                next_retry_number: null,
                retries_allowed: null,
            }),
        ],
        [
            'past the end and not ended yet',
            subscription({ access: false, access_until: null, next_charge_at: null }),
        ],
    ])('takes a subscription %s', async (_label, held) => {
        const { fetch } = mockFetch(json(200, held));

        await expect(mesub(fetch).subscriptions.retrieve('sub_1')).resolves.toEqual(held);
    });

    it('takes an end_reason it does not know, and an ended one with none', async () => {
        const unknown = subscription({
            status: 'ended',
            access: false,
            end_reason: 'merchant_refunded' as ServerSubscription['end_reason'],
        });
        const unrecorded = subscription({ status: 'ended', access: false, end_reason: null });
        const { fetch } = mockFetch(json(200, unknown), json(200, unrecorded));
        const client = mesub(fetch);

        await expect(client.subscriptions.retrieve('sub_1')).resolves.toEqual(unknown);
        await expect(client.subscriptions.retrieve('sub_2')).resolves.toEqual(unrecorded);
    });

    it.each(['active', 'unpaid', 'cancelled'] as const)(
        'takes a paused %s subscription, its status unchanged',
        async (status) => {
            const parked = subscription({
                status,
                paused: true,
                payment_status: 'none',
                next_charge_at: null,
            });
            const { fetch } = mockFetch(json(200, parked));

            await expect(mesub(fetch).subscriptions.retrieve('sub_1')).resolves.toEqual(parked);
        },
    );

    it('reads missing retry numbers as null, from a back that predates them', async () => {
        const { next_retry_number: _, retries_allowed: __, ...older } = subscription();
        const { fetch } = mockFetch(json(200, older));

        await expect(mesub(fetch).subscriptions.retrieve('sub_1')).resolves.toEqual(subscription());
    });

    it('takes the retry that comes next on a late one', async () => {
        const late = subscription({
            status: 'unpaid',
            payment_status: 'late',
            next_charge_at: null,
            next_retry_at: '2026-11-02T12:00:00.000Z',
            next_retry_number: 2,
            retries_allowed: 3,
        });
        const { fetch } = mockFetch(json(200, late));

        await expect(mesub(fetch).subscriptions.retrieve('sub_1')).resolves.toEqual(late);
    });

    it('takes a superseded subscription and its retry deadline', async () => {
        const superseded = subscription({
            status: 'superseded',
            access: false,
            payment_status: 'none',
            access_until: null,
            retry_deadline: '2026-10-30T11:58:00.000Z',
        });
        const { fetch } = mockFetch(json(200, superseded));

        await expect(mesub(fetch).subscriptions.retrieve('sub_1')).resolves.toEqual(superseded);
    });

    it.each([
        ['no created_at', { ...subscription(), created_at: undefined }, 'created_at is missing'],
        [
            'a retry_deadline that is not a date',
            subscription({ retry_deadline: 'soon' }),
            'retry_deadline is not a date or null',
        ],
        [
            'a retry number that is not one',
            subscription({ next_retry_number: '2' as never }),
            'next_retry_number is not a whole number or null',
        ],
        [
            'a fraction of a retry',
            subscription({ retries_allowed: 1.5 }),
            'retries_allowed is not a whole number or null',
        ],
        [
            'a blocked_since that is not a date',
            subscription({ blocked_since: 'a while' }),
            'blocked_since is not a date or null',
        ],
        [
            'a blocked_reason that is not a string',
            subscription({ blocked_reason: true as never }),
            'blocked_reason is not a string or null',
        ],
        ['access as a string', subscription({ access: 'yes' as never }), 'access is not a boolean'],
        ['paused as a string', subscription({ paused: 'no' as never }), 'paused is not a boolean'],
        ['paused as null', subscription({ paused: null as never }), 'paused is not a boolean'],
        [
            'an end_reason that is not a string',
            subscription({ end_reason: 7 as never }),
            'end_reason is not a string or null',
        ],
        [
            'a date that is not one',
            subscription({ access_until: 'soon' }),
            'access_until is not a date or null',
        ],
        ['a list', [subscription()], 'the body is not an object'],
    ])('throws unexpected on an answer with %s', async (_label, body, problem) => {
        const { fetch } = mockFetch(json(200, body));

        await expect(mesub(fetch).subscriptions.retrieve('sub_1')).rejects.toMatchObject({
            status: 200,
            code: 'unexpected',
            message: `Mesub answered GET /v1/subscriptions/:id with an answer this SDK cannot read: ${problem}.`,
        });
    });

    it.each(['', undefined as unknown as string])(
        'refuses an empty id, calling nothing',
        async (id) => {
            const { fetch } = mockFetch();

            await expect(mesub(fetch).subscriptions.retrieve(id)).rejects.toMatchObject({
                code: 'invalid_request',
                message: 'A subscription id is required.',
            });
            expect(fetch).not.toHaveBeenCalled();
        },
    );
});

describe('subscriptions.list', () => {
    it('asks by the customer, plan, limit and cursor given', async () => {
        const page = { data: [subscription()], has_more: false };
        const { fetch, calls } = mockFetch(json(200, page));

        const answer = await mesub(fetch).subscriptions.list({
            external_id: 'cus_42',
            plan: 'pro',
            limit: 50,
            starting_after: 'sub_0',
        });

        expect(answer).toEqual(page);
        expect(calls[0]!.url.pathname).toBe('/v1/subscriptions');
        expect(calls[0]!.url.search).toBe(
            '?external_id=cus_42&plan=pro&limit=50&starting_after=sub_0',
        );
    });

    it('leaves out what was not given', async () => {
        const { fetch, calls } = mockFetch(json(200, { data: [], has_more: false }));

        await mesub(fetch).subscriptions.list({ email: 'a@b.co' });

        expect(calls[0]!.url.search).toBe('?email=a%40b.co');
    });

    it('walks every page with listAll', async () => {
        const { fetch, calls } = mockFetch(
            json(200, {
                data: [subscription({ id: 's3' }), subscription({ id: 's2' })],
                has_more: true,
            }),
            json(200, { data: [subscription({ id: 's1' })], has_more: false }),
        );

        const ids: string[] = [];
        for await (const row of mesub(fetch).subscriptions.listAll({ wallet: WALLET, limit: 2 })) {
            ids.push(row.id);
        }

        expect(ids).toEqual(['s3', 's2', 's1']);
        expect(calls[0]!.url.searchParams.has('starting_after')).toBe(false);
        expect(calls[1]!.url.searchParams.get('starting_after')).toBe('s2');
        expect(calls[1]!.url.searchParams.get('limit')).toBe('2');
    });

    it('asks for no page beyond what was used', async () => {
        const { fetch } = mockFetch(
            json(200, { data: [subscription({ id: 's2' })], has_more: true }),
            json(200, { data: [subscription({ id: 's1' })], has_more: false }),
        );

        for await (const row of mesub(fetch).subscriptions.listAll({ wallet: WALLET })) {
            expect(row.id).toBe('s2');
            break;
        }

        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('names the customer as access does, normalised the same way', async () => {
        const { fetch, calls } = mockFetch(
            json(200, { data: [], has_more: false }),
            json(200, { data: [], has_more: false }),
        );

        await mesub(fetch).subscriptions.list({ email: ' Ada@Example.com ' });
        await mesub(fetch).subscriptions.list({ external_id: ' cus_42 ', plan: 'pro' });

        expect(calls[0]!.url.search).toBe('?email=ada%40example.com');
        expect(calls[1]!.url.search).toBe('?external_id=cus_42&plan=pro');
    });

    it.each([
        ['no customer', { plan: 'pro' }],
        ['two customers', { wallet: WALLET, email: 'a@b.co' }],
        ['a wallet that is not a string', { wallet: 42 }],
    ])('throws a TypeError on %s, calling nothing', async (_label, params) => {
        const { fetch } = mockFetch();

        await expect(
            mesub(fetch).subscriptions.list(params as unknown as ListParams),
        ).rejects.toBeInstanceOf(TypeError);
        expect(fetch).not.toHaveBeenCalled();
    });

    it.each([
        ['no has_more', { data: [] }, 'has_more is missing'],
        ['data that is not a list', { data: {}, has_more: false }, 'data is not a list'],
        [
            'a subscription without an id',
            { data: [subscription(), { ...subscription(), id: undefined }], has_more: false },
            'data[1].id is missing',
        ],
    ])('throws unexpected on a page with %s', async (_label, body, problem) => {
        const { fetch } = mockFetch(json(200, body));

        await expect(mesub(fetch).subscriptions.list({ wallet: WALLET })).rejects.toMatchObject({
            status: 200,
            code: 'unexpected',
            message: `Mesub answered GET /v1/subscriptions with an answer this SDK cannot read: ${problem}.`,
        });
    });

    it('stops on an empty page that says has_more', async () => {
        const { fetch } = mockFetch(json(200, { data: [], has_more: true }));

        const rows = [];
        for await (const row of mesub(fetch).subscriptions.listAll({ wallet: WALLET })) {
            rows.push(row);
        }

        expect(rows).toEqual([]);
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});

// Right after a submit lands, a cached no must not keep the subscriber out (#33).
describe('subscriptions.attempts', () => {
    function attempt(overrides: Partial<SubscriptionAttempt> = {}): SubscriptionAttempt {
        return {
            id: 'att_1',
            attempted_at: '2026-10-02T12:00:03.000Z',
            outcome: 'paid',
            reason: null,
            amount: '9990000',
            amount_usd: '9.99',
            amount_received: '9990000',
            signature: SIGNATURE,
            retry: false,
            retry_number: null,
            retries_allowed: null,
            period_start: '2026-10-02T12:00:00.000Z',
            ...overrides,
        };
    }

    const page = (data: unknown[] = [attempt()], has_more = false) => ({
        data,
        has_more,
        paid: { count: 3, amount: '29970000' },
    });

    it('asks for that subscription, with the limit and cursor given', async () => {
        const { fetch, calls } = mockFetch(json(200, page()));

        const answer = await mesub(fetch).subscriptions.attempts('sub_1', {
            limit: 50,
            starting_after: 'att_0',
        });

        expect(answer).toEqual(page());
        expect(calls[0]!.init.method ?? 'GET').toBe('GET');
        expect(calls[0]!.url.pathname).toBe('/v1/subscriptions/sub_1/attempts');
        expect(calls[0]!.url.search).toBe('?limit=50&starting_after=att_0');
    });

    it('leaves out what was not given', async () => {
        const { fetch, calls } = mockFetch(json(200, page([])));

        await mesub(fetch).subscriptions.attempts('sub_1');

        expect(calls[0]!.url.pathname).toBe('/v1/subscriptions/sub_1/attempts');
        expect(calls[0]!.url.search).toBe('');
    });

    it('refuses an empty id before asking', async () => {
        const { fetch } = mockFetch();

        await expect(mesub(fetch).subscriptions.attempts('')).rejects.toMatchObject({
            code: 'invalid_request',
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('takes a retry with its number, and the second retry of three', async () => {
        const retried = attempt({ retry: true, retry_number: 2, retries_allowed: 3 });
        const { fetch } = mockFetch(json(200, page([retried])));

        const { data } = await mesub(fetch).subscriptions.attempts('sub_1');

        expect(data).toEqual([retried]);
    });

    it('reads missing retry numbers as null, from a back that does not serve them', async () => {
        const { retry_number: _, retries_allowed: __, ...older } = attempt({ retry: true });
        const { fetch } = mockFetch(json(200, page([older])));

        const { data } = await mesub(fetch).subscriptions.attempts('sub_1');

        expect(data).toEqual([attempt({ retry: true })]);
    });

    it('reads a missing dollar value as null, from a back that does not serve it', async () => {
        const { amount_usd: _, ...older } = attempt();
        const { fetch } = mockFetch(json(200, page([older])));

        const { data } = await mesub(fetch).subscriptions.attempts('sub_1');

        expect(data).toEqual([attempt({ amount_usd: null })]);
    });

    it('takes an attempt not priced yet, and one priced', async () => {
        const attempts = [
            attempt({ amount_usd: null }),
            attempt({ id: 'att_2', amount_usd: '0.41' }),
        ];
        const { fetch } = mockFetch(json(200, page(attempts)));

        const { data } = await mesub(fetch).subscriptions.attempts('sub_1');

        expect(data).toEqual(attempts);
    });

    it('hands back an outcome and a field newer than this release', async () => {
        const newer = { ...attempt({ outcome: 'REFUNDED' as never }), refunded_at: 'later' };
        const body = { ...page([newer]), total_refunded: '1' };
        const { fetch } = mockFetch(json(200, body));

        await expect(mesub(fetch).subscriptions.attempts('sub_1')).resolves.toEqual(body);
    });

    it('takes an attempt with no period, no signature and a reason', async () => {
        const blocked = attempt({
            outcome: 'blocked',
            reason: 'solana_7050005',
            signature: null,
            period_start: null,
        });
        const { fetch } = mockFetch(json(200, page([blocked])));

        await expect(mesub(fetch).subscriptions.attempts('sub_1')).resolves.toEqual(
            page([blocked]),
        );
    });

    it('keeps a total past what a number holds as the string it came as', async () => {
        const body = {
            data: [],
            has_more: false,
            paid: { count: 2, amount: '36893488147419103230' },
        };
        const { fetch } = mockFetch(json(200, body));

        const { paid } = await mesub(fetch).subscriptions.attempts('sub_1');

        expect(paid).toEqual({ count: 2, amount: '36893488147419103230' });
    });

    it.each([
        ['no paid', { data: [], has_more: false }, 'paid is missing'],
        ['no has_more', { data: [], paid: { count: 0, amount: '0' } }, 'has_more is missing'],
        ['data that is no list', { ...page(), data: {} }, 'data is not a list'],
        [
            'a total as a number',
            { ...page(), paid: { count: 1, amount: 9990000 } },
            'paid.amount is not a whole number as a string',
        ],
        [
            'a total with a fraction',
            { ...page(), paid: { count: 1, amount: '9.99' } },
            'paid.amount is not a whole number as a string',
        ],
        [
            'a count that is not one',
            { ...page(), paid: { count: '1', amount: '1' } },
            'paid.count is not a whole number',
        ],
        ['an attempt with no id', page([{ ...attempt(), id: undefined }]), 'data[0].id is missing'],
        [
            'an attempt with no retry',
            page([{ ...attempt(), retry: undefined }]),
            'data[0].retry is missing',
        ],
        [
            'a dollar value that is a number',
            page([attempt({ amount_usd: 9.99 as never })]),
            'data[0].amount_usd is not a string or null',
        ],
        [
            'a retry number that is not one',
            page([attempt({ retry_number: 'two' as never })]),
            'data[0].retry_number is not a whole number or null',
        ],
        [
            'a date that is not one',
            page([attempt({ attempted_at: 'yesterday' })]),
            'data[0].attempted_at is not a date',
        ],
        [
            'a period that is not a date',
            page([attempt(), attempt({ period_start: 'soon' })]),
            'data[1].period_start is not a date or null',
        ],
        ['a list', [attempt()], 'the body is not an object'],
    ])('throws unexpected on an answer with %s', async (_label, body, problem) => {
        const { fetch } = mockFetch(json(200, body));

        await expect(mesub(fetch).subscriptions.attempts('sub_1')).rejects.toMatchObject({
            status: 200,
            code: 'unexpected',
            message: expect.stringContaining(problem),
        });
    });

    it('tells a Mesub without the route from a subscription it does not hold', async () => {
        const { fetch } = mockFetch(
            coded(404, 'not_found', 'Cannot GET /v1/subscriptions/sub_1/attempts'),
            coded(404, 'subscription_not_found', 'No subscription of yours under that id.'),
        );
        const client = mesub(fetch);

        await expect(client.subscriptions.attempts('sub_1')).rejects.toMatchObject({
            status: 404,
            code: 'not_found',
            apiCode: null,
            message: 'This Mesub does not serve GET /v1/subscriptions/:id/attempts yet.',
        });
        await expect(client.subscriptions.attempts('sub_1')).rejects.toMatchObject({
            status: 404,
            code: 'not_found',
            apiCode: 'subscription_not_found',
        });
    });

    it("leaves a 404 that is not Mesub's as the wrong baseUrl it is", async () => {
        const { fetch } = mockFetch(new Response('<html>Not Found</html>', { status: 404 }));

        await expect(mesub(fetch).subscriptions.attempts('sub_1')).rejects.toMatchObject({
            status: 404,
            code: 'unexpected',
            message: expect.stringContaining('baseUrl'),
        });
    });

    it('walks every page with allAttempts, from the last id of each', async () => {
        const { fetch, calls } = mockFetch(
            json(200, page([attempt({ id: 'a3' }), attempt({ id: 'a2' })], true)),
            json(200, page([attempt({ id: 'a1' })])),
        );

        const ids: string[] = [];
        for await (const each of mesub(fetch).subscriptions.allAttempts('sub_1', { limit: 2 })) {
            ids.push(each.id);
        }

        expect(ids).toEqual(['a3', 'a2', 'a1']);
        expect(calls.map((call) => call.url.search)).toEqual([
            '?limit=2',
            '?limit=2&starting_after=a2',
        ]);
    });

    it('stops walking on a page that says more follows and holds nothing', async () => {
        const { fetch } = mockFetch(json(200, page([], true)));

        const ids: string[] = [];
        for await (const each of mesub(fetch).subscriptions.allAttempts('sub_1')) ids.push(each.id);

        expect(ids).toEqual([]);
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});

describe('the access cache once a subscription lands', () => {
    const signed = { transaction: 'AQAAAA==', terms_signature: SIGNATURE };

    function access(over: Partial<AccessAnswer> = {}): AccessAnswer {
        return {
            wallet: WALLET,
            plan: 'pro',
            subscription_id: null,
            access: false,
            status: 'none',
            paused: false,
            end_reason: null,
            late_reason: null,
            stop_reason: null,
            payment_status: 'none',
            blocked_since: null,
            blocked_reason: null,
            subscribed_since: null,
            first_subscribed_at: null,
            trial_ends_at: null,
            trial_days: null,
            current_period_end: null,
            cancelled_at: null,
            access_until: null,
            next_charge_at: null,
            next_retry_at: null,
            retry_deadline: null,
            closable: false,
            closable_from: null,
            revalidate_after: 60,
            ...over,
        };
    }

    const granted = access({ access: true, status: 'active', payment_status: 'paid' });

    function withCache(
        fetch: typeof globalThis.fetch,
        cache: CacheStore<AccessAnswer | AccessList>,
    ) {
        return new Mesub({ apiKey: 'sk_test', baseUrl: 'https://api.test', fetch, cache });
    }

    const asked = (calls: FetchCall[]) =>
        calls.filter(({ url }) => url.pathname === '/v1/access').length;

    it('asks Mesub again for the wallet after a submit that landed', async () => {
        const { fetch, calls } = mockFetch(
            json(200, access()),
            json(201, { subscription: subscription() }),
            json(200, granted),
        );
        const client = mesub(fetch);
        await expect(client.hasAccess(WALLET, 'pro')).resolves.toBe(false);

        await client.subscriptions.submit('sub_1', signed);

        await expect(client.hasAccess(WALLET, 'pro')).resolves.toBe(true);
        expect(asked(calls)).toBe(2);
    });

    it('drops the answers by external id and email, and the list, too', async () => {
        const list: AccessList = { plans: [], revalidate_after: 60 };
        const { fetch, calls } = mockFetch(
            json(200, access({ wallet: null })),
            json(200, access({ wallet: null })),
            json(200, list),
            json(201, { subscription: subscription({ status: 'cancelled' }) }),
            json(200, granted),
            json(200, granted),
            json(200, { plans: [granted], revalidate_after: 60 }),
        );
        const client = mesub(fetch);
        await client.access({ external_id: 'cus_42' }, 'pro');
        // Normalised as Mesub reads it: the subscription's `a@b.co` is the same customer.
        await client.access({ email: ' A@b.co' }, 'pro');
        await client.accessList(WALLET);

        await client.subscriptions.submit('sub_1', signed);

        await expect(client.hasAccess({ external_id: 'cus_42' }, 'pro')).resolves.toBe(true);
        await expect(client.hasAccess({ email: 'a@b.co' }, 'pro')).resolves.toBe(true);
        await expect(client.accessList(WALLET)).resolves.toEqual({
            plans: [granted],
            revalidate_after: 60,
        });
        expect(asked(calls)).toBe(6);
    });

    it('keeps a cached yes, and the yes another subscription holds elsewhere', async () => {
        const { fetch, calls } = mockFetch(
            json(200, access({ plan: 'team', access: true, subscription_id: 'sub_2' })),
            json(
                200,
                access({ wallet: 'OtherWallet1111111111111111111111111111111', access: true }),
            ),
            json(200, { plans: [granted], revalidate_after: 60 }),
            json(201, { subscription: subscription() }),
        );
        const client = mesub(fetch);
        await client.access(WALLET, 'team');
        await client.access({ email: 'a@b.co' }, 'pro');
        await client.accessList({ external_id: 'cus_42' });

        await client.subscriptions.submit('sub_1', signed);

        await expect(client.hasAccess(WALLET, 'team')).resolves.toBe(true);
        await expect(client.hasAccess({ email: 'a@b.co' }, 'pro')).resolves.toBe(true);
        await client.accessList({ external_id: 'cus_42' });
        expect(asked(calls)).toBe(3);
    });

    it('keeps the cached no after a submit Mesub answered pending', async () => {
        const { fetch, calls } = mockFetch(
            json(200, access()),
            json(201, { subscription: pending(), reason: 'Not landed yet.' }),
        );
        const client = mesub(fetch);
        await client.hasAccess(WALLET, 'pro');

        await client.subscriptions.submit('sub_1', signed);

        await expect(client.hasAccess(WALLET, 'pro')).resolves.toBe(false);
        expect(asked(calls)).toBe(1);
    });

    it.each([
        [
            'retrieve',
            () => json(200, subscription()),
            (client: Mesub) => client.subscriptions.retrieve('sub_1'),
        ],
        [
            'list',
            () =>
                json(200, {
                    data: [subscription({ status: 'expired' }), subscription()],
                    has_more: false,
                }),
            (client: Mesub) => client.subscriptions.list({ wallet: WALLET }),
        ],
    ])('drops it after %s found the subscription active', async (_label, answer, read) => {
        const { fetch, calls } = mockFetch(json(200, access()), answer(), json(200, granted));
        const client = mesub(fetch);
        await client.hasAccess(WALLET, 'pro');

        await read(client);

        await expect(client.hasAccess(WALLET, 'pro')).resolves.toBe(true);
        expect(asked(calls)).toBe(2);
    });

    it('makes it stale in a store without delete, so Mesub is asked again', async () => {
        const memory = new MemoryStore<AccessAnswer | AccessList>();
        const store: CacheStore<AccessAnswer | AccessList> = {
            get: (key) => memory.get(key),
            set: (key, entry, ttlMs) => memory.set(key, entry, ttlMs),
        };
        const { fetch, calls } = mockFetch(
            json(200, access()),
            json(201, { subscription: subscription() }),
            json(200, granted),
        );
        const client = withCache(fetch, store);
        await client.hasAccess(WALLET, 'pro');

        await client.subscriptions.submit('sub_1', signed);

        await expect(client.hasAccess(WALLET, 'pro')).resolves.toBe(true);
        expect(asked(calls)).toBe(2);
    });

    it('still answers the submit when the store fails', async () => {
        const fail = () => {
            throw new Error('ECONNREFUSED');
        };
        const { fetch } = mockFetch(json(201, { subscription: subscription() }));
        const client = withCache(fetch, { get: fail, set: fail, delete: fail });

        await expect(client.subscriptions.submit('sub_1', signed)).resolves.toEqual({
            subscription: subscription(),
        });
    });

    describe('after a confirm', () => {
        const cancelled = subscription({ status: 'cancelled', next_charge_at: null });
        const ended = subscription({
            status: 'ended',
            end_reason: 'closed',
            access: false,
            access_until: null,
        });
        const after = (over: Partial<AccessAnswer>) => access({ ...granted, ...over });

        it.each([
            ['cancel', cancelled, after({ status: 'cancelled' })],
            ['resume', subscription(), after({ next_charge_at: '2026-11-01T12:00:00.000Z' })],
            ['close', ended, access({ status: 'ended', end_reason: 'closed' })],
        ] as const)('asks Mesub again after a %s that landed', async (action, settled, fresh) => {
            const { fetch, calls } = mockFetch(
                json(200, granted),
                json(201, { subscription: settled }),
                json(200, fresh),
            );
            const client = mesub(fetch);
            await client.access(WALLET, 'pro');

            await confirm(client, action);

            // The cached yes is dropped too: its status and dates are outdated.
            await expect(client.access(WALLET, 'pro')).resolves.toEqual(fresh);
            expect(asked(calls)).toBe(2);
        });

        it('drops the answers by external id and email, and the list, too', async () => {
            const list: AccessList = { plans: [granted], revalidate_after: 60 };
            const { fetch, calls } = mockFetch(
                json(200, granted),
                json(200, granted),
                json(200, list),
                json(201, { subscription: cancelled }),
                json(200, granted),
                json(200, granted),
                json(200, list),
            );
            const client = mesub(fetch);
            await client.access({ external_id: 'cus_42' }, 'pro');
            await client.access({ email: 'a@b.co' }, 'pro');
            await client.accessList(WALLET);

            await client.subscriptions.confirmCancel('sub_1', { signature: SIGNATURE });

            await client.access({ external_id: 'cus_42' }, 'pro');
            await client.access({ email: 'a@b.co' }, 'pro');
            await client.accessList(WALLET);
            expect(asked(calls)).toBe(6);
        });

        it('keeps the yes another subscription holds, and other customers', async () => {
            const other = 'OtherWallet1111111111111111111111111111111';
            const { fetch, calls } = mockFetch(
                json(200, access({ plan: 'team', access: true, subscription_id: 'sub_2' })),
                json(200, access({ wallet: other, access: true })),
                json(201, { subscription: cancelled }),
            );
            const client = mesub(fetch);
            await client.access(WALLET, 'team');
            await client.access(other, 'pro');

            await client.subscriptions.confirmCancel('sub_1', { signature: SIGNATURE });

            await client.access(WALLET, 'team');
            await client.access(other, 'pro');
            expect(asked(calls)).toBe(2);
        });

        it('asks Mesub again after a submit that landed, as after a confirm', async () => {
            const { fetch, calls } = mockFetch(
                json(200, granted),
                json(201, { subscription: cancelled }),
                json(200, after({ status: 'cancelled' })),
            );
            const client = mesub(fetch);
            await client.access(WALLET, 'pro');

            await client.subscriptions.submitCancel('sub_1', { transaction: SIGNED });

            await expect(client.access(WALLET, 'pro')).resolves.toEqual(
                after({ status: 'cancelled' }),
            );
            expect(asked(calls)).toBe(2);
        });

        it('keeps a cached yes when Mesub answered a reason: nothing moved', async () => {
            const { fetch, calls } = mockFetch(
                json(200, granted),
                json(201, {
                    subscription: subscription(),
                    reason: 'The cancellation did not land.',
                }),
            );
            const client = mesub(fetch);
            await client.access(WALLET, 'pro');

            await client.subscriptions.confirmCancel('sub_1', { signature: SIGNATURE });

            await expect(client.hasAccess(WALLET, 'pro')).resolves.toBe(true);
            expect(asked(calls)).toBe(1);
        });

        it('drops nothing when only the transaction was built', async () => {
            const { fetch, calls } = mockFetch(
                json(200, granted),
                json(201, { transaction: 'AQAAAA==', last_valid_block_height: '1' }),
            );
            const client = mesub(fetch);
            await client.access(WALLET, 'pro');

            await client.subscriptions.cancel('sub_1');

            await client.access(WALLET, 'pro');
            expect(asked(calls)).toBe(1);
        });

        it('makes it stale in a store without delete', async () => {
            const memory = new MemoryStore<AccessAnswer | AccessList>();
            const store: CacheStore<AccessAnswer | AccessList> = {
                get: (key) => memory.get(key),
                set: (key, entry, ttlMs) => memory.set(key, entry, ttlMs),
            };
            const { fetch, calls } = mockFetch(
                json(200, granted),
                json(201, { subscription: ended }),
                json(200, access({ status: 'ended', end_reason: 'closed' })),
            );
            const client = withCache(fetch, store);
            await client.hasAccess(WALLET, 'pro');

            await client.subscriptions.confirmClose('sub_1', { signature: SIGNATURE });

            await expect(client.hasAccess(WALLET, 'pro')).resolves.toBe(false);
            expect(asked(calls)).toBe(2);
        });

        it('still answers the confirm when the store fails', async () => {
            const fail = () => {
                throw new Error('ECONNREFUSED');
            };
            const { fetch } = mockFetch(json(201, { subscription: cancelled }));
            const client = withCache(fetch, { get: fail, set: fail, delete: fail });

            await expect(
                client.subscriptions.confirmCancel('sub_1', { signature: SIGNATURE }),
            ).resolves.toEqual({ subscription: cancelled });
        });
    });
});

describe('a subscription id', () => {
    const calls: [string, (client: Mesub, id: string) => Promise<unknown>][] = [
        ['retrieve', (client, id) => client.subscriptions.retrieve(id)],
        ['attempts', (client, id) => client.subscriptions.attempts(id)],
        ['transaction', (client, id) => client.subscriptions.transaction(id)],
        [
            'submit',
            (client, id) =>
                client.subscriptions.submit(id, {
                    transaction: 'AQ==',
                    terms_signature: SIGNATURE,
                }),
        ],
        ['retry', (client, id) => client.subscriptions.retry(id)],
        ['cancel', (client, id) => client.subscriptions.cancel(id)],
        [
            'confirmClose',
            (client, id) => client.subscriptions.confirmClose(id, { signature: SIGNATURE }),
        ],
        [
            'submitResume',
            (client, id) => client.subscriptions.submitResume(id, { transaction: SIGNED }),
        ],
    ];

    // `.` and `..` survive encodeURIComponent, and the URL resolves them: `retrieve('.')`
    // would ask the list, `cancel('..')` POST /v1/cancel.
    describe.each(calls)('%s', (_name, call) => {
        it.each(['.', '..', '../access', 'sub 1', 'sub_1?x', 'x'.repeat(65)])(
            'refuses %j before anything is sent: it could reach another route',
            async (id) => {
                const { fetch } = mockFetch();

                await expect(call(mesub(fetch), id)).rejects.toMatchObject({
                    status: null,
                    code: 'invalid_request',
                });
                expect(fetch).not.toHaveBeenCalled();
            },
        );
    });

    it('takes an id as Mesub writes them, 64 characters at most', async () => {
        const id = `sub-${'A_9'.repeat(20)}`;
        const { fetch, calls: sent } = mockFetch(json(200, subscription({ id })));

        await mesub(fetch).subscriptions.retrieve(id);

        expect(id).toHaveLength(64);
        expect(sent[0]!.url.pathname).toBe(`/v1/subscriptions/${id}`);
    });
});
