import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { activate } from "../dist/server/index.mjs";

const qa = fileURLToPath(new URL("../../../data/qa/xiaojiu-plugin1214/", import.meta.url));
await mkdir(qa, { recursive: true });
const home = await mkdtemp(join(qa, "synthetic-"));
process.env.USERPROFILE = process.env.HOME = home;
assert.equal(homedir(), home, "Use a synthetic home only");

const root = join(home, ".studyagent-xiaojiu");
const project = join(home, "StudyAgent");
await mkdir(root, {mode: 0o700});
await mkdir(project);
const identity = { profileId: "synthetic", pluginId: "studyagent-bridge", instanceId: "test" };
const actor = { ...identity, callerPluginId: identity.pluginId, callerType: "ui" };
let projects = [{ id: "p1", path: project, name: "StudyAgent" }];
let readState, startHook;
const calls = [];
const host = {
  identity,
  capabilities: { async call(name, input) {
    calls.push([name, input]);
    if (name === "workspaces.list") return { value: projects };
    if (name === "sessions.start") {
      await startHook?.();
      return { value: { sessionId: "new-id" } };
    }
    if (name === "sessions.send") return { value: { turnId: "turn-id" } };
    if (name === "sessions.interrupt") return { value: { interrupted: true } };
    if (name === "sessions.read") return { value: readState() };
    throw new Error("UNEXPECTED_METHOD");
  } },
};
const bridge = await activate(host);
const invoke = (method, input = {}, caller = actor) => bridge["bridge." + method](input, caller);
const by = name => calls.filter(([k]) => k === name);
const path = (id, suffix) => join(root, id + "." + suffix);
const json = async location => JSON.parse(await readFile(location, "utf8"));
const result = id => json(path(id, "result.json"));
const write = body => writeFile(path(body.id, "request.json"), JSON.stringify(body));
async function enqueue(override = {}) {
  const body = {
    v: 1, id: randomUUID(), createdAt: Date.now(), expiresAt: Date.now() + 30_000, projectPath: project, message: "17 加 25 是多少？",
    ...override,
  };
  await write(body);
  return body;
}
async function poll(fn) {
  const end = Date.now() + 4_000;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await delay(20);
  }
  throw Error("timeout");
}
const done = () => poll(async () => !(await invoke("preview")).active);
const current = async () => (await invoke("preview")).pending;
const completed = () => ({ turns: [{ status: "completed", turnId: "turn-id", output: "42" }] });

test.beforeEach(async () => {
  await done();
  for (const name of await readdir(root)) if (name !== "plugin.json") await unlink(join(root, name));
  calls.length = 0;
  readState = completed;
  startHook = undefined;
  projects = [{ id: "p1", path: project, name: "StudyAgent" }];
});

test("heartbeat, preview and identity checks never dispatch an unapproved message", async () => {
  const ping = await json(join(root, "plugin.json"));
  assert.equal(ping.v, 1);
  assert.ok(Date.now() - ping.at < 10_000);
  const body = await enqueue();
  const item = await current();
  assert.equal(item.message, body.message);
  for (const override of [{callerType: "mcp"}, {callerType: "webview"}, {callerPluginId: "other"}, {profileId: "other"}]) {
    await assert.rejects(invoke("accept", item, {...actor, ...override}));
    await assert.rejects(invoke("preview", {}, {...actor, ...override}));
  }
  await assert.rejects(invoke("accept", { ...item, proof: "forged" }));
  await invoke("reject", item);
  await done();
  assert.deepEqual(await result(body.id), { v: 1, id: body.id, status: "declined" });
  assert.deepEqual(calls, []);
});

test("strict request shape, project name, expiration and stale preview protection", async () => {
  await enqueue({ sessionId: "other" });
  await enqueue({ projectPath: home });
  await enqueue({ expiresAt: Date.now() - 1 });
  await enqueue({ conversation: "not-a-conversation" });
  await enqueue({ model: "unknown" });
  await enqueue({ message: "a".repeat(65_001) });
  await enqueue({ id: "invalid" });
  assert.equal(await current(), undefined);
  const row = await enqueue();
  const old = await current();
  await write({ ...row, message: "different" });
  await assert.rejects(invoke("accept", old));
  assert.deepEqual(calls, []);
});

