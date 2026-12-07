import {
    type Access,
    type Checkout,
    Mesub,
    MesubError,
    type Offer,
    type OfferVariants,
} from '../src/index.js';

const BASE = 'https://api.mesub.test';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const MAINNET = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const OFFER_ID = 'cmiq7x2k40001s6v3h8d2a9fz';

/** Mesub-io/backend `openapi/v1.json` (otp-v1): the example of `POST /v1/offers`. */
function offer(over: Partial<Offer> = {}): Offer {
    return {
        id: OFFER_ID,
        access: { slug: 'pro', name: 'Pro' },
        name: 'Pro lifetime',
        description: 'Everything in Pro, for good.',
        status: 'active',
        token: 'USDC',
        mint: USDC,
        token_program: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
        chain: MAINNET,
        asset_id: `${MAINNET}/token:${USDC}`,
        decimals: 6,
        amount: '200000000',
        amount_usd: '200',
        access_kind: 'lifetime',
        access_days: null,
        payout_address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        stops_with_plans: true,
        created_at: '2026-12-06T10:00:00.000Z',
        updated_at: '2026-12-06T10:00:00.000Z',
        ...over,
    };
}

/** The example of `POST /v1/offers/{id}/checkouts`. */
function checkout(): Checkout {
    return {
        url: 'https://mesub.io/pay/0D3yq9VbX4kz1mTq7wLc2HfN8sRj5pEa6uGiYoKt3Zc',
        purchase: {
            id: 'cmiq8a1b20002s6v3k4f7c1qx',
            status: 'open',
            offer_id: OFFER_ID,
            slug: 'pro',
            external_id: 'user_42',
            email: 'ada@example.com',
            wallet: null,
            chain: MAINNET,
            asset: `${MAINNET}/token:${USDC}`,
            decimals: 6,
            amount: '200000000',
            amount_to_merchant: null,
            tx_id: null,
            access_kind: 'lifetime',
            access_until: null,
            paid_at: null,
            created_at: '2026-12-06T10:00:00.000Z',
        },
    };
}

/** The example of `GET /v1/plans/{slug}/offer-variants`. */
function ladder(): OfferVariants {
    return {
        plan: 'pro',
        period_hours: 720,
        access: null,
        token: 'USDC',
        mint: USDC,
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
    };
}

/** The example of `GET /v1/accesses/{slug}`. */
function access(): Access {
    return {
        slug: 'pro',
        name: 'Pro',
        plans: [
            { slug: 'pro-7d', status: 'active' },
            { slug: 'pro-30d', status: 'active' },
        ],
        offers: [
            { id: OFFER_ID, name: 'Pro lifetime', status: 'active' },
            { id: 'cmiq7x2k40002s6v3k1m4b7qc', name: 'Pass Pro 30 days', status: 'active' },
        ],
        created_at: '2026-12-06T09:00:00.000Z',
        updated_at: '2026-12-06T09:00:00.000Z',
    };
}

interface Asked {
    method: string;
    path: string;
    body: unknown;
}

/** A client whose API answers from a list, one per call, and what it was asked. */
function mesub(...answers: Array<Response | Error>) {
    const asked: Asked[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        asked.push({
            method: init?.method ?? 'GET',
            path: url.pathname + url.search,
            body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
        });
        const answer = answers.shift();
        if (answer === undefined) throw new Error('no answer left');
        if (answer instanceof Error) throw answer;
        return answer;
    }) as typeof globalThis.fetch;

    return {
        client: new Mesub({ apiKey: 'SUB_test', baseUrl: BASE, fetch, maxRetries: 2 }),
        asked,
    };
}

const refusal = (status: number, code: string, retryable = false) =>
    Response.json(
        { statusCode: status, error: 'Error', message: 'no', code, retryable },
        { status },
    );

/** Nest's own 404 for a route it does not have, as a Mesub without offers answers it. */
const noRoute = (method: string, path: string) =>
    Response.json(
        { statusCode: 404, error: 'Not Found', message: `Cannot ${method} ${path}` },
        { status: 404 },
    );

async function failure(promise: Promise<unknown>): Promise<MesubError> {
    const error = await promise.catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(MesubError);
    return error as MesubError;
}

