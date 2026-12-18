#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertMagpieAgentPath,
  candidateUserData,
  magpieConfigDir,
  selectUserData,
  SUPPORTED_PLATFORMS,
} from "./lib/platform.mjs";
import {
  cleanupDirectory,
  commitStaging,
  generatePlugin,
  stagePlugin,
} from "./lib/generate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GENERATED_DIR_NAME = "agent-elyx";

function help() {
  return `Usage: magpie-elyx-agent [options]

Detect Elyx's userData directory, generate a platform-specific Magpie Agent
plugin, and install it. The installer does not connect the agent automatically.

Options:
  --user-data <path>  Use an exact Elyx userData directory (required when the
                      automatic choice is ambiguous or no directory is found)
  --plugin-dir <path> Override the generated plugin directory
  --no-add            Generate files only; print the magpie plugin add command
  -h, --help          Show this help

Examples:
  magpie-elyx-agent
  magpie-elyx-agent --user-data "/home/me/.config/Elyx"
  magpie-elyx-agent --user-data "C:\\Users\\me\\AppData\\Roaming\\Elyx"
`;
}

function parseArgs(argv) {
  const out = { userData: null, pluginDir: null, add: true, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") out.help = true;
    else if (arg === "--no-add") out.add = false;
    else if (arg === "--user-data" || arg === "--plugin-dir") {
      const value = argv[++i];
      if (!value) throw new Error(arg + " requires a path");
      if (arg === "--user-data") out.userData = value;
      else out.pluginDir = value;
    } else if (arg.startsWith("--user-data=")) {
      out.userData = arg.slice("--user-data=".length);
      if (!out.userData) throw new Error("--user-data requires a non-empty path");
    } else if (arg.startsWith("--plugin-dir=")) {
      out.pluginDir = arg.slice("--plugin-dir=".length);
      if (!out.pluginDir) throw new Error("--plugin-dir requires a non-empty path");
    } else {
      throw new Error("Unknown argument: " + arg);
    }
  }
  return out;
}

function magpieCommand() {
  if (!process.env.MAGPIE_COMMAND) return ["magpie"];
  let command;
  try {
    command = JSON.parse(process.env.MAGPIE_COMMAND);
  } catch (error) {
    throw new Error("MAGPIE_COMMAND must be a JSON array: " + error.message);
  }
  if (
    !Array.isArray(command) ||
    command.length === 0 ||
    command.some((part) => typeof part !== "string" || !part)
  ) {
    throw new Error("MAGPIE_COMMAND must be a non-empty JSON array of command arguments");
  }
  return command;
}

function magpie(args, options = {}) {
  const [command, ...prefix] = magpieCommand();
  return spawnSync(command, [...prefix, ...args], {
    encoding: "utf8",
    env: process.env,
    ...options,
  });
}

function statusFile() {
  const result = magpie(["status", "--json"], { timeout: 5000 });
  if (result.error || result.status !== 0) return null;
  try {
    const parsed = JSON.parse(result.stdout);
    return typeof parsed.file === "string" ? parsed.file : null;
  } catch {
    return null;
  }
}

function isDirectory(value) {
  try {
    return fs.statSync(value).isDirectory();
  } catch {
    return false;
  }
}

function generate({ pluginDir, userData, platform }) {
  return generatePlugin({ root: ROOT, pluginDir, userData, platform });
}

function installedPlugin(configDir, pluginDir) {
  const file = path.join(configDir, "plugins.json");
  if (!fs.existsSync(file)) return null;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error("Cannot read " + file + ": " + error.message);
  }
  if (!Array.isArray(parsed.plugins)) return null;
  return (
    parsed.plugins.find(
      (entry) => typeof entry.spec === "string" && samePath(entry.spec, pluginDir)
    ) ?? null
  );
}

function samePath(left, right) {
  try {
    const a = path.resolve(left);
    const b = path.resolve(right);
    return process.platform === "win32"
      ? a.toLowerCase() === b.toLowerCase()
      : a === b;
  } catch {
    return false;
  }
}

