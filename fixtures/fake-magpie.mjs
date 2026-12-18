#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const statePath = process.env.MAGPIE_FAKE_STATE;
if (!statePath) {
  process.stderr.write("MAGPIE_FAKE_STATE is required\n");
  process.exit(2);
}

const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
const args = process.argv.slice(2);
state.log ??= [];
state.agents ??= {};

function save() {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

function syncPlugins() {
  fs.mkdirSync(state.configDir, { recursive: true });
  const plugins = Object.entries(state.agents).map(([spec, agent]) => ({
    spec,
    ...(agent.enabled ? {} : { off: true }),
  }));
  fs.writeFileSync(
    path.join(state.configDir, "plugins.json"),
    JSON.stringify({ plugins }, null, 2)
  );
}

function record() {
  state.log.push(args);
  save();
}

if (args[0] === "status" && args[1] === "--json") {
  record();
  if (state.statusFails) process.exit(1);
  process.stdout.write(JSON.stringify({
    running: false,
    file: state.statusFile ?? path.join(state.configDir, "gateway.json"),
  }));
  process.exit(0);
}

if (args[0] === "elyx") {
  record();
  const active = Object.values(state.agents).filter((agent) => agent.enabled);
  if (active.length === 0) process.exit(1);
  const connected = active.some((agent) => agent.connected);
  process.stdout.write(
    connected
      ? "  Elyx  provider magpie  /tmp/model-providers.json\n"
      : "  Elyx  provider —  /tmp/model-providers.json\n"
  );
  process.exit(0);
}

if (args[0] === "plugin" && ["add", "off", "on"].includes(args[1])) {
  const action = args[1];
  const spec = args[2];
  if (!spec) process.exit(2);
  const current = state.agents[spec] ?? { enabled: false, connected: false };
  if (action === "add") {
    state.agents[spec] = { enabled: true, connected: false };
  } else if (action === "off") {
    state.agents[spec] = { ...current, enabled: false, connected: false };
  } else {
    state.agents[spec] = { ...current, enabled: true, connected: false };
  }
  record();
  syncPlugins();
  save();
  process.exit(0);
}

process.stderr.write("fake magpie: unsupported args " + args.join(" ") + "\n");
process.exit(2);