describe('offers.list', () => {
    it('answers the offers, narrowed to one access when asked', async () => {
        const offers = [offer(), offer({ id: 'cmiq7x2k40002s6v3k1m4b7qc', status: 'archived' })];
        const { client, asked } = mesub(Response.json({ offers }), Response.json({ offers: [] }));

        await expect(client.offers.list()).resolves.toEqual({ offers });
        await expect(client.offers.list({ access: 'pro' })).resolves.toEqual({ offers: [] });
        expect(asked.map(({ method, path }) => `${method} ${path}`)).toEqual([
            'GET /v1/offers',
            'GET /v1/offers?access=pro',
        ]);
    });

    it('hands back a status, a token and an access kind newer than this release', async () => {
        const later = offer({
            status: 'paused' as never,
            token: 'EURC' as never,
            access_kind: 'seat' as never,
        });
        const { client } = mesub(Response.json({ offers: [later] }));

        await expect(client.offers.list()).resolves.toEqual({ offers: [later] });
    });

    it('throws unexpected for an offer of another shape, naming the field', async () => {
        const { amount: _amount, ...short } = offer();
        const { client } = mesub(Response.json({ offers: [short] }));

        const error = await failure(client.offers.list());

        expect(error.code).toBe('unexpected');
        expect(error.message).toMatch(/offers\[0\]\.amount is missing/);
    });

    it('retries a 503 as every read does', async () => {
        const { client, asked } = mesub(
            refusal(503, 'unavailable', true),
            Response.json({ offers: [offer()] }),
        );

        await expect(client.offers.list()).resolves.toEqual({ offers: [offer()] });
        expect(asked).toHaveLength(2);
    });

    it('says a Mesub without offers does not serve the route, rather than blame baseUrl', async () => {
        const { client } = mesub(noRoute('GET', '/v1/offers'));

        const error = await failure(client.offers.list());

        expect(error.code).toBe('not_found');
        expect(error.message).toBe('This Mesub does not serve GET /v1/offers yet.');
    });
});

describe('offers.create', () => {
    it('sends the offer and answers it, active', async () => {
        const { client, asked } = mesub(Response.json(offer(), { status: 201 }));

        await expect(
            client.offers.create({
                name: 'Pro lifetime',
                access: 'pro',
                token: 'USDC',
                amount: '200000000',
                access_kind: 'lifetime',
            }),
        ).resolves.toEqual(offer());
        expect(asked).toEqual([
            {
                method: 'POST',
                path: '/v1/offers',
                body: {
                    name: 'Pro lifetime',
                    access: 'pro',
                    token: 'USDC',
                    amount: '200000000',
                    access_kind: 'lifetime',
                },
            },
        ]);
    });

    it('sends a pass with a new access, a mint and a payout, and nothing it does not name', async () => {
        const { client, asked } = mesub(Response.json(offer(), { status: 201 }));

        await client.offers.create({
            name: 'Pro pass',
            description: 'A month.',
            new_access: { name: 'Pro' },
            mint: USDC,
            amount: '10000000',
            access_kind: 'pass',
            access_days: 30,
            payout_address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
            stops_with_plans: false,
            extra: 'dropped',
        } as never);

        expect(asked[0]!.body).toEqual({
            name: 'Pro pass',
            description: 'A month.',
            new_access: { name: 'Pro' },
            mint: USDC,
            amount: '10000000',
            access_kind: 'pass',
            access_days: 30,
            payout_address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
            stops_with_plans: false,
        });
    });

    it.each([
        [403, 'offer_cap_reached', 'forbidden'],
        [400, 'token_not_offered', 'invalid_request'],
        [404, 'access_not_found', 'not_found'],
        [409, 'access_slug_taken', 'conflict'],
    ] as const)('maps a %i %s to %s', async (status, apiCode, code) => {
        const { client } = mesub(refusal(status, apiCode));

        const error = await failure(
            client.offers.create({ name: 'X', amount: '1', access_kind: 'lifetime', token: 'SOL' }),
        );

        expect(error).toMatchObject({ status, code, apiCode, retryable: false });
    });

    it('never sends a write again, even on a 503 or a network error', async () => {
        const { client, asked } = mesub(refusal(503, 'unavailable', true));

        const error = await failure(
            client.offers.create({ name: 'X', amount: '1', access_kind: 'lifetime', token: 'SOL' }),
        );

        expect(error.code).toBe('unavailable');
        expect(asked).toHaveLength(1);

        const again = mesub(new TypeError('fetch failed'));
        await failure(
            again.client.offers.create({
                name: 'X',
                amount: '1',
                access_kind: 'lifetime',
                token: 'SOL',
            }),
        );
        expect(again.asked).toHaveLength(1);
    });

    it('throws unexpected for a 201 of another shape', async () => {
        const { client } = mesub(Response.json({ ...offer(), access: null }, { status: 201 }));

        const error = await failure(
            client.offers.create({ name: 'X', amount: '1', access_kind: 'lifetime', token: 'SOL' }),
        );

        expect(error).toMatchObject({ code: 'unexpected', status: 201 });
    });
});

