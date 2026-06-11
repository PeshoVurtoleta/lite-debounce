/**
 * Debounce.js -- trailing-edge debounce on a reactive source.
 *
 * State machine (per-instance):
 *   timerId            setTimeout handle for the trailing fire, null when idle
 *   microtaskScheduled flag for the ms === 0 path; suppresses duplicate queueMicrotask
 *   hasPending         true between the first non-equal source change and the flush
 *   pendingValue       most recent source value awaiting emission
 *   lastWriteTime      performance.now() at the most recent source change (sliding-timestamp)
 *
 * Per source change in steady state:
 *   1. read source via the effect's tracked dep
 *   2. intent guard: skip if Object.is(next, hasPending ? pendingValue : out.peek())
 *   3. write pendingValue, set hasPending
 *   4. ms === 0  -> queueMicrotask(flush)  (idempotent via microtaskScheduled)
 *      ms  >  0  -> update lastWriteTime; arm setTimeout(flush, ms) ONLY if no
 *                  timer is in flight. No per-change clearTimeout/setTimeout pair.
 *
 * Sliding-timestamp: instead of clearing and re-arming the timer on every
 * source change (the obvious implementation, ~clearTimeout + setTimeout per
 * write), we record lastWriteTime and let the existing timer fire. When it
 * fires, flush checks whether enough quiet time has elapsed since the most
 * recent write; if not, it re-arms itself for the remaining gap. The amortized
 * cost is one setTimeout per quiet window, regardless of burst size.
 *
 * flush() snapshots pendingValue and clears state BEFORE out.set. The snapshot
 * is required for correctness: out.set is synchronous, and a downstream
 * subscriber that writes back to the source re-enters the effect inside the
 * same flush. If pendingValue were cleared after out.set, the re-entrant
 * write's pending value would be wiped -- the next trailing fire would emit
 * undefined instead of the latest source value.
 *
 * Allocation profile (per instance):
 *   At construction: 1 signal node, 1 effect node, links into the pools, plus
 *   the flush closure, the effect-body closure, the dispose closure, and the
 *   makeReadonlyApi wrapper. All reused for the life of the instance.
 *   Per source change (steady state): zero JS-heap allocations from this file.
 *   V8-internal setTimeout queue churn is bounded by 1 + ceil(window/ms) per
 *   burst, where window is the actual burst duration -- typically 1 for any
 *   realistic burst that completes within ms. Compared to a naive
 *   clearTimeout+setTimeout-per-write implementation, this is the difference
 *   between O(N) and O(1) timer-queue allocations per burst.
 *
 * performance.now() is used (not Date.now()) because it is monotonic and
 * immune to wall-clock adjustments (NTP, manual user changes). For an SDK
 * that may run for hours in a Twitch Extension or game HUD, a backward Date
 * jump would otherwise cause spurious early emissions.
 */

import { signal, effect, untrack } from "@zakkster/lite-signal";
import { makeReadonlyApi } from "./_shared.js";

/**
 * @template T
 * @typedef {object} ReadonlyDerivedExtras
 * @property {() => T} peek
 * @property {(fn: (value: T) => void) => () => void} subscribe
 * @property {() => void} dispose
 */

/**
 * @template T
 * @typedef {(() => T) & ReadonlyDerivedExtras<T>} ReadonlyDerived
 */

/**
 * Trailing-edge debounce on a reactive source.
 *
 * Returns a read-only reactive value that mirrors `sourceFn()` but only
 * updates after `ms` milliseconds have elapsed since the last source change.
 * Repeated changes inside the quiet window collapse into a single trailing
 * emission with the most recent value.
 *
 * When `ms === 0`, the fire is scheduled via `queueMicrotask` instead of
 * `setTimeout` -- same coalescing semantics, one microtask of latency, no V8
 * timer-queue churn.
 *
 * The output signal uses the default `Object.is` equality. If the trailing
 * value equals the currently-emitted value, no subscriber notification fires.
 * This is consistent with the rest of the lite-signal contract (emit on
 * change, not on write). If you want every trailing flush to notify regardless
 * of value equality, derive on a tuple or wrap with a fresh-token projection.
 *
 * Disposal: the returned api exposes `.dispose()`. Calling it cancels any
 * pending timer or microtask flush, releases the effect, and returns the
 * underlying signal node to the pool. Note that the api is itself a function
 * (reading the value), so `lite-signal.dispose(api)` would invoke it as if it
 * were an effect handle -- call `api.dispose()` directly.
 *
 * @template T
 * @param {() => T} sourceFn   Tracked source. Re-runs on any tracked dep change.
 * @param {number} [ms=0]      Quiet-period length in milliseconds. 0 -> microtask path.
 * @returns {ReadonlyDerived<T>} Read-only reactive value with .peek/.subscribe/.dispose.
 *
 * @example
 *   const query = signal("");
 *   const debouncedQuery = debounce(() => query(), 300);
 *
 *   effect(() => console.log("search:", debouncedQuery()));
 *   query.set("a"); query.set("ab"); query.set("abc");
 *   // 300ms later: search: abc
 *
 * @example
 *   // ms === 0 -- microtask coalescing without timer churn
 *   const x = signal(0);
 *   const coalesced = debounce(() => x());
 *   for (let i = 0; i < 1000; i++) x.set(i);
 *   // one microtask later: coalesced() === 999
 */
