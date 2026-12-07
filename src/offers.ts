import { MesubError } from './errors.js';
import { routeMissing } from './subscriptions.js';
import type { RequestOptions, Transport } from './transport.js';
import { checkoutFrom, offerFrom, offerListFrom } from './validate.js';

/**
 * One-time offers and their checkout links (Mesub-io/node-sdk#195): the
 * `/v1/offers` routes of Mesub-io/backend `openapi/v1.json`, which stays the
 * source of truth. Snake case, as the API serves it.
 */

/** A token of the list, named rather than given by its mint. USDT and PYUSD exist on mainnet only. */
export type OfferToken = 'SOL' | 'USDC' | 'USDT' | 'PYUSD';

/** `lifetime` never ends; `pass` lasts `access_days` from the payment. */
export type AccessKind = 'lifetime' | 'pass';

/**
 * `active` sells. `stopped`: the plans of its access stopped, and it stopped
 * with them. `archived`: taken down. Neither sells; paid purchases keep
 * their access. A status newer than this release is handed back as served.
 */
export type OfferStatus = 'active' | 'stopped' | 'archived';

/** An access as an offer names it: `slug` is what `access` and the guards answer for. */
export interface AccessRef {
    slug: string;
    name: string;
}

/** Something sold once: a lifetime access or a pass, granting the slug of its access. */
export interface Offer {
    id: string;
    /** The access it grants. */
    access: AccessRef;
    /** What the buyer reads at checkout. */
    name: string;
    description: string | null;
    /**
     * Its own logo, set in the dashboard; null without one. The checkout
     * shows it before the project's. Absent from a back older than the field.
     */
    logo_url?: string | null;
    status: OfferStatus;
    /**
     * Whether a buyer can pay it now: `active`, and the project under the
     * paid purchases its tier allows. Absent from a back older than the
     * field: read `status` then.
     */
    available?: boolean;
    /** The token of the price when it is one of the list; null for any other mint: read `mint`. */
    token: OfferToken | null;
    /** The token's mint; null for SOL. */
    mint: string | null;
    /** The program that owns the mint, SPL Token or Token-2022; null for SOL. */
    token_program: string | null;
    /** The chain, as a CAIP-2 id (`solana:...`). */
    chain: string;
    /** The token, as a CAIP-19 id. */
    asset_id: string;
    decimals: number;
    /** The price in the token's smallest unit, a string: a u64 does not survive a float. */
    amount: string;
    /** The price in dollars at the latest price known, for display; null when the token has none. */
    amount_usd: string | null;
    access_kind: AccessKind;
    /** A pass's length in days; null on a lifetime. */
    access_days: number | null;
    /** The wallet the payments go to. Never changed by an edit. */
    payout_address: string;
    /** Whether it stops when the last live plan of its access stops. */
    stops_with_plans: boolean;
    created_at: string;
    updated_at: string;
}

/** What `offers.list` and `plans.createOffers` answer. */
export interface OfferList {
    offers: Offer[];
}

/** Which offers `offers.list` answers. */
export interface OfferListParams {
    /** Only the offers of this access, by its slug. */
    access?: string;
}

/**
 * A new offer. Name the access it grants with `access`, or make one with
 * `new_access`, never both; with neither, a new access named after the offer
 * is made. Name the token with `token` or `mint`, one of the two.
 */
export interface CreateOfferParams {
    /** 1 to 40 characters: Latin letters, digits, spaces and `.&'-`. */
    name: string;
    description?: string;
    /** The slug of an access of your project, or of one merged into it. */
    access?: string;
    /** A new access the offer grants; its slug is derived from `name`. */
    new_access?: { name: string };
    token?: OfferToken;
    /** Any Solana token, by its mint, instead of `token`. */
    mint?: string;
    /** The price in the token's smallest unit, as a string: `'200000000'` is 200 USDC. */
    amount: string;
    access_kind: AccessKind;
    /** How many days a pass lasts, 1 to 3650. Required on a pass, refused on a lifetime. */
    access_days?: number;
    /** Where the payments go: the team wallet when left out, or a payee it approved. */
    payout_address?: string;
    /** Stop selling when the last live plan of its access stops. True when left out. */
    stops_with_plans?: boolean;
}

/**
 * What `offers.update` changes, every field optional. Never the payout
 * address; the access only while nobody paid the offer. A new `token` or
 * `mint` needs an `amount` with it.
 */
export interface UpdateOfferParams {
    name?: string;
    /** Null clears it. */
    description?: string | null;
    token?: OfferToken;
    mint?: string;
    amount?: string;
    /** A pass turned lifetime drops its days. */
    access_kind?: AccessKind;
    access_days?: number | null;
    stops_with_plans?: boolean;
    /**
     * Another access for the offer to grant, by its slug or an alias of it.
     * Only while nobody paid the offer and no payment of it is on its way:
     * then `conflict`, `offer_access_fixed`, and only a merge moves it. The
     * access it leaves goes when nothing else holds it.
     */
    access?: string;
}

