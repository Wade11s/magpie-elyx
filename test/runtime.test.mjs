import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { candidateUserData } from "../scripts/lib/platform.mjs";
import { ensureRuntimeAgent } from "../scripts/lib/runtime.mjs";

const SOURCE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const MARKER = ".magpie-elyx-generated.json";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "elyx-runtime-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.join(SOURCE_ROOT, "src"), path.join(root, "src"), { recursive: true });
  fs.cpSync(path.join(SOURCE_ROOT, "scripts"), path.join(root, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(root, ".generated"), { recursive: true });
  for (const file of ["package.json", "runtime.mjs", ".generated/agent.mjs", ".generated/.magpie-elyx-generated.json"]) {
    fs.copyFileSync(path.join(SOURCE_ROOT, file), path.join(root, file));
  }
  return root;
}

function placeholder(root) {
  return fs.readFileSync(path.join(root, ".generated", "agent.mjs"), "utf8");
}

test("runtime generates a working Agent once and does not rewrite an unchanged installation", async (t) => {
  const root = fixture(t);
  const userData = path.join(root, "Elyx User Data");
  fs.mkdirSync(userData);

  const first = await ensureRuntimeAgent({ root, options: { userData } });
  assert.equal(first.changed, true);
  assert.equal(first.userData, userData);

  const agentPath = path.join(root, ".generated", "agent.mjs");
  const configPath = path.join(root, ".generated", "config.mjs");
  const markerPath = path.join(root, ".generated", MARKER);
  const generated = await import(pathToFileURL(agentPath).href + "?first");
  assert.equal(generated.agent.dir, userData);
  assert.equal(generated.agent.config, path.join(userData, "model-providers.json"));
  const connected = generated.connect({
    gateway: { v1: "http://127.0.0.1:3425/v1", key: "not-written" },
    models: [{ id: "mock/model", efforts: [] }],
  });
  assert.equal(connected.providers[0].keyless, true);
  assert.equal(JSON.stringify(connected).includes("not-written"), false);

  const before = [agentPath, configPath, markerPath].map((file) => ({
    content: fs.readFileSync(file),
    mtimeMs: fs.statSync(file).mtimeMs,
  }));
  await new Promise((resolve) => setTimeout(resolve, 40));
  const second = await ensureRuntimeAgent({ root, options: { userData } });
  assert.equal(second.changed, false);
  const after = [agentPath, configPath, markerPath].map((file) => ({
    content: fs.readFileSync(file),
    mtimeMs: fs.statSync(file).mtimeMs,
  }));
  assert.deepEqual(after, before);
});

test("runtime regenerates when the selected userData changes", async (t) => {
  const root = fixture(t);
  const firstData = path.join(root, "first");
  const secondData = path.join(root, "second");
  fs.mkdirSync(firstData);
  fs.mkdirSync(secondData);
  await ensureRuntimeAgent({ root, options: { userData: firstData } });
  const result = await ensureRuntimeAgent({ root, options: { userData: secondData } });
  assert.equal(result.changed, true);
  const generated = await import(pathToFileURL(path.join(root, ".generated", "agent.mjs")).href + "?second");
  assert.equal(generated.agent.dir, secondData);
});

test("runtime regenerates when a source file changes even if the version is unchanged", async (t) => {
  const root = fixture(t);
  const userData = path.join(root, "Elyx");
  fs.mkdirSync(userData);
  await ensureRuntimeAgent({ root, options: { userData } });
  const markerPath = path.join(root, ".generated", MARKER);
  const before = JSON.parse(fs.readFileSync(markerPath, "utf8"));
  fs.appendFileSync(path.join(root, "src", "config.mjs"), "\n// source change\n");
  const result = await ensureRuntimeAgent({ root, options: { userData } });
  assert.equal(result.changed, true);
  const after = JSON.parse(fs.readFileSync(markerPath, "utf8"));
  assert.notEqual(after.sourceHash, before.sourceHash);
  assert.equal(after.pluginVersion, before.pluginVersion);
  const unchanged = await ensureRuntimeAgent({ root, options: { userData } });
  assert.equal(unchanged.changed, false);
});

