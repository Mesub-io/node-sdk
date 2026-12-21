/** `@mesub/node/express`: `requirePlan()`. */
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import type { Mesub } from './client.js';
import {
    accessOf,
    askerOf,
    checkCustomer,
    checkPlan,
    type CustomerOption,
    type Denial,
    defaultClient,
    denialBody,
    denialOf,
    guard,
    type MesubAccess,
    type PlanOption,
    plansOf,
    retryAfterOf,
} from './guard.js';

import {
    checkWidgetOptions,
    handleWidget,
    isPublicRead,
    MAX_BODY_BYTES,
    widgetCallOptions,
    widgetCustomer,
    type WidgetRoutesOptions,
} from './routes.js';

import { MesubError } from './errors.js';

export { MesubError } from './errors.js';
export type {
    WidgetOffer,
    WidgetPayment,
    WidgetPurchase,
    WidgetPurchaseList,
    WidgetRoutesOptions,
    WidgetSubscriptionDetail,
    WidgetSubscriptionList,
    WidgetToken,
    WidgetUrl,
} from './routes.js';
export type { CustomerOption, Denial, DenialReason, MesubAccess, PlanOption } from './guard.js';
export type { Asked } from './customer.js';
export type { Customer } from './answer.js';

/**
 * What `next()` is handed for a thrown error. Express's own handler answers
 * an error's `status` when it is 4xx or 5xx, so Mesub's 401 to a bad API key
 * would reach the browser as "nobody is signed in". A MesubError of a 4xx
 * goes as a copy of status 500, the original as its `cause`; anything else
 * as it is.
 */
function forNext(error: unknown): unknown {
    if (!(error instanceof MesubError) || error.status === null) return error;
    if (error.status < 400 || error.status >= 500) return error;

    return new MesubError(error.message, {
        status: 500,
        code: error.code,
        apiCode: error.apiCode,
        retryable: error.retryable,
        body: error.body,
        retryAfter: error.retryAfter,
        requestId: error.requestId,
        subscriptionId: error.subscriptionId,
        canResume: error.canResume,
        closableFrom: error.closableFrom,
        shorterTrialDays: error.shorterTrialDays,
        longerTrialDays: error.longerTrialDays,
        sponsorDeclined: error.sponsorDeclined,
        cause: error,
    });
}

/** What `requirePlan` leaves on `res.locals.mesub` for the route. */
export type MesubLocals = MesubAccess;

export interface RequirePlanOptions {
    /**
     * Your client, the one your webhook verifies with: it drops the answers
     * cached here when a subscription moves. Defaults to one built from
     * MESUB_API_KEY, whose cache your webhook cannot reach.
     */
    client?: Mesub;
    /**
     * Who is asking, from your own auth:
     * `(req) => ({ external_id: req.user.id })`, a wallet or an email. Null when
     * nobody is signed in. It must come from a session you verified, never
     * from the request itself.
     */
    customer: CustomerOption<Request>;
    /**
     * Answer a refusal yourself: a redirect, a page, your own JSON. It may be
     * async: what it returns is awaited, and a throw or a rejection goes to
     * `next(err)`, under Express 4 as under 5.
     */
    onDenied?: (denial: Denial, req: Request, res: Response, next: NextFunction) => unknown;
}

/**
 * Lets a request through only for a subscriber with access to that plan: a
 * slug, a list of which any one will do (`['pro', 'team']`), or either worked
 * out per request from a list you wrote, never read from the request itself.
 * `res.locals.mesub.plan` says which one let it through.
 *
 * Who is asking is who `customer` says, from your own auth. Refusals answer
 * 401 (nobody signed in), 402 (Mesub said no) or 503 with Retry-After (Mesub
 * unreachable, with no answer known for that subscriber). Integration errors
 * go to `next(err)`: one Mesub answered with a 4xx (a bad API key, an unknown
 * plan) as a MesubError of status 500, the original as its `cause`, so that
 * Express answers 500 without an error handler of yours.
 */
