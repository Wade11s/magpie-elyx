import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  assertMagpieAgentPath,
  candidateUserData,
  magpieConfigDir,
  providerConfigPath,
  selectUserData,
  UserDataSelectionError,
} from "../scripts/lib/platform.mjs";
import { renderAgentModule } from "../scripts/lib/render.mjs";

test("macOS candidates cover stable, Preview, and Nightly", () => {
  const candidates = candidateUserData({
    platform: "darwin",
    env: {},
    home: "/Users/me",
  });
  assert.deepEqual(candidates, [
    "/Users/me/Library/Application Support/Elyx",
    "/Users/me/Library/Application Support/Elyx Preview",
    "/Users/me/Library/Application Support/Elyx Nightly",
  ]);
});

test("Windows uses APPDATA and renders native provider paths", () => {
  const env = { APPDATA: "C:\\Users\\me\\AppData\\Roaming" };
  const home = "C:\\Users\\me";
  const candidates = candidateUserData({ platform: "win32", env, home });
  assert.equal(candidates[0], "C:\\Users\\me\\AppData\\Roaming\\Elyx");
  assert.equal(
    providerConfigPath(candidates[0], "win32"),
    "C:\\Users\\me\\AppData\\Roaming\\Elyx\\model-providers.json"
  );

  const fallback = candidateUserData({ platform: "win32", env: {}, home });
  assert.equal(fallback[0], candidates[0]);
});

test("Linux prioritizes absolute XDG_CONFIG_HOME and includes default and Flatpak paths", () => {
  const candidates = candidateUserData({
    platform: "linux",
    env: { XDG_CONFIG_HOME: "/xdg" },
    home: "/home/me",
  });
  assert.equal(candidates[0], "/xdg/Elyx");
  assert.ok(candidates.includes("/home/me/.config/Elyx"));
  assert.ok(
    candidates.includes(
      "/home/me/.var/app/design.elyx.app/config/Elyx"
    )
  );
  assert.ok(
    candidates.includes(
      "/home/me/.var/app/design.elyx.app.preview/config/Elyx Preview"
    )
  );
});

test("Linux ignores a relative XDG_CONFIG_HOME", () => {
  const candidates = candidateUserData({
    platform: "linux",
    env: { XDG_CONFIG_HOME: "relative/config" },
    home: "/home/me",
  });
  assert.equal(candidates[0], "/home/me/.config/Elyx");
});

test("selection accepts one match or an explicit existing path", () => {
  const exists = (value) => value === "/existing";
  assert.equal(
    selectUserData({ candidates: ["/missing", "/existing"], exists }),
    "/existing"
  );
  assert.equal(
    selectUserData({
      candidates: ["/missing"],
      exists,
      explicit: "/existing",
    }),
    "/existing"
  );
});

test("selection refuses ambiguity, absence, and a missing explicit path", () => {
  assert.throws(
    () =>
      selectUserData({
        candidates: ["/one", "/two"],
        exists: () => true,
      }),
    (error) =>
      error instanceof UserDataSelectionError &&
      error.candidates.length === 2 &&
      /--user-data/.test(error.message)
  );
  assert.throws(
    () => selectUserData({ candidates: ["/missing"], exists: () => false }),
    /No Elyx userData directory found/
  );
  assert.throws(
    () =>
      selectUserData({
        candidates: [],
        exists: () => false,
        explicit: "/missing",
      }),
    /does not exist/
  );
});

test("Magpie config directory uses status file, home config, or rooted XDG fallback", () => {
  assert.equal(
    magpieConfigDir({
      platform: "linux",
      env: {},
      home: "/home/me",
      statusFile: "/custom/magpie/gateway.json",
    }),
    "/custom/magpie"
  );
  assert.equal(
    magpieConfigDir({
      platform: "win32",
      env: { APPDATA: "C:\\Users\\me\\AppData\\Roaming" },
      home: "C:\\Users\\me",
    }),
    "C:\\Users\\me\\.config\\magpie"
  );
  assert.equal(
    magpieConfigDir({
      platform: "win32",
      env: {
        APPDATA: "C:\\Users\\me\\AppData\\Roaming",
        XDG_CONFIG_HOME: "D:\\MagpieConfig",
      },
      home: "C:\\Users\\me",
    }),
    "D:\\MagpieConfig\\magpie"
  );
  assert.equal(
    magpieConfigDir({ platform: "linux", env: {}, home: "/home/me" }),
    "/home/me/.config/magpie"
  );
});

test("Agent paths containing dollar variables are rejected before Magpie can expand them", () => {
  assert.equal(assertMagpieAgentPath("/Users/me/Elyx"), "/Users/me/Elyx");
  assert.throws(
    () => assertMagpieAgentPath("/Users/me/$HOME/Elyx", "Elyx userData"),
    /Magpie expands \$VAR/
  );
  assert.throws(
    () => renderAgentModule({ userData: "/Users/me/$HOME/Elyx", platform: "darwin" }),
    /cannot be represented literally/
  );
});

test("generated Windows agent imports and preserves exact native paths", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "elyx-render-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const userData = "C:\\Users\\me\\AppData\\Roaming\\Elyx";
  fs.writeFileSync(
    path.join(directory, "agent.mjs"),
    renderAgentModule({ userData, platform: "win32" })
  );
  fs.copyFileSync(
    new URL("../src/config.mjs", import.meta.url),
    path.join(directory, "config.mjs")
  );

  const module = await import(pathToFileURL(path.join(directory, "agent.mjs")));
  assert.equal(module.agent.dir, userData);
  assert.equal(
    module.agent.config,
    "C:\\Users\\me\\AppData\\Roaming\\Elyx\\model-providers.json"
  );
  const result = module.connect({
    gateway: { v1: "http://127.0.0.1:3425/v1", key: "not-written" },
    models: [{ id: "mock/model", efforts: [] }],
  });
  assert.equal(result.providers[0].keyless, true);
  assert.equal(JSON.stringify(result).includes("not-written"), false);
});
