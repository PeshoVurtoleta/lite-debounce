# Changelog

All notable changes to `@zakkster/lite-debounce` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] — 2026-06

### Added

- **`maxWait` option on `debounce(src, ms, { maxWait })`** — forces an emit at
  least every `maxWait` ms during a sustained burst, even if the quiet window
  never closes. Mirrors `lodash.debounce({ maxWait })`. 0 (default) disables
  the cap. Only meaningful when `ms > 0`. Invalid values (negative, `NaN`,
  `Infinity`) throw `RangeError` at construction.
- **`debounceLeading(src, ms, { trailing })` trailing flag** — when `true`,
  emits the most recent value seen during the lockout window at lockout expiry.
  Default `false` (leading-only). Equivalent to
  `lodash.debounce({ leading: true, trailing: true })`.
- **`api.cancel()`** — drops any pending emission (timer or microtask).
  Output value is unchanged. Instance stays usable for subsequent writes.
- **`api.flush()`** — emits any pending value synchronously now, returns the
  current output. No-op when nothing is pending.
- **`zero-gc.test.js`** — pinned hot-path retention budget (< 10 B/op
  ceiling, typically < 1 B/op in steady state) plus structural twin tests:
  10k writes in a quiet window collapse to one trailing emit; 10k writes with
  leading + trailing emit exactly leading-plus-one-trailing.

### Changed

- **Sliding-timestamp scheme replaces clearTimeout/setTimeout-per-write.**
  Each source change inside the quiet window now records the timestamp and
  lets the existing timer fire. When it fires, the implementation checks
  whether `ms` of quiet has actually elapsed since the last write; if not, it
  re-arms for the remaining gap. Amortized cost: one `setTimeout` per quiet
  window instead of one per source change. The exposed contract is
  unchanged.
- **`performance.now()` replaces `Date.now()`** as the monotonic clock. Long-
  running sessions (Twitch Extensions, game HUDs) no longer risk spurious
  early emissions from NTP adjustments or manual user clock changes.
- **`flush()` snapshots `pendingValue` BEFORE `out.set`** so a re-entrant
  source write from a subscriber during emission doesn't get its new pending
  value wiped. Previously the value was cleared after `out.set`, which was
  correct for non-re-entrant cases but lost data on re-entry.
- **Test layout split into five files** so each surface (trailing core,
  leading corner cases, trailing corner cases, degenerate inputs + API
  shape, zero-GC contract) is independently runnable.

### Fixed

- **`_shared.js` strips `this` from `peek`/`subscribe`.** Previously,
  `api.peek = out.peek` and `api.subscribe = out.subscribe` assigned the
  methods directly. lite-signal's older builds implemented these as closures
  (works either way), but the current shared-function dispatch requires the
  signal node as the receiver. The naked assignment caused
  `Cannot read properties of undefined (reading 'value')` inside
  `sharedSignalPeek` whenever a consumer called `api.peek()`. Fixed by
  binding both methods at setup time. One-shot allocation per instance,
  immune to either lite-signal implementation.

### Removed

- **Orphan vitest test file**. `test/debounceLeading_test.js` was written
  for vitest, but vitest was never in `devDependencies` and the test runner
  used `node --test`, which silently skipped the file. All unique cases
  from it have been ported to `test/02-leading-corner-cases.test.js` in
  `node:test` format.

### Performance (user-measured, Node 23 on Apple Silicon)

```
debounce trailing, ms=10, N=100,000:
  @zakkster/lite-debounce.debounce       5.09M ops/s    Δheap 0.10 B/op
  naive: effect + setTimeout closure     1.93M ops/s    Δheap 0.06 B/op
  lodash.debounce wrapped in effect      4.82M ops/s    Δheap 0.12 B/op

debounceLeading, ms=10, trailing=true, N=100,000:
  @zakkster/lite-debounce.debounceLeading 8.19M ops/s   Δheap 0.17 B/op
  lodash.debounce leading+trailing       4.83M ops/s    Δheap 0.17 B/op
```

The 2.6× speedup over naive trailing comes from the sliding-timestamp
scheme (no per-write `clearTimeout`/`setTimeout` pair) and the intent
guard. The 1.7× speedup over `lodash.debounce` leading+trailing comes
from skipping the wall-clock read once the lockout timer is armed —
in-lockout writes touch state only.

## [1.0.0] — 2026-05

### Added

- **`debounce(sourceFn, ms = 0)`** — trailing-edge debounce on a lite-signal
  source. Returns a read-only callable api: invoke for a tracked read,
  `.peek()` for an untracked read, `.subscribe(fn)` for value-now-and-on-change,
  `.dispose()` for tear-down. `ms === 0` uses `queueMicrotask` instead of
  `setTimeout` for in-batch coalescing.
- **`debounceLeading(sourceFn, ms = 0)`** — leading-edge debounce. First
  non-equal change emits immediately, further changes are dropped for `ms`.
  `ms === 0` degenerates to a pass-through.
- **Intent guard.** Both engines short-circuit no-op writes:
  `Object.is(next, hasPending ? pendingValue : out.peek())`. NaN dedupes
  against itself.
- **Output equality passthrough.** The internal output signal uses
  lite-signal's default `Object.is` equality, so a debounced/leading fire
  whose value equals the current output is suppressed at the signal layer
  (consistent with the rest of lite-signal).
- TypeScript declarations (`index.d.ts`).
- Comparative benchmark vs naive `setTimeout` wrapper and `lodash.debounce`.
