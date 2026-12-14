import type { SourceCourseView } from '@study-agent/contracts';
import type { SourceCoursePanel } from './course-tabs';

export function MissingCheckAction({course, panel, onSwitch}: {
  course: SourceCourseView;
  panel: 'baseline'|'checks';
  onSwitch: (panel: SourceCoursePanel)=>void;
}) {
  const check = panel === 'baseline' ? course.journey?.baselineCheck : course.journey?.unitCheck;
  if (course.status !== 'active' || check && check !== 'not_configured' && check.current) return null;
  const baseline = panel === 'baseline';
  return <div className="sc-loop-block sc-next-lesson">
    <p>{baseline ? '暂时没有可用的课前短测。可以先了解本课目标。' : '还没有独立核查题。可以先做随堂练习，练习结果会单独保留。'}
      {course.permissions.manage ? '也可以在下方准备题组。' : '如需新题，请联系课程创建者。'}</p>
    <button type="button" onClick={()=>onSwitch(baseline ? 'outline' : 'practices')}>{baseline?'查看单元目标':'查看随堂练习'}</button>
  </div>;
}
