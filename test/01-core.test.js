// @zakkster/lite-debounce 1.1 -- node --test. Deterministic via a lockstep fake
// clock (performance.now) advanced in 1ms steps alongside node:test mock timers,
// so the sliding-timestamp / maxWait math and setTimeout firing stay in sync.
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { signal } from "@zakkster/lite-signal";
import { debounce, debounceLeading } from "../index.js";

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
// advance fake clock and mock timers in tight 1ms lockstep
function advance(ms) { for (let i = 0; i < ms; i++) { clk++; mock.timers.tick(1); } }

// ---- trailing debounce -------------------------------------------------------
test("debounce coalesces a burst into a single trailing emit", () => {
    const src = signal("");
    const d = debounce(() => src(), 300);
    const seen = [];
    d.subscribe(v => seen.push(v));            // delivers "" now
    src.set("a"); src.set("ab"); src.set("abc");
    advance(150);
    assert.deepEqual(seen, [""]);              // still quiet-windowing
    advance(150);                              // 300ms since last write
    assert.deepEqual(seen, ["", "abc"]);
    d.dispose();
});

test("debounce slides the timer when writes keep arriving", () => {
    const src = signal(0);
    const d = debounce(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));            // [0]
    src.set(1);
    advance(60); src.set(2);                   // write before quiet window closes
    advance(60);                               // original timer fires -> slides
    assert.deepEqual(seen, [0]);
    advance(40);                               // 100ms since the set(2) -> emit
    assert.deepEqual(seen, [0, 2]);
    d.dispose();
});

test("debounce ms=0 coalesces via microtask", async () => {
    const src = signal(0);
    const d = debounce(() => src());           // ms = 0
    const seen = [];
    d.subscribe(v => seen.push(v));            // [0]
    for (let i = 1; i <= 5; i++) src.set(i);
    assert.deepEqual(seen, [0]);               // not yet
    await Promise.resolve();
    assert.deepEqual(seen, [0, 5]);
    d.dispose();
});

// ---- maxWait -----------------------------------------------------------------
test("maxWait forces an emit during a sustained burst", () => {
    const src = signal(0);
    const d = debounce(() => src(), 100, { maxWait: 250 });
    const seen = [];
    d.subscribe(v => seen.push(v));            // [0]
    src.set(1);
    for (let i = 2; i <= 12; i++) { advance(40); src.set(i); }  // a write every 40ms, quiet never reached
    assert.ok(seen.length >= 2, "maxWait should force at least one mid-burst emit");
    // first forced emit lands once total elapsed >= 250ms (~6-7 writes in)
    assert.ok(seen[1] >= 4 && seen[1] <= 8, `forced emit near the maxWait boundary, got ${seen[1]}`);
    d.dispose();
});

test("maxWait off (default) lets a fast burst slide indefinitely", () => {
    const src = signal(0);
    const d = debounce(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));            // [0]
    src.set(1);
    for (let i = 2; i <= 12; i++) { advance(40); src.set(i); }  // 440ms of writes, no cap
    assert.deepEqual(seen, [0], "no emit while writes keep the quiet window open");
    advance(100);
    assert.deepEqual(seen, [0, 12]);
    d.dispose();
});

test("debounce rejects an invalid maxWait", () => {
    assert.throws(() => debounce(() => 0, 100, { maxWait: -5 }), RangeError);
    assert.throws(() => debounce(() => 0, 100, { maxWait: Infinity }), RangeError);
    assert.throws(() => debounce(() => 0, 100, { maxWait: NaN }), RangeError);
});

// ---- cancel / flush ----------------------------------------------------------
test("cancel drops the pending emission, instance stays usable", () => {
    const src = signal("x");
    const d = debounce(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));            // ["x"]
    src.set("y");
    d.cancel();
    advance(500);
    assert.deepEqual(seen, ["x"]);
    assert.equal(d.peek(), "x");
    src.set("z");                              // still works after cancel
    advance(100);
    assert.deepEqual(seen, ["x", "z"]);
    d.dispose();
});

test("flush emits the pending value immediately and returns it", () => {
    const src = signal(1);
    const d = debounce(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));            // [1]
    src.set(2);
    const r = d.flush();
    assert.equal(r, 2);
    assert.deepEqual(seen, [1, 2]);
    advance(200);                              // no double emit
    assert.deepEqual(seen, [1, 2]);
    d.dispose();
});

test("flush with nothing pending is a no-op returning current", () => {
    const src = signal(7);
    const d = debounce(() => src(), 100);
    assert.equal(d.flush(), 7);
    d.dispose();
});

// ---- debounceLeading ---------------------------------------------------------
test("debounceLeading emits the leading edge and locks out the rest", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));            // [0]
    src.set(1);                                // leading
    src.set(2); src.set(3);                    // dropped (no trailing)
    advance(100);
    assert.deepEqual(seen, [0, 1]);
    src.set(4);                                // new leading after lockout
    assert.deepEqual(seen, [0, 1, 4]);
    d.dispose();
});

test("debounceLeading { trailing:true } fires leading and trailing", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), 100, { trailing: true });
    const seen = [];
    d.subscribe(v => seen.push(v));            // [0]
    src.set(1);                                // leading 1
    src.set(2); src.set(3);                    // queued
    advance(100);                              // trailing 3
    assert.deepEqual(seen, [0, 1, 3]);
    d.dispose();
});

test("debounceLeading flush emits the queued trailing value", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), 100, { trailing: true });
    const seen = [];
    d.subscribe(v => seen.push(v));            // [0]
    src.set(1); src.set(2);                    // leading 1, queue 2
    const r = d.flush();
    assert.equal(r, 2);
    assert.deepEqual(seen, [0, 1, 2]);
    d.dispose();
});
