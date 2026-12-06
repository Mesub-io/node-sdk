import { Mesub, MesubError, type PurchaseRecord } from '../src/index.js';
import { FakeMesub } from '../src/testing.js';

const BASE = 'https://api.mesub.test';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const MAINNET = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';

/** Mesub-io/backend `openapi/v1.json` (otp-v1): the example of `GET /v1/purchases/{id}`. */
function record(over: Partial<PurchaseRecord> = {}): PurchaseRecord {
    return {
        id: 'cmiq9p4r70003s6v3x2b8n1qa',
        status: 'paid',
        offer_id: 'cmiq7x2k40001s6v3h8d2a9fz',
        slug: 'pro',
        external_id: 'user_42',
        email: 'ada@example.com',
        wallet: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin',
        chain: MAINNET,
        asset: `${MAINNET}/token:${USDC}`,
        decimals: 6,
        amount: '200000000',
        amount_to_merchant: '200000000',
        tx_id: '5wHu1qwD4kLDLoREEPBpKvGvhbxWFxFFfr5nQq7dxAsRRDXvHRqpNvfsCvC1qzjWQhqmPtBb8LnZjKmvpehJqSWk',
        access_kind: 'lifetime',
        access_until: null,
        paid_at: '2026-12-06T10:02:11.000Z',
        created_at: '2026-12-06T10:00:00.000Z',
        offer_name: 'Pro lifetime',
        token: 'USDC',
        mint: USDC,
        amount_usd: '199.98',
        price_usd: '0.9999',
        priced_at: '2026-12-06T10:02:11.000Z',
        expires_at: '2026-12-06T10:30:00.000Z',
        ...over,
    };
}

/** A client whose API is one function, and what it was asked. */
function mesub(answer: (url: URL) => Response) {
    const asked: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        asked.push(url.pathname + url.search);
        return answer(url);
    }) as typeof globalThis.fetch;

    return {
        client: new Mesub({ apiKey: 'SUB_test', baseUrl: BASE, fetch, maxRetries: 0 }),
        asked,
    };
}

async function caught(promise: Promise<unknown>): Promise<MesubError> {
    const error = await promise.catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(MesubError);
    return error as MesubError;
}

describe('purchases', () => {
    it('lists a page with every filter sent as given', async () => {
        const page = { data: [record()], has_more: true };
        const { client, asked } = mesub(() => Response.json(page));

        await expect(
            client.purchases.list({
                status: 'all',
                offer: 'cmiq7x2k40001s6v3h8d2a9fz',
                access: 'pro',
                external_id: 'user_42',
                from: '2026-12-01T00:00:00Z',
                to: '2027-01-01T00:00:00Z',
                limit: 50,
                starting_after: 'cmiq9p4r70002s6v3w7c4m0zt',
            }),
        ).resolves.toEqual(page);
        const url = new URL(asked[0]!, BASE);
        expect(url.pathname).toBe('/v1/purchases');
        expect(Object.fromEntries(url.searchParams)).toEqual({
            status: 'all',
            offer: 'cmiq7x2k40001s6v3h8d2a9fz',
            access: 'pro',
            external_id: 'user_42',
            from: '2026-12-01T00:00:00Z',
            to: '2027-01-01T00:00:00Z',
            limit: '50',
            starting_after: 'cmiq9p4r70002s6v3w7c4m0zt',
        });
    });

    it('lists with no filter sent when none is given', async () => {
        const { client, asked } = mesub(() => Response.json({ data: [], has_more: false }));

        await client.purchases.list();

        expect(asked).toEqual(['/v1/purchases']);
    });

    it('retrieves one by its id', async () => {
        const { client, asked } = mesub(() => Response.json(record()));

        await expect(client.purchases.retrieve('cmiq9p4r70003s6v3x2b8n1qa')).resolves.toEqual(
            record(),
        );
        expect(asked).toEqual(['/v1/purchases/cmiq9p4r70003s6v3x2b8n1qa']);
    });

    it('refuses an id that could rewrite the path, before sending it', async () => {
        const { client, asked } = mesub(() => Response.json(record()));

        for (const id of ['', '..', 'a/b', 'x'.repeat(65)]) {
            expect((await caught(client.purchases.retrieve(id))).code).toBe('invalid_request');
        }
        expect(asked).toEqual([]);
    });

    it('throws purchase_not_found for one the project lacks', async () => {
        const { client } = mesub(() =>
            Response.json(
                { statusCode: 404, message: 'No purchase of yours.', code: 'purchase_not_found' },
                { status: 404 },
            ),
        );

        const error = await caught(client.purchases.retrieve('nope'));

        expect([error.status, error.code, error.apiCode]).toEqual([
            404,
            'not_found',
            'purchase_not_found',
        ]);
    });

    it('says a Mesub without the route does not serve it yet', async () => {
        const { client } = mesub(
            () =>
                new Response(
                    JSON.stringify({ statusCode: 404, message: 'Cannot GET /v1/purchases' }),
                    {
                        status: 404,
                        headers: { 'content-type': 'application/json' },
                    },
                ),
        );

        const error = await caught(client.purchases.list());

        expect(error.code).toBe('not_found');
        expect(error.message).toContain('GET /v1/purchases');
    });

    it('refuses an answer it cannot read, naming the field', async () => {
        const { client } = mesub(() =>
            Response.json({ data: [{ ...record(), offer_name: 7 }], has_more: false }),
        );

        const error = await caught(client.purchases.list());

        expect(error.code).toBe('unexpected');
        expect(error.message).toContain('data[0].offer_name');
    });

    it('hands back a status newer than this release', async () => {
        const { client } = mesub(() => Response.json(record({ status: 'refunded' as never })));

        await expect(client.purchases.retrieve('cmiq9p4r70003s6v3x2b8n1qa')).resolves.toMatchObject(
            { status: 'refunded' },
        );
    });
});

