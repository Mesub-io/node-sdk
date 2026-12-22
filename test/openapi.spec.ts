import { readFileSync } from 'node:fs';

import { Validator } from '@cfworker/json-schema';

import { Mesub } from '../src/index.js';
import { FakeMesub } from '../src/testing.js';
import type { WebhookEventType } from '../src/webhooks.js';

/**
 * What the fake serves, held to the back's own contract: Mesub-io/backend
 * `openapi/v1.json` at this commit, copied as is to
 * `test/fixtures/openapi-v1.json`. When the back's contract moves, copy it
 * again (`git -C ../backend show origin/otp-v1:openapi/v1.json`) and move the
 * commit here: what the SDK no longer agrees with fails below.
 *
 * Every answer is checked against the schema the spec names for its route
 * and status, held strict: an object that lists its `properties` takes no
 * other, so a field the fake serves and the back does not fails as surely as
 * one it leaves out. The fake is built from the SDK's own types, so this is
 * where the types and the back's contract meet without a back running.
 */
// Mesub-io/backend otp-v1, activate keeping its payout or refused (#871).
const BACKEND_COMMIT = '3b5a9e9f04bf6e593209cf0cd85105f1a58e6750';

interface Spec {
    info: { version: string };
    paths: Record<string, Record<string, { responses: Record<string, Response3> }>>;
    webhooks: Record<string, { post: { requestBody: Response3 } }>;
    components: {
        schemas: Record<string, Schema>;
        headers: Record<string, { schema: Schema; required?: boolean }>;
    };
}
interface Response3 {
    content?: { 'application/json'?: { schema: Schema } };
    headers?: Record<string, { $ref?: string }>;
}
type Schema = Record<string, unknown>;

const spec = JSON.parse(
    readFileSync(new URL('./fixtures/openapi-v1.json', import.meta.url), 'utf8'),
) as Spec;

/**
 * The free trial fields, served by the fake ahead of the back: this release
 * reads them before any Mesub sends them. Added to the schemas here, null
 * only. Once the fixture has them, this fails: remove it.
 */
const AHEAD: Array<[schema: string, field: string]> = [
    ['Subscription', 'trial_ends_at'],
    ['Subscription', 'trial_days'],
    ['Subscription', 'resume_until'],
    ['Subscription', 'reopened_at'],
    ['AccessAnswer', 'trial_ends_at'],
    ['AccessAnswer', 'trial_days'],
    ['AccessAnswer', 'resume_until'],
    ['Plan', 'trial_days'],
    ['SubscribeResult', 'trial_days'],
    ['SubscribeResult', 'no_charge_until'],
];
// Not a trial's own: a date, or null.
const AHEAD_SCHEMAS: Record<string, Schema> = {
    resume_until: { type: ['string', 'null'] },
    reopened_at: { type: ['string', 'null'] },
};
for (const [name, field] of AHEAD) {
    const properties = spec.components.schemas[name]!['properties'] as Record<string, Schema>;
    if (field in properties)
        throw new Error(`The fixture has ${name}.${field}: drop it from AHEAD.`);
    properties[field] = AHEAD_SCHEMAS[field] ?? { type: 'null' };
}

/**
 * Every object schema that lists its properties, closed to any other. An
 * `allOf` (an `Error` and the fields its code adds, `SubscribeConflict`) is
 * closed as a whole: its parts stay open, a part named by `$ref` copied in
 * open, and what none of them lists fails.
 */
function strict(schema: unknown, open = false): unknown {
    if (Array.isArray(schema)) return schema.map((each) => strict(each));
    if (typeof schema !== 'object' || schema === null) return schema;

    const copy = Object.fromEntries(
        Object.entries(schema).map(([key, value]) => [
            key,
            // `examples` and `example` are data, not schemas.
            key === 'examples' || key === 'example'
                ? value
                : key === 'allOf'
                  ? (value as unknown[]).map(part)
                  : strict(value),
        ]),
    );
    if ('allOf' in copy && !('unevaluatedProperties' in copy)) {
        copy['unevaluatedProperties'] = false;
    }
    if (!open && 'properties' in copy && !('additionalProperties' in copy)) {
        copy['additionalProperties'] = false;
    }
    return copy;
}