export function debounce(sourceFn, ms = 0, { maxWait = 0 } = {}) {
    if (maxWait != null && maxWait !== 0 && !(isFinite(maxWait) && maxWait > 0)) {
        throw new RangeError("lite-debounce: maxWait must be a finite number > 0 (or 0 to disable)");
    }

    const out = signal(untrack(sourceFn));

    let timerId = null;
    let microtaskScheduled = false;
    let hasPending = false;
    let pendingValue;
    let lastWriteTime = 0;   // performance.now() of the most recent source change (sliding-timestamp)
    let windowStart = 0;     // performance.now() of the first change in the current pending window (maxWait)

    const flush = () => {
        // Standard timing: decide whether to slide or fire.
        if (ms > 0) {
            const t = performance.now();
            const quiet = t - lastWriteTime;          // time since the last source change
            const total = t - windowStart;            // time since the window opened (maxWait)
            // Slide only if the quiet window has not elapsed AND maxWait (if set) is not yet hit.
            if (quiet < ms && (maxWait <= 0 || total < maxWait)) {
                let wait = ms - quiet;
                if (maxWait > 0) {
                    const capLeft = maxWait - total;
                    if (capLeft < wait) wait = capLeft;
                }
                timerId = setTimeout(flush, wait > 0 ? wait : 0);
                return;
            }
        }

        timerId = null;
        microtaskScheduled = false;

        if (!hasPending) return;

        // Snapshot and clear BEFORE out.set. A downstream subscriber that
        // writes back to the source will re-enter the effect inside out.set's
        // synchronous propagation and may install a new pendingValue. Clearing
        // after out.set would wipe that re-entrant write.
        const v = pendingValue;
        hasPending = false;
        pendingValue = undefined;
        out.set(v);
    };

    const disposeEffect = effect(() => {
        const nextValue = sourceFn();
        const wasPending = hasPending;
        const intent = wasPending ? pendingValue : out.peek();

        if (Object.is(nextValue, intent)) return;

        pendingValue = nextValue;
        hasPending = true;

        if (ms === 0) {
            if (!microtaskScheduled) {
                microtaskScheduled = true;
                queueMicrotask(flush);
            }
            return;
        }

        // Record the time of this write (fast V8 internal).
        const t = performance.now();
        lastWriteTime = t;
        if (!wasPending) windowStart = t;       // first change of a new pending window (maxWait anchor)

        // SLIDING TIMESTAMP: do not clear the timer; only arm one if idle.
        if (timerId === null) {
            timerId = setTimeout(flush, ms);
        }
    });

    // 1.1 control surface.
    const cancel = () => {                        // drop the pending emission; output unchanged
        if (timerId !== null) { clearTimeout(timerId); timerId = null; }
        microtaskScheduled = false;
        hasPending = false;
        pendingValue = undefined;
    };
    const flushNow = () => {                       // emit any pending value synchronously now
        if (timerId !== null) { clearTimeout(timerId); timerId = null; }
        microtaskScheduled = false;
        if (hasPending) {
            const v = pendingValue;
            hasPending = false;
            pendingValue = undefined;
            out.set(v);
        }
        return out.peek();
    };

    return makeReadonlyApi(out, () => {
        if (timerId !== null) clearTimeout(timerId);

        timerId = null;
        microtaskScheduled = false;
        hasPending = false;
        pendingValue = undefined;

        disposeEffect();
    }, cancel, flushNow);
}