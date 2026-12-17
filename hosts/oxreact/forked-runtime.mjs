#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// Build excal on an Oxreact runtime built from our fork instead of the
// release source that @oxreact/cli 0.6.1 verifies and caches.
//
//   node forked-runtime.mjs app      -> dist/excal-forked (npm run build:forked)
//   node forked-runtime.mjs bench    -> dist/excal-bench-forked (npm run build:forked-bench)
//   node forked-runtime.mjs release  -> dist/excal + dist/installers, the layout of `npm run build`
//                                       (npm run build:forked-release; the release workflow uses it)
//   node forked-runtime.mjs restore  -> put the stock runtime build back after an interrupted run
//
// It runs on Linux, macOS and Windows: no shell, no Unix-only commands. On
// Linux and macOS it ends with `sync`, as the stock build script does.
//
// The fork and the commit come from oxreact-fork.json. The source is a
// clone at exactly that commit in target/oxreact-fork-src, so local edits in
// the fork never leak into a build. OXREACT_FORK_REPO overrides where the
// clone fetches from (default: a sibling checkout ../oxreact-fork of this
// repository if it exists, else the pinned URL).
//
// `oxreact build` always compiles the runtime in target/oxreact-runtime.
// Building another source there would throw away the stock build (about
// 5 minutes to redo), so this script keeps the two apart: it moves the
// stock build to target/oxreact-runtime-stock and the fork's build in from
// target/oxreact-runtime-fork for the run, and back afterwards. The paths
// Cargo sees are the same in both, so neither build recompiles from scratch.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const host = dirname(fileURLToPath(import.meta.url));
const pin = JSON.parse(readFileSync(join(host, "oxreact-fork.json"), "utf8"));
const target = join(host, "target");
const source = join(target, "oxreact-fork-src");
const live = join(target, "oxreact-runtime");
const parked = { stock: join(target, "oxreact-runtime-stock"), fork: join(target, "oxreact-runtime-fork") };
const marker = join(live, ".excal-runtime-source");

const builds = {
  app: {
    prepare: ["run", "build:web"],
    oxreact: ["build", "--skip-app-build", "--no-installer", "--out", "dist/excal-forked"],
  },
  release: {
    prepare: ["run", "build:web"],
    oxreact: ["build", "--skip-app-build"],
  },
  bench: {
    prepare: ["run", "build:bench-web"],
    oxreact: [
      "build", "--config", "oxreact.bench.config.ts", "--skip-app-build", "--dist", "web-bench",
      "--developer-hooks", "--no-installer", "--out", "dist/excal-bench-forked",
    ],
  },
};

