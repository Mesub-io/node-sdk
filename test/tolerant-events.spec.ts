/**
 * Mesub-io/node-sdk#228: an event of any type, its `data` of any shape,
 * never costs a page, a retrieve or a delivery. The published 0.1.7 read
 * every event's `data` as a subscription and threw `unexpected` on all
 * three once a project had one paid purchase (OTP review v2, finding A):
 * `events.list()`, `events.list({ limit: 1 })`, `events.retrieve` of the
 * `purchase.paid` event, `verifyWebhook` and `mesub.webhooks.verify` of its
 * delivery. The bodies below are the ones backend main served in that run.
 */
import { expectTypeOf } from 'vitest';

import {
    Mesub,
    MesubError,
    verifyWebhook,
    type MesubEvent,
    type Purchase,
    type ServerSubscription,
    type WebhookEvent,
} from '../src/index.js';
import { FakeMesub, signWebhook } from '../src/testing.js';
import { json, mockFetch } from './helpers.js';

const SECRET = 'whsec_bWVzdWItZmFrZS13ZWJob29rLWtleS0x';
const WALLET = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const USDC_DEVNET = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const DEVNET = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';

/** `purchase.paid` as backend main served and signed it: no sequence, an empty detail. */
const PURCHASE_PAID = {
    id: 'evt_cmj5purchase0001',
    object: 'event',
    type: 'purchase.paid',
    created_at: '2026-12-14T10:00:05.000Z',
    network: 'devnet',
    api_version: '2026-10-02',
    data: {
        id: 'cmj5pur0001',
        status: 'paid',
        offer_id: 'cmj5off0001',
        slug: 'pro',
        external_id: 'buyer_7',
        email: null,
        wallet: WALLET,
        chain: DEVNET,
        asset: `${DEVNET}/token:${USDC_DEVNET}`,
        decimals: 6,
        amount: '50000000',
        amount_to_merchant: '50000000',
        tx_id: '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW',
        access_kind: 'lifetime',
        access_until: null,
        paid_at: '2026-12-14T10:00:04.000Z',
        created_at: '2026-12-14T09:59:00.000Z',
    },
    detail: {},
};

/** The project's subscription for `user_42`, as served beside it. */
const SUBSCRIPTION = {
    id: 'cmj5sub0001',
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
    email: null,
    external_id: 'user_42',
    trial_ends_at: null,
    trial_days: null,
    current_period_start: '2026-12-14T09:00:00.000Z',
    current_period_end: '2027-01-13T09:00:00.000Z',
    next_charge_at: '2027-01-13T09:00:00.000Z',
    next_retry_at: null,
    retry_deadline: null,
    next_retry_number: null,
    retries_allowed: null,
    access_until: '2027-01-13T09:00:00.000Z',
    closable: false,
    closable_from: null,
    created_at: '2026-11-14T09:00:00.000Z',
    confirmed_at: '2026-11-14T09:00:05.000Z',
    deposit: null,
};

const RENEWED = {
    id: 'evt_cmj5renewed0001',
    object: 'event',
    type: 'subscription.renewed',
    created_at: '2026-12-14T09:00:05.000Z',
    network: 'devnet',
    api_version: '2026-10-02',
    sequence: 3,
    data: SUBSCRIPTION,
    detail: {
        amount: '9990000',
        mint: USDC_DEVNET,
        period_start: '2026-12-14T09:00:00.000Z',
        period_end: '2027-01-13T09:00:00.000Z',
        signature:
            '5wHu1qwD4kLDLoREEPBpKvGvhbxWFxFFfr5nQq7dxAsRRDXvHRqpNvfsCvC1qzjWQhqmPtBb8LnZjKmvpehJqSWk',
        amount_received: '9990000',
    },
};