export function requirePlan(
    plan: PlanOption<Request>,
    options: RequirePlanOptions,
): RequestHandler {
    checkPlan(plan);
    checkCustomer(options);

    return async (req, res, next) => {
        try {
            const client = options.client ?? defaultClient();
            const outcome = await guard(client, await askerOf(req, options.customer), () =>
                plansOf(plan, req),
            );

            if (outcome.allowed) {
                const locals: MesubLocals = accessOf(outcome);
                res.locals['mesub'] = locals;

                return next();
            }

            const denial = denialOf(outcome);

            if (options.onDenied) {
                // Awaited here, inside the try: Express 4 drops a rejected promise.
                await options.onDenied(denial, req, res, next);

                return;
            }

            if (outcome.reason === 'unavailable') {
                res.setHeader('Retry-After', retryAfterOf(outcome));
            }

            res.status(denial.status).json(denialBody(outcome));
        } catch (error) {
            next(forNext(error));
        }
    };
}

/**
 * Whether that `req.body` stands for a body nobody read: under Express 4, a
 * parser that skips a request (`express.urlencoded()` on JSON) leaves `{}`.
 */
function isUnread(req: Request, parsed: unknown): boolean {
    return (
        typeof parsed === 'object' &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        Object.keys(parsed).length === 0 &&
        !req.readableEnded
    );
}

/** The JSON body, from `express.json()` when it ran, read here otherwise. */
async function jsonBody(req: Request): Promise<unknown> {
    const parsed: unknown = (req as { body?: unknown }).body;

    if (parsed !== undefined && parsed !== '' && !isUnread(req, parsed)) return parsed;
    if (req.method === 'GET') return undefined;

    const chunks: Buffer[] = [];
    let size = 0;

    for await (const chunk of req) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        size += bytes.length;
        if (size > MAX_BODY_BYTES) throw new RangeError('The body is too large.');
        chunks.push(bytes);
    }

    if (size === 0) return undefined;

    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

/**
 * The routes `@mesub/react` calls, mounted on your server:
 * `app.use('/api/mesub', mesubRoutes({ customer: (req) => ... }))`. Under
 * Nest on Express, the same line with `app.use` in `main.ts`; not on Fastify,
 * whose requests are not Express's.
 *
 * `customer` says who is asking from your own verified auth, so put your
 * login before it. A request it cannot answer is answered 404 here, never
 * handed to `next()`; an integration error goes to `next(err)`, Mesub's 4xx
 * as a MesubError of status 500 as on `requirePlan`.
 */
export function mesubRoutes(options: WidgetRoutesOptions<Request>): RequestHandler {
    checkWidgetOptions(options);

    return async (req, res, next) => {
        try {
            let body: unknown;

            try {
                body = await jsonBody(req);
            } catch (error) {
                const tooLarge = error instanceof RangeError;

                res.status(tooLarge ? 413 : 400).json({
                    error: {
                        code: tooLarge ? 'payload_too_large' : 'invalid_request',
                        message: tooLarge ? 'The body is too large.' : 'The body is not JSON.',
                    },
                });
                return;
            }

            // A plan or an offer is public: nobody needs to be signed in to read a price.
            const publicRead = isPublicRead(req.method, req.path);
            const asked = publicRead ? null : await widgetCustomer(req, options.customer);
            const answer = await handleWidget(
                options.client ?? defaultClient(),
                {
                    method: req.method,
                    path: req.path,
                    body,
                    contentType: req.get('content-type') ?? null,
                },
                asked,
                await widgetCallOptions(options, req, asked, req.method, req.path),
            );

            for (const [name, value] of Object.entries(answer.headers ?? {})) {
                res.setHeader(name, value);
            }
            // Per customer, and it moves: never a shared cache's to keep.
            res.setHeader('Cache-Control', 'no-store');
            res.status(answer.status).json(answer.body);
        } catch (error) {
            next(forNext(error));
        }
    };
}
