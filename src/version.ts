/** Kept in step with package.json by `test/version.spec.ts`. */
export const VERSION = '0.3.0';

/**
 * The version of the Mesub API this release was written against, sent in
 * the `Mesub-Version` header of every call, so the API can change its
 * answers for newer releases without breaking this one. Moved only with a
 * release, never by a merchant.
 */
export const API_VERSION = '2026-10-02';

/** The header `API_VERSION` is sent in. */
export const API_VERSION_HEADER = 'Mesub-Version';

/** The header a client says what it can do in, a comma-separated list. */
export const CLIENT_FEATURES_HEADER = 'Mesub-Client-Features';

/**
 * What this release can do, sent on every call that builds a transaction:
 *
 * - `signs-first`: it handles `signs_first` and `.../submit` on a cancel,
 *   resume or close (Mesub-io/backend#742). It gates nothing now.
 * - `trial`: whoever shows the checkout can show a free trial. Mesub builds
 *   no checkout with a trial without it (`trial_client_outdated`). The widget
 *   routes say it only when the browser did, in the `features` of its body:
 *   `@mesub/react` draws the screen.
 */
export function clientFeatures(trial: boolean): Record<string, string> {
    return { [CLIENT_FEATURES_HEADER]: trial ? 'signs-first, trial' : 'signs-first' };
}
