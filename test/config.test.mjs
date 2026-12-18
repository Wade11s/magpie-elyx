import test from "node:test";
import assert from "node:assert/strict";

import { createAgentDescriptor } from "../scripts/lib/render.mjs";
import {
  buildProviderConfig,
  connectConfig,
  normalizeGatewayV1,
  USER_AGENT,
} from "../src/config.mjs";

const connect = connectConfig;
const agent = createAgentDescriptor({
  userData: "~/Library/Application Support/Elyx",
  platform: "darwin",
});

const models = [
  {
    id: "acme/large",
    name: "Acme Large",
    context: 200000,
    output: 32000,
    images: true,
    efforts: ["low", "high"],
  },
  {
    id: "acme/small",
    name: "Acme Small",
    context: 0,
    output: 0,
    images: false,
    efforts: [],
  },
];

function input(v1 = "http://127.0.0.1:3425/v1") {
  return {
    gateway: { url: "http://127.0.0.1:3425", v1, key: "secret-sentinel" },
    models,
    decisionModels: [],
    agent: { id: "elyx", config: "/tmp/model-providers.json" },
  };
}

test("registers a connect-only Elyx agent for the macOS Electron store", () => {
  assert.equal(agent.id, "elyx");
  assert.equal(agent.model, undefined);
  assert.equal(agent.config, "~/Library/Application Support/Elyx/model-providers.json");
  assert.equal(agent.dir, "~/Library/Application Support/Elyx");
  assert.deepEqual(agent.ua, ["elyx", "magpie-elyx"]);
});

test("maps Magpie models to Elyx's custom provider schema", () => {
  const provider = buildProviderConfig(input());
  assert.equal(provider.id, "magpie");
  assert.equal(provider.name, "Magpie Gateway");
  assert.equal(provider.baseUrl, "http://127.0.0.1:3425/v1");
  assert.equal(provider.api, "chat-completions");
  assert.equal(provider.keyless, true);
  assert.equal(provider.defaultModel, "acme/large");
  assert.deepEqual(provider.models, [
    {
      id: "acme/large",
      contextWindow: 200000,
      maxOutputTokens: 32000,
      images: true,
      reasoning: true,
    },
    { id: "acme/small", images: false, reasoning: false },
  ]);
});

test("connect returns the providers array Elyx stores", () => {
  const result = connectConfig(input());
  assert.equal(Object.keys(result).length, 1);
  assert.equal(result.providers.length, 1);
  assert.equal(result.providers[0].defaultModel, "acme/large");
  assert.equal(connect(input()).providers[0].baseUrl, "http://127.0.0.1:3425/v1");
});

test("never writes the gateway key or an authorization header", () => {
  const result = connect(input());
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("secret-sentinel"), false);
  assert.equal(serialized.includes("authorization"), false);
  assert.equal(serialized.includes("apiKey"), false);
  assert.deepEqual(result.providers[0].headers, { "User-Agent": USER_AGENT });
});

test("normalizes a trailing slash and accepts local hostnames", () => {
  assert.equal(
    normalizeGatewayV1("http://localhost:3425/v1/"),
    "http://localhost:3425/v1"
  );
  assert.equal(
    normalizeGatewayV1("http://[::1]:3425/v1"),
    "http://[::1]:3425/v1"
  );
  assert.equal(
    normalizeGatewayV1("https://gateway.localhost/v1"),
    "https://gateway.localhost/v1"
  );
});

test("refuses non-loopback gateways instead of exposing a keyless endpoint", () => {
  for (const v1 of [
    "http://192.168.1.8:3425/v1",
    "https://magpie.example.com/v1",
    "http://127.0.0.1.evil.example/v1",
  ]) {
    assert.throws(() => normalizeGatewayV1(v1), /loopback/);
  }
});

test("rejects malformed or non-v1 gateway URLs", () => {
  for (const v1 of [
    "",
    "file:///tmp/v1",
    "http://user@127.0.0.1:3425/v1",
    "http://127.0.0.1:3425/v1?key=secret",
    "http://127.0.0.1:3425",
    "http://127.0.0.1:99999/v1",
    "http://127.0.0.1:3425/v1/#fragment",
  ]) {
    assert.throws(() => normalizeGatewayV1(v1));
  }
});

test("refuses an empty catalog, duplicate ids, and invalid model entries", () => {
  assert.throws(() => buildProviderConfig({ ...input(), models: [] }), /at least one/);
  assert.throws(
    () => buildProviderConfig({ ...input(), models: [models[0], models[0]] }),
    /twice/
  );
  assert.throws(
    () => buildProviderConfig({ ...input(), models: [{ name: "missing" }] }),
    /no id/
  );
});
