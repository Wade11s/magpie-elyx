import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const INSTALLER = path.join(ROOT, "scripts", "install.mjs");

function run(args) {
  return spawnSync(process.execPath, [INSTALLER, ...args], {
    encoding: "utf8",
    env: { ...process.env, MAGPIE_ADDR: "127.0.0.1:1" },
  });
}

test("CLI generates a self-contained plugin without contacting Magpie", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "elyx-installer-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const userData = path.join(directory, "Elyx User Data");
  const pluginDir = path.join(directory, "generated");
  fs.mkdirSync(userData);

  const result = run([
    "--no-add",
    "--user-data",
    userData,
    "--plugin-dir",
    pluginDir,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Generated Elyx agent/);
  assert.match(result.stdout, /magpie plugin add/);
  for (const file of ["agent.mjs", "config.mjs", "package.json", "README.md", ".magpie-elyx-generated.json"]) {
    assert.ok(fs.existsSync(path.join(pluginDir, file)), file);
  }

  const sourcePackage = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const generatedPackage = JSON.parse(fs.readFileSync(path.join(pluginDir, "package.json"), "utf8"));
  assert.equal(generatedPackage.magpie.icon, sourcePackage.magpie.icon);
  assert.match(generatedPackage.magpie.icon, /^data:image\/png;base64,/);
  assert.ok(Buffer.byteLength(generatedPackage.magpie.icon) <= 1024 * 1024);

  const module = await import(pathToFileURL(path.join(pluginDir, "agent.mjs")));
  assert.equal(module.agent.dir, userData);
  assert.equal(module.agent.config, path.join(userData, "model-providers.json"));
  assert.equal(module.agent.icon, sourcePackage.magpie.icon);

  const again = run([
    "--no-add",
    "--user-data",
    userData,
    "--plugin-dir",
    pluginDir,
  ]);
  assert.equal(again.status, 0, again.stderr);
});

test("CLI refuses to overwrite an unrelated nonempty plugin directory", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "elyx-installer-refuse-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const userData = path.join(directory, "Elyx");
  const pluginDir = path.join(directory, "generated");
  fs.mkdirSync(userData);
  fs.mkdirSync(pluginDir);
  fs.writeFileSync(path.join(pluginDir, "keep.txt"), "keep");

  const result = run([
    "--no-add",
    "--user-data",
    userData,
    "--plugin-dir",
    pluginDir,
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Refusing to overwrite/);
  assert.equal(fs.readFileSync(path.join(pluginDir, "keep.txt"), "utf8"), "keep");
});

test("CLI reports an explicit missing userData path", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "elyx-installer-missing-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const result = run([
    "--no-add",
    "--user-data",
    path.join(directory, "missing"),
    "--plugin-dir",
    path.join(directory, "generated"),
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /does not exist/);
});

test("CLI rejects empty path arguments instead of selecting defaults", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "elyx-installer-empty-args-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const argument of ["--user-data=", "--plugin-dir="]) {
    const result = run(["--no-add", argument]);
    assert.equal(result.status, 1, argument);
    assert.match(result.stderr, /requires a non-empty path/);
  }
  assert.deepEqual(fs.readdirSync(directory), []);
});

test("CLI rejects userData containing dollar variables before writing", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "elyx-installer-dollar-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const userData = path.join(directory, "$HOME", "Elyx");
  const pluginDir = path.join(directory, "generated");
  fs.mkdirSync(userData, { recursive: true });

  const result = run([
    "--no-add",
    "--user-data",
    userData,
    "--plugin-dir",
    pluginDir,
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Magpie expands \$VAR/);
  assert.equal(fs.existsSync(pluginDir), false);
});

test("an interrupted first generation preserves the old plugin and can be retried", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "elyx-installer-atomic-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const packageDir = path.join(directory, "package");
  fs.mkdirSync(path.join(packageDir, "scripts", "lib"), { recursive: true });
  fs.mkdirSync(path.join(packageDir, "src"), { recursive: true });
  for (const file of [
    "runtime.mjs",
    "scripts/install.mjs",
    "scripts/lib/runtime.mjs",
    "scripts/lib/platform.mjs",
    "scripts/lib/render.mjs",
    "scripts/lib/generate.mjs",
    "package.json",
  ]) {
    fs.copyFileSync(path.join(ROOT, file), path.join(packageDir, file));
  }
  const installer = path.join(packageDir, "scripts", "install.mjs");
  const userData = path.join(directory, "Elyx");
  const pluginDir = path.join(directory, "generated");
  fs.mkdirSync(userData);
  fs.mkdirSync(pluginDir);
  fs.writeFileSync(path.join(pluginDir, "agent.mjs"), "// old complete plugin\n");
  fs.writeFileSync(path.join(pluginDir, ".magpie-elyx-generated.json"), "{}\n");
  const args = [
    "--no-add",
    "--user-data",
    userData,
    "--plugin-dir",
    pluginDir,
  ];
  const temporaryEntries = () => fs.readdirSync(directory).filter(
    (name) => name.startsWith(".generated.tmp-") || name.startsWith(".generated.backup-")
  );

  const failed = spawnSync(process.execPath, [installer, ...args], { encoding: "utf8" });
  assert.equal(failed.status, 1);
  assert.match(
    fs.readFileSync(path.join(pluginDir, "agent.mjs"), "utf8"),
    /old complete plugin/
  );
  assert.deepEqual(temporaryEntries(), []);

  fs.copyFileSync(
    path.join(ROOT, "src", "config.mjs"),
    path.join(packageDir, "src", "config.mjs")
  );
  const retried = spawnSync(process.execPath, [installer, ...args], { encoding: "utf8" });
  assert.equal(retried.status, 0, retried.stderr);
  assert.doesNotMatch(
    fs.readFileSync(path.join(pluginDir, "agent.mjs"), "utf8"),
    /old complete plugin/
  );
  assert.deepEqual(temporaryEntries(), []);
});
