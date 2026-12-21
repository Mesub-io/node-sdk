import { MesubError, codeFor } from './errors.js';
import type { SponsorDeclined } from './subscriptions.js';
import { numberOf } from './options.js';
import { API_VERSION, API_VERSION_HEADER, VERSION } from './version.js';

export type QueryValue = string | number | boolean | undefined;

export interface TransportConfig {
    apiKey: string;
    baseUrl: string;
    /** Sent with every call, before the SDK's own, which they never replace. */
    headers: Record<string, string>;
    fetch: typeof fetch;
    timeout: number;
    maxRetries: number;
}

/** What any one call may set for itself. */
export interface RequestOptions {
    /** Per attempt, in milliseconds. Defaults to the client's `timeout`. */
    timeout?: number;
    /**
     * Stops the call, and any wait for a retry: it then rejects with the
     * signal's reason, and is never sent again.
     */
    signal?: AbortSignal;
}

/** What one GET may change from the client's configuration. */
export interface CallOptions extends RequestOptions {
    maxRetries?: number;
    /**
     * Epoch ms by which the call settles, retries and waits included: each
     * attempt is cut at it, and a wait that would outlast it is not waited.
     */
    deadline?: number;
    /**
     * False to throw a 429 at once, whatever it asks: a guard falls back
     * rather than wait for the rate limit, and send more on top of it.
     */
    retryRateLimited?: boolean;
    /** Sent with this call, after the client's, before the SDK's own. */
    headers?: Record<string, string>;
}

/** The id Mesub gives every request, on every answer (Mesub-io/backend#472). */
const REQUEST_ID_HEADER = 'Mesub-Request-Id';

const INITIAL_RETRY_DELAY = 500;
const MAX_RETRY_DELAY = 8_000;
const MAX_RETRY_AFTER = 60_000;

type Method = 'GET' | 'POST' | 'PATCH';

type Attempt =
    | { ok: true; body: unknown }
    | { ok: false; error: MesubError; retry: boolean; retryAfter: number | null };

/** @internal Authenticated JSON calls to the Mesub API, with timeouts and retries. */
export class Transport {
    readonly #config: TransportConfig;

    constructor(config: TransportConfig) {
        this.#config = config;
    }

