/**
 * What `pending` gives within `ms`, or undefined when it has not answered. A
 * late answer is dropped and a late rejection handled; the work itself goes on.
 *
 * @internal
 */
export async function within<V>(pending: V | Promise<V>, ms: number): Promise<V | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, ms), undefined);
    });

    try {
        // Promise.race handles a late rejection of `pending`: never unhandled.
        return await Promise.race([pending, late]);
    } finally {
        clearTimeout(timer);
    }
}