/** A part of an `allOf`, open: a `$ref` to a schema of the spec is copied in. */
function part(schema: unknown): unknown {
    const name = /^#\/components\/schemas\/(.+)$/.exec(
        String((schema as { $ref?: unknown }).$ref),
    )?.[1];

    return strict(name === undefined ? schema : spec.components.schemas[name], true);
}

const components = strict(spec.components) as Spec['components'];

/** What `instance` breaks of `schema`, read against the spec's components; empty when nothing. */
function problems(schema: Schema, instance: unknown): string[] {
    const validator = new Validator(
        { ...(strict(schema) as Schema), components },
        '2020-12',
        false,
    );
    const { errors } = validator.validate(instance);

    // The leaves only: "A subschema had errors" says nothing of where.
    return errors
        .filter((error) => !/subschema|does not match schema/.test(error.error))
        .map((error) => `${error.instanceLocation}: ${error.error}`);
}

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });

/** The spec's routes, each as a pattern of the paths it serves. */
const ROUTES = Object.keys(spec.paths).map((route) => ({
    route,
    pattern: new RegExp(`^${route.replace(/\{[^}]+\}/g, '[^/]+')}$`),
}));

interface Seen {
    method: string;
    route: string;
    status: number;
    body: unknown;
    headers: Headers;
}

/** A fake, a client on it, and every answer it gave on a route of the spec. */
function recorded(options: ConstructorParameters<typeof FakeMesub>[0] = {}) {
    const fake = new FakeMesub(options);
    const seen: Seen[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
        const response = await fake.fetch(input, init);
        const url = new URL(String(input));
        const path = url.pathname.slice(new URL(fake.baseUrl).pathname.replace(/\/+$/, '').length);
        const route = ROUTES.find((each) => each.pattern.test(path))?.route;
        // Nest's own 404 for a route it does not have is no answer of the spec.
        if (route !== undefined) {
            seen.push({
                method: (init?.method ?? 'GET').toLowerCase(),
                route,
                status: response.status,
                body: await response.clone().json(),
                headers: response.headers,
            });
        }
        return response;
    };
    const client = (apiKey = fake.apiKey) =>
        new Mesub({
            apiKey,
            baseUrl: fake.baseUrl,
            fetch,
            maxRetries: 0,
            webhookSecret: fake.webhookSecret,
        });

    return { fake, client, seen, fetch };
}

/**
 * What a header's value breaks of its schema: an integer header is read as
 * the number it spells, digits only.
 */
function headerProblems(schema: Schema, value: string): string[] {
    if (schema['type'] !== 'integer') return problems(schema, value);

    return /^-?[0-9]+$/.test(value) ? problems(schema, Number(value)) : ['not an integer'];
}

/**
 * Each answer seen, against the schema the spec names for its route and
 * status, and its headers: every one the spec marks required is sent, and
 * every one named and sent holds to its schema.
 */
function expectContract(seen: Seen[]) {
    expect(seen.length).toBeGreaterThan(0);
    for (const { method, route, status, body, headers } of seen) {
        const label = `${method.toUpperCase()} ${route} ${status}`;
        const answer = spec.paths[route]?.[method]?.responses[String(status)];
        const schema = answer?.content?.['application/json']?.schema;

        expect(schema, `${label}: the spec names no such answer`).toBeDefined();
        expect(problems(schema!, body), label).toEqual([]);
        expect(Object.keys(answer?.headers ?? {}), `${label}: headers named`).toEqual(
            expect.arrayContaining(['Mesub-Version', 'Mesub-Request-Id']),
        );
        for (const [name, { $ref }] of Object.entries(answer?.headers ?? {})) {
            const header = components.headers[String($ref).split('/').pop()!]!;
            const value = headers.get(name);

            if (header.required) expect(value, `${label}: ${name} missing`).not.toBeNull();
            if (value !== null) {
                expect(headerProblems(header.schema, value), `${label}: ${name}`).toEqual([]);
            }
        }
    }
}

const WALLET = 'SysvarRent111111111111111111111111111111111';
const OTHER = 'SysvarC1ock11111111111111111111111111111111';
const signed = { signature: 'fake_signature' };