    async get(
        path: string,
        query: Record<string, QueryValue> = {},
        options: CallOptions = {},
    ): Promise<unknown> {
        const url = endpoint(this.#config.baseUrl, path);
        for (const [key, value] of Object.entries(query)) {
            if (value !== undefined) url.searchParams.set(key, String(value));
        }
        return this.#send('GET', url, undefined, options);
    }

    /**
     * A POST with a JSON body, sent once: never retried here, whatever the
     * status, a timeout or a network error. A write that got no answer may
     * still have been done: its caller decides, knowing the route, whether
     * the same body may be sent again (`submit` does, Mesub-io/backend#190)
     * or the state read back.
     */
    async post(
        path: string,
        body: unknown,
        options: Omit<CallOptions, 'maxRetries'> = {},
    ): Promise<unknown> {
        return this.#send('POST', endpoint(this.#config.baseUrl, path), body, options);
    }

    /** A PATCH with a JSON body, sent once like a POST. */
    async patch(
        path: string,
        body: unknown,
        options: Omit<CallOptions, 'maxRetries'> = {},
    ): Promise<unknown> {
        return this.#send('PATCH', endpoint(this.#config.baseUrl, path), body, options);
    }

    async #send(method: Method, url: URL, body: unknown, options: CallOptions): Promise<unknown> {
        const maxRetries = method === 'GET' ? (options.maxRetries ?? this.#config.maxRetries) : 0;
        const { deadline, signal } = options;
        // As the client's own: NaN or 0 would cut the call as it is sent.
        numberOf('timeout', options.timeout, this.#config.timeout, { delay: true });

        for (let retry = 0; ; retry++) {
            const attempt = await this.#attempt(method, url, body, options);
            if (attempt.ok) return attempt.body;
            if (!attempt.retry || retry >= maxRetries) throw attempt.error;
            if (options.retryRateLimited === false && attempt.error.status === 429) {
                throw attempt.error;
            }

            const wait = attempt.retryAfter ?? backoff(retry);
            // Not even a Retry-After is waited past the deadline: the caller
            // falls back now rather than at the end of a wait it cannot afford.
            if (deadline !== undefined && Date.now() + wait >= deadline) {
                throw attempt.error;
            }
            await sleep(wait, signal);
        }
    }

    async #attempt(
        method: Method,
        url: URL,
        body: unknown,
        { deadline, signal, headers, ...options }: CallOptions,
    ): Promise<Attempt> {
        // The caller's abort is theirs to handle: thrown as is, never retried.
        signal?.throwIfAborted();

        const perAttempt = options.timeout ?? this.#config.timeout;
        const left = deadline === undefined ? Infinity : deadline - Date.now();

        if (left <= 0) {
            const error = new MesubError('No time was left to call Mesub.', {
                status: null,
                code: 'unavailable',
            });
            return { ok: false, error, retry: false, retryAfter: null };
        }

        // Cut at the deadline when it comes before the attempt's own timeout.
        const timeout = Math.min(perAttempt, left);
        const cutByDeadline = timeout < perAttempt;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);
        const stop = () => controller.abort(signal?.reason);
        signal?.addEventListener('abort', stop, { once: true });

        try {
            // Called on nothing: Cloudflare Workers refuse their global `fetch` as a method.
            const { fetch } = this.#config;
            const response = await fetch(url, {
                method,
                headers: {
                    ...this.#config.headers,
                    ...headers,
                    Authorization: `Bearer ${this.#config.apiKey}`,
                    Accept: 'application/json',
                    'User-Agent': `@mesub/node/${VERSION}`,
                    [API_VERSION_HEADER]: API_VERSION,
                    ...(body !== undefined && { 'Content-Type': 'application/json' }),
                },
                ...(body !== undefined && { body: JSON.stringify(body) }),
                signal: controller.signal,
                // Every call carries the key, and Mesub never redirects: a
                // redirect is never followed, so the key is never sent on (#171).
                redirect: 'manual',
            });

            if (isRedirect(response)) {
                await response.body?.cancel();
                const to = response.headers.get('location');
                const error = new MesubError(
                    `${url.pathname} answered a redirect${to ? ` to ${to}` : ''}, and Mesub never ` +
                        `redirects: is baseUrl (${this.#config.baseUrl}) the Mesub API?`,
                    {
                        status: response.status || null,
                        code: 'unexpected',
                        requestId: response.headers.get(REQUEST_ID_HEADER),
                    },
                );
                return { ok: false, error, retry: false, retryAfter: null };
            }

            const text = await response.text();
            const requestId = response.headers.get(REQUEST_ID_HEADER);

            if (response.ok) {
                try {
                    return { ok: true, body: JSON.parse(text) };
                } catch (cause) {
                    const error = new MesubError('Mesub answered with a body that is not JSON.', {
                        status: response.status,
                        code: 'unexpected',
                        body: text,
                        requestId,
                        cause,
                    });
                    return { ok: false, error, retry: false, retryAfter: null };
                }
            }

            const answered = parsed(text);
            const asked = retryAfter(response.headers.get('retry-after'));
            const error =
                response.status === 404 && !isMesubErrorBody(answered)
                    ? new MesubError(
                          `${url.pathname} answered 404 with no Mesub error: is baseUrl ` +
                              `(${this.#config.baseUrl}) the Mesub API?`,
                          {
                              status: 404,
                              code: 'unexpected',
                              body: answered,
                              retryAfter: asked,
                              requestId,
                          },
                      )
                    : errorFrom(response.status, answered, asked, requestId);

            return {
                ok: false,
                error,
                // Sent again (a GET only, a POST or a PATCH never is) when the error is `retryable`:
                // Mesub's flag when the body has one, the status's otherwise.
                retry: error.retryable,
                retryAfter: asked === null ? null : Math.min(asked, MAX_RETRY_AFTER),
            };
        } catch (cause) {
            if (signal?.aborted) throw signal.reason;

            if (controller.signal.aborted && cutByDeadline) {
                const error = new MesubError(
                    `Mesub did not answer within the ${Math.round(timeout)} ms left before the deadline.`,
                    { status: null, code: 'unavailable', cause },
                );
                return { ok: false, error, retry: false, retryAfter: null };
            }

            const message = controller.signal.aborted
                ? `Mesub did not answer within ${perAttempt} ms.`
                : `Could not reach Mesub: ${cause instanceof Error ? cause.message : String(cause)}`;
            const error = new MesubError(message, { status: null, code: 'unavailable', cause });
            return { ok: false, error, retry: true, retryAfter: null };
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', stop);
        }
    }
}

/** A 3xx, or the opaque answer a browser's fetch gives for one under `redirect: 'manual'`. */
function isRedirect(response: Response): boolean {
    return response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400);
}

/**
 * A path under the base URL, which may carry its own path:
 * `https://proxy.example.com/mesub` and `/v1/access` make
 * `https://proxy.example.com/mesub/v1/access`. Never `new URL(path, base)`,
 * which drops the base's path for a path starting with `/`.
 */
function endpoint(baseUrl: string, path: string): URL {
    return new URL(baseUrl + path);
}

/**
 * The error a Mesub error body describes since the back's error codes
 * (Mesub-io/backend#180): Nest's `statusCode`, `error` and `message`, plus a
 * stable `code`, a `retryable` flag and the `request_id`. Without them, as from a proxy in
 * front, the status alone decides.
 */