test("exact project, single claim, visible turn, expected reply only, continuation", async () => {
  const conversation = "a".repeat(64);
  const row = await enqueue({ conversation });
  const item = await current();
  assert.equal(item.continuing, false);
  const decisions = await Promise.allSettled([invoke("accept", item), invoke("accept", item)]);
  assert.equal(decisions.filter(x => x.status === "fulfilled").length, 1);
  await done();
  assert.deepEqual(await result(row.id), { v: 1, id: row.id, status: "ok", output: "42" });
  assert.equal(by("sessions.start")[0][1].hidden, false);
  assert.deepEqual(by("sessions.send")[0][1], {
    message: row.message, workspaceId: "p1", sessionId: "new-id", clientUserMessageId: row.id,
  });
  assert.equal(by("sessions.send").length, 1);
  await assert.rejects(invoke("accept", item));
  const followup = await enqueue({ conversation, message: "下一题" });
  const next = await current();
  assert.equal(next.continuing, true);
  await invoke("accept", next);
  await done();
  assert.equal((await result(followup.id)).status, "ok");
  assert.equal(by("sessions.start").length, 1);
  assert.equal(by("sessions.send").length, 2);
});

test("missing or ambiguous project refuses to create a conversation", async () => {
  for (const list of [[], [projects[0], {...projects[0], id: "p2"}], [{...projects[0], path: home}]]) {
    projects = list;
    const row = await enqueue();
    await invoke("accept", await current());
    await done();
    assert.equal((await result(row.id)).status, "workspace-missing");
  }
  assert.equal(by("sessions.start").length, 0);
});

test("a modified request after sessions.start does not send", async () => {
  const row = await enqueue();
  startHook = () => write({ ...row, message: "mutated" });
  await invoke("accept", await current());
  await done();
  assert.equal(by("sessions.send").length, 0);
  await assert.rejects(result(row.id), { code: "ENOENT" });
});

test("mismatched turn never leaks, cancellation only interrupts our own turn", async () => {
  const row = await enqueue();
  readState = () => ({ turns: [{ turnId: "other", status: "completed", output: "UNRELATED" }] });
  await invoke("accept", await current());
  await poll(() => by("sessions.read").length);
  await invoke("cancel", { id: row.id });
  await done();
  assert.deepEqual(await result(row.id), { v: 1, id: row.id, status: "cancelled" });
  assert.deepEqual(by("sessions.interrupt")[0][1], {workspaceId: "p1", sessionId: "new-id", turnId: "turn-id"});
});

test("disappearing request stops work without recreating any result", async () => {
  const row = await enqueue();
  readState = () => ({ turns: [] });
  await invoke("accept", await current());
  await poll(() => by("sessions.read").length);
  await unlink(path(row.id, "request.json"));
  await done();
  assert.equal(by("sessions.interrupt").length, 1);
  await assert.rejects(result(row.id), { code: "ENOENT" });
});

test("expiry interrupts a running turn", async () => {
  const row = await enqueue({ expiresAt: Date.now() + 900 });
  readState = () => ({ turns: [{ status: "inProgress", turnId: "turn-id" }] });
  await invoke("accept", await current());
  await done();
  assert.equal(by("sessions.interrupt").length, 1);
  assert.equal((await result(row.id)).status, "timeout");
});

test("host exceptions and invalid output become a generic failure", async () => {
  for (const state of [() => { throw Error("SENSITIVE"); }, () => ({ turns: [{...completed().turns[0], output: ""}] })]) {
    readState = state;
    const row = await enqueue();
    await invoke("accept", await current());
    await done();
    assert.deepEqual(await result(row.id), { v: 1, id: row.id, status: "failed" });
  }
});
