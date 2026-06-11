/**
 * Type declarations for @zakkster/lite-debounce.
 *
 * The returned api is a callable: invoking it performs a tracked read of the
 * internal signal. .peek() reads without tracking, .subscribe(fn) returns an
 * unsubscribe handle, .dispose() tears down the effect and releases the node.
 */

export interface ReadonlyDerived<T> {
    (): T;
    peek(): T;
    subscribe(fn: (value: T) => void): () => void;
    dispose(): void;
    /** Drop any pending emission; the output keeps its current value. (1.1) */
    cancel(): void;
    /** Emit any pending value synchronously now, bypassing the remaining wait; returns the current output. (1.1) */
    flush(): T;
}

export interface DebounceOptions {
    /**
     * Maximum total delay, in ms, before a pending value is forced out even while
     * changes keep arriving (a continuous burst still emits at least every maxWait).
     * 0 (default) disables the cap. Only applies when `ms > 0`. (1.1)
     */
    maxWait?: number;
}

export interface DebounceLeadingOptions {
    /** If true, emit the most recent value seen during the lockout at expiry. Default false. */
    trailing?: boolean;
}

/**
 * Trailing-edge debounce on a reactive source.
 * @param sourceFn Tracked source; re-runs on dep change.
 * @param ms Quiet-period length in ms. 0 -> microtask path.
 * @param options { maxWait } cap on total delay during a sustained burst.
 */
export function debounce<T>(sourceFn: () => T, ms?: number, options?: DebounceOptions): ReadonlyDerived<T>;

/**
 * Leading-edge debounce on a reactive source, with optional trailing fire.
 * @param sourceFn Tracked source.
 * @param ms Lockout-window length in ms. 0 -> pass-through.
 * @param options { trailing }
 */
export function debounceLeading<T>(
    sourceFn: () => T,
    ms?: number,
    options?: DebounceLeadingOptions
): ReadonlyDerived<T>;