describe('FakeMesub, purchases', () => {
    /** A fake with two offers and purchases of two customers, paid one day apart. */
    async function seeded() {
        const fake = new FakeMesub();
        const client = fake.client();
        const lifetime = fake.addOffer({ name: 'Pro for life' });
        const pass = fake.addOffer({ access_kind: 'pass', access_days: 30, amount: '25000000' });
        const day = (n: number) => new Date(Date.UTC(2026, 11, n)).toISOString();

        const a = await client.offers.checkout(pass.id, { external_id: 'ada' });
        fake.pay(a.purchase.id, { paid_at: day(1) });
        const b = await client.offers.checkout(lifetime.id, { external_id: 'bob' });
        fake.pay(b.purchase.id, { paid_at: day(2) });
        // Opened before her lifetime is paid: a pass would be refused to her after it.
        const open = await client.offers.checkout(pass.id, { external_id: 'ada' });
        const c = await client.offers.checkout(lifetime.id, { external_id: 'ada' });
        fake.pay(c.purchase.id, { paid_at: day(3) });

        return { fake, client, lifetime, pass, ids: [a, b, c, open].map((x) => x.purchase.id) };
    }

    it('lists paid ones only by default, newest paid first, with the offer and token', async () => {
        const { client, ids } = await seeded();

        const page = await client.purchases.list();

        expect(page.data.map((each) => each.id)).toEqual([ids[2], ids[1], ids[0]]);
        expect(page.has_more).toBe(false);
        expect(page.data[0]).toMatchObject({
            offer_name: 'Pro for life',
            token: 'USDC',
            mint: USDC,
            amount_usd: '200',
            price_usd: '1',
            priced_at: '2026-12-03T00:00:00.000Z',
        });
    });

    it('filters by customer, offer, access, status and dates', async () => {
        const { client, lifetime, ids } = await seeded();
        const idsOf = async (params: Parameters<typeof client.purchases.list>[0]) =>
            (await client.purchases.list(params)).data.map((each) => each.id);

        expect(await idsOf({ external_id: 'ada' })).toEqual([ids[2], ids[0]]);
        expect(await idsOf({ offer: lifetime.id })).toEqual([ids[2], ids[1]]);
        expect(await idsOf({ access: 'pro' })).toHaveLength(3);
        expect(await idsOf({ access: 'gold' })).toEqual([]);
        expect(await idsOf({ status: 'open' })).toEqual([ids[3]]);
        expect(await idsOf({ status: 'all', external_id: 'ada' })).toHaveLength(3);
        expect(
            await idsOf({ from: '2026-12-02T00:00:00.000Z', to: '2026-12-03T00:00:00.000Z' }),
        ).toEqual([ids[1]]);
    });

    it('pages with limit and starting_after', async () => {
        const { client, ids } = await seeded();

        const first = await client.purchases.list({ limit: 2 });
        const second = await client.purchases.list({ limit: 2, starting_after: ids[1]! });

        expect(first.data.map((each) => each.id)).toEqual([ids[2], ids[1]]);
        expect(first.has_more).toBe(true);
        expect(second.data.map((each) => each.id)).toEqual([ids[0]]);
        expect(second.has_more).toBe(false);
    });

    it('refuses what Mesub refuses', async () => {
        const { client, ids } = await seeded();
        const codeOf = async (params: Parameters<typeof client.purchases.list>[0]) =>
            (await caught(client.purchases.list(params))).apiCode;

        expect(await codeOf({ limit: 0 })).toBe('invalid_request');
        expect(await codeOf({ status: 'canceled' as never })).toBe('invalid_request');
        expect(await codeOf({ from: 'yesterday' })).toBe('invalid_request');
        expect(await codeOf({ from: '2026-12-03T00:00:00Z', to: '2026-12-01T00:00:00Z' })).toBe(
            'invalid_request',
        );
        // An open one is in no page of the paid ones.
        expect(await codeOf({ starting_after: ids[3]! })).toBe('invalid_request');
    });

    it('retrieves one whatever its status, and 404s an unknown id', async () => {
        const { client, ids } = await seeded();

        await expect(client.purchases.retrieve(ids[3]!)).resolves.toMatchObject({
            id: ids[3],
            status: 'open',
            amount_usd: null,
            price_usd: null,
            priced_at: null,
        });
        expect((await caught(client.purchases.retrieve('pur_nope'))).apiCode).toBe(
            'purchase_not_found',
        );
    });
});
