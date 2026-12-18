import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const INSTALLER = path.join(ROOT, "scripts", "install.mjs");
const FAKE_MAGPIE = path.join(ROOT, "fixtures", "fake-magpie.mjs");
const MARKER = ".magpie-elyx-generated.json";

function readState(ctx) {
  return JSON.parse(fs.readFileSync(ctx.statePath, "utf8"));
}

function syncPlugins(ctx, state = readState(ctx)) {
  fs.mkdirSync(ctx.configDir, { recursive: true });
  const plugins = Object.entries(state.agents).map(([spec, agent]) => ({
    spec,
    ...(agent.enabled ? {} : { off: true }),
  }));
  fs.writeFileSync(
    path.join(ctx.configDir, "plugins.json"),
    JSON.stringify({ plugins }, null, 2)
  );
}

function writeState(ctx, state) {
  fs.writeFileSync(ctx.statePath, JSON.stringify(state, null, 2));
  syncPlugins(ctx, state);
}

function setup(t, agents = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "elyx-installer-add-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const configDir = path.join(directory, "config-from-status");
  const statePath = path.join(directory, "state.json");
  const state = {
    configDir,
    statusFile: path.join(configDir, "gateway.json"),
    statusFails: false,
    agents,
    log: [],
  };
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  const userData = path.join(directory, "Elyx User Data");
  fs.mkdirSync(userData);
  const ctx = {
    directory,
    configDir,
    statePath,
    userData,
    pluginDir: path.join(configDir, "agent-elyx"),
    env: {
      ...process.env,
      MAGPIE_COMMAND: JSON.stringify([process.execPath, FAKE_MAGPIE]),
      MAGPIE_FAKE_STATE: statePath,
      MAGPIE_ADDR: "127.0.0.1:1",
      HOME: path.join(directory, "home"),
      XDG_CONFIG_HOME: path.join(directory, "xdg"),
    },
  };
  syncPlugins(ctx, state);
  return ctx;
}

function run(ctx, args) {
  return spawnSync(process.execPath, [INSTALLER, ...args], {
    encoding: "utf8",
    env: ctx.env,
  });
}

function seedGenerated(ctx, { enabled = true, connected = false } = {}) {
  fs.mkdirSync(ctx.pluginDir, { recursive: true });
  fs.writeFileSync(path.join(ctx.pluginDir, "agent.mjs"), "// old generated plugin\n");
  fs.writeFileSync(path.join(ctx.pluginDir, MARKER), "{}\n");
  const state = readState(ctx);
  state.agents[ctx.pluginDir] = { enabled, connected };
  writeState(ctx, state);
}

function temporaryEntries(ctx) {
  return fs.readdirSync(ctx.configDir).filter(
    (name) => name.startsWith(".agent-elyx.tmp-") || name.startsWith(".agent-elyx.backup-")
  );
}

test("add mode uses the status file directory and installs the generated plugin", (t) => {
  const ctx = setup(t);
  const result = run(ctx, ["--user-data", ctx.userData]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.existsSync(path.join(ctx.pluginDir, "agent.mjs")));
  assert.match(
    fs.readFileSync(path.join(ctx.pluginDir, "agent.mjs"), "utf8"),
    /Elyx User Data/
  );
  const state = readState(ctx);
  assert.equal(state.agents[ctx.pluginDir].enabled, true);
  assert.ok(state.log.some((args) => args[0] === "status"));
  assert.ok(state.log.some((args) => args[0] === "plugin" && args[1] === "add"));
});