/**
 * One customer's checkout link to one offer: name them with `external_id`,
 * or with `email` alone for a customer you know by email only. Neither
 * throws `invalid_request`, `customer_required`.
 */
export interface CheckoutParams {
    /** Your id for the customer: the access goes to them, whatever wallet pays. */
    external_id?: string;
    /**
     * Where the receipt goes. Without `external_id`, the customer too: their
     * access then goes by this email, among the purchases carrying no
     * `external_id`.
     */
    email?: string;
    /** Where the customer lands once paid: https, or http on localhost. */
    success_url?: string;
    /** Where the customer goes back without paying: https, or http on localhost. */
    cancel_url?: string;
}

/**
 * `open` until paid; `paid` once its transaction is finalized with the exact
 * amount; `expired` once left unpaid for 30 minutes, which a payment landing
 * later still pays. A status newer than this release is handed back as served.
 */
export type PurchaseStatus = 'open' | 'paid' | 'expired';

/** One purchase of an offer: a one-time payment for access, for life or for a number of days. */
export interface Purchase {
    id: string;
    status: PurchaseStatus;
    /** The offer it buys. */
    offer_id: string;
    /** The slug of the offer's access: what `access` and the guards answer for. */
    slug: string;
    external_id: string | null;
    email: string | null;
    /** The wallet that paid; null until paid. */
    wallet: string | null;
    /** The chain, as a CAIP-2 id (`solana:...`). */
    chain: string;
    /** The token, as a CAIP-19 id. */
    asset: string;
    decimals: number;
    /** The price, in the token's smallest unit, as a string. */
    amount: string;
    /** What your wallet received, in the token's smallest unit; null until paid. */
    amount_to_merchant: string | null;
    /** The transaction that paid it; null until paid. */
    tx_id: string | null;
    access_kind: AccessKind;
    /**
     * On a pass, when its access ends, stacked: a pass paid while the
     * customer's pass of the same access runs starts at that one's end. The
     * customer is `external_id`, else `email`, never the wallet. Null for a
     * lifetime, until paid, and once refunded in full.
     */
    access_until: string | null;
    paid_at: string | null;
    created_at: string;
}

/** A checkout link, and the purchase it pays. */
export interface Checkout {
    /** The page to send the customer to. It never expires, and shows neither their id nor their email. */
    url: string;
    purchase: Purchase;
}

/** `mesub.offers`: what you sell once, and the links your customers pay it on. */
export class Offers {
    readonly #transport: Transport;

    /** @internal */
    constructor(transport: Transport) {
        this.#transport = transport;
    }

    /** Every offer of the project, newest first, whatever its status. Never cached. */
    async list(params: OfferListParams = {}, options: RequestOptions = {}): Promise<OfferList> {
        const { access } = params;

        return offerListFrom(
            await served('GET /v1/offers', () =>
                this.#transport.get('/v1/offers', { access }, options),
            ),
            'GET /v1/offers',
        );
    }

    /**
     * Creates an offer, active at once. Your tier caps the active offers a
     * project holds (`forbidden`, `offer_cap_reached`). The wallet it pays
     * needs an account for its token: `conflict`, `receiver_account_missing`
     * (open it from the dashboard), `receiver_account_frozen` or
     * `receiver_account_confidential_only` otherwise; a payout that is not
     * your team wallet nor a payee it approved, `receiver_approval_required`.
     * Sent once, never retried.
     */
    async create(params: CreateOfferParams, options: RequestOptions = {}): Promise<Offer> {
        const {
            name,
            description,
            access,
            new_access,
            token,
            mint,
            amount,
            access_kind,
            access_days,
            payout_address,
            stops_with_plans,
        } = params;
        const body = {
            name,
            description,
            access,
            new_access,
            token,
            mint,
            amount,
            access_kind,
            access_days,
            payout_address,
            stops_with_plans,
        };

        return offerFrom(
            await served('POST /v1/offers', () =>
                this.#transport.post('/v1/offers', body, options),
            ),
            'POST /v1/offers',
            201,
        );
    }

