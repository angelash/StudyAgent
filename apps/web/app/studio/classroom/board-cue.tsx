'use client';
import * as React from 'react';
import { classroomBoardPhrase } from '@study-agent/contracts';
import './board-cue.css';

/** Mark an exact span. Keep the complete note readable, including when motion is disabled. */
export function CueText({ text, spoken }: { text: string; spoken?: string }) {
  const phrase = React.useMemo(() => spoken && classroomBoardPhrase(text, spoken), [text, spoken]);
  if (!phrase) return <>{text}</>;
  const start = text.indexOf(phrase);
  return <>{text.slice(0, start)}<mark className="cl-cue-phrase" key={phrase}>{phrase}
    {Array.from(phrase).length <= 8 &&
      <svg aria-hidden="true" focusable="false" viewBox="0 0 100 30" preserveAspectRatio="none">
        <path pathLength="1" vectorEffect="non-scaling-stroke"
          d="M 80 4 C 47 -1 0 3 2 17 C 4 30 58 31 85 25 C 104 21 104 10 84 6 C 73 3 52 2 43 4" />
      </svg>}
  </mark>{text.slice(start + phrase.length)}</>;
}