test("update disables, rechecks, atomically replaces, and re-enables the generated plugin", (t) => {
  const ctx = setup(t);
  seedGenerated(ctx);
  const result = run(ctx, ["--user-data", ctx.userData]);
  assert.equal(result.status, 0, result.stderr);
  const state = readState(ctx);
  assert.equal(state.agents[ctx.pluginDir].enabled, true);
  assert.ok(state.log.some((args) => args[0] === "plugin" && args[1] === "off"));
  assert.ok(state.log.some((args) => args[0] === "plugin" && args[1] === "on"));
  assert.doesNotMatch(
    fs.readFileSync(path.join(ctx.pluginDir, "agent.mjs"), "utf8"),
    /old generated plugin/
  );
  assert.deepEqual(temporaryEntries(ctx), []);
});

test("a disabled generated plugin plus another Agent is refused without re-enabling", (t) => {
  const ctx = setup(t);
  seedGenerated(ctx, { enabled: false });
  const other = path.join(ctx.directory, "other-plugin");
  const state = readState(ctx);
  state.agents[other] = { enabled: true, connected: false };
  writeState(ctx, state);

  const result = run(ctx, ["--user-data", ctx.userData]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /generated plugin is disabled/);
  const after = readState(ctx);
  assert.equal(after.agents[ctx.pluginDir].enabled, false);
  assert.equal(after.agents[other].enabled, true);
  assert.equal(after.log.some((args) => args[0] === "plugin" && args[1] === "on"), false);
});

test("an enabled generated plugin plus another Agent is left off after the recheck", (t) => {
  const ctx = setup(t);
  seedGenerated(ctx, { enabled: true });
  const other = path.join(ctx.directory, "other-plugin");
  const state = readState(ctx);
  state.agents[other] = { enabled: true, connected: false };
  writeState(ctx, state);

  const result = run(ctx, ["--user-data", ctx.userData]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /left off/);
  const after = readState(ctx);
  assert.equal(after.agents[ctx.pluginDir].enabled, false);
  assert.equal(after.agents[other].enabled, true);
  assert.equal(after.log.some((args) => args[0] === "plugin" && args[1] === "on"), false);
  assert.match(
    fs.readFileSync(path.join(ctx.pluginDir, "agent.mjs"), "utf8"),
    /old generated plugin/
  );
  assert.deepEqual(temporaryEntries(ctx), []);
});

test("a connected generated plugin is refused before files or enabled state change", (t) => {
  const ctx = setup(t);
  seedGenerated(ctx, { enabled: true, connected: true });
  const result = run(ctx, ["--user-data", ctx.userData]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /disconnect/);
  const state = readState(ctx);
  assert.equal(state.agents[ctx.pluginDir].enabled, true);
  assert.equal(state.agents[ctx.pluginDir].connected, true);
  assert.equal(state.log.some((args) => args[0] === "plugin" && args[1] === "off"), false);
  assert.match(
    fs.readFileSync(path.join(ctx.pluginDir, "agent.mjs"), "utf8"),
    /old generated plugin/
  );
});

test("a new generated plugin is refused when any other Elyx Agent exists", (t) => {
  const ctx = setup(t);
  const other = path.join(ctx.directory, "other-plugin");
  const state = readState(ctx);
  state.agents[other] = { enabled: true, connected: false };
  writeState(ctx, state);

  const result = run(ctx, ["--user-data", ctx.userData]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Another plugin/);
  assert.equal(fs.existsSync(ctx.pluginDir), false);
  assert.equal(readState(ctx).agents[other].enabled, true);
});

test("status failure falls back to rooted XDG or home config", (t) => {
  const ctx = setup(t);
  ctx.env.XDG_CONFIG_HOME = path.join(ctx.directory, "fallback-xdg");
  const state = readState(ctx);
  state.statusFails = true;
  writeState(ctx, state);

  const result = run(ctx, ["--no-add", "--user-data", ctx.userData]);
  assert.equal(result.status, 0, result.stderr);
  const expected = path.join(ctx.env.XDG_CONFIG_HOME, "magpie", "agent-elyx");
  assert.ok(fs.existsSync(path.join(expected, "agent.mjs")));
  assert.ok(readState(ctx).log.some((args) => args[0] === "status"));
});