    /** One offer by its id. One your project lacks throws `not_found`, `offer_not_found`. */
    async retrieve(id: string, options: RequestOptions = {}): Promise<Offer> {
        return offerFrom(
            await served('GET /v1/offers/:id', () => this.#transport.get(pathOf(id), {}, options)),
            'GET /v1/offers/:id',
        );
    }

    /**
     * Changes an offer: its name, description, price, access kind and days,
     * whether it stops with the plans of its access, or, while nobody paid
     * it, the access it grants (`offer_access_fixed` after). A purchase already
     * open keeps the price it was opened with. Sent once, never retried.
     */
    async update(
        id: string,
        params: UpdateOfferParams,
        options: RequestOptions = {},
    ): Promise<Offer> {
        const path = pathOf(id);
        const {
            name,
            description,
            token,
            mint,
            amount,
            access_kind,
            access_days,
            stops_with_plans,
            access,
        } = params;
        const body = {
            name,
            description,
            token,
            mint,
            amount,
            access_kind,
            access_days,
            stops_with_plans,
            access,
        };

        return offerFrom(
            await served('PATCH /v1/offers/:id', () => this.#transport.patch(path, body, options)),
            'PATCH /v1/offers/:id',
        );
    }

    /**
     * Takes an offer down: it sells nothing more, paid purchases keep their
     * access, and it frees its place under your tier's cap. Asked again, the
     * same answer. Sent once, never retried.
     */
    async archive(id: string, options: RequestOptions = {}): Promise<Offer> {
        const path = `${pathOf(id)}/archive`;

        return offerFrom(
            await served('POST /v1/offers/:id/archive', () =>
                this.#transport.post(path, undefined, options),
            ),
            'POST /v1/offers/:id/archive',
        );
    }

    /**
     * Puts a stopped or archived offer on sale again, running every check a
     * new offer runs: your tier's cap (`offer_cap_reached`), the token still
     * payable, the payout's token account (`receiver_account_missing`). An
     * offer that stops with its plans, in an access with no live plan,
     * throws `conflict`, `offer_plans_stopped`: turn `stops_with_plans` off
     * with `update` first (that alone does not put it on sale), or add a live
     * plan. Its payout never changes: one that is no longer your team wallet
     * nor a payee it approves on a live plan throws `conflict`,
     * `receiver_approval_required`; create a new offer to pay another
     * address. Purchases stay as they were. Asked of an active offer, the
     * same answer. Sent once, never retried.
     */
    async activate(id: string, options: RequestOptions = {}): Promise<Offer> {
        const path = `${pathOf(id)}/activate`;

        return offerFrom(
            await served('POST /v1/offers/:id/activate', () =>
                this.#transport.post(path, undefined, options),
            ),
            'POST /v1/offers/:id/activate',
        );
    }

    /**
     * A link for one customer to pay one offer on Mesub's checkout page,
     * and the purchase it pays: the customer's open purchase of the offer
     * when they have one for the same email and URLs, a new one otherwise.
     * Send the customer to `url`. Name the customer by `external_id`, or by
     * `email` alone (neither: `invalid_request`, `customer_required`). A
     * lifetime offer already paid by that customer throws `conflict`,
     * `offer_already_paid`; a pass or another lifetime, to a customer
     * holding its access for life through any offer of it, `conflict`,
     * `lifetime_already_held`; past the paid purchases the project's tier
     * allows, `conflict`, `purchase_cap_reached`. A pass bought again runs
     * after the one still running. An open purchase opened before the offer's
     * terms changed is not reused: a new one carries the new price. Sent
     * once, never retried.
     */
    async checkout(
        id: string,
        params: CheckoutParams,
        options: RequestOptions = {},
    ): Promise<Checkout> {
        const path = `${pathOf(id)}/checkouts`;
        const { external_id, email, success_url, cancel_url } = params;
        const body = { external_id, email, success_url, cancel_url };

        return checkoutFrom(
            await served('POST /v1/offers/:id/checkouts', () =>
                this.#transport.post(path, body, options),
            ),
        );
    }
}

/**
 * A call to a route a Mesub without offers does not have: its own 404, said
 * for what it is rather than as a wrong `baseUrl`.
 *
 * @internal
 */
export async function served(route: string, call: () => Promise<unknown>): Promise<unknown> {
    try {
        return await call();
    } catch (error) {
        if (!(error instanceof MesubError) || !routeMissing(error)) throw error;

        throw new MesubError(`This Mesub does not serve ${route} yet.`, {
            status: 404,
            code: 'not_found',
            body: error.body,
            requestId: error.requestId,
            cause: error,
        });
    }
}

/** An id as Mesub writes them, and the only kind it reads. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function pathOf(id: string): string {
    // `.` and `..` survive encoding and the URL resolves them; an empty one
    // would reach the list. Refused before it is sent.
    if (typeof id !== 'string' || !ID.test(id)) {
        throw new MesubError(
            'An offer id is letters, digits, hyphens and underscores, 64 at most.',
            { status: null, code: 'invalid_request' },
        );
    }
    return `/v1/offers/${id}`;
}
