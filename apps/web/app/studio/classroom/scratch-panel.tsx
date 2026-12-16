'use client';

import * as React from 'react';
import type { ClassroomScratchCommand, ClassroomScratchHistory, ClassroomSessionView, DrawingStroke } from '@study-agent/contracts';
import { DrawingInput, DrawingLines } from '../../../components/structured-answer-input';
import { apiRequest, ApiRequestError } from '../../../lib/api';
import { taskErrorText } from '../../../lib/model-task-feedback';
import { recognizeScratch } from '../../../lib/scratch-math';
import { blankScratch, readScratch, type ScratchDraft } from './scratch-draft';
import './scratch-panel.css';

type Props = {
  session: ClassroomSessionView;
  questionId: string;
  busy: boolean;
  onAsk?: (correctedText: string, versionId: string) => void;
};

export function ScratchPanel(props: Props) {
  const { session, questionId } = props;
  const scope = [session.ownerUserId, session.studentId, session.id, session.contentFingerprint, questionId];
  const storageKey = 'studyagent.classroom.scratch.v1.' + JSON.stringify(scope);
  return <ScratchToggle key={storageKey} {...props} storageKey={storageKey}/>;
}

type ScopedProps = Props & { storageKey: string };

function ScratchToggle(props: ScopedProps) {
  const [opened, setOpened] = React.useState(false);
  return <details className="cl-scratch" onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
    <summary>演算草稿</summary>
    {opened && <ScratchEditor {...props}/>}
  </details>;
}

