import express from 'express';
import request from 'supertest';

import { mesubRoutes } from '../src/express.js';
import { Mesub, MesubError } from '../src/index.js';
import { mesubRouteHandlers } from '../src/next.js';
import { checkWidgetOptions, handleWidget, type WidgetRequest } from '../src/routes.js';
import { FakeMesub, type FakeMesubOptions } from '../src/testing.js';

const JSON_TYPE = 'application/json';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WALLET = 'SysvarRent111111111111111111111111111111111';

const ada = { kind: 'external_id', value: 'user_ada' } as const;
const bob = { kind: 'external_id', value: 'user_bob' } as const;

function setup(options: FakeMesubOptions = {}) {
    const fake = new FakeMesub({ plans: ['pro'], ...options });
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
        options?: Parameters<typeof handleWidget>[3],
    ) => call(asked, { method: 'POST', path, body: {}, contentType: JSON_TYPE }, options);

    return { fake, client, call, post };
}

const codeOf = (answer: { body: unknown }) =>
    (answer.body as { error: { code: string } }).error.code;

describe('the widget routes: an offer', () => {
    it('is read by anybody, signed in or not, as the buy button shows it', async () => {
        const { fake, call } = setup();
        const offer = fake.addOffer({ name: 'Pro for life', description: 'Paid once.' });

        const answer = await call(null, { path: `/offers/${offer.id}` });

        expect(answer.status).toBe(200);
        expect(answer.body).toEqual({
            id: offer.id,
            name: 'Pro for life',
            description: 'Paid once.',
            project_name: 'Test project',
            logo_url: null,
            amount: '200000000',
            amount_display: '200',
            decimals: 6,
            symbol: 'USDC',
            mint: USDC_MINT,
            token: { symbol: 'USDC', name: null, logo_url: null, verified: true },
            amount_usd: '200',
            access_kind: 'lifetime',
            access_days: null,
            available: true,
        });
    });

    it('shows a pass with its days and its price in decimals', async () => {
        const { fake, call } = setup();
        const offer = fake.addOffer({ access_kind: 'pass', access_days: 30, amount: '25500000' });

        const answer = await call(null, { path: `/offers/${offer.id}` });

        expect(answer.body).toMatchObject({
            access_kind: 'pass',
            access_days: 30,
            amount_display: '25.5',
        });
    });

    it('shows a token off the list with no symbol and no token', async () => {
        const { fake, call } = setup();
        const offer = fake.addOffer({ mint: BONK, amount: '1500' });

        const answer = await call(null, { path: `/offers/${offer.id}` });

        expect(answer.body).toMatchObject({
            symbol: null,
            mint: BONK,
            token: null,
            amount_usd: null,
            amount_display: '0.0015',
        });
    });

    it('shows the offer’s own logo before the project’s (Mesub-io/backend#858)', async () => {
        const { fake, call } = setup();
        const logo = 'https://api.mesub.io/logos/0123456789abcdef0123456789abcdef.webp';
        const offer = fake.addOffer({ logo_url: logo });

        const answer = await call(null, { path: `/offers/${offer.id}` });

        expect(answer.body).toMatchObject({ logo_url: logo });
    });

    it('shows a stopped one as not available', async () => {
        const { fake, call } = setup();
        const offer = fake.addOffer({ status: 'stopped' });

        const answer = await call(null, { path: `/offers/${offer.id}` });

        expect(answer.body).toMatchObject({ available: false });
    });

    it('answers offer_not_found for an archived, an unknown or a malformed id', async () => {
        const { fake, client, call } = setup();
        const offer = fake.addOffer();
        await client.offers.archive(offer.id);

        for (const id of [offer.id, 'offer_nope', 'a.b']) {
            const answer = await call(null, { path: `/offers/${id}` });

            expect([answer.status, codeOf(answer)]).toEqual([404, 'offer_not_found']);
        }
    });

    it('keeps an offer off the site when `offers` names others', async () => {
        const { fake, call } = setup();
        const shown = fake.addOffer();
        const hidden = fake.addOffer({ access_kind: 'pass' });
        const options = { offers: [shown.id] };

        expect((await call(null, { path: `/offers/${shown.id}` }, options)).status).toBe(200);
        const answer = await call(null, { path: `/offers/${hidden.id}` }, options);
        expect([answer.status, codeOf(answer)]).toEqual([404, 'offer_not_found']);
    });

    it('reads the offers once for many asks', async () => {
        const { fake, call } = setup();
        const offer = fake.addOffer();

        await call(null, { path: `/offers/${offer.id}` });
        await call(null, { path: `/offers/${offer.id}` });
        await call(null, { path: '/offers/offer_nope' });

        expect(fake.requests.filter((each) => each.path === '/v1/offers')).toHaveLength(1);
    });

    it('names the project from GET /v1/project, a plan or none (Mesub-io/backend#852)', async () => {
        const fake = new FakeMesub();
        const offer = fake.addOffer();

        const answer = await handleWidget(
            fake.client(),
            { method: 'GET', path: `/offers/${offer.id}`, body: undefined, contentType: null },
            null,
        );

        expect(answer.body).toMatchObject({ project_name: 'Test project', logo_url: null });
    });

    it('names the project from a plan with a back older than GET /v1/project’s name', async () => {
        const answer = async (plans: string[]) => {
            const fake = new FakeMesub({ plans });
            const offer = fake.addOffer();
            // A back that served the id alone: the plan names the project, if any.
            const fetch = (async (input: string | URL | Request, init?: RequestInit) =>
                new URL(String(input)).pathname === '/v1/project'
                    ? Response.json({ id: fake.projectId })
                    : fake.fetch(input, init)) as typeof globalThis.fetch;
            const client = new Mesub({ apiKey: fake.apiKey, baseUrl: fake.baseUrl, fetch });

            return handleWidget(
                client,
                { method: 'GET', path: `/offers/${offer.id}`, body: undefined, contentType: null },
                null,
            );
        };

        expect((await answer(['pro'])).body).toMatchObject({ project_name: 'Test project' });
        expect((await answer([])).body).toMatchObject({ project_name: '', logo_url: null });
    });

    it('shows an active offer as not available once the project took its paid purchases', async () => {
        const { fake, call } = setup({ purchaseCap: 1 });
        const offer = fake.addOffer();
        const { purchase } = await fake
            .client()
            .offers.checkout(offer.id, { external_id: ada.value });
        fake.pay(purchase.id);

        const answer = await call(null, { path: `/offers/${offer.id}` });

        expect(answer.body).toMatchObject({ available: false });
    });

    it('reads `available` from the status with a back older than the field', async () => {
        const fake = new FakeMesub();
        const offer = fake.addOffer();
        const stopped = fake.addOffer({ status: 'stopped' });
        const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const served = await fake.fetch(input, init);
            if (new URL(String(input)).pathname !== '/v1/offers') return served;
            const body = (await served.json()) as { offers: Record<string, unknown>[] };
            return Response.json({
                offers: body.offers.map(({ available: _gone, ...rest }) => rest),
            });
        }) as typeof globalThis.fetch;
        const client = new Mesub({ apiKey: fake.apiKey, baseUrl: fake.baseUrl, fetch });
        const read = (id: string) =>
            handleWidget(
                client,
                { method: 'GET', path: `/offers/${id}`, body: undefined, contentType: null },
                null,
            );

        expect((await read(offer.id)).body).toMatchObject({ available: true });
        expect((await read(stopped.id)).body).toMatchObject({ available: false });
    });

    it('answers 405 to a write on an offer', async () => {
        const { fake, post } = setup();
        const offer = fake.addOffer();

        expect((await post(ada, `/offers/${offer.id}`)).status).toBe(405);
    });
});