describe(`the fake against the back's openapi/v1.json (${BACKEND_COMMIT.slice(0, 7)})`, () => {
    it('is the contract of the version this release sends', async () => {
        const { API_VERSION } = await import('../src/version.js');
        const versions = (
            spec.components.schemas['Event']!['properties'] as Record<string, Schema>
        )['api_version']!['enum'];

        expect(versions).toContain(API_VERSION);
    });

    it('checks strictly: a field too many, or one missing, fails', () => {
        const { stop_reason: _, ...missing } = {
            ...JSON.parse(JSON.stringify(spec.paths['/v1/events']!['get']!.responses['200']!)),
        }.content['application/json'].example.data[0].data;

        expect(problems(ref('Subscription'), missing)).not.toEqual([]);
        expect(
            problems(ref('Subscription'), { ...missing, stop_reason: null, extra: 1 }),
        ).not.toEqual([]);
        expect(problems(ref('Subscription'), { ...missing, stop_reason: null })).toEqual([]);

        // An `allOf` is closed as a whole: what neither part lists fails.
        const conflict = spec.paths['/v1/subscriptions']!['post']!.responses['409']!.content![
            'application/json'
        ]! as unknown as { example: Record<string, unknown> };
        const { request_id: __, ...unnamed } = conflict.example;

        expect(problems(ref('SubscribeConflict'), conflict.example)).toEqual([]);
        expect(problems(ref('SubscribeConflict'), unnamed)).not.toEqual([]);
        expect(problems(ref('SubscribeConflict'), { ...conflict.example, extra: 1 })).not.toEqual(
            [],
        );
    });

    it('answers the project, plans and access as the spec says', async () => {
        const { fake, client, seen } = recorded({
            plans: ['pro', 'team', { slug: 'bonk', token: { name: 'Bonk' } }],
        });
        const mesub = client();
        fake.grant(WALLET, 'pro');
        fake.grant({ external_id: 'user_42' }, 'team', {
            status: 'cancelled',
            cancelled_at: '2026-10-01T00:00:00.000Z',
            access_until: new Date(Date.now() + 86_400_000).toISOString(),
        });
        fake.deny(OTHER, 'pro', {
            status: 'stopped',
            late_reason: 'authority_closed',
            stop_reason: 'authority_closed',
        });
        fake.deny(OTHER, 'team', { status: 'ended', end_reason: 'closed_elsewhere' });
        fake.grant({ email: 'ada@example.com' }, 'pro', {
            blocked_since: '2026-10-01T00:00:00.000Z',
            blocked_reason: 'receiver_account_frozen',
        });

        await mesub.project();
        await mesub.plans.list();
        await mesub.plans.retrieve('bonk');
        await mesub.plans.retrieve('nope').catch(() => null);
        await mesub.access(WALLET, 'pro');
        await mesub.access(WALLET, 'team');
        await mesub.access({ external_id: 'user_42' }, 'team');
        await mesub.access(OTHER, 'pro');
        await mesub.access(OTHER, 'team');
        await mesub.access({ email: 'ada@example.com' }, 'pro');
        await mesub.accessList(OTHER);
        await mesub.accessList({ external_id: 'nobody' });
        await mesub.access('not a wallet', 'pro').catch(() => null);
        await client('SUB_wrong')
            .access(WALLET, 'pro')
            .catch(() => null);

        expectContract(seen);
        expect(seen.map(({ status }) => status)).toEqual(
            expect.arrayContaining([200, 400, 401, 404]),
        );
    });

    it('answers subscribing, its reads, its attempts and what stops it as the spec says', async () => {
        const { fake, client, seen } = recorded();
        const mesub = client();

        const created = await mesub.subscriptions.create({
            plan: 'pro',
            wallet: WALLET,
            external_id: 'user_42',
            email: 'ada@example.com',
        });
        const { id } = created.subscription;
        await mesub.subscriptions.transaction(id);
        await mesub.subscriptions.submit(id, {
            transaction: created.transaction,
            terms_signature: 'signed',
        });
        await mesub.subscriptions.create({ plan: 'pro', wallet: WALLET }).catch(() => null);
        fake.setAttempts(id, [
            {},
            { outcome: 'rejected', reason: 'insufficient_balance', signature: null, retry: true },
            { outcome: 'blocked', reason: 'mesub', signature: null, amount_usd: null },
        ]);
        await mesub.access(WALLET, 'pro', { attempts: true });
        await mesub.subscriptions.retrieve(id);
        await mesub.subscriptions.list({ external_id: 'user_42' });
        await mesub.subscriptions.attempts(id, { limit: 2 });
        await mesub.subscriptions.retry(id).catch(() => null);

        await mesub.subscriptions.cancel(id);
        await mesub.subscriptions.confirmCancel(id, signed);
        // 409 subscription_cancelled, with the fields that code adds.
        await mesub.subscriptions
            .create({
                plan: 'pro',
                wallet: WALLET,
                external_id: 'user_42',
                email: 'ada@example.com',
            })
            .catch(() => null);
        await mesub.subscriptions.close(id).catch(() => null);
        await mesub.subscriptions.resume(id);
        await mesub.subscriptions.confirmResume(id, signed);

        const late = fake.addSubscription({
            wallet: OTHER,
            plan: 'pro',
            status: 'unpaid',
            payment_status: 'late',
            late_reason: 'insufficient_balance',
            next_retry_at: new Date(Date.now() + 86_400_000).toISOString(),
            next_retry_number: 1,
            retries_allowed: 3,
        });
        await mesub.subscriptions.retry(late.id);
        const dead = fake.addSubscription({
            wallet: OTHER,
            plan: 'team',
            status: 'stopped',
            access: false,
            payment_status: 'none',
            late_reason: 'authority_closed',
            stop_reason: 'authority_closed',
        });
        await mesub.subscriptions.close(dead.id);
        await mesub.subscriptions.confirmClose(dead.id, signed);
        await mesub.subscriptions.retrieve('sub_nobody').catch(() => null);

        expectContract(seen);
        expect(new Set(seen.map(({ route }) => route))).toEqual(
            new Set([
                '/v1/subscriptions',
                '/v1/subscriptions/{id}/transaction',
                '/v1/subscriptions/{id}/submit',
                '/v1/access',
                '/v1/subscriptions/{id}',
                '/v1/subscriptions/{id}/attempts',
                '/v1/subscriptions/{id}/retry',
                '/v1/subscriptions/{id}/cancel',
                '/v1/subscriptions/{id}/cancel/confirm',
                '/v1/subscriptions/{id}/close',
                '/v1/subscriptions/{id}/resume',
                '/v1/subscriptions/{id}/resume/confirm',
                '/v1/subscriptions/{id}/close/confirm',
            ]),
        );
    });

    it("answers a 503 with the Retry-After Mesub sends, submit's and retry's own", async () => {
        const { fake, client, seen } = recorded();
        const mesub = client();
        const created = await mesub.subscriptions.create({ plan: 'pro', wallet: WALLET });
        const { id } = created.subscription;

        fake.fail({ status: 503, code: 'network_unavailable' });
        await mesub.subscriptions.create({ plan: 'pro', wallet: WALLET }).catch(() => null);
        fake.fail({ status: 503, code: 'unavailable' });
        const submit = mesub.subscriptions
            .submit(
                id,
                { transaction: created.transaction, terms_signature: 'signed' },
                {
                    budget: 1,
                },
            )
            .catch((error: unknown) => error);
        const retry = await mesub.subscriptions.retry(id).catch((error: unknown) => error);

        expectContract(seen);
        expect(await submit).toMatchObject({ apiCode: 'unavailable', retryAfter: 2_000 });
        expect(retry).toMatchObject({ apiCode: 'unavailable', retryAfter: 20_000 });
        expect(
            seen.slice(1).map(({ status, headers }) => [status, headers.get('retry-after')]),
        ).toEqual([
            [503, '10'],
            [503, '2'],
            [503, '20'],
        ]);
    });

    it('answers the version asked, and refuses one it does not serve, after the key', async () => {
        const { fake, seen, fetch } = recorded();
        const ask = (version: string | null, key = fake.apiKey) =>
            fetch(`${fake.baseUrl}/v1/plans`, {
                headers: {
                    authorization: `Bearer ${key}`,
                    ...(version !== null && { 'mesub-version': version }),
                },
            });

        const answers = await Promise.all([
            ask('2026-10-02'),
            ask(null),
            ask('2026-11-01'),
            ask(''),
            ask('latest', 'SUB_wrong'),
        ]);

        expect(answers.map((each) => each.status)).toEqual([200, 200, 400, 400, 401]);
        expect(answers.map((each) => each.headers.get('mesub-version'))).toEqual(
            Array(5).fill('2026-10-02'),
        );
        await expect(answers[2]!.json()).resolves.toMatchObject({
            code: 'unsupported_version',
            retryable: false,
            message: 'Mesub-Version must be one of the versions this API serves: 2026-10-02.',
        });
        expectContract(seen);
        expect(seen).toHaveLength(5);
    });

    it('answers events as the spec says', async () => {
        const { fake, client, seen } = recorded();
        const mesub = client();
        const created = await mesub.subscriptions.create({ plan: 'pro', wallet: WALLET });
        await mesub.subscriptions.submit(created.subscription.id, {
            transaction: created.transaction,
            terms_signature: 'signed',
        });
        for (const type of [
            'subscription.renewal_upcoming',
            'subscription.renewed',
            'subscription.payment_failed',
            'subscription.stopped',
            'subscription.expired',
        ] as const) {
            fake.addEvent(type, { subscription: { id: created.subscription.id } });
        }
        fake.addEvent('subscription.access_revoked');
        fake.addEvent('subscription.renewed', { sequence: null });
        fake.addEvent('subscription.paused');
        fake.addEvent('subscription.unpaused');
        fake.addEvent('subscription.ended', {
            subscription: { status: 'ended', end_reason: 'cancelled', access: false },
        });

        const { data } = await mesub.events.list();
        await mesub.events.list({ type: 'subscription.renewed', limit: 1 });
        await mesub.events.list({ type: 'subscription.access_granted' });
        await mesub.events.retrieve(data[0]!.id);
        await mesub.events.retrieve('evt_nobody').catch(() => null);
        await mesub.events.list({ limit: 0 }).catch(() => null);

        expectContract(seen);
        expect(data).toHaveLength(11);
    });

    it.each([
        'subscription.created',
        'subscription.renewal_upcoming',
        'subscription.renewed',
        'subscription.payment_failed',
        'subscription.stopped',
        'subscription.cancelled',
        'subscription.resumed',
        'subscription.ended',
        'subscription.expired',
        'subscription.access_granted',
        'subscription.access_revoked',
    ] satisfies WebhookEventType[])('signs a %s webhook whose body is an Event', async (type) => {
        const { body } = await new FakeMesub().webhook(type);

        expect(problems(ref('Event'), JSON.parse(body))).toEqual([]);
    });

    it.each(Object.keys(spec.webhooks))(
        'signs a %s webhook as the spec describes that webhook',
        async (type) => {
            const schema =
                spec.webhooks[type]!.post.requestBody.content!['application/json']!.schema;
            const { body } = await new FakeMesub().webhook(type as WebhookEventType, {
                ...(type === 'test' && { subscription: { id: 'sub_test' } }),
            });

            expect(problems(schema, JSON.parse(body))).toEqual([]);
        },
    );

    it('raises the access events of its own changes as the spec says, when asked', async () => {
        const { fake, client, seen } = recorded({ accessEvents: true });
        const mesub = client();
        const created = await mesub.subscriptions.create({ plan: 'pro', wallet: WALLET });
        const { id } = created.subscription;
        await mesub.subscriptions.submit(id, {
            transaction: created.transaction,
            terms_signature: 'signed',
        });
        fake.park(id);
        fake.unpark(id);

        const { data } = await mesub.events.list({ subscription: id });

        expectContract(seen);
        expect(data.map(({ type, sequence }) => [type, sequence])).toEqual([
            ['subscription.unpaused', 4],
            ['subscription.paused', 3],
            ['subscription.access_granted', 2],
            ['subscription.created', 1],
        ]);
    });
});
