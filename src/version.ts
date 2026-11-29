/** Kept in step with package.json by `test/version.spec.ts`. */
export const VERSION = '0.1.7';

/**
 * The version of the Mesub API this release was written against, sent in
 * the `Mesub-Version` header of every call, so the API can change its
 * answers for newer releases without breaking this one. Moved only with a
 * release, never by a merchant.
 */
export const API_VERSION = '2026-10-02';

/** The header `API_VERSION` is sent in. */
export const API_VERSION_HEADER = 'Mesub-Version';

/**
 * What this release can do that Mesub serves only to a client that says so,
 * sent on the builds that depend on it: on a cancel, resume or close, that
 * it handles `signs_first` and `.../submit` (Mesub-io/backend#742). Mesub
 * leaves the fee to the wallet for a client that does not send it.
 */
export const CLIENT_FEATURES = { header: 'Mesub-Client-Features', value: 'signs-first' } as const;
