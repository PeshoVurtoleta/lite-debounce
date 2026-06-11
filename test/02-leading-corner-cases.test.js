// 02-leading-corner-cases.test.js
// Ports the previously-orphan vitest tests (debounceLeading_test.js) to
// node:test so they actually run. The unique ones: intent-guard short-circuit
// on leading edge, NaN dedupe, dispose-mid-lockout cancels the queued
// trailing, re-entrant set inside the leading-edge subscriber, the ms=0
// pass-through (every change emits leading). Plus a few new edges that round
// out the leading-engine surface.
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { signal } from "@zakkster/lite-signal";
import { debounceLeading } from "../DebounceLeading.js";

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

test("debounceLeading: intent guard short-circuits no-op writes (no leading fire)", () => {
    const src = signal(5);
    const d = debounceLeading(() => src(), 50);
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(5);                            // identical to current output
    advance(100);
    assert.deepEqual(seen, []);
    d.dispose();
});

test("debounceLeading: NaN === NaN per Object.is contract", () => {
    const src = signal(NaN);
    const d = debounceLeading(() => src(), 50);
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(NaN);
    assert.deepEqual(seen, []);
    d.dispose();
});

// ─── ms = 0 documented pass-through ─────────────────────────────────────────

test("debounceLeading: ms === 0 is a pass-through (every change emits a leading edge)", () => {
    // No lockout window -> every non-equal change is a fresh leading edge.
    // Documented as a degenerate case in DebounceLeading.js; the test pins it
    // down so a future "let's prevent ms=0 from being a footgun" change can't
    // silently break the documented contract.
    const src = signal(0);
    const d = debounceLeading(() => src(), 0);
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(1); src.set(2); src.set(3);
    assert.deepEqual(seen, [1, 2, 3]);
    d.dispose();
});

// ─── Disposal mid-lockout ───────────────────────────────────────────────────

test("debounceLeading: dispose mid-lockout cancels the trailing flush", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), 100, { trailing: true });
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(1);                            // leading 1
    src.set(2);                            // queued for trailing
    advance(50);                           // still mid-lockout
    d.dispose();
    advance(100);
    assert.deepEqual(seen, [1], "trailing 2 never emitted after dispose");
});

// ─── Re-entrancy ────────────────────────────────────────────────────────────

test("debounceLeading: re-entrant set inside the leading-edge subscriber queues for trailing", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), 100, { trailing: true });
    const seen = [];
    let armed = false;
    let bounced = false;
    d.subscribe(v => {
        if (!armed) return;
        seen.push(v);
        if (!bounced) { bounced = true; src.set(99); }
    });
    armed = true;

    src.set(1);
    // Subscriber receives 1 (leading edge fired). Inside the subscriber it
    // writes 99. That re-runs the effect: timerId !== null now (we just
    // armed for the lockout), so we take the in-lockout branch, queuing
    // pendingValue = 99.
    assert.deepEqual(seen, [1]);
    advance(100);
    assert.deepEqual(seen, [1, 99], "queued re-entrant value fired at trailing edge");
    d.dispose();
});

// ─── Additional edges (new coverage) ────────────────────────────────────────

test("debounceLeading: dispose idempotent (calling twice is safe)", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), 100);
    src.set(1);
    assert.doesNotThrow(() => { d.dispose(); d.dispose(); d.dispose(); });
});

test("debounceLeading: cancel without pending is a no-op", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), 100, { trailing: true });
    assert.doesNotThrow(() => { d.cancel(); d.cancel(); });
    // Still usable after cancel
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;
    src.set(1);
    assert.deepEqual(seen, [1], "still functional");
    d.dispose();
});

test("debounceLeading: flush with nothing queued returns current output", () => {
    const src = signal(7);
    const d = debounceLeading(() => src(), 100, { trailing: true });
    assert.equal(d.flush(), 7, "returns current output for empty flush");
    d.dispose();
});

test("debounceLeading: a new write after lockout fully expires is a fresh leading edge", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(1);                            // leading 1
    advance(200);                          // wait well past lockout
    src.set(2);                            // fresh leading 2
    assert.deepEqual(seen, [1, 2]);
    d.dispose();
});

test("debounceLeading: trailing:false drops in-lockout writes with no late catch-up", () => {
    // Reinforces the contract: with no trailing, mid-lockout writes are
    // dropped permanently, not "held until lockout expires".
    const src = signal(0);
    const d = debounceLeading(() => src(), 100);  // trailing defaults false
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(1);                            // leading
    src.set(2); src.set(3); src.set(4);    // all dropped
    advance(200);                          // wait past lockout, no new writes
    assert.deepEqual(seen, [1], "no trailing emit even after lockout fully expires");
    d.dispose();
});