describe('offers.retrieve', () => {
    it('answers one offer by its id', async () => {
        const { client, asked } = mesub(Response.json(offer()));

        await expect(client.offers.retrieve(OFFER_ID)).resolves.toEqual(offer());
        expect(asked[0]).toMatchObject({ method: 'GET', path: `/v1/offers/${OFFER_ID}` });
    });

    it('throws not_found with offer_not_found for an id of no offer of yours', async () => {
        const { client } = mesub(refusal(404, 'offer_not_found'));

        await expect(failure(client.offers.retrieve('nope'))).resolves.toMatchObject({
            code: 'not_found',
            apiCode: 'offer_not_found',
        });
    });

    it.each(['', '.', '..', 'a/b', 'x'.repeat(65)])(
        'refuses the id %j before anything is sent',
        async (id) => {
            const { client, asked } = mesub();

            await expect(failure(client.offers.retrieve(id))).resolves.toMatchObject({
                code: 'invalid_request',
                status: null,
            });
            expect(asked).toEqual([]);
        },
    );
});

describe('offers.update', () => {
    it('sends a PATCH of the fields named, a null description included', async () => {
        const changed = offer({ amount: '150000000', description: null });
        const { client, asked } = mesub(Response.json(changed));

        await expect(
            client.offers.update(OFFER_ID, { amount: '150000000', description: null }),
        ).resolves.toEqual(changed);
        expect(asked).toEqual([
            {
                method: 'PATCH',
                path: `/v1/offers/${OFFER_ID}`,
                body: { amount: '150000000', description: null },
            },
        ]);
    });

    it('sends another access, never the payout address', async () => {
        const { client, asked } = mesub(Response.json(offer()));

        await client.offers.update(OFFER_ID, {
            name: 'Pro forever',
            access: 'team',
            payout_address: 'x',
        } as never);

        expect(asked[0]!.body).toEqual({ name: 'Pro forever', access: 'team' });
    });

    it('maps offer_terms_fixed to conflict, sent once', async () => {
        const { client, asked } = mesub(refusal(409, 'offer_terms_fixed'));

        await expect(
            failure(client.offers.update(OFFER_ID, { access_kind: 'pass', access_days: 30 })),
        ).resolves.toMatchObject({ code: 'conflict', apiCode: 'offer_terms_fixed' });
        expect(asked).toHaveLength(1);
    });

    it('refuses a bad id before anything is sent', async () => {
        const { client, asked } = mesub();

        await expect(failure(client.offers.update('..', {}))).resolves.toMatchObject({
            code: 'invalid_request',
        });
        expect(asked).toEqual([]);
    });
});

describe('offers.archive', () => {
    it('posts the archive and answers the offer, archived', async () => {
        const archived = offer({ status: 'archived' });
        const { client, asked } = mesub(Response.json(archived));

        await expect(client.offers.archive(OFFER_ID)).resolves.toEqual(archived);
        expect(asked).toEqual([
            { method: 'POST', path: `/v1/offers/${OFFER_ID}/archive`, body: undefined },
        ]);
    });

    it('throws not_found for an offer of no project of yours', async () => {
        const { client } = mesub(refusal(404, 'offer_not_found'));

        await expect(failure(client.offers.archive(OFFER_ID))).resolves.toMatchObject({
            code: 'not_found',
        });
    });
});

