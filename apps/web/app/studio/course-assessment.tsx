'use client';

import * as React from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import type { StudioCourse } from '@study-agent/contracts';
import type { AssessmentTarget } from '../student/assessment/studio';
import './course-assessment.css';

const AssessmentStudio = dynamic(() => import('../student/assessment/studio').then(module => module.AssessmentStudio), {
  ssr: false,
  loading: () => <p role="status">正在打开课程评测…</p>,
});

type CourseAssessmentContext = {
  open: (target: AssessmentTarget) => void;
  revision: number;
};
const CourseAssessment = React.createContext<CourseAssessmentContext | null>(null);

export function useCourseAssessment() { return React.useContext(CourseAssessment); }

export function CourseAssessmentProvider({ course, archived, onChanged, children }: {
  course: StudioCourse;
  archived?: boolean;
  onChanged?: () => Promise<void>;
  children: React.ReactNode;
}) {
  const [target, setTarget] = React.useState<AssessmentTarget | null>(null);
  const [revision, setRevision] = React.useState(0);
  const context = React.useMemo(() => ({ open: setTarget, revision }), [revision]);
  function close() {
    setTarget(null);
    setRevision(value => value + 1);
    void onChanged?.();
  }
  return <CourseAssessment.Provider value={context}>
    <div className="course-assessment-host" inert={target !== null}>{children}</div>
    {target && <AssessmentStudio embedded={{ studentId: course.studentId, subject: course.subject, target, onClose: close,
      course: archived ? undefined : course }} />}
  </CourseAssessment.Provider>;
}

export function CourseAssessmentLink({ target, href, children, className }: {
  target: AssessmentTarget;
  href: string;
  children: React.ReactNode;
  className?: string;
}) {
  const assessment = useCourseAssessment();
  return <Link className={className} href={href} onClick={event => {
    if (!assessment || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    assessment.open(target);
  }}>{children}</Link>;
}
