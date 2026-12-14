import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { lstat, open, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";

export type Request = {
  v: 1; id: string; projectPath: string; message: string; createdAt: number; expiresAt: number;
  conversation?: string;
};
export type Preview = Pick<Request, "id" | "projectPath" | "message" | "expiresAt"> & {
  proof: string; continuing: boolean;
};
export type Failure = "declined" | "failed" | "cancelled" | "timeout" | "workspace-missing";
export type Result = { status: "ok"; output: string } | { status: Failure };
export type Snapshot = {
  connected: boolean; pending?: Preview; active?: string; last?: { id: string; status: Result["status"] };
};

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const suffix = ".request.json";
const allowed = new Set(["v", "id", "projectPath", "message", "createdAt", "expiresAt", "conversation"]);
function valid(row: Request, id: string) {
  return row?.v === 1 && row.id === id && Object.keys(row).every(key => allowed.has(key))
    && typeof row.projectPath === "string" && isAbsolute(row.projectPath) && basename(row.projectPath).toLowerCase() === "studyagent"
    && typeof row.message === "string" && row.message.trim().length > 0 && row.message.length <= 65_000
    && Number.isSafeInteger(row.createdAt) && Number.isSafeInteger(row.expiresAt) && row.createdAt <= Date.now()
    && row.expiresAt > row.createdAt && row.expiresAt - row.createdAt <= 600_000
    && (row.conversation === undefined || typeof row.conversation === "string" && /^[a-f0-9]{64}$/.test(row.conversation));
}

// This is the host application's exchange directory, not the plugin's persistent storage.
export function openQueue(root: string) {
  const key = randomBytes(32);
  async function connected() {
    const dir = await lstat(root).catch(() => undefined);
    return !!dir?.isDirectory() && !dir.isSymbolicLink();
  }
  async function publish(name: string, record: object) {
    if (!await connected()) throw new Error("Disconnected");
    const temp = join(root, randomUUID() + ".tmp");
    await writeFile(temp, JSON.stringify(record), { flag: "wx", mode: 0o600 });
    try { await rename(temp, join(root, name)); }
    finally { await unlink(temp).catch(() => undefined); }
  }
  async function read(id: string) {
    if (!uuid.test(id) || !await connected()) return;
    const path = join(root, id + suffix);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 410_000) return;
    const file = await open(path, "r");
    try {
      const fresh = await file.stat();
      if (fresh.ino !== stat.ino || fresh.dev !== stat.dev || fresh.size !== stat.size) return;
      const bytes = Buffer.alloc(stat.size);
      const { bytesRead } = await file.read(bytes);
      if (bytesRead !== stat.size) return;
      const row: Request = JSON.parse(bytes.toString("utf8"));
      if (valid(row, id)) return { row, proof: createHmac("sha256", key).update(bytes).digest("hex") };
    } finally { await file.close(); }
  }
  async function inspect(id: string) {
    return read(id).catch(() => undefined);
  }
  return {
    connected, inspect,
    heartbeat: () => publish("plugin.json", { v: 1, at: Date.now() }).catch(() => undefined),
    async next() {
      const names = new Set(await readdir(root));
      for (const name of names) {
        if (!name.endsWith(suffix)) continue;
        const id = name.slice(0, -suffix.length);
        if (names.has(id + ".claim") || names.has(id + ".result.json")) continue;
        const item = await inspect(id);
        if (item && item.row.expiresAt > Date.now()) return item;
      }
    },
    async claim(id: string) {
      if (!uuid.test(id) || !await connected()) throw new Error("Invalid claim");
      await writeFile(join(root, id + ".claim"), "", { flag: "wx", mode: 0o600 });
    },
    async finish(id: string, proof: string, result: Result) {
      const item = await inspect(id);
      if (!item || item.proof !== proof) return false;
      await publish(id + ".result.json", { v: 1, id, ...result });
      return true;
    },
  };
}
