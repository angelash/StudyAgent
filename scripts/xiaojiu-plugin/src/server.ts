import type { PluginCaller, PluginServerHost, PluginSessionRead, PluginWorkspaceSummary } from "@xiaojiu/plugin-api";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { realpath } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { openQueue, type Request, type Result, type Snapshot } from "./queue";

export const apiVersion = 1;

type Target = { workspaceId: string; sessionId: string };
type Task = { id: string; proof: string; cancelled: boolean };
type Invoke = (input: unknown, caller: PluginCaller) => Promise<unknown>;

async function findProject(host: PluginServerHost, path: string) {
  const actual = await realpath(path).catch(() => undefined);
  if (!actual) return;
  const { value: projects } = await host.capabilities.call<PluginWorkspaceSummary[]>("workspaces.list", {});
  const matches: string[] = [];
  for (const project of projects) {
    if (project.hidden || !project.path || !project.id) continue;
    const candidate = await realpath(project.path).catch(() => undefined);
    if (candidate && relative(candidate, actual) === "") matches.push(project.id);
  }
  return matches.length === 1 ? matches[0] : undefined;
}

export async function activate(host: PluginServerHost) {
  const queue = openQueue(join(homedir(), ".studyagent-xiaojiu"));
  const prior = new Map<string, Target>();
  let active: Task | undefined;
  let last: Snapshot["last"];
  const call = host.capabilities.call.bind(host.capabilities);
  // Host owns the plugin process lifetime. No background request can trigger a send.
  await queue.heartbeat();
  setInterval(queue.heartbeat, 5_000).unref();

  function scoped(handler: (input: unknown) => Promise<unknown>): Invoke {
    return async (input, caller) => {
      if (caller?.callerType !== "ui" || caller.callerPluginId !== host.identity.pluginId
          || caller.profileId !== host.identity.profileId) throw new Error("Access denied");
      return handler(input);
    };
  }

  async function preview(): Promise<Snapshot> {
    const connected = await queue.connected();
    const snapshot: Snapshot = { connected, active: active?.id, last };
    if (connected && !active) {
      const item = await queue.next();
      if (item) {
        const { id, message, projectPath, expiresAt, conversation } = item.row;
        snapshot.pending = { id, message, projectPath, expiresAt, proof: item.proof, continuing: !!conversation && prior.has(conversation) };
      }
    }
    return snapshot;
  }

  async function forward(row: Request, task: Task): Promise<Result> {
    const check = async (): Promise<"cancelled" | "timeout" | undefined> => {
      if (task.cancelled || (await queue.inspect(row.id))?.proof !== task.proof) return "cancelled";
      if (row.expiresAt <= Date.now()) return "timeout";
    };
    const workspaceId = await findProject(host, row.projectPath);
    if (!workspaceId) return { status: "workspace-missing" };
    let target = row.conversation ? prior.get(row.conversation) : undefined;
    let stopped = await check();
    if (stopped) return { status: stopped };
    if (!target) {
      const name = "StudyAgent · 学习对话 " + row.id.slice(0, 8);
      const { value } = await call<{sessionId: string}>("sessions.start", { workspaceId, name, hidden: false });
      if (!value?.sessionId) return { status: "failed" };
      target = { workspaceId, sessionId: value.sessionId };
    }
    if (target.workspaceId !== workspaceId || await findProject(host, row.projectPath) !== workspaceId) {
      return { status: "workspace-missing" };
    }
    stopped = await check();
    if (stopped) return { status: stopped };
    const { value } = await call<{turnId: string}>("sessions.send", {
      ...target, message: row.message, clientUserMessageId: row.id,
    });
    if (!value?.turnId) return { status: "failed" };
    const turnId = value.turnId;
    let terminal = false;
    try {
      for (;;) {
        stopped = await check();
        if (stopped) return { status: stopped };
        const { value: state } = await call<PluginSessionRead>("sessions.read", { ...target, limit: 1 });
        const turn = state.turns?.find(t => t.turnId === turnId);
        if (state.hidden || state.status === "unavailable") return { status: "failed" };
        if (turn && ["failed", "cancelled", "interrupted", "aborted"].includes(turn.status)) {
          terminal = true;
          return { status: "failed" };
        }
        if (turn?.status === "completed") {
          terminal = true;
          stopped = await check();
          if (stopped) return { status: stopped };
          if (typeof turn.output !== "string" || !turn.output.trim() || turn.output.length > 524_288) return { status: "failed" };
          if (row.conversation) prior.set(row.conversation, target);
          return { status: "ok", output: turn.output };
        }
        await delay(700);
      }
    } finally {
      if (!terminal) await call("sessions.interrupt", { ...target, turnId }).catch(() => undefined);
    }
  }

  async function resolve(task: Task, row: Request, accept: boolean) {
    let result: Result = { status: "declined" };
    try {
      if (accept) result = await forward(row, task);
      if (result.status !== "ok" && row.conversation) prior.delete(row.conversation);
      if (!await queue.finish(row.id, task.proof, result)) result = { status: "cancelled" };
      last = { id: row.id, status: result.status };
    } catch {
      last = { id: row.id, status: "failed" };
      if (row.conversation) prior.delete(row.conversation);
      await queue.finish(row.id, task.proof, { status: "failed" }).catch(() => undefined);
    } finally { active = undefined; }
  }

  function decide(accept: boolean) {
    return scoped(async input => {
      if (active || !input || typeof input !== "object" || !("id" in input) || typeof input.id !== "string"
          || !("proof" in input) || typeof input.proof !== "string") throw new Error("Request unavailable");
      const task = { id: input.id, proof: input.proof, cancelled: false };
      active = task;
      try {
        const item = await queue.inspect(task.id);
        if (!item || item.proof !== task.proof || item.row.expiresAt <= Date.now()) throw new Error("Refresh preview");
        await queue.claim(task.id);
        void resolve(task, item.row, accept);
        return null;
      } catch (error) {
        active = undefined;
        throw error;
      }
    });
  }

  return {
    "bridge.status": scoped(async () => ({ connected: await queue.connected() })),
    "bridge.preview": scoped(preview),
    "bridge.accept": decide(true),
    "bridge.reject": decide(false),
    "bridge.cancel": scoped(async input => {
      if (active && input && typeof input === "object" && "id" in input && input.id === active.id) active.cancelled = true;
      return null;
    }),
  };
}