/** An event of a type no release knows yet, around a `data`. */
function newer(type: string, data: unknown, extra: object = {}) {
    return {
        id: `evt_newer_${type.replace(/\W/g, '_')}`,
        object: 'event',
        type,
        created_at: '2026-12-14T11:00:00.000Z',
        network: 'devnet',
        api_version: '2026-10-02',
        data,
        detail: { anything: [1, 2] },
        ...extra,
    };
}

/**
 * Types Mesub might add: each `data` would have stopped 0.1.7, which read
 * it as a subscription (`late_reason is missing`, or not an object).
 */
const NEWER = [
    newer('purchase.refunded', { refund_id: 'ref_1', amount: '50000000' }),
    newer('subscription.moved', { id: 'cmj5sub0001', days_left: 3 }),
    newer('payout.sent', null),
    newer('invoice.finalized', ['line_1', 'line_2']),
    newer('dispute.opened', 'dsp_1', { detail: null }),
];

const SINCE = '2026-10-16T09:00:00.000Z';

function page(data: unknown[], has_more = false) {
    return { data, has_more, available_since: SINCE };
}

function client(fetch: typeof globalThis.fetch) {
    return new Mesub({
        apiKey: 'SUB_test',
        baseUrl: 'https://api.test',
        fetch,
        maxRetries: 0,
        webhookSecret: SECRET,
    });
}

async function signed(event: object) {
    return signWebhook(event, { secret: SECRET, id: 'msg_cmj5delivery' });
}

describe('what 0.1.7 threw on, against backend main', () => {
    it('events.list() with no filter reads the page holding a sale', async () => {
        const { fetch, calls } = mockFetch(json(200, page([PURCHASE_PAID, RENEWED])));

        const list = await client(fetch).events.list();

        expect(calls[0]!.url.search).toBe('');
        expect(list).toEqual(page([PURCHASE_PAID, RENEWED]));
        expect(list.data.map((event) => event.type)).toEqual([
            'purchase.paid',
            'subscription.renewed',
        ]);
    });

    it('events.list({ limit: 1 }), the sale alone on the page', async () => {
        const { fetch, calls } = mockFetch(json(200, page([PURCHASE_PAID], true)));

        await expect(client(fetch).events.list({ limit: 1 })).resolves.toEqual(
            page([PURCHASE_PAID], true),
        );
        expect(calls[0]!.url.searchParams.get('limit')).toBe('1');
    });

    it('events.retrieve of the purchase.paid event', async () => {
        const { fetch, calls } = mockFetch(json(200, PURCHASE_PAID));

        const event = await client(fetch).events.retrieve(PURCHASE_PAID.id);

        expect(calls[0]!.url.pathname).toBe(`/v1/events/${PURCHASE_PAID.id}`);
        expect(event).toEqual(PURCHASE_PAID);
        if (event.type !== 'purchase.paid') throw new Error('not narrowed');
        expect(event.data.slug).toBe('pro');
    });

    it('verifyWebhook of the purchase.paid delivery', async () => {
        const { body, headers } = await signed(PURCHASE_PAID);

        await expect(verifyWebhook(body, headers, { secret: SECRET })).resolves.toEqual({
            ...PURCHASE_PAID,
            delivery_id: 'msg_cmj5delivery',
        });
    });

    it('mesub.webhooks.verify of the purchase.paid delivery', async () => {
        const { fetch } = mockFetch();
        const { body, headers } = await signed(PURCHASE_PAID);

        await expect(client(fetch).webhooks.verify(body, headers)).resolves.toMatchObject({
            type: 'purchase.paid',
            data: { external_id: 'buyer_7', slug: 'pro' },
        });
    });
});