function errorFrom(
    status: number,
    body: unknown,
    retryAfter: number | null,
    header: string | null,
): MesubError {
    const fields = isRecord(body) ? body : {};
    const { code, retryable, request_id } = fields;
    const apiCode = typeof code === 'string' ? code : null;
    // A subscribe refused over a cancelled subscription (Mesub-io/backend#690), and no other.
    const cancelled = apiCode === 'subscription_cancelled' ? fields : {};
    // The lengths Mesub takes instead of the free trial it refused, and no other.
    const trial = apiCode === 'trial_length_unavailable' ? fields : {};

    return new MesubError(messageFrom(body, status), {
        status,
        code: codeFor(status, apiCode),
        apiCode,
        retryable: typeof retryable === 'boolean' ? retryable : retryableStatus(status),
        body,
        retryAfter,
        // The header first: the body's says the same, and is the fallback
        // when a proxy in front drops the header (Mesub-io/backend#472).
        requestId: header ?? (typeof request_id === 'string' ? request_id : null),
        subscriptionId:
            typeof cancelled.subscription_id === 'string' ? cancelled.subscription_id : null,
        canResume: typeof cancelled.can_resume === 'boolean' ? cancelled.can_resume : null,
        closableFrom: typeof cancelled.closable_from === 'string' ? cancelled.closable_from : null,
        shorterTrialDays:
            typeof trial.shorter_trial_days === 'number' ? trial.shorter_trial_days : null,
        longerTrialDays:
            typeof trial.longer_trial_days === 'number' ? trial.longer_trial_days : null,
        sponsorDeclined: sponsorDeclinedOf(fields.sponsor_declined),
    });
}

/**
 * Why Mesub does not pay a subscribe's fee, as a 409 carries it
 * (Mesub-io/backend#742). Null when absent or not of its shape: an error is
 * never refused for it.
 */
function sponsorDeclinedOf(value: unknown): SponsorDeclined | null {
    if (!isRecord(value)) return null;
    const { reason, message } = value;
    if (typeof reason !== 'string' || typeof message !== 'string') return null;
    return { reason, message };
}

/**
 * What the status says, when the body does not: the Stainless clients' rules,
 * but for a 409, which is Mesub's final word on a state, never a race to retry.
 */
function retryableStatus(status: number): boolean {
    return status === 408 || status === 429 || status >= 500;
}

/**
 * Milliseconds from a `Retry-After` in seconds or as an HTTP date, as sent:
 * what the error carries. A GET waits it capped at `MAX_RETRY_AFTER`.
 */
function retryAfter(header: string | null): number | null {
    if (header === null || header.trim() === '') return null;
    const seconds = Number(header);
    const ms = Number.isNaN(seconds) ? Date.parse(header) - Date.now() : seconds * 1000;
    if (!Number.isFinite(ms) || ms < 0) return null;
    return ms;
}

/** 500 ms, then 1 s, ... up to 8 s, minus up to 25% of jitter. */
function backoff(retry: number): number {
    const delay = Math.min(INITIAL_RETRY_DELAY * 2 ** retry, MAX_RETRY_DELAY);
    return delay * (1 - Math.random() * 0.25);
}

/** The NestJS error body is `{ message, error, statusCode }`, `message` a string or a list. */
function messageFrom(body: unknown, status: number): string {
    const fallback = `Mesub answered with HTTP ${status}.`;
    if (!isRecord(body)) return fallback;

    const { message, error } = body;
    if (typeof message === 'string' && message !== '') return message;
    if (Array.isArray(message)) {
        const parts = message.filter((part): part is string => typeof part === 'string');
        if (parts.length > 0) return parts.join('; ');
    }
    if (typeof error === 'string' && error !== '') return error;
    return fallback;
}

/**
 * Whether a 404 came from the Mesub API rather than from whatever else lives
 * at a wrong `baseUrl`: a JSON error body, as Nest writes it (`statusCode`
 * and `message`) or with a `code`. Nest's own answer for a route it does not
 * have (`Cannot GET /api/v1/access`) is not one, though the back now codes it
 * `not_found`: a path prefix too many.
 */
function isMesubErrorBody(body: unknown): boolean {
    if (!isRecord(body)) return false;

    const { code, statusCode, message } = body;
    if (typeof message === 'string' && /^Cannot [A-Z]+ \//.test(message)) return false;

    return typeof code === 'string' || typeof statusCode === 'number';
}

/** The body as JSON when it parses, the text as it came otherwise. */
function parsed(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** @internal Rejects with the signal's reason as soon as it aborts. */
export function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
        const stop = () => {
            clearTimeout(timer);
            reject(signal?.reason);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', stop);
            resolve();
        }, ms);
        signal?.addEventListener('abort', stop, { once: true });
    });
}