describe('the widget routes: a checkout', () => {
    const urls = {
        email: 'ada@example.com',
        success_url: 'https://shop.example/thanks',
        cancel_url: 'https://shop.example/pricing',
    };

    it('answers the link only, for the signed-in customer, with the email and the URLs', async () => {
        const { fake, post } = setup({ checkoutUrl: (p) => `https://pay.example/${p.id}` });
        const offer = fake.addOffer();

        const answer = await post(ada, `/offers/${offer.id}/checkout`, urls);

        expect(answer).toEqual({ status: 201, body: { url: 'https://pay.example/pur_fake_1' } });
        expect(fake.requests.at(-1)).toMatchObject({
            method: 'POST',
            path: `/v1/offers/${offer.id}/checkouts`,
            body: { external_id: 'user_ada', ...urls },
        });
    });

    it('sends neither email nor URLs when none is set', async () => {
        const { fake, post } = setup();
        const offer = fake.addOffer();

        await post(ada, `/offers/${offer.id}/checkout`);

        expect(fake.requests.at(-1)?.body).toEqual({ external_id: 'user_ada' });
    });

    it('answers 401 to nobody signed in, and calls nothing', async () => {
        const { fake, post } = setup();
        const offer = fake.addOffer();
        const before = fake.requests.length;

        const answer = await post(null, `/offers/${offer.id}/checkout`);

        expect([answer.status, codeOf(answer)]).toEqual([401, 'unauthenticated']);
        expect(fake.requests).toHaveLength(before);
    });

    it('takes JSON only', async () => {
        const { fake, call } = setup();
        const offer = fake.addOffer();

        const answer = await call(ada, {
            method: 'POST',
            path: `/offers/${offer.id}/checkout`,
            contentType: 'application/x-www-form-urlencoded',
        });

        expect(answer.status).toBe(415);
    });

    it('refuses a customer named by wallet: purchases go by external_id or email', async () => {
        const { fake, post } = setup();
        const offer = fake.addOffer();

        const answer = await post(
            { kind: 'wallet', value: WALLET },
            `/offers/${offer.id}/checkout`,
        );

        expect([answer.status, codeOf(answer)]).toEqual([400, 'external_id_required']);
        expect(fake.purchases).toEqual([]);
    });

    it('opens a checkout for a customer named by email, the email the customer', async () => {
        const { fake, post } = setup();
        const offer = fake.addOffer();

        const answer = await post(
            { kind: 'email', value: 'ada@example.com' },
            `/offers/${offer.id}/checkout`,
            { email: 'other@example.com' },
        );

        expect(answer.status).toBe(201);
        expect(fake.purchases).toMatchObject([{ external_id: null, email: 'ada@example.com' }]);
    });

    it('refuses an offer kept off the site', async () => {
        const { fake, post } = setup();
        const offer = fake.addOffer();

        const answer = await post(ada, `/offers/${offer.id}/checkout`, { offers: ['offer_x'] });

        expect([answer.status, codeOf(answer)]).toEqual([404, 'offer_not_found']);
        expect(fake.purchases).toEqual([]);
    });

    it("hands on Mesub's refusals with their codes", async () => {
        const { fake, client, post } = setup();
        const paid = fake.addOffer();
        const archived = fake.addOffer({ access_kind: 'pass' });
        await client.offers.archive(archived.id);
        const first = await client.offers.checkout(paid.id, { external_id: 'user_ada' });
        fake.pay(first.purchase.id);

        const cases = [
            [paid.id, 409, 'offer_already_paid'],
            [archived.id, 409, 'offer_archived'],
            ['offer_nope', 404, 'offer_not_found'],
        ] as const;
        for (const [id, status, code] of cases) {
            const answer = await post(ada, `/offers/${id}/checkout`);

            expect([answer.status, codeOf(answer)]).toEqual([status, code]);
        }
    });

    it('throws when Mesub refuses the API key, never a 401 of the customer', async () => {
        const { fake, post } = setup();
        const offer = fake.addOffer();
        fake.fail({ status: 401, code: 'invalid_api_key' });

        await expect(post(ada, `/offers/${offer.id}/checkout`)).rejects.toBeInstanceOf(MesubError);
    });

    it('answers 405 to a GET of the checkout', async () => {
        const { fake, call } = setup();
        const offer = fake.addOffer();

        expect((await call(ada, { path: `/offers/${offer.id}/checkout` })).status).toBe(405);
    });
});

