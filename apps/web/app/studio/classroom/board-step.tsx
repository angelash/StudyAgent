'use client';
import * as React from 'react';
import { classroomBoardAnchor, classroomSentences, type ClassroomSpeechUnit, type ClassroomStep } from '@study-agent/contracts';
import { CueText } from './board-cue';
import { ClassroomFigure } from './diagram';
import { CodeWorkbench } from './code-workbench';
import type { CodeDraftContext } from './code-draft';
import { ClassroomImage } from './classroom-image';
export { ClassroomImage } from './classroom-image';
import { ChemistryExperiment } from './chemistry-experiment';
import { ClassroomMathFigureView } from './math-figure';

export function BoardStep({ step, sentence, full = false, print = false, replay = false, units, active = true, codeContext, onExperiment }: {
  step: ClassroomStep; sentence: number; full?: boolean; print?: boolean; replay?: boolean; units?: ClassroomSpeechUnit[]; active?: boolean;
  codeContext?: Pick<CodeDraftContext, 'ownerUserId'|'sessionId'>; onExperiment?: () => void }) {
  const last = Math.max(0, (units?.length ?? classroomSentences(step.narration).length) - 1);
  const visible = (index: number) => full || sentence >= Math.min(index, last);
  const anchor = React.useMemo(() => active && !full && (!print || replay) && units ?
    classroomBoardAnchor(step, sentence, units) : undefined, [active, full, print, replay, step, sentence, units]);
  return <>{step.blocks.map(block => {
    if (!visible(block.atSentence ?? 0)) return null;
    const match = (index?: number) => anchor?.blockId === block.id && anchor.itemIndex === index;
    const spoken = (index?: number) => match(index) ? units?.[sentence]?.text : undefined;
    const cue = (index?: number) => print && !replay ? {} : {
      'data-board-block': block.id, 'data-board-item': index, 'data-board-active': match(index) || undefined,
      'aria-current': match(index) ? 'step' as const : undefined
    };
    if (block.kind === 'heading') return <h2 key={block.id}><span>{block.text}</span></h2>;
    if (block.kind === 'points') return <ul className="cl-board-points" key={block.id}>{block.items?.map((point, index) =>
      visible((block.atSentence ?? 0) + index) && <li className="cl-board-item" key={index} {...cue(index)}>
        <CueText text={point} spoken={spoken(index)}/></li>)}</ul>;
    if (block.kind === 'table' && block.table) return <div className="cl-table-wrap" key={block.id} role="region" aria-label={block.text} tabIndex={0} title="表格支持左右方向键滚动" onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') event.stopPropagation(); }}><table><caption>{block.text}</caption>
      <thead><tr>{block.table.headers.map(header => <th key={header}>{header}</th>)}</tr></thead><tbody>{block.table.rows.map((cells, index) =>
        visible((block.atSentence ?? 0) + index) && <tr className="cl-board-item" key={index} {...cue(index)}>
          {cells.map((cell, column) => <td key={column}><CueText text={cell} spoken={spoken(index)}/></td>)}</tr>)}</tbody></table></div>;
    const panel = (children: React.ReactNode) => <div key={block.id} {...cue()}>{children}</div>;
    if (block.kind === 'image' && block.image) return panel(<ClassroomImage image={block.image} interactive={!print} onOpen={onExperiment}/>);
    if (block.kind === 'diagram' && block.diagram) return panel(<ClassroomFigure diagram={block.diagram} interactive={!print} onOpen={onExperiment}/>);
    if (block.kind === 'math' && block.math) return panel(<ClassroomMathFigureView figure={block.math} interactive={!print} onOpen={onExperiment}/>);
    if (block.kind === 'experiment' && block.experiment) return panel(<ChemistryExperiment key={[codeContext?.sessionId, step.id, block.id].join(':')}
      experiment={block.experiment} print={print} onInteract={onExperiment}/>);
    if (block.kind === 'code' && block.code) return print ? <pre className="cl-code-print" key={block.id}>{block.code}</pre> :
      panel(<CodeWorkbench key={[codeContext?.sessionId,step.id,block.id].join(':')} initialCode={block.code}
        context={codeContext?{...codeContext,stepId:step.id,blockId:block.id}:undefined} onInteract={onExperiment}/>);
    return <p className="cl-board-item" key={block.id} {...cue()}><CueText text={block.text} spoken={spoken()}/></p>;
  })}</>;
}
