import path from "node:path";
import { fileURLToPath } from "node:url";

import { ensureRuntimeAgent } from "./scripts/lib/runtime.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));

async function server(_input, options) {
  await ensureRuntimeAgent({ root, options });
  // This package adds an Agent, not a model provider or sign-in method.
  return {};
}

export default { id: "magpie-elyx", server };
