import { MesubError } from './errors.js';
import { served } from './offers.js';
import type { AccessKind, AccessRef, OfferList, OfferToken } from './offers.js';
import type { RequestOptions, Transport } from './transport.js';
import { offerListFrom, offerVariantsFrom, planFrom, planListFrom } from './validate.js';

/** A plan a subscriber can hold: taking new ones (`active`), or ending (`sunset`). */
export type PlanStatus = 'active' | 'sunset';

/**
 * What Mesub knows of a plan's token, resolved by its mint: never from the
 * merchant nor the client. A symbol is free text on chain and a fake "USDC"
 * is a known scam: show an unverified token as unverified, with its mint.
 */
export interface PlanToken {
    /** Null when Mesub found none, and on an unverified token named like a vouched stablecoin. */
    symbol: string | null;
    name: string | null;
    logo_url: string | null;
    /** True for a mint Mesub vouches for, or one Jupiter marks verified. */
    verified: boolean;
}

/** A plan of your project, as a pricing page needs it. */
export interface Plan {
    /** What `access`, the guards and `subscriptions.create` name it by. */
    slug: string;
    /** The plan's name, or its slug when none was given. */
    name: string;
    description: string | null;
    project_name: string;
    logo_url: string | null;
    /** The price in the token's base units, a string: a u64 does not survive a float. */
    amount: string;
    /** The price as a person counts it: `"9.99"`. */
    amount_display: string;
    /**
     * The plan's amount in dollars at the latest price Mesub knows, a decimal
     * string such as `"9.99"`: an estimate to show beside the amount, never
     * what is charged. Null when Mesub knows no price, and from a Mesub that
     * predates it.
     */
    amount_usd: string | null;
    decimals: number;
    /** Set only for a mint Mesub vouches for (USDC, USDT, PYUSD), null for any other. */
    symbol: string | null;
    /**
     * The token's symbol, name and logo for any mint, and whether it is
     * verified: when it is not, say so and keep `mint` visible. All null and
     * unverified from a Mesub that predates it.
     */
    token: PlanToken;
    mint: string;
    period_hours: number;
    network: 'devnet' | 'mainnet-beta';
    status: PlanStatus;
    /** Whether it takes new subscribers now: show "Subscribe" only when true. */
    available: boolean;
    /**
     * When the plan ends, null when it has no end: nobody has access past
     * it, and the last period before it is charged in full.
     */
    ends_at: string | null;
    /**
     * The free trial a new subscriber gets, in days. Null when the plan has
     * none, and from a Mesub that predates trials.
     */
    trial_days: number | null;
}

/** One rung of a plan's ladder: a one-time offer it may be declined into. */
export interface OfferVariant {
    access_kind: AccessKind;
    /** A pass's days; null on the lifetime. */
    access_days: number | null;
    /** The name it takes when you send none. */
    name: string;
    /**
     * The prefilled price in base units: the plan's amount times the periods
     * the pass holds. Null on the lifetime, which you price, and when
     * `token` is null.
     */
    amount: string | null;
    /** The plan's access already sells this rung: archive that offer before sending it again. */
    taken: boolean;
}

/** A plan's ladder: the one-time offers it may be declined into, prefilled from the plan. */
export interface OfferVariants {
    /** The plan's slug. */
    plan: string;
    period_hours: number;
    /** The access the variants join; null until the first is created. */
    access: AccessRef | null;
    /** The plan's token when it is one of the list; null for any other mint: read `mint`. */
    token: OfferToken | null;
    mint: string;
    /** Null when no offer takes the plan's mint: then every variant names a token. */
    decimals: number | null;
    variants: OfferVariant[];
}

/** One variant to create, a rung of the plan's ladder. */
export interface PlanOfferVariantParams {
    /** The plan's name and the pass's length when left out: `Pro 30 days`, `Pro lifetime`. */
    name?: string;
    description?: string;
    /** Both `token` and `mint` left out, the plan's mint. */
    token?: OfferToken;
    mint?: string;
    /** The price in the token's smallest unit, as a string. Required, the lifetime's too. */
    amount: string;
    access_kind: AccessKind;
    /** A pass's days, as the plan's ladder has them. None on the lifetime. */
    access_days?: number;
    /** Stop selling when the last live plan of its access stops. True when left out. */
    stops_with_plans?: boolean;
}

/** What `plans.createOffers` creates: one to three variants, all or none. */
export interface CreatePlanOffersParams {
    variants: PlanOfferVariantParams[];
    /** Where the payments go: the team wallet when left out, or a payee it approved. */
    payout_address?: string;
}

/** `mesub.plans`: the plans of your project, for a pricing page. */
export class Plans {
    readonly #transport: Transport;

    /** @internal */
    constructor(transport: Transport) {
        this.#transport = transport;
    }

    /**
     * Every plan of your project a subscriber can hold, sorted by slug: the
     * active ones, and the ones ending (`sunset`, `available: false`). Never
     * cached: call it where you render, and cache it your way.
     */
    async list(options: RequestOptions = {}): Promise<Plan[]> {
        return planListFrom(await this.#transport.get('/v1/plans', {}, options));
    }

    /** One plan by its slug. A slug your project lacks throws `plan_not_found`. */
    async retrieve(slug: string, options: RequestOptions = {}): Promise<Plan> {
        return planFrom(await this.#transport.get(pathOf(slug), {}, options));
    }

    /**
     * The one-time offers a plan may be declined into, by its period, passes
     * prefilled with the plan's price times the periods they hold. Every
     * plan offers a lifetime, which you price. Never cached.
     */
    async offerVariants(slug: string, options: RequestOptions = {}): Promise<OfferVariants> {
        const path = `${pathOf(slug)}/offer-variants`;

        return offerVariantsFrom(
            await served('GET /v1/plans/:slug/offer-variants', () =>
                this.#transport.get(path, {}, options),
            ),
        );
    }

    /**
     * Declines a plan into one-time offers along its ladder, all or none:
     * each variant a different rung of `offerVariants`, none its access
     * already sells. Answers the offers, active, in the order sent. The
     * batch counts whole against your tier's cap. Sent once, never retried.
     */
    async createOffers(
        slug: string,
        params: CreatePlanOffersParams,
        options: RequestOptions = {},
    ): Promise<OfferList> {
        const path = `${pathOf(slug)}/offers`;
        const { variants, payout_address } = params;
        const body = { variants, payout_address };

        return offerListFrom(
            await served('POST /v1/plans/:slug/offers', () =>
                this.#transport.post(path, body, options),
            ),
            'POST /v1/plans/:slug/offers',
            201,
        );
    }
}

/**
 * A slug as Mesub writes them: lowercase letters, digits and single hyphens,
 * with at least one letter, so a slug never reads as a number.
 */
const SLUG = /^(?=.*[a-z])[a-z0-9]+(?:-[a-z0-9]+)*$/;

function pathOf(slug: string): string {
    return slugPathOf('/v1/plans', slug, 'A plan slug');
}

/**
 * A slug under its route. Anything else would reach another route, or the
 * list: refused before it is sent.
 *
 * @internal
 */
export function slugPathOf(route: string, slug: string, what: string): string {
    if (typeof slug !== 'string' || !SLUG.test(slug)) {
        throw new MesubError(
            `${what} is lowercase letters, digits and hyphens, with at least one letter.`,
            { status: null, code: 'invalid_request' },
        );
    }
    return `${route}/${slug}`;
}
