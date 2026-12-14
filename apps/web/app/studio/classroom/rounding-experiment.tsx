'use client';
import { useState } from 'react';
import './rounding-experiment.css';

export function RoundingExperiment({ onInteract }: { onInteract: () => void }) {
  const [value, setValue] = useState(644999);
  const [prediction, setPrediction] = useState<number>();
  const difference = value - 645000;
  const zoom = Math.abs(difference) <= 2;
  const left = zoom ? 644998 : 640000;
  const right = zoom ? 645002 : 650000;
  const rounded = Math.round(value / 10000);
  function choose(next: number) {
    onInteract();
    setValue(next);
    setPrediction(undefined);
  }
  return <section className="rounding-lab" aria-label="整万数取近似数实验">
    <h3>如果只差 1，结果也会变吗？</h3>
    <p>先选一个数，再猜猜约是多少万。这次尝试不计分。</p>
    <div className="rounding-choices">{[644999,645000,645001,649999].map(n=>
      <button type="button" key={n} aria-pressed={value===n} onClick={()=>choose(n)}>{n}</button>)}</div>
    <div className="rounding-choices">{[64,65].map(n=>
      <button type="button" key={n} aria-pressed={prediction===n} onClick={()=>{onInteract();setPrediction(n);}}>约 {n} 万</button>)}</div>
    <div role="status">{prediction !== undefined && <>
      <p><strong>{rounded===prediction?'猜对了。':'再看一次分界点。'}{value} ≈ {rounded}万</strong></p>
      <svg viewBox="0 0 320 88" role="img" aria-label={zoom?'放大中点附近，各刻度相差1':'64万到65万的数轴，中点为645000'}>
        <path d="M38 40H160V52H38Z" fill="#b8ddf8"/><path d="M160 40H282V52H160Z" fill="#bae3ce"/>
        {[38,99,160,221,282].map(x=><path key={x} d={'M'+x+' 37v19'} stroke="#3f5365" strokeWidth={x===160?2:1}/>)}
        <g fill="#223849" textAnchor="middle" fontSize="14">
          <text x="38" y="75">{left}</text><text x="160" y="75">645000</text><text x="282" y="75">{right}</text>
        </g>
        <g transform={'translate('+(38+244*(value-left)/(right-left))+' 0)'} fill="#9c361a">
          <text fontSize="15" textAnchor="middle" y="17">{value}</text>
          <path d="M-6 22H6L0 34Z"/><circle cy="46" r="5"/>
        </g>
      </svg>
      <small>{zoom?'放大中点附近，每格表示 1。':'完整数轴，每格表示 2500。'}</small>
      <p>{difference===0?'刚好在中点，千位是5，按四舍五入法进一。':
        difference<0?'比中点小 1，千位是4，舍去尾数。':'超过中点 '+difference+'，更接近65万，向万位进一。'}</p>
    </>}</div>
  </section>;
}
