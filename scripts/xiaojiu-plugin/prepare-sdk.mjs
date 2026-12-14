// Keep the desktop client's official type bundle local. No private runtime source is needed.
import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";

const api = "types/plugin-api.d.ts";
try {
  await readFile(api);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  const template = process.env.XIAOJIU_PLUGIN_TEMPLATE || join(
    process.env.ProgramFiles || "C:/Program Files", "xiaojiu-ai", "resources", "builtin-skills",
    "xiaojiu-ai-plugin-develop", "assets", "plugin-template",
  );
  const sdk = JSON.parse(await readFile(join(template, "types/sdk-version.json"), "utf8"));
  const expected = JSON.parse(await readFile("types/sdk-version.json", "utf8"));
  if (sdk.apiVersion !== expected.apiVersion || sdk.manifestVersion !== expected.manifestVersion) {
    throw new Error("Check Xiaojiu SDK compatibility before updating the plugin.");
  }
  await copyFile(join(template, api), api);
}
