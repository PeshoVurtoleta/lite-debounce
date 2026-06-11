/**
 * DebounceLeading.js -- leading-edge debounce on a reactive source.
 *
 * State machine (per-instance):
 *   timerId        setTimeout handle for the lockout window, null when idle
 *   hasPending     true when a change arrived inside the lockout and trailing is enabled
 *   pendingValue   most recent source value awaiting the trailing emission
 *
 * Per source change in steady state:
 *   1. read source, intent guard
 *   2. if timerId === null  (not in lockout) -> emit immediately (leading edge),
 *      arm setTimeout(flush, ms) if ms > 0
 *   3. else if options.trailing -> queue (pendingValue, hasPending = true)
 *   4. else -> drop the change
 *
 * flush() at lockout expiry: emits pendingValue if trailing was enabled and a
 * change was queued, then clears state. Re-entrancy safety: the in-effect
 * leading-edge branch does not touch hasPending or pendingValue, and lite-signal
 * re-queues the effect into the alternate flush buffer rather than re-entering
 * inline, so the trailing fire's "clear after set" is safe here (unlike the
 * pure-trailing case in Debounce.js).
 *
 * Edge case: ms === 0 with default trailing=false is documented as a
 * pass-through -- every change emits a leading edge and never enters lockout
 * (since the lockout window is zero). With trailing=true the same applies; the
 * trailing queue can never accumulate because the lockout never holds.
 *
 * Allocation profile (per instance):
 *   At construction: 1 signal node, 1 effect node, links, plus the flush,
 *   effect-body, and dispose closures. Reused for the life of the instance.
 *   Per source change (steady state): zero JS-heap allocations from this file.
 *   setTimeout is called at most once per lockout window (not per change),
 *   so timer churn is bounded by 1/ms -- strictly lower than Debounce.js.
 */

import { signal, effect, untrack } from "@zakkster/lite-signal";
import { makeReadonlyApi } from "./_shared.js";

/**
 * @template T
 * @typedef {import("./Debounce.js").ReadonlyDerived<T>} ReadonlyDerived
 */

/**
 * Leading-edge debounce on a reactive source, with optional trailing fire.
 *
 * Emits the first change immediately, then ignores further changes for `ms`
 * milliseconds. If `options.trailing` is true, the most recent value seen
 * during the lockout window fires once at lockout expiry. Default trailing is
 * `false` (leading-only).
 *
 * `ms === 0` degenerates to a pass-through -- every change emits a leading edge
 * and the lockout window collapses to zero. Documented; not a bug.
 *
 * The output signal uses the default `Object.is` equality, so a leading or
 * trailing fire whose value equals the current output will not notify
 * subscribers. Same caveat as `debounce` -- see that file for the rationale.
 *
 * Disposal: `api.dispose()` cancels any pending lockout timer, releases the
 * effect, and returns the underlying signal node to the pool. Do not pass the
 * api to `lite-signal.dispose(api)`; the api is itself a callable.
 *
 * @template T
 * @param {() => T} sourceFn               Tracked source.
 * @param {number} [ms=0]                  Lockout-window length in milliseconds.
 * @param {object} [options]
 * @param {boolean} [options.trailing=false] If true, emit the most recent
 *                                           lockout-window value at expiry.
 * @returns {ReadonlyDerived<T>}
 *
 * @example
 *   // Leading-only -- fire on the first click in a 500ms window, ignore the rest.
 *   const button = signal({ clicks: 0 });
 *   const leadingClick = debounceLeading(() => button(), 500);
 *
 * @example
 *   // Leading + trailing -- fire immediately AND at lockout expiry with the
 *   // latest value, like lodash.debounce({ leading: true, trailing: true }).
 *   const scrollY = signal(0);
 *   const reactive = debounceLeading(() => scrollY(), 100, { trailing: true });
 */
export function debounceLeading(sourceFn, ms = 0, { trailing = false } = {}) {
    const out = signal(untrack(sourceFn));

    let timerId = null;
    let hasPending = false;
    let pendingValue;

    const flush = () => {
        timerId = null;

        if (!hasPending) return;

        // Snapshot-and-clear pattern, same rationale as Debounce.js flush.
        // Re-entrant writes from a subscriber would hit the leading-edge
        // branch (timerId is now null again), which doesn't touch hasPending
        // or pendingValue -- so a naive "clear after set" would be correct
        // here too. The snapshot is defensive: cheap, and removes a class of
        // bugs if the branch logic ever changes.
        const v = pendingValue;
        hasPending = false;
        pendingValue = undefined;

        if (trailing) out.set(v);
    };

    const disposeEffect = effect(() => {
        const nextValue = sourceFn();
        const intent = hasPending ? pendingValue : out.peek();

        if (Object.is(nextValue, intent)) return;

        if (timerId === null) {
            // Leading edge. Emit, then arm the lockout window.
            out.set(nextValue);
            if (ms > 0) timerId = setTimeout(flush, ms);
            // ms === 0 -> no lockout; pass-through. Documented.
        } else if (trailing) {
            // Inside lockout, trailing enabled: queue most-recent value.
            pendingValue = nextValue;
            hasPending = true;
        }
        // else: inside lockout, no trailing -- drop.
    });

    const cancel = () => {                        // drop the queued trailing emission; output unchanged
        if (timerId !== null) { clearTimeout(timerId); timerId = null; }
        hasPending = false;
        pendingValue = undefined;
    };
    const flushNow = () => {                       // emit the queued trailing value synchronously now
        if (timerId !== null) { clearTimeout(timerId); timerId = null; }
        if (hasPending) {
            const v = pendingValue;
            hasPending = false;
            pendingValue = undefined;
            if (trailing) out.set(v);
        }
        return out.peek();
    };

    return makeReadonlyApi(out, () => {
        if (timerId !== null) clearTimeout(timerId);

        timerId = null;
        hasPending = false;
        pendingValue = undefined;

        disposeEffect();
    }, cancel, flushNow);
}
