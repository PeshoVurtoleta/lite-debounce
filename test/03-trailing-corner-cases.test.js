// 03-trailing-corner-cases.test.js
// Trailing-debounce edges not covered in 01: intent-guard subtleties (output
// vs pending equal), consecutive identical writes deduped, NaN dedupe,
// subscribe value-now-and-on-change, output equality passthrough via
// lite-signal's Object.is, dispose idempotency, dispose mid-burst.
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { signal } from "@zakkster/lite-signal";
import { debounce } from "../Debounce.js";

let clk = 0;
const realPerf = globalThis.performance;
beforeEach(() => {
    clk = 0;
    globalThis.performance = { now: () => clk };
    mock.timers.enable({ apis: ["setTimeout"] });
});
afterEach(() => {
    mock.timers.reset();
    globalThis.performance = realPerf;
});
function advance(ms) { for (let i = 0; i < ms; i++) { clk++; mock.timers.tick(1); } }

// ─── Intent guard ───────────────────────────────────────────────────────────

test("debounce: writing the SAME value as the current output is a no-op", () => {
    const src = signal(5);
    const d = debounce(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(5);                             // identical to current output
    advance(200);
    assert.deepEqual(seen, []);
    d.dispose();
});

test("debounce: writing the same value as the pending one inside window does NOT re-queue", () => {
    // Intent guard compares against pendingValue when hasPending, not against
    // out.peek(). So the duplicate is recognized at the intent layer and
    // doesn't trip the sliding-timestamp update -- the timer slides only on
    // genuine changes. Test: cancel after the duplicate write still leaves
    // exactly the same single pending value queued; trailing fires it once.
    const src = signal(0);
    const d = debounce(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(1);
    src.set(2);                             // pendingValue = 2
    src.set(2);                             // intent matches pending -> no-op
    advance(100);
    assert.deepEqual(seen, [2], "trailing fired exactly once with value 2");
    d.dispose();
});

test("debounce: NaN as the pending value, then NaN again, dedupes under Object.is", () => {
    const src = signal(0);
    const d = debounce(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(NaN);                           // first write: pending = NaN
    src.set(NaN);                           // Object.is(NaN, NaN) === true -> dedupe
    advance(100);
    assert.equal(seen.length, 1, "exactly one trailing emit");
    assert.ok(Number.isNaN(seen[0]), "value is NaN");
    d.dispose();
});

// ─── Output equality passthrough ────────────────────────────────────────────

test("debounce: a trailing emit whose value matches current output does NOT notify subscribers", () => {
    // The internal signal uses lite-signal's default Object.is equality. A
    // trailing fire of the SAME value as the current output is suppressed at
    // the signal layer; subscribers don't see it.
    const src = signal(0);
    const d = debounce(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(1);
    advance(100);
    assert.deepEqual(seen, [1], "first burst emitted");
    src.set(7);
    src.set(1);                             // pendingValue becomes 1 again, matches output
    advance(100);
    assert.deepEqual(seen, [1], "second trailing was suppressed (already at 1)");
    d.dispose();
});

// ─── Dispose semantics ──────────────────────────────────────────────────────

test("debounce: dispose is idempotent (calling twice/thrice is safe)", () => {
    const src = signal(0);
    const d = debounce(() => src(), 100);
    src.set(1);
    assert.doesNotThrow(() => { d.dispose(); d.dispose(); d.dispose(); });
});

test("debounce: dispose mid-burst cancels the trailing emission", () => {
    const src = signal(0);
    const d = debounce(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(1);
    src.set(2);
    advance(50);
    d.dispose();
    advance(200);
    assert.deepEqual(seen, [], "no trailing emitted after dispose");
});

// ─── Subscribe semantics ────────────────────────────────────────────────────

test("debounce: subscribe fires immediately with the current value, then on change", () => {
    const src = signal(42);
    const d = debounce(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));
    // value-now per lite-signal subscribe contract.
    assert.deepEqual(seen, [42], "value-now on subscribe");
    src.set(43);
    advance(100);
    assert.deepEqual(seen, [42, 43]);
    d.dispose();
});

test("debounce: multiple subscribers fire independently; unsubscribe one keeps others", () => {
    const src = signal(0);
    const d = debounce(() => src(), 100);
    const a = [], b = [];
    const unA = d.subscribe(v => a.push(v));
    const unB = d.subscribe(v => b.push(v));
    a.length = 0; b.length = 0;

    src.set(1);
    advance(100);
    assert.deepEqual(a, [1]);
    assert.deepEqual(b, [1]);
    unA();
    src.set(2);
    advance(100);
    assert.deepEqual(a, [1], "unsubscribed");
    assert.deepEqual(b, [1, 2], "still subscribed");
    unB();
    d.dispose();
});

// ─── peek vs tracked ────────────────────────────────────────────────────────

test("debounce: api() and api.peek() return the same current value", () => {
    const src = signal(0);
    const d = debounce(() => src(), 100);
    src.set(7);
    advance(100);                           // settle
    assert.equal(d(), 7);
    assert.equal(d.peek(), 7);
    d.dispose();
});

// ─── No-emit-without-change ─────────────────────────────────────────────────

test("debounce: settled state with no source change emits nothing", () => {
    const src = signal(0);
    const d = debounce(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    advance(1000);                          // no source change
    assert.deepEqual(seen, [], "no spurious emit");
    d.dispose();
});