describe('the widget routes: purchases', () => {
    /** Ada's two paid purchases and an open one, and Bob's paid one. */
    async function bought() {
        const ctx = setup();
        const { fake, client } = ctx;
        const lifetime = fake.addOffer({ name: 'Pro for life' });
        const pass = fake.addOffer({ access_kind: 'pass', access_days: 30, amount: '25000000' });
        const day = (n: number) => new Date(Date.UTC(2026, 11, n)).toISOString();
        const buy = async (offer: string, who: string, paidAt?: string) => {
            const { purchase } = await client.offers.checkout(offer, { external_id: who });
            if (paidAt) fake.pay(purchase.id, { paid_at: paidAt });
            return purchase.id;
        };

        // Ada's open pass comes before her lifetime is paid: a pass is refused to her after it.
        const adaPass = await buy(pass.id, 'user_ada', day(1));
        const bobLifetime = await buy(lifetime.id, 'user_bob', day(2));
        const adaOpen = await buy(pass.id, 'user_ada');
        const adaLifetime = await buy(lifetime.id, 'user_ada', day(3));
        const ids = { adaPass, bobLifetime, adaLifetime, adaOpen };

        return { ...ctx, lifetime, pass, ids };
    }

    it('names the mint of a token off the list, from its asset when Mesub leaves it out, none for SOL', async () => {
        const { fake, client, call } = setup();
        const day = (n: number) => new Date(Date.UTC(2026, 11, n)).toISOString();
        const bonk = fake.addOffer({ mint: BONK, amount: '1500' });
        const sol = fake.addOffer({
            token: 'SOL',
            amount: '1000000',
            access_kind: 'pass',
            access_days: 30,
        });
        // The pass first: a lifetime held refuses a pass of its access.
        for (const [offer, n] of [
            [sol, 1],
            [bonk, 2],
        ] as const) {
            const { purchase } = await client.offers.checkout(offer.id, { external_id: ada.value });
            fake.pay(purchase.id, { paid_at: day(n) });
        }
        // A back that serves no `mint` for a token off the list: the asset still names it.
        const list = client.purchases.list.bind(client.purchases);
        vi.spyOn(client.purchases, 'list').mockImplementation(async (...args) => {
            const page = await list(...args);
            return { ...page, data: page.data.map((each) => ({ ...each, mint: null })) };
        });

        const answer = await call(ada, { path: '/purchases' });

        const shown = (
            answer.body as { purchases: { symbol: string | null; mint: string | null }[] }
        ).purchases;
        expect(shown.map(({ symbol, mint }) => [symbol, mint])).toEqual([
            [null, BONK],
            ['SOL', null],
        ]);
    });

    it("answers the customer's paid purchases only, newest first, as the browser shows them", async () => {
        const { call, lifetime, pass, ids, fake } = await bought();

        const answer = await call(ada, { path: '/purchases' });

        expect(answer.status).toBe(200);
        expect(answer.body).toEqual({
            purchases: [
                {
                    id: ids.adaLifetime,
                    offer: { id: lifetime.id, name: 'Pro for life' },
                    project_name: 'Test project',
                    logo_url: null,
                    amount: '200000000',
                    amount_display: '200',
                    decimals: 6,
                    symbol: 'USDC',
                    mint: USDC_MINT,
                    access_kind: 'lifetime',
                    access_until: null,
                    paid_at: '2026-12-03T00:00:00.000Z',
                    tx_id: `fake_purchase_${ids.adaLifetime}`,
                },
                {
                    id: ids.adaPass,
                    offer: { id: pass.id, name: pass.name },
                    project_name: 'Test project',
                    logo_url: null,
                    amount: '25000000',
                    amount_display: '25',
                    decimals: 6,
                    symbol: 'USDC',
                    mint: USDC_MINT,
                    access_kind: 'pass',
                    access_until: '2026-12-31T00:00:00.000Z',
                    paid_at: '2026-12-01T00:00:00.000Z',
                    tx_id: `fake_purchase_${ids.adaPass}`,
                },
            ],
            has_more: false,
        });
        expect(fake.requests.at(-2)?.query).toEqual({
            external_id: 'user_ada',
            status: 'paid',
            limit: '100',
        });
    });

    it("never shows another customer's", async () => {
        const { call, ids } = await bought();

        const answer = await call(bob, { path: '/purchases' });

        expect((answer.body as { purchases: Array<{ id: string }> }).purchases).toEqual([
            expect.objectContaining({ id: ids.bobLifetime }),
        ]);
    });

    it('drops one Mesub answered for another customer, never shows it', async () => {
        const { client, ids } = await bought();
        const list = client.purchases.list.bind(client.purchases);
        client.purchases.list = async (params, options) => {
            const page = await list({ ...params, external_id: 'user_bob' }, options);
            return page;
        };

        const answer = await handleWidget(
            client,
            { method: 'GET', path: '/purchases', body: undefined, contentType: null },
            ada,
        );

        expect(answer.body).toEqual({ purchases: [], has_more: false });
        expect(ids.bobLifetime).toBeTruthy();
    });

    it('answers 401 to nobody signed in, and 400 to a customer named by wallet', async () => {
        const { call } = await bought();

        const signedOut = await call(null, { path: '/purchases' });
        expect([signedOut.status, codeOf(signedOut)]).toEqual([401, 'unauthenticated']);

        const answer = await call({ kind: 'wallet', value: WALLET }, { path: '/purchases' });
        expect([answer.status, codeOf(answer)]).toEqual([400, 'external_id_required']);
    });

    it("lists an email-named customer's purchases: those with that email and no external_id", async () => {
        const { fake, client, call } = setup();
        const offer = fake.addOffer({ access_kind: 'pass', access_days: 30 });
        const mine = await client.offers.checkout(offer.id, { email: 'Ada@Example.com' });
        fake.pay(mine.purchase.id);
        // The same email under an external id: another customer's.
        const theirs = await client.offers.checkout(offer.id, {
            external_id: 'user_ada',
            email: 'ada@example.com',
        });
        fake.pay(theirs.purchase.id);

        const answer = await call(
            { kind: 'email', value: 'ada@example.com' },
            { path: '/purchases' },
        );

        const body = answer.body as { purchases: Array<{ id: string }> };
        expect(body.purchases.map((each) => each.id)).toEqual([mine.purchase.id]);
    });

    it('reads every page, up to five', async () => {
        const { fake, client, call } = setup();
        const pass = fake.addOffer({ access_kind: 'pass' });
        for (let i = 0; i < 150; i++) {
            const { purchase } = await client.offers.checkout(pass.id, { external_id: 'user_ada' });
            fake.pay(purchase.id);
        }

        const answer = await call(ada, { path: '/purchases' });

        const body = answer.body as { purchases: unknown[]; has_more: boolean };
        expect(body.purchases).toHaveLength(150);
        expect(body.has_more).toBe(false);
        expect(fake.requests.filter((each) => each.path === '/v1/purchases')).toHaveLength(2);
    });

    it('answers 405 to a write, and 404 under it', async () => {
        const { post, call } = await bought();

        expect((await post(ada, '/purchases')).status).toBe(405);
        expect((await call(ada, { path: '/purchases/pur_fake_1' })).status).toBe(404);
    });
});