const windows = process.platform === "win32";

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with ${result.status ?? result.signal}`);
  }
}

/**
 * npm without a shell. On Windows `npm` is a .cmd script, which Node only
 * spawns through a shell, so call npm's own JS entry point with this Node:
 * the one npm runs us with (npm_execpath), else the one next to node.exe.
 */
function npm(args, options = {}) {
  const candidates = [process.env.npm_execpath, join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")];
  const cli = candidates.find((path) => path?.endsWith(".js") && existsSync(path));
  if (cli) run(process.execPath, [cli, ...args], options);
  else run("npm", args, { shell: windows, ...options });
}

/** The @oxreact/cli this package pins, run with this Node (no npx, no shell). */
function oxreact(args, options = {}) {
  run(process.execPath, [join(host, "node_modules", "@oxreact", "cli", "dist", "cli.js"), ...args], options);
}

function git(args, options = {}) {
  return execFileSync("git", args, { encoding: "utf8", ...options }).trim();
}

function forkRepository() {
  if (process.env.OXREACT_FORK_REPO) return process.env.OXREACT_FORK_REPO;
  const sibling = resolve(host, "../../../oxreact-fork");
  return existsSync(join(sibling, ".git")) ? sibling : pin.repository;
}

/** A clean checkout of the pinned commit in target/oxreact-fork-src. */
function checkoutSource() {
  const repository = forkRepository();
  if (!existsSync(join(source, ".git"))) {
    // No CRLF conversion on Windows (the runtime source must match the
    // commit byte for byte) and room for vendor/ paths past 260 characters.
    run("git", ["clone", "--no-checkout", "-c", "core.autocrlf=false", "-c", "core.longpaths=true", repository, source]);
  }
  const known = spawnSync("git", ["-C", source, "cat-file", "-e", `${pin.commit}^{commit}`]);
  if (known.status !== 0) run("git", ["-C", source, "fetch", repository, pin.branch]);
  run("git", ["-C", source, "checkout", "--quiet", "--force", "--detach", pin.commit]);
  const head = git(["-C", source, "rev-parse", "HEAD"]);
  const dirty = git(["-C", source, "status", "--porcelain", "--untracked-files=no"]);
  if (head !== pin.commit || dirty !== "") {
    throw new Error(`target/oxreact-fork-src is not a clean checkout of ${pin.commit}`);
  }
}

/** The runtime's build script compiles the DOM with the source's TypeScript. */
function installDomCompiler() {
  const lock = readFileSync(join(source, "package-lock.json"));
  const digest = createHash("sha256").update(lock).digest("hex");
  const stamp = join(source, "node_modules", ".excal-lock-sha256");
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === digest) return;
  npm(["ci", "--workspace", "@oxreact/dom", "--include-workspace-root=false", "--no-audit", "--no-fund"], {
    cwd: source,
  });
  writeFileSync(stamp, digest);
}

function liveSource() {
  if (!existsSync(live)) return "none";
  return existsSync(marker) ? readFileSync(marker, "utf8").trim() : "stock";
}

function move(from, to) {
  if (existsSync(to)) throw new Error(`${to} already exists; run \`node forked-runtime.mjs restore\` first`);
  // On Windows a virus scanner can still hold files cargo just wrote, and
  // the rename fails with EPERM or EBUSY for a moment. Retry for up to 60 s.
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (!windows || !["EPERM", "EBUSY", "EACCES"].includes(error.code) || attempt === 30) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
    }
  }
}

/** Put the fork's runtime build in target/oxreact-runtime. */
function swapIn() {
  const current = liveSource();
  if (current === "fork") return;
  if (current === "stock") move(live, parked.stock);
  if (existsSync(parked.fork)) move(parked.fork, live);
}

/** Put the stock runtime build back in target/oxreact-runtime. */
function swapOut() {
  if (liveSource() === "fork") {
    writeFileSync(marker, "fork\n");
    move(live, parked.fork);
  }
  if (!existsSync(live) && existsSync(parked.stock)) move(parked.stock, live);
}

function build(kind) {
  const plan = builds[kind];
  checkoutSource();
  installDomCompiler();
  // The page skips workarounds for runtime bugs the fork fixes
  // (app/src/host/oxreactClearWorkaround.ts).
  npm(plan.prepare, {
    cwd: host,
    env: { ...process.env, VITE_EXCAL_OXREACT_FORK: pin.commit },
  });
  swapIn();
  try {
    oxreact(plan.oxreact, {
      cwd: host,
      env: { ...process.env, OXREACT_SOURCE_DIR: source },
    });
    if (existsSync(live)) writeFileSync(marker, "fork\n");
  } finally {
    if (existsSync(live) && !existsSync(marker)) writeFileSync(marker, "fork\n");
    swapOut();
  }
  // Flush the new binary to disk before anyone installs it (Linux, macOS).
  if (!windows) run("sync", []);
  console.log(`excal: built on Oxreact fork ${pin.branch} @ ${pin.commit.slice(0, 12)}`);
}

const kind = process.argv[2] ?? "app";
if (kind === "restore") {
  swapOut();
} else if (kind in builds) {
  build(kind);
} else {
  console.error("usage: node forked-runtime.mjs [app|bench|release|restore]");
  process.exit(2);
}
