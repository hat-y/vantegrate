#!/usr/bin/env node
// Fails on known vulnerabilities in what ships to production.
//   node scripts/security/check-advisories.mjs [npm] [cargo]     (both when none is given)
// npm    `npm audit --omit=dev` of apps/web: fails on high and critical; lower severities are printed.
// cargo  `cargo audit` of backend/Cargo.lock: fails on every RustSec vulnerability in a crate compiled
//        into vantegrate-core-api (RustSec often publishes no severity, so none is treated as harmless).
//        Crates that are only locked, and RustSec warnings (unmaintained...), are printed.
// Needs npm, cargo and cargo-audit on PATH. No install step: both read the lockfiles.
// Exceptions: scripts/security/advisory-exceptions.json, only while no fix exists. Each entry is
// {"id", "package", "reason", "expires": "YYYY-MM-DD"} and stops applying after that day (UTC).
// Exit codes: 0 clean, 1 vulnerabilities, 2 the check could not run.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const EXCEPTIONS = process.env.ADVISORY_EXCEPTIONS ?? `${ROOT}scripts/security/advisory-exceptions.json`;
const TODAY = new Date().toISOString().slice(0, 10);

class CannotRun extends Error {}

function output(cwd, command, args) {
  const r = spawnSync(command, args, { cwd: `${ROOT}${cwd}`, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new CannotRun(`${command}: ${r.error.message}`);
  return r;
}

// The audit tools exit non-zero when they find something, so the report decides, not the exit code.
function report(cwd, command, args, isReport) {
  const r = output(cwd, command, args);
  try {
    const json = JSON.parse(r.stdout);
    if (isReport(json)) return json;
  } catch {
    // handled below
  }
  throw new CannotRun(`${command} ${args.join(" ")} gave no report (exit ${r.status}): ${(r.stderr || r.stdout).trim().slice(0, 2000)}`);
}

function loadExceptions() {
  const list = JSON.parse(readFileSync(EXCEPTIONS, "utf8"));
  const complete = (e) => e?.id && e.package && e.reason && /^\d{4}-\d{2}-\d{2}$/.test(e.expires ?? "");
  if (!Array.isArray(list) || !list.every(complete)) {
    throw new CannotRun(`${EXCEPTIONS}: every exception needs id, package, reason and expires (YYYY-MM-DD)`);
  }
  return list;
}

function npmFindings() {
  const audit = report("apps/web", "npm", ["audit", "--omit=dev", "--json"], (j) => j.vulnerabilities && !j.error);
  const found = new Map();
  for (const vulnerability of Object.values(audit.vulnerabilities)) {
    // String entries of `via` point at another package that carries the advisory object itself.
    for (const via of vulnerability.via.filter((v) => typeof v === "object")) {
      const id = via.url.split("/").pop();
      found.set(`${via.name} ${id}`, {
        ecosystem: "npm",
        package: via.name,
        id,
        severity: via.severity,
        blocking: via.severity === "high" || via.severity === "critical",
        detail: `${via.title} (affected ${via.range}) ${via.url}`,
      });
    }
  }
  return [...found.values()];
}

function cargoFindings() {
  const audit = report("backend", "cargo", ["audit", "--json"], (j) => Array.isArray(j.vulnerabilities?.list));
  const tree = output("backend", "cargo", [
    "tree", "--locked", "--package", "vantegrate-core-api", "--edges", "normal,build",
    "--target", "all", "--prefix", "none", "--format", "{p}",
  ]);
  const shipped = new Set([...tree.stdout.matchAll(/^(\S+) v(\S+)/gm)].map((m) => `${m[1]} ${m[2]}`));
  if (tree.status !== 0 || shipped.size === 0) throw new CannotRun(`cargo tree failed: ${tree.stderr}`);
  const vulnerabilities = audit.vulnerabilities.list.map((v) => {
    const compiled = shipped.has(`${v.package.name} ${v.package.version}`);
    return {
      ecosystem: "cargo",
      package: v.package.name,
      id: v.advisory.id,
      severity: "vulnerability",
      blocking: compiled,
      detail: `${v.package.version}: ${v.advisory.title} (patched ${v.versions.patched.join(", ") || "none"})${compiled ? "" : " [not compiled into the API]"}`,
    };
  });
  const warnings = Object.entries(audit.warnings ?? {}).flatMap(([kind, list]) =>
    list.map((w) => ({
      ecosystem: "cargo",
      package: w.package.name,
      id: w.advisory?.id ?? kind,
      severity: kind,
      blocking: false,
      detail: w.package.version,
    })),
  );
  return [...vulnerabilities, ...warnings];
}

try {
  const sources = { npm: npmFindings, cargo: cargoFindings };
  const asked = process.argv.slice(2);
  const unknown = asked.find((name) => !Object.hasOwn(sources, name));
  if (unknown) throw new CannotRun(`unknown ecosystem '${unknown}' (use npm, cargo or nothing for both)`);
  const exceptions = loadExceptions();
  let failures = 0;
  for (const name of asked.length ? asked : Object.keys(sources)) {
    for (const f of sources[name]()) {
      const exception = exceptions.find((e) => e.id === f.id && e.package === f.package);
      const excepted = exception && exception.expires >= TODAY;
      const fails = f.blocking && !excepted;
      let line = `${fails ? "FAIL" : "note"} ${f.ecosystem} ${f.package} ${f.severity} ${f.id} ${f.detail}`;
      if (exception) line += excepted ? ` [excepted until ${exception.expires}: ${exception.reason}]` : ` [exception expired ${exception.expires}]`;
      console.log(line);
      if (fails) failures += 1;
    }
  }
  console.log(failures ? `advisories: ${failures} vulnerabilities to fix` : "advisories: OK");
  process.exitCode = failures ? 1 : 0;
} catch (error) {
  console.error(`advisories: the check could not run: ${error.message}`);
  process.exitCode = 2;
}
