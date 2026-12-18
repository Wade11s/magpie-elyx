export const PROVIDER_ID = "magpie";
export const USER_AGENT = "Elyx magpie-elyx";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Validate and normalize gateway.v1 without URL or other host APIs: Magpie
 * executes agent modules in moejs, not Node. Only a loopback gateway is
 * accepted because the generated Elyx provider is deliberately keyless.
 */
export function normalizeGatewayV1(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Magpie did not provide gateway.v1");
  }

  const text = value.trim();
  if (/\s/.test(text) || text.includes("?") || text.includes("#")) {
    throw new Error("gateway.v1 must not contain whitespace, a query, or a fragment");
  }

  const schemeMatch = /^(https?):\/\/(.+)$/i.exec(text);
  if (!schemeMatch) {
    throw new Error("gateway.v1 must use http:// or https://");
  }

  const remainder = schemeMatch[2];
  const slash = remainder.indexOf("/");
  const authority = slash === -1 ? remainder : remainder.slice(0, slash);
  const path = slash === -1 ? "" : remainder.slice(slash);
  if (!authority || authority.includes("@")) {
    throw new Error("gateway.v1 must not contain credentials and must name a host");
  }

  let host;
  let port = null;
  if (authority.startsWith("[")) {
    const match = /^(\[[0-9A-Fa-f:.]+\])(?::(\d+))?$/.exec(authority);
    if (!match) throw new Error("gateway.v1 has an invalid IPv6 authority");
    host = match[1].toLowerCase();
    port = match[2] ?? null;
  } else {
    const match = /^([A-Za-z0-9.-]+)(?::(\d+))?$/.exec(authority);
    if (!match) throw new Error("gateway.v1 has an invalid host or port");
    host = match[1].toLowerCase();
    port = match[2] ?? null;
  }

  if (port !== null && (!/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) {
    throw new Error("gateway.v1 has an invalid port");
  }

  const loopback = LOOPBACK_HOSTS.has(host) || host.endsWith(".localhost");
  if (!loopback) {
    throw new Error(
      "Elyx requires a loopback Magpie Gateway (localhost, 127.0.0.1, or ::1); " +
        "a keyless provider must never be pointed at a LAN or public address"
    );
  }

  if (!path || !/\/v1\/?$/.test(path)) {
    throw new Error("gateway.v1 must be the gateway URL ending in /v1");
  }

  return text.replace(/\/+$/, "");
}

function positiveInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : undefined;
}

function mapModel(model, index) {
  if (!model || typeof model.id !== "string" || !model.id.trim()) {
    throw new Error("Magpie model " + index + " has no id");
  }
  if (model.id !== model.id.trim()) {
    throw new Error("Magpie model ids must not have surrounding whitespace");
  }

  const contextWindow = positiveInteger(model.context);
  const maxOutputTokens = positiveInteger(model.output);
  const reasoning =
    (Array.isArray(model.efforts) && model.efforts.length > 0) ||
    model.reasoning === true;

  return {
    id: model.id,
    ...(contextWindow !== undefined && { contextWindow }),
    ...(maxOutputTokens !== undefined && { maxOutputTokens }),
    images: model.images === true,
    reasoning,
  };
}

/** Build one provider in Elyx 1.0.x's PiCustomProviderConfig shape. */
export function buildProviderConfig({ gateway, models } = {}) {
  const baseUrl = normalizeGatewayV1(gateway?.v1);
  if (!Array.isArray(models) || models.length === 0) {
    throw new Error("Magpie offered no chat models; Elyx requires at least one model");
  }

  const mapped = models.map(mapModel);
  const ids = new Set();
  for (const model of mapped) {
    if (ids.has(model.id)) {
      throw new Error("Magpie offered the model id twice: " + model.id);
    }
    ids.add(model.id);
  }

  return {
    id: PROVIDER_ID,
    name: "Magpie Gateway",
    baseUrl,
    api: "chat-completions",
    keyless: true,
    // pi-ai otherwise identifies these keyless requests only as "pi/...".
    // This truthful product token lets Magpie attribute them to Elyx.
    headers: { "User-Agent": USER_AGENT },
    defaultModel: mapped[0].id,
    models: mapped,
  };
}

/** The complete value Magpie writes to Elyx's model-providers.json. */
export function connectConfig(input = {}) {
  return { providers: [buildProviderConfig(input)] };
}
