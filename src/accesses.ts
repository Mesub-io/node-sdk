import { served } from './offers.js';
import type { OfferStatus } from './offers.js';
import { slugPathOf } from './plans.js';
import type { PlanStatus } from './plans.js';
import type { RequestOptions, Transport } from './transport.js';
import { accessFrom, accessListOf } from './validate.js';

/** What a customer gets under one slug, and the plans and offers that grant it. */
export interface Access {
    /** How your code names it: what `access` and the guards answer for. */
    slug: string;
    name: string;
    /**
     * The slugs of the accesses merged into it. Each still answers for this
     * one: `access`, the guards and `accesses.retrieve` read an alias as this
     * slug. Absent from a back older than the field.
     */
    aliases?: string[];
    /** Its plans on chain, as `plans.list` lists them. */
    plans: Array<{ slug: string; status: PlanStatus }>;
    /** Its offers, every status. */
    offers: Array<{ id: string; name: string; status: OfferStatus }>;
    created_at: string;
    updated_at: string;
}

/** What `accesses.list` answers. */
export interface AccessesList {
    accesses: Access[];
}

/** `mesub.accesses`: the slugs your customers get, and what grants each. */
export class Accesses {
    readonly #transport: Transport;

    /** @internal */
    constructor(transport: Transport) {
        this.#transport = transport;
    }

    /** Every access of the project, oldest first. Never cached. */
    async list(options: RequestOptions = {}): Promise<AccessesList> {
        return accessListOf(
            await served('GET /v1/accesses', () =>
                this.#transport.get('/v1/accesses', {}, options),
            ),
        );
    }

    /**
     * One access by its slug, or by the slug of an access merged into it:
     * the access it was merged into is served, under its own slug. One your
     * project lacks throws `not_found`, `access_not_found`.
     */
    async retrieve(slug: string, options: RequestOptions = {}): Promise<Access> {
        const path = slugPathOf('/v1/accesses', slug, 'An access slug');

        return accessFrom(
            await served('GET /v1/accesses/:slug', () => this.#transport.get(path, {}, options)),
        );
    }
}
