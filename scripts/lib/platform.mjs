import path from "node:path";

export const SUPPORTED_PLATFORMS = new Set(["darwin", "win32", "linux"]);

const CHANNELS = [
  { name: "Elyx", id: "design.elyx.app" },
  { name: "Elyx Preview", id: "design.elyx.app.preview" },
  { name: "Elyx Nightly", id: "design.elyx.app.nightly" },
];

export class UserDataSelectionError extends Error {
  constructor(message, candidates) {
    super(message);
    this.name = "UserDataSelectionError";
    this.candidates = candidates;
  }
}

export function pathApiFor(platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

function absolute(value, api) {
  return typeof value === "string" && value.length > 0 && api.isAbsolute(value)
    ? value
    : null;
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

/** Candidate Elyx userData directories, most specific first. */
export function candidateUserData({
  platform = process.platform,
  env = process.env,
  home,
} = {}) {
  if (!SUPPORTED_PLATFORMS.has(platform)) {
    throw new Error("Unsupported platform: " + platform);
  }
  if (typeof home !== "string" || !home) {
    throw new Error("The home directory is required");
  }

  const api = pathApiFor(platform);
  const candidates = [];
  const addChannels = (base) => {
    if (!base) return;
    for (const channel of CHANNELS) {
      candidates.push(api.join(base, channel.name));
    }
  };

  if (platform === "darwin") {
    addChannels(api.join(home, "Library", "Application Support"));
  } else if (platform === "win32") {
    const appData =
      absolute(env.APPDATA, api) ?? api.join(home, "AppData", "Roaming");
    addChannels(appData);
  } else {
    const xdg = absolute(env.XDG_CONFIG_HOME, api);
    if (xdg) addChannels(xdg);
    addChannels(api.join(home, ".config"));
    // Flatpak exposes the sandbox's XDG directory at this host path.
    for (const channel of CHANNELS) {
      candidates.push(
        api.join(home, ".var", "app", channel.id, "config", channel.name)
      );
    }
  }

  return unique(candidates);
}

/**
 * Select only an unambiguous existing directory. An explicit path always
 * wins, but must also exist so a typo cannot create a new fake profile.
 */
export function selectUserData({ candidates, exists, explicit = null }) {
  if (explicit) {
    if (!exists(explicit)) {
      throw new UserDataSelectionError(
        "Elyx userData does not exist or is not a directory: " + explicit,
        [explicit]
      );
    }
    return explicit;
  }

  const existing = unique(candidates.filter(exists));
  if (existing.length === 1) return existing[0];
  if (existing.length > 1) {
    throw new UserDataSelectionError(
      "Multiple Elyx userData directories found; choose one with --user-data <path>:\n" +
        existing.join("\n"),
      existing
    );
  }
  throw new UserDataSelectionError(
    "No Elyx userData directory found. Start Elyx once, then rerun with --user-data <path>. Checked:\n" +
      candidates.join("\n"),
    candidates
  );
}

export function providerConfigPath(userData, platform = process.platform) {
  return pathApiFor(platform).join(userData, "model-providers.json");
}

/** Magpie expands $VAR in agent.dir/config; reject paths it cannot hold literally. */
export function assertMagpieAgentPath(value, label = "Agent path") {
  if (typeof value !== "string" || !value) {
    throw new Error(label + " must be a non-empty path");
  }
  if (value.includes("$")) {
    throw new Error(
      label + " contains '$'. Magpie expands $VAR in agent.dir/config, so this path " +
        "cannot be represented literally. Choose an Elyx userData path without '$'."
    );
  }
  return value;
}

/** Magpie's config directory, before appending the generated plugin name. */
export function magpieConfigDir({
  platform = process.platform,
  env = process.env,
  home,
  statusFile = null,
} = {}) {
  const api = pathApiFor(platform);
  if (statusFile) return api.dirname(statusFile);

  // appdir.Config() uses rooted XDG_CONFIG_HOME or ~/.config/magpie on every
  // OS, including Windows. statusFile remains authoritative for portable and
  // moved installations; this is only the normal-install fallback.
  const xdg = absolute(env.XDG_CONFIG_HOME, api);
  return api.join(xdg ?? api.join(home, ".config"), "magpie");
}