function ScratchEditor({ session, questionId, busy, storageKey, onAsk }: ScopedProps) {
  const [restored] = React.useState(() => readScratch(storageKey));
  const [draft, setDraft] = React.useState(restored.draft);
  const [warning, setWarning] = React.useState(restored.notice ?? '');
  const [notice, setNotice] = React.useState('');
  const [error, setError] = React.useState('');
  const [checked, setChecked] = React.useState(false);
  const [history, setHistory] = React.useState<ClassroomScratchHistory>();
  const [selected, setSelected] = React.useState<number>();
  const [saving, setSaving] = React.useState(false);
  const [refresh, setRefresh] = React.useState(0);
  const [loading, setLoading] = React.useState(true);
  const write = React.useRef<AbortController | null>(null);
  const input = React.useRef<HTMLTextAreaElement>(null);
  const path = '/learning/classroom/sessions/' + encodeURIComponent(session.id) + '/scratch';
  const owner = session.ownerUserId;
  const receipt = session.answers.find(row => row.questionId === questionId);
  const answered = Boolean(receipt && !receipt.skipped && (!receipt.disposition || receipt.disposition === 'answered'));
  const canReview = answered && history?.canReview;
  const versions = history?.versions ?? [];
  const index = selected ?? versions.length - 1;
  const version = versions[index];
  const dirty = Boolean(draft.strokes.length || draft.correctedText || draft.recognitionText);
  const locked = Boolean(draft.pending || saving);
  const canSave = !busy && !locked && !loading && history && versions.length < 12 && checked && draft.correctedText.trim();

  React.useEffect(() => () => write.current?.abort(), []);
  React.useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    void apiRequest<ClassroomScratchHistory>(path + '?' + new URLSearchParams({ questionId }), {
      headers: { 'X-Study-Actor': owner }, cache: 'no-store', signal: controller.signal
    }).then(value => {
      if (controller.signal.aborted) return;
      if (value.questionId !== questionId) throw Error('本题已变化，请重新打开课堂。');
      setHistory(current => current && current.versions.length > value.versions.length ? current : value);
    }).catch(reason => {
      if (!controller.signal.aborted) { setHistory(undefined); setError(taskErrorText(reason)); }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [owner, path, questionId, answered, refresh]);

  function remember(next: ScratchDraft, acknowledged?: string) {
    setDraft(next); setChecked(false);
    try {
      if (next.strokes.length || next.correctedText || next.recognitionText) localStorage.setItem(storageKey, JSON.stringify(next));
      // A reply to this tab must not clear another tab's newer work.
      else if (!acknowledged || readScratch(storageKey).draft.pending?.requestKey === acknowledged) localStorage.removeItem(storageKey);
      setWarning('');
    } catch { setWarning('本机无法暂存，刷新或切题前请自行保留本页演算。'); }
  }

  function edit(next: Partial<ScratchDraft>) {
    if (locked || write.current) return;
    remember({ ...draft, ...next }); setNotice('');
  }

  function recognize() {
    const strokes = draft.strokes.map(stroke => ({ points: stroke.points.map(({ x, y }) => ({ x: x * 640, y: y * 420 })) }));
    try {
      const { text, uncertain } = recognizeScratch(strokes);
      const copy = !draft.correctedText.trim();
      edit({ recognitionText: text, ...(copy ? { correctedText: text } : {}) });
      setNotice((uncertain ? '有看不清的笔迹，请对照原稿核对。' : '请逐行核对数字与符号。') +
        (copy ? '' : '已保留你输入的校对文字。'));
    } catch {
      setNotice('这次没能读出笔迹。原稿仍在，请直接输入校对文字。');
    }
  }

  async function save(review: boolean) {
    if (write.current || busy || loading || !history ||
      (!draft.pending && (!canSave || (review && !canReview)))) return;
    const pending = draft.pending ?? { previousCount: versions.length, requestKey: crypto.randomUUID(), review };
    const { strokes, recognitionText, correctedText } = draft;
    const controller = new AbortController();
    write.current = controller;
    remember({ strokes, recognitionText, correctedText, pending });
    setSaving(true); setError(''); setNotice('');
    try {
      const result = await apiRequest<ClassroomScratchHistory>(path, {
        method: 'POST', headers: { 'X-Study-Actor': owner }, signal: controller.signal,
        body: JSON.stringify({ questionId, strokes, recognitionText, correctedText, ...pending } satisfies ClassroomScratchCommand)
      });
      if (controller.signal.aborted) return;
      if (result.questionId !== questionId || !result.versions[pending.previousCount]) throw Error('还未核对到本次保存的版本。');
      setHistory(result); setSelected(pending.previousCount);
      remember(blankScratch(), pending.requestKey);
      setNotice('已保存第 ' + (pending.previousCount + 1) + ' 版。可以在下方回看原稿和校对文字。');
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (reason instanceof ApiRequestError && [400,401,403,404,409,422,429].includes(reason.status)) {
        remember({ strokes, recognitionText, correctedText });
        if (reason.status === 409) { setNotice('演算版本已更新，请核对新版本后重新确认。'); setRefresh(n => n + 1); }
      }
      setError(taskErrorText(reason));
    } finally {
      write.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <section aria-label="本题演算草稿">
    <p>可直接输入，也可在格子里分行写。数字和符号之间请留空，分数可以用斜线或上下写。</p>
    <small>未保存的内容只在本机暂存。保存版本会留存原笔迹、识别稿和校对文字，不会自动发给老师。</small>
    <fieldset className="cl-scratch-editor" disabled={locked}>
      <legend className="sr-only">本机演算编辑</legend>
      <LocalReference/>
      <DrawingInput key={locked ? 'locked' : 'editing'} scratch response={{ strokes: draft.strokes }} onChange={next => edit({
        strokes: next.strokes as DrawingStroke[], recognitionText: ''
      })}/>
      <div className="cl-scratch-actions">
        <button type="button" disabled={!draft.strokes.length || locked} onClick={recognize}>识别笔迹</button>
        {draft.recognitionText && draft.correctedText !== draft.recognitionText &&
          <button type="button" onClick={() => {
            if (!draft.correctedText || window.confirm('用识别稿替换本机的校对文字？')) edit({ correctedText: draft.recognitionText });
          }}>将识别稿填入校对框</button>}
        <small>仅试读数字和四则运算符号，? 表示看不清。</small>
      </div>
      <label>本机识别稿<textarea aria-label="本机识别稿" rows={2} readOnly value={draft.recognitionText} placeholder="可跳过识别，直接在下方输入"/></label>
      <label>校对后的演算<textarea aria-label="校对后的演算" rows={4} maxLength={1200} value={draft.correctedText} ref={input}
        placeholder="用等号连接要核对的两边，续行请以 = 开头。"
        onChange={event => edit({ correctedText: event.target.value })}/></label>
      <label className="cl-scratch-check"><input type="checkbox" checked={checked} disabled={!draft.correctedText.trim()}
        onChange={event => setChecked(event.target.checked)}/>我已逐行校对</label>
    </fieldset>
    {warning && <p role="alert">{warning}</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {loading ? <p role="status">正在读取已保存的版本…</p> : (!history || (answered && !canReview)) &&
      <button type="button" onClick={() => setRefresh(n => n + 1)}>重新读取版本</button>}
    {draft.pending ? <div className="cl-scratch-actions">
      <span>{saving ? '正在保存…' : '上一次保存结果待确认。使用原请求核对，避免重复留存。'}</span>
      <button type="button" disabled={busy || saving || loading || !history} onClick={() => void save(false)}>核对原请求</button>
    </div> : <>
      <div className="cl-scratch-actions">
        <button type="button" disabled={!canSave} onClick={() => void save(false)}>保存校对版本</button>
        <button type="button" className="cl-scratch-primary" disabled={!canSave || !canReview}
          onClick={() => void save(true)}>保存并逐行复判</button>
        {dirty && <button type="button" onClick={() => {
          if (window.confirm('清除本题未保存的草稿？已保存的版本仍可回看。')) { remember(blankScratch()); setNotice(''); }
        }}>清除本机草稿</button>}
      </div>
      {versions.length >= 12 && <p>本题已保存 12 版，不能再保存新版本。你仍可以在本机演算。</p>}
    </>}
    <small>{canReview ? '逐行复判只核对校对稿中的等式，不更改首次作答或评分。' : answered ? '读取有效首答后即可逐行复判。'
      : '实际作答后才能复判。跳过或选择“不会”不开放复判。'}</small>
    {version && <section aria-label="已保存的演算版本">
      <h3>已保存的演算版本</h3>
      <label>选择演算版本<select value={index} onChange={event => setSelected(Number(event.target.value))}>
        {versions.map((item, i) => <option key={item.id} value={i}>
          第 {i + 1} 版 · {new Date(item.at).toLocaleString('zh-CN')} · {item.review ? '已复判' : item.beforeAnswer ? '首答前' : '已校对'}
        </option>)}
      </select></label>
      {version.strokes.length > 0 && <svg className="cl-scratch-art" viewBox="0 0 640 420" role="img" aria-label="此版原笔迹">
        <DrawingLines strokes={version.strokes}/>
      </svg>}
      <div><small>此版识别稿</small><pre>{version.recognitionText || '未识别'}</pre></div>
      <div><small>此版校对文字</small><pre>{version.correctedText}</pre></div>
      {version.review && <ol aria-label="逐行反馈">{version.review.map(line => <li key={line.line} data-status={line.status}>
        <b>第 {line.line} 行 · {line.status === 'correct' ? '成立' : line.status === 'incorrect' ? '不成立' : '待核对'}</b>
        <pre>{line.text}</pre><p>{line.message}</p>
      </li>)}</ol>}
      <div className="cl-scratch-actions">
        <button type="button" disabled={locked} onClick={() => {
          if (dirty && !window.confirm('使用此版内容替换本题未保存的草稿？')) return;
          const { strokes, recognitionText, correctedText } = version;
          edit({ strokes, recognitionText, correctedText });
          input.current?.focus();
        }}>从此版继续校对</button>
        {canReview && onAsk && <button type="button" disabled={busy || locked || !version.correctedText.trim()}
          onClick={() => onAsk(version.correctedText, version.id)}>把此版文字放入提问</button>}
      </div>
    </section>}
  </section>;
}

function LocalReference() {
  const [url, setUrl] = React.useState(''), [error, setError] = React.useState('');
  React.useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return <div className="cl-scratch-reference">
    <label>本机参照图<input type="file" accept="image/png,image/jpeg,image/webp" onChange={event => {
      const file = event.target.files?.[0];
      if (!file) return;
      event.target.value = '';
      if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
        setError('请选择 10 MB 以内的 PNG、JPEG 或 WebP 图片。'); return;
      }
      setError(''); setUrl(URL.createObjectURL(file));
    }}/></label>
    <small>可选，仅在本页对照。图片不上传、不识别，离开本题后清除。</small>
    {error && <p role="alert">{error}</p>}
    {url && <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="演算时使用的本机参照" onError={() => { setUrl(''); setError('图片无法显示，请重新选择。'); }}/>
      <button type="button" onClick={() => setUrl('')}>移除参照图</button>
    </>}
  </div>;
}
