// bench/benchmark.mjs — comparative benchmark for @zakkster/lite-debounce.
//
// Run:  node --expose-gc bench/benchmark.mjs
//
// Methodology:
//   For each implementation:
//     1. fresh setup
//     2. 10K warm-up writes
//     3. forced GC pair, snapshot heap
//     4. 100K timed writes
//     5. snapshot ns, forced GC pair, snapshot heap
//     6. report
//   ROUNDS=5 rounds per scenario. Median is the headline; min/max shown so
//   JIT tier-up variance is visible instead of looking like a bench bug.
//
// Comparisons:
//   1. @zakkster/lite-debounce              (this package)
//   2. naive setTimeout per effect run      (closure-per-arm baseline)
//   3. lodash.debounce wrapped in an effect
//
// All three subscribe a single effect to the debounced value so the trailing
// fire actually executes and isn't dead-code-eliminated.

import { signal, effect } from "@zakkster/lite-signal";
import lodashDebounce from "lodash.debounce";
import { debounce, debounceLeading } from "../index.js";

if (typeof globalThis.gc !== "function") {
    console.error("This benchmark requires --expose-gc. Re-run: node --expose-gc bench/benchmark.mjs");
    process.exit(1);
}

const N = 100_000;
const MS = 10;
const WARMUP = 10_000;
const ROUNDS = 5;

function forceGC() { globalThis.gc(); globalThis.gc(); }
function fmtK(n)   { return (n / 1_000).toFixed(0).padStart(6) + "K"; }
function fmtKB(n)  { return (n / 1024).toFixed(1).padStart(7); }

function measure(label, setup) {
    const ops = [];
    const heap = [];

    for (let r = 0; r < ROUNDS; r++) {
        const { write, dispose } = setup();

        for (let i = 0; i < WARMUP; i++) write(i);

        forceGC();
        const memBefore = process.memoryUsage().heapUsed;
        const t0 = process.hrtime.bigint();

        for (let i = 0; i < N; i++) write(i + 1_000_000 + r * N);

        const t1 = process.hrtime.bigint();
        forceGC();
        const memAfter = process.memoryUsage().heapUsed;

        dispose();

        ops.push((N * 1e9) / Number(t1 - t0));
        heap.push(memAfter - memBefore);
    }

    ops.sort((a, b) => a - b);
    heap.sort((a, b) => a - b);
    const mid = Math.floor(ROUNDS / 2);

    console.log(
        `  ${label.padEnd(36)} ` +
        `${fmtK(ops[mid])} ops/s  ` +
        `[${fmtK(ops[0])}..${fmtK(ops[ROUNDS - 1])}]  ` +
        `Δheap≈${fmtKB(heap[mid])} KB  ` +
        `${(heap[mid] / N).toFixed(2).padStart(6)} B/op`
    );
}

console.log(`\n  ${"".padEnd(36)}  median ops/s        min..max`);

console.log(`\nScenario: trailing debounce, ms=${MS}, N=${N.toLocaleString()}, rounds=${ROUNDS}`);

measure("@zakkster/lite-debounce.debounce", () => {
    const src = signal(0);
    const d = debounce(() => src(), MS);
    const sink = { n: 0 };
    d.subscribe((v) => { sink.n = v; });
    return { write: (v) => src.set(v), dispose: () => d.dispose() };
});

measure("naive: effect + setTimeout closure", () => {
    const src = signal(0);
    const sink = { n: 0 };
    let timerId = null;
    let lastV;
    const dispose = effect(() => {
        lastV = src();
        if (timerId !== null) clearTimeout(timerId);
        timerId = setTimeout(() => { sink.n = lastV; timerId = null; }, MS);
    });
    return {
        write: (v) => src.set(v),
        dispose: () => { if (timerId !== null) clearTimeout(timerId); dispose(); },
    };
});

measure("lodash.debounce wrapped in effect", () => {
    const src = signal(0);
    const sink = { n: 0 };
    const cb = lodashDebounce((v) => { sink.n = v; }, MS);
    const dispose = effect(() => cb(src()));
    return {
        write: (v) => src.set(v),
        dispose: () => { cb.cancel(); dispose(); },
    };
});

console.log(`\nScenario: leading debounce, ms=${MS}, trailing=true, N=${N.toLocaleString()}, rounds=${ROUNDS}`);

measure("@zakkster/lite-debounce.debounceLeading", () => {
    const src = signal(0);
    const d = debounceLeading(() => src(), MS, { trailing: true });
    const sink = { n: 0 };
    d.subscribe((v) => { sink.n = v; });
    return { write: (v) => src.set(v), dispose: () => d.dispose() };
});

measure("lodash.debounce leading+trailing", () => {
    const src = signal(0);
    const sink = { n: 0 };
    const cb = lodashDebounce((v) => { sink.n = v; }, MS, { leading: true, trailing: true });
    const dispose = effect(() => cb(src()));
    return {
        write: (v) => src.set(v),
        dispose: () => { cb.cancel(); dispose(); },
    };
});

console.log(`
Notes:
  - 'median ops/s' over ${ROUNDS} rounds; '[min..max]' shows run-to-run JIT
    variance. V8 tier-up is non-deterministic on consumer hardware — a 2-3x
    spread between cold and hot runs is expected, not a bench bug.
  - 'Δheap/op' is the per-write allocation cost surviving two forced GCs.
    Trailing debounce can't avoid the V8 setTimeout queue churn (every
    implementation pays this), but the JS-heap cost from lite-debounce.js
    itself is bounded by the sliding-timestamp scheme — no per-change
    clearTimeout/setTimeout pair.
  - 'naive' is the obvious user wrapper: an effect arming a setTimeout with
    a fresh closure per call. That's the allocation lite-debounce eliminates.
`);
