import { MesubError } from './errors.js';
import { served } from './offers.js';
import type { OfferToken, Purchase } from './offers.js';
import type { RequestOptions, Transport } from './transport.js';
import { purchaseListFrom, purchaseRecordFrom } from './validate.js';

/**
 * The purchases of your project's offers (Mesub-io/node-sdk#198): the
 * `/v1/purchases` routes of Mesub-io/backend `openapi/v1.json`. Snake case,
 * as the API serves it.
 */

/** A purchase as `purchases.list` and `retrieve` serve it: the webhook's, and what a sale is shown with. */
export interface PurchaseRecord extends Purchase {
    /** The name of the offer it buys, as it is now. */
    offer_name: string;
    /** The token it is paid in, by its symbol; null for a token off the list. */
    token: OfferToken | null;
    /** The token's mint; null for SOL, and for a token off the list. */
    mint: string | null;
    /** What was paid in dollars when it was paid, never changed after; null until paid, and when no price was known. */
    amount_usd: string | null;
    /** The price of one whole token in dollars `amount_usd` was reckoned at; null when it is. */
    price_usd: string | null;
    /** When `price_usd` was taken; null when it is. */
    priced_at: string | null;
    /** When an open purchase stops taking a payment and turns `expired`. */
    expires_at: string;
}

/** One page of purchases, newest first. */
export interface PurchaseList {
    data: PurchaseRecord[];
    /** Whether another page follows: ask it with `starting_after` the last id. */
    has_more: boolean;
}

/** Which purchases `purchases.list` answers: `paid` when left out. */
export type PurchaseListStatus = 'paid' | 'open' | 'expired' | 'all';

/** Which purchases `purchases.list` answers, every filter optional. */
export interface PurchaseListParams {
    status?: PurchaseListStatus;
    /** Only this offer's, by its id. */
    offer?: string;
    /** Only the purchases of this access's offers, by its slug. */
    access?: string;
    /** Only this customer's, by your own id for them, exactly as given at checkout. */
    external_id?: string;
    /**
     * Only the purchases carrying this email, exactly, in any case: a
     * customer you know by email only, and any purchase whose `external_id`
     * came with it.
     */
    email?: string;
    /** From this moment on, included: on `paid_at` under `paid`, on `created_at` otherwise. ISO 8601. */
    from?: string;
    /** Before this moment, left out, on the same date as `from`. ISO 8601. */
    to?: string;
    /** 1 to 100; 20 when left out. */
    limit?: number;
    /** The id of the last purchase of the previous page. */
    starting_after?: string;
}

/** `mesub.purchases`: what your customers bought once. */
export class Purchases {
    readonly #transport: Transport;

    /** @internal */
    constructor(transport: Transport) {
        this.#transport = transport;
    }

    /**
     * Your project's purchases, newest first: paid ones by when they were
     * paid, the others by when they were opened. Paid ones only unless
     * `status` says otherwise. Never cached.
     */
    async list(
        params: PurchaseListParams = {},
        options: RequestOptions = {},
    ): Promise<PurchaseList> {
        const { status, offer, access, external_id, email, from, to, limit, starting_after } =
            params;
        const query = {
            status,
            offer,
            access,
            external_id,
            email,
            from,
            to,
            limit,
            starting_after,
        };

        return purchaseListFrom(
            await served('GET /v1/purchases', () =>
                this.#transport.get('/v1/purchases', query, options),
            ),
        );
    }

    /** One purchase by its id, whatever its status. One your project lacks throws `not_found`, `purchase_not_found`. */
    async retrieve(id: string, options: RequestOptions = {}): Promise<PurchaseRecord> {
        return purchaseRecordFrom(
            await served('GET /v1/purchases/:id', () =>
                this.#transport.get(pathOf(id), {}, options),
            ),
        );
    }
}

/** An id as Mesub writes them, and the only kind it reads. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function pathOf(id: string): string {
    // `.` and `..` survive encoding and the URL resolves them: refused before it is sent.
    if (typeof id !== 'string' || !ID.test(id)) {
        throw new MesubError(
            'A purchase id is letters, digits, hyphens and underscores, 64 at most.',
            { status: null, code: 'invalid_request' },
        );
    }
    return `/v1/purchases/${id}`;
}
