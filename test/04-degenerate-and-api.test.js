// 04-degenerate-and-api.test.js
// Degenerate-input behaviour (default ms, missing options) plus the api-shape
// contract that consumers will lean on: both engines expose the same callable
// surface, dispose stops everything, peek/subscribe are stable references.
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
function advance(ms) { for (let i = 0; i < ms; i++) { clk++; mock.timers.tick(1); } }

// ─── Default-arg behaviour ──────────────────────────────────────────────────

test("debounce with no ms argument defaults to 0 (microtask coalescing)", async () => {
    const src = signal(0);
    const d = debounce(() => src());           // no ms
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    for (let i = 1; i <= 10; i++) src.set(i);
    assert.deepEqual(seen, [], "no sync emit; microtask not yet drained");
    await Promise.resolve();
    assert.deepEqual(seen, [10], "single coalesced microtask emit");
    d.dispose();
});

test("debounceLeading with no ms argument is a pass-through", () => {
    const src = signal(0);
    const d = debounceLeading(() => src());    // no ms -> ms = 0
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(1); src.set(2); src.set(3);
    assert.deepEqual(seen, [1, 2, 3], "every change emits a leading edge");
    d.dispose();
});

test("debounce called with empty options object behaves as default (no maxWait)", () => {
    const src = signal(0);
    const d = debounce(() => src(), 100, {});  // explicit empty opts
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(1);
    advance(100);
    assert.deepEqual(seen, [1]);
    d.dispose();
});

test("debounceLeading called with empty options object defaults trailing to false", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), 100, {});
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(1);
    src.set(2);                                // would be queued if trailing enabled
    advance(100);
    assert.deepEqual(seen, [1], "no trailing emit");
    d.dispose();
});

// ─── API shape ──────────────────────────────────────────────────────────────

test("debounce api: callable + peek + subscribe + dispose + cancel + flush", () => {
    const src = signal(0);
    const d = debounce(() => src(), 100);
    assert.equal(typeof d, "function", "callable");
    assert.equal(typeof d.peek, "function", "peek");
    assert.equal(typeof d.subscribe, "function", "subscribe");
    assert.equal(typeof d.dispose, "function", "dispose");
    assert.equal(typeof d.cancel, "function", "cancel (1.1)");
    assert.equal(typeof d.flush, "function", "flush (1.1)");
    d.dispose();
});

test("debounceLeading api: callable + peek + subscribe + dispose + cancel + flush", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), 100);
    assert.equal(typeof d, "function");
    assert.equal(typeof d.peek, "function");
    assert.equal(typeof d.subscribe, "function");
    assert.equal(typeof d.dispose, "function");
    assert.equal(typeof d.cancel, "function");
    assert.equal(typeof d.flush, "function");
    d.dispose();
});

test("debounce: dispose stops all future emissions (timer + microtask paths)", () => {
    const src = signal(0);
    const d = debounce(() => src(), 100);
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(1);
    advance(50);
    d.dispose();
    advance(500);                              // timer would have fired had we not disposed
    src.set(2);                                // writes after dispose: effect torn down
    advance(500);
    assert.deepEqual(seen, [], "no emissions after dispose");
});

test("debounceLeading: dispose stops all future emissions", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), 100, { trailing: true });
    const seen = [];
    d.subscribe(v => seen.push(v));
    seen.length = 0;

    src.set(1);                                // leading
    d.dispose();
    src.set(2);                                // post-dispose; ignored
    advance(500);
    assert.deepEqual(seen, [1], "only the pre-dispose leading edge");
});
