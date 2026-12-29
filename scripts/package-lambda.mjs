// Builds dist/lambda.zip for the AWS Lambda function `picsee-mcp`:
// bundle -> run the bundle once as a self check -> zip.
// The live function's handler is `index.handler`, so the file must be index.mjs.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { writeZip } from "./lib/zip.mjs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));

await build({
  entryPoints: ["src/lambda.ts"],
  outfile: "dist/index.mjs",
  bundle: true,
  minify: true,
  platform: "node",
  target: "node24",
  format: "esm",
});

// Never call the real API from the self check.
globalThis.fetch = () => Promise.reject(new Error("network disabled in self check"));
process.env.FALLBACK_ACCESS_TOKEN = "self-check";

const { handler } = await import(pathToFileURL("dist/index.mjs").href);
const response = await handler({
  httpMethod: "POST",
  path: "/mcp",
  headers: { host: "api.picsee.io", "content-type": "application/json" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "self-check", version: "1" },
    },
  }),
});
const served = JSON.parse(response.body).result?.serverInfo?.version;
if (response.statusCode !== 200 || served !== version) {
  throw new Error(`Self check failed: status ${response.statusCode}, version ${served}, expected ${version}`);
}

writeZip("dist/lambda.zip", "index.mjs", readFileSync("dist/index.mjs"));
// Read by the pipeline to check the live endpoint after deploying.
writeFileSync("dist/version", version);
console.log(`dist/lambda.zip ready (${version})`);
