import { useEffect, useRef, useState } from "react";
import { jsx } from "react/jsx-runtime";
import { Button } from "@xiaojiu/plugin-api";
import type { UIPluginPageProps, UIPluginProps } from "@xiaojiu/plugin-api";
import type { Result, Snapshot } from "./queue";
import "./index.css";

export const requiredApiVersion = 1;
export const runtime = { useState, jsx };

export default function Plugin({ registration, host }: UIPluginProps) {
  useEffect(() => registration.homes.register({
    id: "main", name: "StudyAgent 对话", icon: "puzzle",
  }), [registration]);
  // Wake up the per-profile service for its local heartbeat. Only the page may ask for a preview.
  useEffect(() => {
    void host.server?.call("bridge.status", {}).catch(() => undefined);
  }, [host.server, host.profileId]);
  return null;
}

const messages: Record<Result["status"], string> = {
  ok: "小九已完成回复，结果已写入本机队列。",
  "workspace-missing": "未能唯一匹配 StudyAgent 的项目路径。请在小九中添加对应项目再试。",
  declined: "已拒绝本次请求，没有发给小九。",
  cancelled: "本次请求已停止。已发送的消息可能保留在小九中。",
  timeout: "请求已过期。请回到 StudyAgent 重新发起。",
  failed: "未取到有效回复，请在小九中检查对应对话与模型权限。",
};

// Expose invisible direction overrides rather than letting them disguise the displayed text.
function visible(text: string) {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    char => "〔U+" + char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0") + "〕");
}

function QueuePage({ host }: UIPluginPageProps) {
  const [view, setView] = useState<Snapshot>();
  const [problem, setProblem] = useState(false);
  const [actionError, setActionError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const operation = useRef(false);
  const { server, profileId } = host;
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        if (!server || !profileId) throw new Error();
        const response = await server.call("bridge.preview", {});
        if (active && response.profileId === profileId && !operation.current) {
          setView(response.value as Snapshot);
          setProblem(false);
        }
      } catch {
        if (active) { setProblem(true); setView(undefined); }
      } finally {
        if (active) timer = setTimeout(poll, 1500);
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [server, profileId, refresh]);

  function decide(action: "accept" | "reject" | "cancel") {
    return async (event: React.MouseEvent<HTMLButtonElement>) => {
      if (!event.nativeEvent.isTrusted || operation.current || !server) return;
      const id = action === "cancel" ? view?.active : view?.pending?.id;
      if (!id) return;
      operation.current = true;
      setBusy(true);
      setActionError(false);
      try { await server.call("bridge." + action, { id, proof: view?.pending?.proof }); }
      catch { setActionError(true); }
      finally {
        setView(undefined);
        operation.current = false;
        setBusy(false);
        setRefresh(v => v + 1);
      }
    };
  }

  const pending = view?.pending;
  return <section className="xj-plugin-studyagent-bridge" aria-label="StudyAgent 对话">
    <div className="sa-queue">
      <header>
        <h2>StudyAgent 对话</h2>
        <Button variant="secondary" disabled={busy} onClick={() => setRefresh(v => v + 1)}>刷新</Button>
      </header>
      <p role="status">{problem ? "无法连接插件服务，请检查插件授权或重新加载插件。" :
        !view ? "正在检查本机请求…" : !view.connected ? "尚未找到本机队列。" :
        view.active ? "正在处理请求 " + view.active.slice(0, 8) : pending ? "请核对下面的项目和待发送内容。" :
        "正在等待请求。请回到 StudyAgent 发送一条消息。"}</p>
      {actionError && <p role="alert">请求已变更、过期或正在其他窗口处理，请重新核对。</p>}
      {view?.active && <Button variant="secondary" disabled={busy} onClick={decide("cancel")}>停止本轮</Button>}
      {pending && <article key={pending.proof}>
        <h3>{pending.continuing ? "继续已有对话" : "新建可见对话"} · {pending.id.slice(0, 8)}</h3>
        <p>{visible(pending.projectPath)}</p>
        <p>使用小九当前默认模型 · {new Date(pending.expiresAt).toLocaleTimeString()} 到期</p>
        <pre tabIndex={0} aria-label="待发送的完整文本" dir="ltr">{visible(pending.message)}</pre>
        <p>确认后，内容会保存到小九项目中。项目智能体可能使用本机工具。请拒绝含隐私、密钥或非本人发起的请求。</p>
        <footer>
          <Button variant="secondary" disabled={busy} onClick={decide("reject")}>拒绝</Button>
          <Button disabled={busy || Date.now() >= pending.expiresAt} onClick={decide("accept")}>确认发送到小九</Button>
        </footer>
      </article>}
      {view?.last && <p role="status">上一条 {view.last.id.slice(0, 8)} · {messages[view.last.status]}</p>}
      <details open={view?.connected === false}>
        <summary>如何配对</summary>
        <p>在 StudyAgent 的“自己学习 → 即时助教 → 模型连接”获取配对命令。在运行 API 的电脑上用同一系统账号执行一次。</p>
        <code>npm run ai:bind -- &lt;配对码&gt;</code>
        <p>保持小九和插件启用。每次发起请求后，请在本页审阅并确认。</p>
      </details>
    </div>
  </section>;
}

export function MainPage(props: UIPluginPageProps) {
  return <QueuePage key={props.host.identity.instanceId + "/" + props.host.profileId} {...props}/>;
}

export const pages = { main: MainPage };
