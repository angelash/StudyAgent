import { build } from "esbuild";
import { copyFile, lstat, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("./", import.meta.url));
const output = path.join(root, "dist");
const manifest = JSON.parse(await readFile(path.join(root, ".codex-plugin/plugin.json"), "utf8"));
if (manifest.manifestVersion !== 2) throw new Error("Expected manifestVersion 2; migrate the source manifest first.");
if (manifest.ui?.entry !== "ui/index.js" || manifest.ui?.styles !== "ui/index.css") {
  throw new Error("Adapt build.mjs before changing template entry paths.");
}
const shared = new Map([
  ["react", "react"], ["react/jsx-runtime", "jsx-runtime"],
  ["react/jsx-dev-runtime", "jsx-dev-runtime"], ["react-dom", "react-dom"],
  ["@xiaojiu/plugin-api", "api"]
]);
const readme = await readFile(path.join(root, "README.md"), "utf8");
if (!readme.trim()) throw new Error("README.md must contain plugin usage documentation.");
// Only replace this project's fixed dist directory; never follow an output link.
const outputStat = await lstat(output).catch(error => {
  if (error.code === "ENOENT") return null;
  throw error;
});
if (outputStat) {
  if (!outputStat.isDirectory() || outputStat.isSymbolicLink()
    || await realpath(output) !== path.join(await realpath(root), "dist")) {
    throw new Error("Refusing to replace dist: expected a directory inside the plugin project, not a link or file.");
  }
  await rm(output, { recursive: true });
}
await mkdir(output);
await copyFile(path.join(root, "README.md"), path.join(output, "README.md"));
const result = await build({
  absWorkingDir: root,
  entryPoints: ["src/index.tsx"],
  outfile: path.join(output, "ui/index.js"),
  bundle: true, format: "esm", platform: "browser", target: "es2022",
  jsx: "automatic", metafile: true,
  plugins: [{
    name: "xiaojiu-shared-runtime",
    setup(builder) {
      builder.onResolve({ filter: /^(react(?:\/|$)|react-dom(?:\/|$)|@xiaojiu\/plugin-api(?:\/|$))/ }, ({ path: specifier }) => {
        const module = shared.get(specifier);
        if (!module) throw new Error("Unsupported shared module: " + specifier);
        return { path: "xiaojiu-plugin://runtime/" + module + ".js", external: true };
      });
    }
  }]
});
if (Object.keys(result.metafile.inputs).some(file => /node_modules[\\/](react|react-dom)[\\/]/.test(file))) {
  throw new Error("A second React runtime was bundled.");
}
if (manifest.server?.entry !== "server/index.mjs") throw new Error("Unexpected plugin server entry");
await build({
  absWorkingDir: root, entryPoints: ["src/server.ts"],
  outfile: path.join(output, manifest.server.entry),
  bundle: true, format: "esm", platform: "node", target: "node20",
});
await mkdir(path.join(output, ".codex-plugin"));
await copyFile(path.join(root, ".codex-plugin/plugin.json"), path.join(output, ".codex-plugin/plugin.json"));
if (manifest.apiDocumentation) {
  const resource = manifest.apiDocumentation;
  if (typeof resource !== "string" || /[\\:\x00]/.test(resource) || resource.split("/").some(part => !part || part === "." || part === "..")) throw new Error("Unsafe API documentation path");
  await mkdir(path.dirname(path.join(output, resource)), { recursive: true });
  await copyFile(path.join(root, resource), path.join(output, resource));
}
for (const resource of [manifest.ui.entry, manifest.ui.styles, manifest.server.entry]) {
  await readFile(path.join(output, resource));
}
console.log("Install this directory in Xiaojiu AI: " + output);