describe('the widget routes for offers, mounted', () => {
    it('serves an offer through Express without asking who is signed in', async () => {
        const fake = new FakeMesub({ plans: ['pro'] });
        const offer = fake.addOffer();
        const customer = vi.fn(() => null);
        const app = express().use('/api/mesub', mesubRoutes({ client: fake.client(), customer }));

        const answer = await request(app).get(`/api/mesub/offers/${offer.id}`);

        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({ id: offer.id, available: true });
        expect(customer).not.toHaveBeenCalled();
    });

    it('opens a checkout through Express with the URLs of the options', async () => {
        const fake = new FakeMesub({ plans: ['pro'] });
        const offer = fake.addOffer();
        const app = express().use(
            '/api/mesub',
            mesubRoutes({
                client: fake.client(),
                customer: () => ({ external_id: 'user_ada' }),
                email: () => 'ada@example.com',
                successUrl: (req) => `https://shop.example/thanks?from=${req.get('x-page')}`,
                cancelUrl: 'https://shop.example/pricing',
            }),
        );

        const answer = await request(app)
            .post(`/api/mesub/offers/${offer.id}/checkout`)
            .set('x-page', 'home')
            .send({});

        expect(answer.status).toBe(201);
        expect(Object.keys(answer.body)).toEqual(['url']);
        expect(fake.requests.at(-1)?.body).toEqual({
            external_id: 'user_ada',
            email: 'ada@example.com',
            success_url: 'https://shop.example/thanks?from=home',
            cancel_url: 'https://shop.example/pricing',
        });
    });

    it('asks for no URL on any other request', async () => {
        const fake = new FakeMesub({ plans: ['pro'] });
        const successUrl = vi.fn(() => 'https://shop.example/thanks');
        const app = express().use(
            '/api/mesub',
            mesubRoutes({
                client: fake.client(),
                customer: () => ({ external_id: 'user_ada' }),
                successUrl,
            }),
        );

        await request(app).get('/api/mesub/purchases');

        expect(successUrl).not.toHaveBeenCalled();
    });

    it('serves the offer, the checkout and the purchases through Next', async () => {
        const fake = new FakeMesub({ plans: ['pro'] });
        const offer = fake.addOffer();
        const { GET, POST } = mesubRouteHandlers({
            client: fake.client(),
            customer: (req) =>
                req.headers.get('x-user') ? { external_id: req.headers.get('x-user')! } : null,
            successUrl: 'https://shop.example/thanks',
        });
        const at = (path: string) => ({ params: Promise.resolve({ mesub: path.split('/') }) });

        const shown = await GET(
            new Request(`https://shop.example/api/mesub/offers/${offer.id}`),
            at(`offers/${offer.id}`),
        );
        expect(shown.status).toBe(200);

        const checkout = await POST(
            new Request(`https://shop.example/api/mesub/offers/${offer.id}/checkout`, {
                method: 'POST',
                headers: { 'content-type': JSON_TYPE, 'x-user': 'user_ada' },
                body: '{}',
            }),
            at(`offers/${offer.id}/checkout`),
        );
        expect(checkout.status).toBe(201);
        expect(fake.requests.at(-1)?.body).toEqual({
            external_id: 'user_ada',
            success_url: 'https://shop.example/thanks',
        });

        const purchases = await GET(
            new Request('https://shop.example/api/mesub/purchases'),
            at('purchases'),
        );
        expect(purchases.status).toBe(401);
    });

    it('refuses options it cannot use when the routes are built', () => {
        const customer = () => null;

        expect(() => checkWidgetOptions({ customer, offers: ['a/b'] })).toThrow(TypeError);
        expect(() => checkWidgetOptions({ customer, successUrl: 7 as never })).toThrow(TypeError);
        expect(() =>
            checkWidgetOptions({ customer, offers: ['offer_1'], cancelUrl: 'https://x.example' }),
        ).not.toThrow();
    });
});
