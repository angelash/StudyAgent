'use client';
import * as React from 'react';
import { classroomBoardProgress, type ClassroomBoardFormula, type ClassroomChatMessage } from '@study-agent/contracts';
import { ClassroomFigure } from './diagram';
import { formulaMathMl } from './board-formula';
import { CueText } from './board-cue';

function Formula({ value, spoken }: { value: ClassroomBoardFormula; spoken?: string }) {
  const markup = React.useMemo(() => formulaMathMl(value.latex), [value.latex]);
  return <figure className="cl-board-formula" data-board-active={spoken ? true : undefined} aria-current={spoken ? 'step' : undefined}>
    <figcaption><CueText text={value.label} spoken={spoken}/></figcaption>
    <div aria-label={value.label} dangerouslySetInnerHTML={{ __html: markup }}/><p>{value.meaning}</p></figure>;
}
export function ReplyBoard({ message, throughUnitId, onExpand, print = false, onInteract }: { message: ClassroomChatMessage; throughUnitId?: string | null; onExpand?: () => void; print?: boolean; onInteract?: () => void }) {
  const board = message.board;
  if (!board) return null;
  const progress = classroomBoardProgress(board, message.speech, throughUnitId), paced = throughUnitId !== undefined && progress.mode === 'verified';
  const active = paced && throughUnitId && !print ? message.speech?.units.find(unit => unit.id === throughUnitId) : null;
  const current = (ids?: string[]) => active && ids ? ids.lastIndexOf(active.id) : -1;
  const formula = current(board.reveal?.formulaUnitIds);
  const tableRow = formula < 0 ? current(board.reveal?.tableRowUnitIds) : -1;
  const pointIndex = tableRow < 0 && formula < 0 ? current(board.reveal?.pointUnitIds) : -1;
  return <>
    <h2><span>{board.title}</span></h2>
    {paced && !print && onExpand && <button className="cl-board-expand" onClick={onExpand}>展开完整笔记</button>}
    {throughUnitId !== undefined && progress.mode === 'invalid' && !print && <p className="cl-board-pacing-notice">这段回答暂时无法逐句展示笔记，可以阅读完整内容。</p>}
    {board.points.slice(0, progress.points).map((point, index) => <p className="cl-board-item" key={'point-' + index}
      data-board-active={index === pointIndex || undefined} aria-current={index === pointIndex ? 'step' : undefined}>
      <CueText text={point} spoken={index === pointIndex ? active?.text : undefined}/></p>)}
    {board.diagram && <ClassroomFigure diagram={board.diagram} interactive={!print} onOpen={onInteract}/>}
    {board.table && progress.tableRows > 0 && <div className="cl-table-wrap cl-reply-table"><table><caption>{board.table.title}</caption>
      <thead><tr>{board.table.headers.map((header, index) => <th key={index} scope="col">{header}</th>)}</tr></thead>
      <tbody>{board.table.rows.slice(0, progress.tableRows).map((row, index) => <tr className="cl-board-item" key={index}
        data-board-active={index === tableRow || undefined} aria-current={index === tableRow ? 'step' : undefined}>
        {row.map((cell, column) => <td key={column}><CueText text={cell} spoken={index === tableRow ? active?.text : undefined}/></td>)}</tr>)}</tbody></table></div>}
    {board.formulas?.slice(0, progress.formulas).map((value, index) => <Formula key={index} value={value}
      spoken={index === formula ? active?.text : undefined}/>)}
  </>;
}
