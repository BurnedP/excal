# Benchmark fixtures

Synthetic `.excalidraw` v2 fixtures for benchmarking renderers and hosts without committing real client diagrams. Real diagrams belong in `bench/fixtures/private/`, which is gitignored.

## Generate fixtures

Requires Node 25 with no external packages. Output is deterministic for a given `--elements` and `--seed`.

```bash
node bench/gen-fixture.mjs --elements 663 --seed 1 --out bench/fixtures/synthetic-663.excalidraw
node bench/gen-fixture.mjs --elements 5000 --seed 1 --out bench/fixtures/synthetic-5000.excalidraw
```

Omit `--out` to write JSON to stdout. Each generated file uses Excalidraw v2 (`version: 2`, `source: "excal-bench"`) with clusters of rectangles, ellipses, and diamonds, frames, groups, bound container labels, free-standing notes, and two-way bound and unbound arrows.

## Validate fixtures

```bash
node bench/validate-fixture.mjs bench/fixtures/synthetic-663.excalidraw bench/fixtures/synthetic-5000.excalidraw
```

Pass `--strict` to fail on warnings as well as errors, and `--json` for machine-readable output:

```bash
node bench/validate-fixture.mjs --strict bench/fixtures/synthetic-663.excalidraw bench/fixtures/synthetic-5000.excalidraw
```

The validator checks the top-level Excalidraw v2 envelope, required element fields, unique element IDs, arrow `[0, 0]` start points, valid `frameId` targets, two-way `containerId` consistency for bound text, and two-way binding consistency for arrows. Stale arrow references left in a shape's `boundElements` array (an artifact seen in real excalidraw.com exports) are reported as warnings unless `--strict` is set.
