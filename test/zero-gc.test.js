// zero-gc.test.js
// Hot-path retention contracts: prove the "zero JS-heap alloc per source
// change in steady state" claim holds for both engines.
//
// We run an idle warmup, force two GCs, snapshot heapUsed, hammer N writes
// inside the quiet window (debounce) or the lockout window (debounceLeading)
// where the hot-path branch is supposed to be allocation-free, force two more
// GCs, and assert the per-write delta is below a tight ceiling. Min of 3 runs
// to defeat JIT-tier-up variance.
//
// We also pin the STRUCTURAL twin properties: 10k debounce writes in a quiet
// window coalesce into a SINGLE trailing emission; 10k debounceLeading writes
// with trailing=true emit the leading edge AND exactly one trailing.
//
// These tests require --expose-gc. They're skipped (not failed) otherwise so
// `npm test` still runs cleanly. `npm run test:gc` adds the flag.

import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { signal } from "@zakkster/lite-signal";
import { debounce, debounceLeading } from "../index.js";

const HAS_GC = typeof globalThis.gc === "function";
const skipNoGc = { skip: HAS_GC ? false : "requires --expose-gc" };

// Min-of-N: hot-path retention is a noisy signal under V8 tier-up. Median
// can be skewed by one bad run; taking the minimum reflects the actual
// achievable allocation cost when V8 has the code optimized.
function minOf(fn, runs = 3) {
    let best = Infinity;
    for (let i = 0; i < runs; i++) {
        const r = fn();
        if (r < best) best = r;
    }
    return best;
}

// Use a fake clock during the hammer phase so we control exactly which branch
// the hot path takes (quiet-window vs trailing fire vs lockout vs leading).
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

// ─── Trailing-engine hot path: writes inside the quiet window ───────────────

test("debounce: 50k writes inside the quiet window retain near-zero per op (min of 3)", skipNoGc, () => {
    const N = 50_000;
    const perOp = minOf(() => {
        const src = signal(0);
        const d = debounce(() => src(), 10_000); // very long window -> every write stays pending
        const sink = { v: -1 };
        d.subscribe(v => { sink.v = v; });

        // Warm V8 into a tight loop shape.
        for (let i = 0; i < 5_000; i++) src.set(i);
        globalThis.gc(); globalThis.gc();

        const before = process.memoryUsage().heapUsed;
        for (let i = 0; i < N; i++) src.set(i + 1_000_000);   // hot path: intent guard, pendingValue write, timestamp update, NO new timer
        globalThis.gc(); globalThis.gc();
        const after = process.memoryUsage().heapUsed;
        d.dispose();

        return (after - before) / N;
    });
    // 10 B/op is the leak-detection ceiling. A real per-write closure leak grows
    // into hundreds of B/op; we're typically WELL under 1 B/op in steady state.
    assert.ok(perOp < 10, `debounce hot path: ${perOp.toFixed(3)} B/op (ceiling 10)`);
});

// ─── Leading-engine hot path: writes inside the lockout window ──────────────

test("debounceLeading: 50k writes inside the lockout retain near-zero per op (min of 3)", skipNoGc, () => {
    const N = 50_000;
    const perOp = minOf(() => {
        const src = signal(0);
        const d = debounceLeading(() => src(), 10_000, { trailing: true });
        const sink = { v: -1 };
        d.subscribe(v => { sink.v = v; });

        // Open the lockout window with one leading-edge write.
        src.set(1);
        // Warm V8 into the in-lockout branch.
        for (let i = 0; i < 5_000; i++) src.set(i + 2);
        globalThis.gc(); globalThis.gc();

        const before = process.memoryUsage().heapUsed;
        for (let i = 0; i < N; i++) src.set(i + 1_000_000); // hot path: intent guard, pendingValue write
        globalThis.gc(); globalThis.gc();
        const after = process.memoryUsage().heapUsed;
        d.dispose();

        return (after - before) / N;
    });
    assert.ok(perOp < 10, `debounceLeading hot path: ${perOp.toFixed(3)} B/op (ceiling 10)`);
});

// ─── Structural twins (coalesce semantics) ──────────────────────────────────

test("structural: 10k debounce writes inside the quiet window collapse to ONE trailing emit", () => {
    const src = signal(0);
    const d = debounce(() => src(), 100);
    let emits = 0, last = -1;
    d.subscribe(v => { emits++; last = v; });
    emits = 0;                                  // discard initial subscribe value-now fire

    for (let i = 1; i <= 10_000; i++) src.set(i);
    assert.equal(emits, 0, "no sync emit during the burst");

    advance(100);
    assert.equal(emits, 1, "exactly one trailing emit at quiet expiry");
    assert.equal(last, 10_000, "value is the most recent write");
    d.dispose();
});

test("structural: 10k debounceLeading writes with trailing=true emit leading + exactly one trailing", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), 100, { trailing: true });
    let emits = 0; const seen = [];
    d.subscribe(v => { emits++; seen.push(v); });
    emits = 0; seen.length = 0;

    for (let i = 1; i <= 10_000; i++) src.set(i);
    assert.equal(emits, 1, "leading edge only during burst");
    assert.equal(seen[0], 1, "leading value is the first write");

    advance(100);
    assert.equal(emits, 2, "leading + one trailing");
    assert.equal(seen[1], 10_000, "trailing value is the most recent write");
    d.dispose();
});

test("structural: 10k debounceLeading writes with trailing=false emit ONLY the leading edge", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), 100); // trailing defaults false
    let emits = 0; const seen = [];
    d.subscribe(v => { emits++; seen.push(v); });
    emits = 0; seen.length = 0;

    for (let i = 1; i <= 10_000; i++) src.set(i);
    advance(500);                               // wait well past lockout
    assert.equal(emits, 1, "only the leading edge ever fires");
    assert.equal(seen[0], 1);
    d.dispose();
});

function advance(ms) { for (let i = 0; i < ms; i++) { clk++; mock.timers.tick(1); } }
