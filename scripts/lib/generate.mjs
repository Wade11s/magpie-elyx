import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  renderAgentModule,
  renderPackageJson,
  renderReadme,
} from "./render.mjs";

export const MARKER = ".magpie-elyx-generated.json";

function isDirectory(value) {
  try {
    return fs.statSync(value).isDirectory();
  } catch {
    return false;
  }
}

function writeAtomic(file, content) {
  const temporary = file + ".tmp-" + process.pid;
  fs.writeFileSync(temporary, content);
  fs.renameSync(temporary, file);
}

function readPackage(root) {
  return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
}

export function cleanupDirectory(directory) {
  if (!directory) return;
  try {
    fs.rmSync(directory, { recursive: true, force: true });
  } catch {
    // Preserve the original error; a leftover temporary directory is harmless.
  }
}

export function readGeneratedMarker(pluginDir) {
  const file = path.join(pluginDir, MARKER);
  if (!fs.existsSync(file)) return null;
  try {
    const marker = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!marker || typeof marker !== "object" || Array.isArray(marker)) {
      throw new Error("marker is not an object");
    }
    return marker;
  } catch (error) {
    throw new Error("Invalid generated marker in " + pluginDir + ": " + error.message);
  }
}

function assertGeneratedTarget(pluginDir) {
  if (fs.existsSync(pluginDir) && !isDirectory(pluginDir)) {
    throw new Error("Plugin path is not a directory: " + pluginDir);
  }
  if (!fs.existsSync(pluginDir) || fs.readdirSync(pluginDir).length === 0) return;
  if (!fs.existsSync(path.join(pluginDir, MARKER))) {
    throw new Error("Refusing to overwrite a non-generated directory: " + pluginDir);
  }
  // A malformed marker is not proof that the directory is safe to replace.
  readGeneratedMarker(pluginDir);
}

export function sourceFingerprint(root) {
  const hash = createHash("sha256");
  for (const file of [
    "package.json",
    "runtime.mjs",
    "src/config.mjs",
    "scripts/lib/runtime.mjs",
    "scripts/lib/generate.mjs",
    "scripts/lib/render.mjs",
    "scripts/lib/platform.mjs",
  ]) {
    hash.update(file);
    hash.update("\0");
    hash.update(fs.readFileSync(path.join(root, file)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function generatedMarkerMatches({
  pluginDir,
  platform,
  userData,
  pluginVersion,
  sourceHash,
}) {
  const marker = readGeneratedMarker(pluginDir);
  if (!marker) return false;
  return (
    marker.version === 1 &&
    marker.platform === platform &&
    marker.userData === userData &&
    marker.pluginVersion === pluginVersion &&
    marker.sourceHash === sourceHash &&
    fs.existsSync(path.join(pluginDir, "agent.mjs")) &&
    fs.existsSync(path.join(pluginDir, "config.mjs"))
  );
}

/** Write a complete plugin beside its target without touching the active one. */
export function stagePlugin({ root, pluginDir, userData, platform }) {
  assertGeneratedTarget(pluginDir);
  const parent = path.dirname(pluginDir);
  fs.mkdirSync(parent, { recursive: true });
  const staging = fs.mkdtempSync(
    path.join(parent, "." + path.basename(pluginDir) + ".tmp-")
  );
  try {
    const packageJson = readPackage(root);
    const pluginVersion = packageJson.version;
    const sourceHash = sourceFingerprint(root);
    writeAtomic(
      path.join(staging, "agent.mjs"),
      renderAgentModule({ userData, platform, icon: packageJson.magpie?.icon })
    );
    writeAtomic(path.join(staging, "config.mjs"), fs.readFileSync(path.join(root, "src", "config.mjs")));
    writeAtomic(path.join(staging, "package.json"), renderPackageJson(pluginVersion, packageJson.magpie?.icon));
    writeAtomic(path.join(staging, "README.md"), renderReadme({ userData, platform, pluginDir }));
    writeAtomic(
      path.join(staging, MARKER),
      JSON.stringify({ version: 1, platform, userData, pluginVersion, sourceHash }, null, 2) + "\n"
    );
    return staging;
  } catch (error) {
    cleanupDirectory(staging);
    throw error;
  }
}

/** Swap a complete staging directory in, restoring the old one on failure. */
export function commitStaging(staging, pluginDir) {
  const parent = path.dirname(pluginDir);
  let backup = null;
  try {
    if (fs.existsSync(pluginDir)) {
      backup = fs.mkdtempSync(
        path.join(parent, "." + path.basename(pluginDir) + ".backup-")
      );
      fs.rmdirSync(backup);
      fs.renameSync(pluginDir, backup);
    }
    fs.renameSync(staging, pluginDir);
  } catch (error) {
    let restoreError = null;
    try {
      if (backup && fs.existsSync(backup) && !fs.existsSync(pluginDir)) {
        fs.renameSync(backup, pluginDir);
      }
    } catch (caught) {
      restoreError = caught;
    } finally {
      cleanupDirectory(staging);
    }
    if (restoreError) {
      throw new AggregateError(
        [error, restoreError],
        "Could not replace or restore " + pluginDir + "; backup remains at " + backup
      );
    }
    throw error;
  }
  if (backup) cleanupDirectory(backup);
}

export function generatePlugin({ root, pluginDir, userData, platform }) {
  const staging = stagePlugin({ root, pluginDir, userData, platform });
  try {
    commitStaging(staging, pluginDir);
  } catch (error) {
    cleanupDirectory(staging);
    throw error;
  }
}
