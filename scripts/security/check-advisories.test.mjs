// Behaviour of the advisory gate through its public command, with `npm` and `cargo` stubbed on PATH.
//   node --test scripts/security/check-advisories.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./check-advisories.mjs", import.meta.url));

const npmReport = (...advisories) => ({
  vulnerabilities: Object.fromEntries(
    advisories.map(([pkg, severity, id]) => [
      pkg,
      { name: pkg, severity, fixAvailable: true, via: [{ name: pkg, severity, title: `bad ${pkg}`, url: `https://github.com/advisories/${id}`, range: "<9" }] },
    ]),
  ),
});
const cargoReport = (...crates) => ({
  vulnerabilities: {
    list: crates.map(([name, version, id]) => ({
      advisory: { id, title: `bad ${name}` },
      package: { name, version },
      versions: { patched: [">=9"] },
    })),
  },
  warnings: {},
});
const CLEAN_NPM = npmReport();
const CLEAN_CARGO = cargoReport();
const TREE = "vantegrate-core-api v0.1.0 (/x)\nserde_json v1.0.0\nserde v1.0.0 (*)\n";

function run(t, { args = [], npm = CLEAN_NPM, cargo = CLEAN_CARGO, exceptions = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "advisories-test."));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const text = (v) => (typeof v === "string" ? v : JSON.stringify(v));
  writeFileSync(join(dir, "npm.json"), text(npm));
  writeFileSync(join(dir, "cargo.json"), text(cargo));
  writeFileSync(join(dir, "tree.txt"), TREE);
  writeFileSync(join(dir, "exceptions.json"), text(exceptions));
  writeFileSync(join(dir, "npm"), `#!/bin/sh\ncat "${dir}/npm.json"\nexit 1\n`);
  writeFileSync(join(dir, "cargo"), `#!/bin/sh\nif [ "$1" = tree ]; then cat "${dir}/tree.txt"; else cat "${dir}/cargo.json"; exit 1; fi\n`);
  chmodSync(join(dir, "npm"), 0o755);
  chmodSync(join(dir, "cargo"), 0o755);
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, ADVISORY_EXCEPTIONS: join(dir, "exceptions.json") },
  });
}

test("passes with no advisories", (t) => {
  const r = run(t);
  assert.equal(r.status, 0, r.stderr);
});

for (const severity of ["high", "critical"]) {
  test(`fails on a ${severity} npm advisory`, (t) => {
    const r = run(t, { args: ["npm"], npm: npmReport(["left", severity, "GHSA-aaaa"]) });
    assert.equal(r.status, 1);
    assert.match(r.stdout, new RegExp(`FAIL npm left ${severity} GHSA-aaaa`));
  });
}

test("reports a moderate npm advisory without failing", (t) => {
  const r = run(t, { args: ["npm"], npm: npmReport(["left", "moderate", "GHSA-mmmm"]) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /note npm left moderate GHSA-mmmm/);
});

test("fails on a RustSec vulnerability in the shipped dependency graph", (t) => {
  const r = run(t, { args: ["cargo"], cargo: cargoReport(["serde_json", "1.0.0", "RUSTSEC-1"]) });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL cargo serde_json .*RUSTSEC-1/);
});

test("ignores a locked crate that is not compiled into the API", (t) => {
  const r = run(t, { args: ["cargo"], cargo: cargoReport(["rsa", "0.9.0", "RUSTSEC-2"]) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /note cargo rsa .*RUSTSEC-2.*not compiled/);
});

const exception = (expires) => [{ id: "GHSA-aaaa", package: "left", reason: "no fix yet", expires }];

test("an unexpired exception lets its advisory through", (t) => {
  const r = run(t, { args: ["npm"], npm: npmReport(["left", "high", "GHSA-aaaa"]), exceptions: exception("2999-01-01") });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /note npm left high GHSA-aaaa.*excepted until 2999-01-01: no fix yet/);
});

test("an exception covers only its own package and advisory", (t) => {
  const r = run(t, { args: ["npm"], npm: npmReport(["right", "high", "GHSA-aaaa"]), exceptions: exception("2999-01-01") });
  assert.equal(r.status, 1);
});

test("an expired exception fails again", (t) => {
  const r = run(t, { args: ["npm"], npm: npmReport(["left", "high", "GHSA-aaaa"]), exceptions: exception("2000-01-01") });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL npm left high GHSA-aaaa.*exception expired 2000-01-01/);
});

test("an exception without reason or expiry is rejected", (t) => {
  const r = run(t, { args: ["npm"], exceptions: [{ id: "GHSA-aaaa", package: "left" }] });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /exception/);
});

test("a tool that does not produce a report is an error, not a pass", (t) => {
  assert.equal(run(t, { args: ["npm"], npm: { error: { summary: "offline" } } }).status, 2);
  assert.equal(run(t, { args: ["cargo"], cargo: "" }).status, 2);
});