describe('offers.activate', () => {
    it('posts the activation and answers the offer, active', async () => {
        const active = offer({ status: 'active' });
        const { client, asked } = mesub(Response.json(active));

        await expect(client.offers.activate(OFFER_ID)).resolves.toEqual(active);
        expect(asked).toEqual([
            { method: 'POST', path: `/v1/offers/${OFFER_ID}/activate`, body: undefined },
        ]);
    });

    it.each([
        [403, 'offer_cap_reached', 'forbidden'],
        [404, 'offer_not_found', 'not_found'],
        [409, 'offer_plans_stopped', 'conflict'],
        [409, 'receiver_account_missing', 'conflict'],
        [400, 'mint_not_on_chain', 'invalid_request'],
    ] as const)('maps a %i %s to %s, sent once', async (status, apiCode, code) => {
        const { client, asked } = mesub(refusal(status, apiCode));

        await expect(failure(client.offers.activate(OFFER_ID))).resolves.toMatchObject({
            code,
            apiCode,
        });
        expect(asked).toHaveLength(1);
    });
});

describe('offers.checkout', () => {
    it('sends the customer and answers the link and the purchase open', async () => {
        const { client, asked } = mesub(Response.json(checkout(), { status: 201 }));

        await expect(
            client.offers.checkout(OFFER_ID, {
                external_id: 'user_42',
                email: 'ada@example.com',
                success_url: 'https://example.com/thanks',
                cancel_url: 'https://example.com/pricing',
            }),
        ).resolves.toEqual(checkout());
        expect(asked).toEqual([
            {
                method: 'POST',
                path: `/v1/offers/${OFFER_ID}/checkouts`,
                body: {
                    external_id: 'user_42',
                    email: 'ada@example.com',
                    success_url: 'https://example.com/thanks',
                    cancel_url: 'https://example.com/pricing',
                },
            },
        ]);
    });

    it('sends the external id alone when nothing else is named', async () => {
        const { client, asked } = mesub(Response.json(checkout(), { status: 201 }));

        await client.offers.checkout(OFFER_ID, { external_id: 'user_42' });

        expect(asked[0]!.body).toEqual({ external_id: 'user_42' });
    });

    it('throws conflict with offer_already_paid for a lifetime already paid', async () => {
        const { client } = mesub(refusal(409, 'offer_already_paid'));

        await expect(
            failure(client.offers.checkout(OFFER_ID, { external_id: 'user_42' })),
        ).resolves.toMatchObject({ code: 'conflict', apiCode: 'offer_already_paid' });
    });

    it('hands back a purchase status newer than this release', async () => {
        const later = checkout();
        later.purchase.status = 'refunded' as never;
        const { client } = mesub(Response.json(later, { status: 201 }));

        await expect(client.offers.checkout(OFFER_ID, { external_id: 'user_42' })).resolves.toEqual(
            later,
        );
    });

    it('throws unexpected for a purchase of another shape', async () => {
        const broken = checkout();
        (broken.purchase as unknown as Record<string, unknown>)['amount'] = 200;
        const { client } = mesub(Response.json(broken, { status: 201 }));

        const error = await failure(client.offers.checkout(OFFER_ID, { external_id: 'user_42' }));

        expect(error.code).toBe('unexpected');
        expect(error.message).toMatch(/purchase\.amount is not a whole number as a string/);
    });

    it('says a Mesub without offers does not serve the route', async () => {
        const { client } = mesub(noRoute('POST', `/v1/offers/${OFFER_ID}/checkouts`));

        await expect(
            failure(client.offers.checkout(OFFER_ID, { external_id: 'user_42' })),
        ).resolves.toMatchObject({
            code: 'not_found',
            message: 'This Mesub does not serve POST /v1/offers/:id/checkouts yet.',
        });
    });
});