describe('a type newer than this release', () => {
    it('never costs the page it is on: each newer event as sent, the known ones checked', async () => {
        const served = page([PURCHASE_PAID, ...NEWER, RENEWED]);
        const { fetch } = mockFetch(json(200, structuredClone(served)));

        // Exactly as sent: nothing filled in, nothing dropped.
        await expect(client(fetch).events.list()).resolves.toEqual(served);
    });

    it.each(NEWER.map((event) => [event.type, event] as const))(
        'events.retrieve hands back %s',
        async (_type, event) => {
            const { fetch } = mockFetch(json(200, event));

            await expect(client(fetch).events.retrieve(event.id)).resolves.toEqual(event);
        },
    );

    it.each(NEWER.map((event) => [event.type, event] as const))(
        'verifyWebhook and mesub.webhooks.verify hand back %s',
        async (_type, event) => {
            const { fetch } = mockFetch();
            const { body, headers } = await signed(event);
            const expected = { ...event, delivery_id: 'msg_cmj5delivery' };

            await expect(verifyWebhook(body, headers, { secret: SECRET })).resolves.toEqual(
                expected,
            );
            await expect(client(fetch).webhooks.verify(body, headers)).resolves.toEqual(expected);
        },
    );

    it('has its envelope checked all the same: an event with no id is no event', async () => {
        const { id: _, ...noId } = newer('payout.sent', null);
        const { fetch } = mockFetch(json(200, page([noId])));

        const error = await client(fetch)
            .events.list()
            .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(MesubError);
        expect(error).toMatchObject({ code: 'unexpected' });
        expect((error as MesubError).message).toMatch(/data\[0\]\.id is missing/);
    });

    it('says which item of a page is no object, rather than a TypeError', async () => {
        const { fetch } = mockFetch(json(200, page([RENEWED, null])));

        await expect(client(fetch).events.list()).rejects.toMatchObject({
            code: 'unexpected',
            message: expect.stringMatching(/data\[1\] is not an object/),
        });
    });

    it('drops the cached answers a newer subscription event names, as a subscription', async () => {
        const fake = new FakeMesub();
        const mesub = fake.client();
        fake.grant(WALLET, 'pro', { revalidate_after: 3600 });
        await expect(mesub.hasAccess(WALLET, 'pro')).resolves.toBe(true);
        fake.deny(WALLET, 'pro');

        const { headers, body } = await signWebhook(
            newer('subscription.trial_ended', { ...SUBSCRIPTION, access: false }),
            { secret: fake.webhookSecret },
        );
        await mesub.webhooks.verify(body, headers);

        await expect(mesub.hasAccess(WALLET, 'pro')).resolves.toBe(false);
    });

    it('drops nothing, and throws nothing, when its data names no subscription', async () => {
        const fake = new FakeMesub();
        const mesub = fake.client();
        fake.grant(WALLET, 'pro', { revalidate_after: 3600 });
        await mesub.hasAccess(WALLET, 'pro');
        const asked = fake.requests.length;

        for (const event of NEWER) {
            const { headers, body } = await signWebhook(event, { secret: fake.webhookSecret });
            await expect(mesub.webhooks.verify(body, headers)).resolves.toMatchObject({
                type: event.type,
            });
        }
        await mesub.hasAccess(WALLET, 'pro');

        expect(fake.requests.length).toBe(asked);
    });
});

describe('the types', () => {
    it('narrow a known type to its own data and detail, a newer one falls to default', () => {
        // Compiled, not run: what a merchant's handler reads once narrowed.
        function handle(event: WebhookEvent): string {
            switch (event.type) {
                case 'purchase.paid':
                    expectTypeOf(event.data).toEqualTypeOf<Purchase>();
                    return event.data.slug;
                case 'subscription.renewed':
                    expectTypeOf(event.data).toEqualTypeOf<ServerSubscription>();
                    return event.detail.amount;
                default: {
                    // A newer type: its type a string, its data unchecked.
                    const type: string = event.type;
                    const data: unknown = event.data;
                    return `${type} ${JSON.stringify(data)}`;
                }
            }
        }

        expect(handle).toBeTypeOf('function');
        expectTypeOf<MesubEvent['type']>().toEqualTypeOf<string>();
        expectTypeOf<
            Extract<MesubEvent, { type: 'purchase.paid' }>['data']
        >().toEqualTypeOf<Purchase>();
    });
});
