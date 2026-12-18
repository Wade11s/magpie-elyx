import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  assertMagpieAgentPath,
  candidateUserData,
  selectUserData,
  SUPPORTED_PLATFORMS,
} from "./platform.mjs";
import {
  generatePlugin,
  generatedMarkerMatches,
  sourceFingerprint,
} from "./generate.mjs";

function isDirectory(value) {
  try {
    return fs.statSync(value).isDirectory();
  } catch {
    return false;
  }
}

function readPluginVersion(root) {
  return JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
}

function explicitPath(options, env) {
  const hasOption = Object.prototype.hasOwnProperty.call(options, "userData");
  if (hasOption) {
    if (typeof options.userData !== "string" || !options.userData.trim()) {
      throw new Error("options.userData requires a non-empty absolute path");
    }
    return options.userData;
  }
  if (env.ELYX_USER_DATA !== undefined) {
    if (typeof env.ELYX_USER_DATA !== "string" || !env.ELYX_USER_DATA.trim()) {
      throw new Error("ELYX_USER_DATA requires a non-empty absolute path");
    }
    return env.ELYX_USER_DATA;
  }
  return null;
}

/**
 * Generate the current platform's Agent inside the installed plugin. This
 * runs in Bun, not in the moejs Agent realm, so Node APIs are available.
 */
export async function ensureRuntimeAgent({
  root,
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  options = {},
} = {}) {
  if (!root) throw new Error("The plugin root is required");
  if (!SUPPORTED_PLATFORMS.has(platform)) {
    throw new Error("Unsupported platform: " + platform);
  }
  options ??= {};
  const explicitValue = explicitPath(options, env);
  if (explicitValue && !path.isAbsolute(explicitValue)) {
    throw new Error("Explicit Elyx userData must be an absolute path");
  }
  const explicit = explicitValue ? path.resolve(explicitValue) : null;
  const candidates = candidateUserData({ platform, env, home });
  let userData;
  try {
    userData = selectUserData({ candidates, exists: isDirectory, explicit });
  } catch (error) {
    const wrapped = new Error(
      error.message +
        "\nSet options.userData or ELYX_USER_DATA to an explicit Elyx userData directory, " +
        "for example: magpie plugin options <plugin> '{\"userData\":\"/absolute/path\"}'"
    );
    wrapped.cause = error;
    throw wrapped;
  }
  assertMagpieAgentPath(userData, "Elyx userData");

  const pluginDir = path.join(root, ".generated");
  const pluginVersion = readPluginVersion(root);
  const sourceHash = sourceFingerprint(root);
  if (generatedMarkerMatches({ pluginDir, platform, userData, pluginVersion, sourceHash })) {
    return { changed: false, pluginDir, userData, pluginVersion };
  }

  generatePlugin({ root, pluginDir, userData, platform });
  return { changed: true, pluginDir, userData, pluginVersion };
}