describe('plans.offerVariants', () => {
    it("answers the plan's ladder", async () => {
        const { client, asked } = mesub(Response.json(ladder()));

        await expect(client.plans.offerVariants('pro')).resolves.toEqual(ladder());
        expect(asked[0]).toMatchObject({ method: 'GET', path: '/v1/plans/pro/offer-variants' });
    });

    it('reads a ladder joined to an access, on a mint no offer takes', async () => {
        const joined = {
            ...ladder(),
            access: { slug: 'pro', name: 'Pro' },
            token: null,
            decimals: null,
        };
        const { client } = mesub(Response.json(joined));

        await expect(client.plans.offerVariants('pro')).resolves.toEqual(joined);
    });

    it('throws plan_not_found for a slug your project lacks, and refuses a bad slug unsent', async () => {
        const { client, asked } = mesub(refusal(404, 'plan_not_found'));

        await expect(failure(client.plans.offerVariants('gone'))).resolves.toMatchObject({
            code: 'plan_not_found',
        });
        await expect(failure(client.plans.offerVariants('Pro/x'))).resolves.toMatchObject({
            code: 'invalid_request',
        });
        expect(asked).toHaveLength(1);
    });

    it('throws unexpected for a rung of another shape', async () => {
        const broken = ladder();
        (broken.variants[0] as unknown as Record<string, unknown>)['taken'] = 'no';
        const { client } = mesub(Response.json(broken));

        await expect(failure(client.plans.offerVariants('pro'))).resolves.toMatchObject({
            code: 'unexpected',
            message: expect.stringMatching(/variants\[0\]\.taken is not a boolean/) as string,
        });
    });
});

describe('plans.createOffers', () => {
    it('sends the variants and answers the offers in the order sent', async () => {
        const offers = [
            offer({ access_kind: 'pass', access_days: 365, amount: '100000000' }),
            offer(),
        ];
        const { client, asked } = mesub(Response.json({ offers }, { status: 201 }));

        await expect(
            client.plans.createOffers('pro', {
                variants: [
                    { access_kind: 'pass', access_days: 365, amount: '100000000' },
                    { access_kind: 'lifetime', amount: '200000000' },
                ],
            }),
        ).resolves.toEqual({ offers });
        expect(asked).toEqual([
            {
                method: 'POST',
                path: '/v1/plans/pro/offers',
                body: {
                    variants: [
                        { access_kind: 'pass', access_days: 365, amount: '100000000' },
                        { access_kind: 'lifetime', amount: '200000000' },
                    ],
                },
            },
        ]);
    });

    it.each([
        [400, 'variant_not_on_ladder', 'invalid_request'],
        [409, 'variant_taken', 'conflict'],
        [403, 'offer_cap_reached', 'forbidden'],
    ] as const)('maps a %i %s to %s, sent once', async (status, apiCode, code) => {
        const { client, asked } = mesub(refusal(status, apiCode));

        await expect(
            failure(
                client.plans.createOffers('pro', {
                    variants: [{ access_kind: 'lifetime', amount: '1' }],
                }),
            ),
        ).resolves.toMatchObject({ status, code, apiCode });
        expect(asked).toHaveLength(1);
    });
});

describe('accesses', () => {
    it('lists the accesses of the project', async () => {
        const { client, asked } = mesub(Response.json({ accesses: [access()] }));

        await expect(client.accesses.list()).resolves.toEqual({ accesses: [access()] });
        expect(asked[0]).toMatchObject({ method: 'GET', path: '/v1/accesses' });
    });

    it('retrieves one access by its slug', async () => {
        const { client, asked } = mesub(Response.json(access()));

        await expect(client.accesses.retrieve('pro')).resolves.toEqual(access());
        expect(asked[0]).toMatchObject({ path: '/v1/accesses/pro' });
    });

    it('throws not_found with access_not_found, and refuses a bad slug unsent', async () => {
        const { client, asked } = mesub(refusal(404, 'access_not_found'));

        await expect(failure(client.accesses.retrieve('gone'))).resolves.toMatchObject({
            code: 'not_found',
            apiCode: 'access_not_found',
        });
        await expect(failure(client.accesses.retrieve('../x'))).resolves.toMatchObject({
            code: 'invalid_request',
            message: expect.stringMatching(/^An access slug/) as string,
        });
        expect(asked).toHaveLength(1);
    });

    it('throws unexpected for an offer of an access of another shape', async () => {
        const broken = access();
        (broken.offers[1] as unknown as Record<string, unknown>)['name'] = null;
        const { client } = mesub(Response.json({ accesses: [broken] }));

        await expect(failure(client.accesses.list())).resolves.toMatchObject({
            code: 'unexpected',
            message: expect.stringMatching(
                /accesses\[0\]\.offers\[1\]\.name is not a string/,
            ) as string,
        });
    });
});
