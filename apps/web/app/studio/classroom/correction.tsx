'use client';
import * as React from 'react';
import type { ClassroomCorrection, ClassroomQuestion } from '@study-agent/contracts';
import './correction.css';

export type RecordCorrection = (questionId:string, selection:number[], previousCount:number, requestKey:string)=>void;

export function Correction({item, history, busy, record}:{
  item:ClassroomQuestion; history:ClassroomCorrection[]; busy:boolean; record:RecordCorrection;
}) {
  const [values, setValues] = React.useState<number[]>([]);
  const key = React.useRef('');
  const multiple=item.selectionMode==='multiple';
  const done=history.at(-1)?.correct;
  function change(index:number) {
    key.current='';
    setValues(before=>!multiple?[index]:before.includes(index)?before.filter(value=>value!==index):[...before,index]);
  }
  return <details className="cl-correction" open={history.length>0}>
    <summary>{done?'订正完成':history.length?'查看订正记录':'看完讲解，再做一次'}</summary>
    <p>本次已看过答案。订正单独记录，首答与能力评估保持不变。</p>
    {!!history.length&&<ol>{history.map((entry,i)=><li key={i}>
      {entry.selectedIndices.map(index=>item.options[index]).join('、')} · {entry.correct?'订正正确':'再对照讲解找找原因'}
    </li>)}</ol>}
    {!done && (history.length>=10?<p>本题已练习 10 次。可以回看原讲解，或换一道题。</p>:
      <fieldset disabled={busy}><legend>{multiple?'重新选择所有符合的选项':'重新选择一个答案'}</legend>
        {item.options.map((option,index)=><label key={index}>
          <input type={multiple?'checkbox':'radio'} name={'correction-'+item.id} checked={values.includes(index)} onChange={()=>change(index)}/>
          <span>{option}</span>
        </label>)}
        <button type="button" disabled={!values.length} onClick={()=>{
          key.current ||= crypto.randomUUID();
          record(item.id,values,history.length,key.current);
        }}>保存订正</button>
      </fieldset>)}
  </details>;
}
