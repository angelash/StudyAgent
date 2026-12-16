'use client';
import * as React from 'react';
import './review-deck.css';

export type ReviewCard = {
  id: string; prompt: string; answer: string; hint?: string;
  source: string; onLocate: () => void;
};
type Rating = 'again' | 'remembered';
type Progress = { current: string; ratings: Record<string, Rating> };

/** Scope each set by account and frozen source. Never copy explanations into local storage. */
export function ReviewDeck({ scope, cards, onMove }: { scope: string; cards: ReviewCard[]; onMove?: () => void }) {
  const key = 'studyagent.review.deck.v1.' + scope;
  const [state, setState] = React.useState<Progress>({ current: cards[0]?.id, ratings: {} });
  const [open, setOpen] = React.useState(false), [hint, setHint] = React.useState(false);
  const [onlyAgain, setOnlyAgain] = React.useState(false), [temporary, setTemporary] = React.useState(false);
  const [ready, setReady] = React.useState(false);
  const pane = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const value = JSON.parse(raw);
        const ratings: Record<string, Rating> = {};
        for (const [id, rating] of Object.entries(value?.ratings ?? {})) {
          if (rating === 'again' || rating === 'remembered') ratings[id] = rating;
        }
        setState({ current: cards.find(c => c.id === value?.current)?.id ?? cards[0]?.id, ratings });
      }
    } catch { setTemporary(true); }
    setReady(true);
  }, [key]);
  const count = (value: Rating) => cards.filter(card => state.ratings[card.id] === value).length;
  const again = count('again'), remembered = count('remembered');
  const visible = onlyAgain ? cards.filter(card => state.ratings[card.id] === 'again') : cards;
  const index = Math.max(0, visible.findIndex(card => card.id === state.current)), card = visible[index];
  function move(target: ReviewCard, ratings = state.ratings) {
    const next = { current: target.id, ratings };
    onMove?.();
    setState(next); setOpen(false); setHint(false);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { setTemporary(true); }
    pane.current?.focus({ preventScroll: true });
    pane.current?.scrollIntoView({ block: 'nearest' });
  }
  function rate(value: Rating) {
    const ratings = { ...state.ratings, [card.id]: value };
    if (onlyAgain && value === 'remembered' && again === 1) setOnlyAgain(false);
    const rest = [...visible.slice(index + 1), ...visible.slice(0, index)];
    move(rest.find(item => !ratings[item.id]) ?? rest[0] ?? card, ratings);
  }
  if (!ready || !card) return null;
  return <section className="sa-review-deck" aria-label="翻卡复习" tabIndex={-1} ref={pane}>
    <header><strong>{onlyAgain ? '再想想' : '复习卡'} · {index + 1} / {visible.length}</strong>
      <span role="status">已记住 {remembered} · 再想想 {again}</span></header>
    <div className="sa-review-face" aria-live="polite">
      <small>先试着自己回答</small>
      <h3>{card.prompt}</h3>
      {!open && card.hint && <button type="button" aria-expanded={hint} onClick={() => setHint(!hint)}>
        {hint ? '收起提示' : '看提示'}</button>}
      {hint && !open && <p>{card.hint}</p>}
      {open && <><p className="sa-review-answer">{card.answer}</p><small>{card.source}</small></>}
      <div className="sa-review-controls">
        <button type="button" className="sa-review-solid" onClick={() => setOpen(!open)}>{open ? '翻回正面' : '翻看答案'}</button>
        {open && <><button type="button" onClick={() => rate('again')}>再想想</button>
          <button type="button" onClick={() => rate('remembered')}>已记住</button></>}
      </div>
    </div>
    <div className="sa-review-controls">
      {visible.length > 1 && <><button type="button" disabled={!index} onClick={() => move(visible[index - 1])}>上一张</button>
        <button type="button" disabled={index + 1 >= visible.length} onClick={() => move(visible[index + 1])}>下一张</button></>}
      {again > 0 && <button type="button" onClick={() => {
        setOnlyAgain(!onlyAgain); move(onlyAgain ? card : cards.find(c => state.ratings[c.id] === 'again')!);
      }}>{onlyAgain ? '复习全部' : '只看再想想'}</button>}
      <button type="button" onClick={card.onLocate}>回到原解释</button>
    </div>
    <small>{temporary ? '当前只能临时记录，关闭后可能丢失。' : '自评仅保存在此浏览器。'}自评不计入正式测评。</small>
  </section>;
}
