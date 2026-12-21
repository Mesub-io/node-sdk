import { API_VERSION_HEADER, CLIENT_FEATURES_HEADER } from './version.js';

/**
 * The client's options, checked once at `new Mesub()`: a wrong one throws a
 * TypeError there, never a 401 or a 1 ms timeout on every call later.
 */

/** The longest delay `setTimeout` keeps: beyond it, it fires at once. */
const MAX_DELAY = 2_147_483_647;

/** Hosts reached over plain http without sending the key across a network. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The API key: the one given, else `MESUB_API_KEY`. Refuses none, and one no
 * HTTP header can carry (a zero-width space, a curly quote or two lines
 * pasted with it): no call would leave, which reads as an outage of Mesub's.
 * A wrong one is not guessed at here: Mesub answers it 401, thrown as
 * `unauthorized`.
 */
export function apiKeyOf(given: unknown): string {
    if (given !== undefined && typeof given !== 'string') {
        throw new TypeError('apiKey must be a string.');
    }

    const apiKey = given || envKey();

    if (!apiKey) {
        throw new TypeError(
            typeof process === 'undefined'
                ? 'Missing Mesub API key: there is no process.env here (an edge runtime such as ' +
                      'Cloudflare Workers), so pass it: `new Mesub({ apiKey: env.MESUB_API_KEY })`.'
                : 'Missing Mesub API key: pass `new Mesub({ apiKey })` or set MESUB_API_KEY.',
        );
    }

    try {
        new Headers({ Authorization: `Bearer ${apiKey}` });
    } catch {
        // The cause is left out: it quotes the key, and this ends up in logs.
        throw new TypeError(
            `${given ? 'apiKey' : 'MESUB_API_KEY'} holds a character no HTTP header can carry, ` +
                'such as an invisible space or a line break. Copy the key again from your dashboard.',
        );
    }

    return apiKey;
}

/** `MESUB_API_KEY`, where there is a `process.env` to read it from. */
function envKey(): string | undefined {
    return typeof process === 'undefined' ? undefined : process.env?.['MESUB_API_KEY'];
}

/**
 * The base URL, without its trailing slashes: the one given, else
 * `MESUB_BASE_URL`, else `fallback`. https, or http to this machine only,
 * since every call carries the API key.
 */
export function baseUrlOf(given: unknown, fallback: string): string {
    if (given !== undefined) return checkedBaseUrl('baseUrl', given);

    const fromEnv = envBaseUrl();

    return fromEnv ? checkedBaseUrl('MESUB_BASE_URL', fromEnv) : fallback;
}

/** `MESUB_BASE_URL`, where there is a `process.env` to read it from. */
function envBaseUrl(): string | undefined {
    return typeof process === 'undefined' ? undefined : process.env?.['MESUB_BASE_URL'];
}

/** `given` checked as a base URL, the errors naming where it came from. */
function checkedBaseUrl(name: string, given: unknown): string {
    if (typeof given !== 'string') throw new TypeError(`${name} must be a string.`);

    let url: URL;
    try {
        url = new URL(given);
    } catch {
        throw new TypeError(`${name} must be an absolute URL, not ${JSON.stringify(given)}.`);
    }

    // Every path is appended to it: a query or a fragment would swallow them.
    if (url.search !== '' || url.hash !== '' || given.includes('?') || given.includes('#')) {
        throw new TypeError(
            `${name} must have no query nor fragment, not ${JSON.stringify(given)}.`,
        );
    }

    const local = url.protocol === 'http:' && LOOPBACK.has(url.hostname);
    if (url.protocol !== 'https:' && !local) {
        throw new TypeError(
            `${name} must be https (http only to localhost or 127.0.0.1), not ${url.protocol}//${url.host}: ` +
                'every call carries the API key.',
        );
    }

    return given.replace(/\/+$/, '');
}

/**
 * A number of milliseconds or of retries, when given: finite, and positive,
 * or at least 0 when 0 means something (no retry, no fallback).
 */
export function numberOf(
    name: string,
    given: unknown,
    fallback: number,
    rule: { zero?: boolean; integer?: boolean; delay?: boolean } = {},
): number {
    if (given === undefined) return fallback;

    const ok =
        typeof given === 'number' &&
        Number.isFinite(given) &&
        (rule.zero ? given >= 0 : given > 0) &&
        (!rule.integer || Number.isInteger(given)) &&
        (!rule.delay || given <= MAX_DELAY);

    if (!ok) {
        const what = rule.integer ? 'an integer' : 'a number of milliseconds';
        const range = rule.zero ? '0 or more' : 'above 0';
        const cap = rule.delay ? `, ${MAX_DELAY} at most` : '';
        const shown = typeof given === 'string' ? JSON.stringify(given) : String(given);
        throw new TypeError(`${name} must be ${what}, ${range}${cap}, not ${shown}.`);
    }

    return given;
}

/** Headers the SDK sets itself, and no extra header may replace. */
const OWN_HEADERS = new Set([
    'authorization',
    'user-agent',
    'accept',
    'content-type',
    API_VERSION_HEADER.toLowerCase(),
    CLIENT_FEATURES_HEADER.toLowerCase(),
]);

/**
 * Extra headers for every call: for a proxy or an access gateway in front of
 * Mesub. Valid names and values only, and none of the
 * SDK's own, so the API key can never be swapped for another.
 */
export function headersOf(given: unknown): Record<string, string> {
    if (given === undefined) return {};
    if (typeof given !== 'object' || given === null || Array.isArray(given)) {
        throw new TypeError('headers must be an object of header names to string values.');
    }

    const headers: Record<string, string> = {};

    for (const [name, value] of Object.entries(given)) {
        if (typeof value !== 'string') {
            throw new TypeError(`headers.${name} must be a string.`);
        }
        if (OWN_HEADERS.has(name.toLowerCase())) {
            throw new TypeError(`headers cannot set ${name}: the SDK sets it itself.`);
        }
        try {
            new Headers([[name, value]]);
        } catch {
            throw new TypeError(`headers.${name} is not a valid header name and value.`);
        }
        headers[name] = value;
    }

    return headers;
}