function queryAgent() {
  const result = magpie(["elyx"], { timeout: 5000 });
  if (result.error) {
    throw new Error("Could not query the Elyx agent state: " + result.error.message);
  }
  if (result.status !== 0 && result.status !== 1) {
    throw new Error("magpie elyx exited with status " + result.status);
  }
  const text = (result.stdout ?? "") + (result.stderr ?? "");
  return {
    exists: result.status === 0,
    connected: result.status === 0 && /provider\s+magpie\b/.test(text),
  };
}

function initialPreflight({ plugin, current }) {
  if (!plugin && current.exists) {
    throw new Error(
      "Another plugin already registers the Elyx agent. Disconnect it and remove that plugin before running this installer."
    );
  }
  if (plugin?.off && current.exists) {
    throw new Error(
      "The generated plugin is disabled, but another Elyx agent is still registered. " +
        "Remove the other plugin before updating."
    );
  }
  if (plugin && current.connected) {
    throw new Error("An Elyx agent is connected; run magpie elyx disconnect before updating.");
  }
}

function runPlugin(args) {
  const result = magpie(args, { stdio: "inherit" });
  if (result.error || result.status !== 0) {
    throw result.error ?? new Error("magpie " + args.join(" ") + " failed");
  }
}

function addGeneratedPlugin({ pluginDir, installed, alreadyOff }) {
  if (installed) {
    if (!alreadyOff) runPlugin(["plugin", "off", pluginDir]);
    runPlugin(["plugin", "on", pluginDir]);
  } else {
    runPlugin(["plugin", "add", pluginDir]);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(help());
    return;
  }

  const platform = process.platform;
  if (!SUPPORTED_PLATFORMS.has(platform)) {
    throw new Error("Unsupported platform: " + platform);
  }
  const home = os.homedir();
  const candidates = candidateUserData({ platform, env: process.env, home });
  const explicit = args.userData ? path.resolve(args.userData) : null;
  const userData = selectUserData({
    candidates,
    exists: isDirectory,
    explicit,
  });
  assertMagpieAgentPath(userData, "Elyx userData");

  const configDir = magpieConfigDir({
    platform,
    env: process.env,
    home,
    statusFile: !args.pluginDir || args.add ? statusFile() : null,
  });
  const pluginDir = args.pluginDir
    ? path.resolve(args.pluginDir)
    : path.join(configDir, GENERATED_DIR_NAME);

  const installed = args.add ? installedPlugin(configDir, pluginDir) : null;
  const current = args.add ? queryAgent() : null;
  if (args.add) initialPreflight({ plugin: installed, current });

  if (!args.add) {
    generate({ pluginDir, userData, platform });
  } else {
    const staging = stagePlugin({ root: ROOT, pluginDir, userData, platform });
    let disableAttempted = false;
    try {
      if (installed && !installed.off && current.exists) {
        disableAttempted = true;
        runPlugin(["plugin", "off", pluginDir]);
        const remaining = queryAgent();
        if (remaining.exists) {
          const error = new Error(
            "Another plugin still registers the Elyx agent after disabling the generated plugin. " +
              "The generated plugin has been left off; remove the other plugin before retrying."
          );
          error.leaveDisabled = true;
          throw error;
        }
      }
      commitStaging(staging, pluginDir);
    } catch (error) {
      cleanupDirectory(staging);
      if (disableAttempted && !error.leaveDisabled) {
        try {
          runPlugin(["plugin", "on", pluginDir]);
        } catch (restoreError) {
          process.stderr.write(
            "warning: could not re-enable the previous generated plugin: " +
              restoreError.message + "\n"
          );
        }
      }
      throw error;
    }

    try {
      addGeneratedPlugin({
        pluginDir,
        installed: Boolean(installed),
        alreadyOff: disableAttempted || Boolean(installed?.off),
      });
    } catch (error) {
      throw new Error(
        error.message + " Complete generated files remain at " + pluginDir
      );
    }
  }

  process.stdout.write(
    "Generated Elyx agent for " + platform + "\n" +
      "  userData: " + userData + "\n" +
      "  plugin:   " + pluginDir + "\n" +
      (args.add
        ? "Installed. Next: magpie elyx magpie, then restart Elyx.\n"
        : "Next: magpie plugin add \"" + pluginDir + "\"\n")
  );
}

main().catch((error) => {
  process.stderr.write("magpie-elyx-agent: " + error.message + "\n");
  process.exitCode = 1;
});