test("runtime regenerates when the Magpie icon changes", async (t) => {
  const root = fixture(t);
  const userData = path.join(root, "Elyx");
  fs.mkdirSync(userData);
  await ensureRuntimeAgent({ root, options: { userData } });

  const packagePath = path.join(root, "package.json");
  const pkg = JSON.parse(fs.readFileSync(packagePath, "utf8"));
  pkg.magpie.icon = "data:image/png;base64,iVBORw0KGgo=";
  fs.writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + "\n");

  const result = await ensureRuntimeAgent({ root, options: { userData } });
  assert.equal(result.changed, true);
  const generated = JSON.parse(
    fs.readFileSync(path.join(root, ".generated", "package.json"), "utf8")
  );
  assert.equal(generated.magpie.icon, pkg.magpie.icon);
  const agent = await import(
    pathToFileURL(path.join(root, ".generated", "agent.mjs")).href + "?icon"
  );
  assert.equal(agent.agent.icon, pkg.magpie.icon);
});

test("relative explicit userData paths are rejected", async (t) => {
  const root = fixture(t);
  await assert.rejects(
    ensureRuntimeAgent({ root, options: { userData: "relative/Elyx" } }),
    /absolute path/
  );
});

test("ambiguous Elyx profiles fail without replacing the placeholder", async (t) => {
  const root = fixture(t);
  const home = path.join(root, "home");
  const platform = process.platform;
  const candidates = candidateUserData({ platform, env: {}, home });
  fs.mkdirSync(candidates[0], { recursive: true });
  fs.mkdirSync(candidates[1], { recursive: true });
  const before = placeholder(root);

  await assert.rejects(
    ensureRuntimeAgent({ root, platform, home, env: {}, options: {} }),
    /Multiple Elyx userData directories|options.userData|ELYX_USER_DATA/
  );
  assert.equal(placeholder(root), before);
});

test("dollar paths and invalid markers are refused without replacing the placeholder", async (t) => {
  const root = fixture(t);
  const dollarData = path.join(root, "$HOME", "Elyx");
  fs.mkdirSync(dollarData, { recursive: true });
  const before = placeholder(root);
  await assert.rejects(
    ensureRuntimeAgent({ root, options: { userData: dollarData } }),
    /Magpie expands \$VAR/
  );
  assert.equal(placeholder(root), before);

  fs.writeFileSync(path.join(root, ".generated", MARKER), "{not-json\n");
  const validData = path.join(root, "valid");
  fs.mkdirSync(validData);
  await assert.rejects(
    ensureRuntimeAgent({ root, options: { userData: validData } }),
    /Invalid generated marker/
  );
  assert.equal(placeholder(root), before);
});

test("the committed generated directory is a safe, machine-independent placeholder", () => {
  const marker = JSON.parse(
    fs.readFileSync(path.join(SOURCE_ROOT, ".generated", MARKER), "utf8")
  );
  assert.equal(marker.version, 1);
  assert.equal(marker.status, "pending");
  assert.equal(marker.userData, undefined);
  const source = placeholder(SOURCE_ROOT);
  assert.match(source, /config: ""/);
  assert.doesNotMatch(source, /\/tmp\/|[A-Za-z]:\\/);
});

test("the package runtime uses the canonical server export without an auth provider", async () => {
  const runtime = await import(pathToFileURL(path.join(SOURCE_ROOT, "runtime.mjs")).href);
  assert.equal(runtime.default.id, "magpie-elyx");
  assert.equal(typeof runtime.default.server, "function");
  const pkg = JSON.parse(fs.readFileSync(path.join(SOURCE_ROOT, "package.json"), "utf8"));
  assert.equal(pkg.main, "./runtime.mjs");
  assert.equal(pkg.magpie.agent, "./.generated/agent.mjs");
  assert.equal(pkg.auth, undefined);
});
