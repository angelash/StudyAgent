'use client';

import { LoginLink } from '../../../components/login-link';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { AnswerDraftState, GuidancePlanView, DiagnosticHypothesis, DiagnosticReport, KnowledgeAtom, LearningScope,
  AssessmentBlueprint, DiagnosticBlueprintView, DiagnosticRoutingDecision, DiagnosticStart, DiagnosticSession, TextbookTeachingPracticeOrigin,
  QuestionRenderPayload, ReviewTask, StudentAnswerPayload, StudioCourse, StudyTraceNode, Subject } from '@study-agent/contracts';
import { apiRequest, ApiRequestError, getAuthToken } from '../../../lib/api';
import { loadLearners } from '../../../lib/learners';
import { QuestionRenderer, createEmptyAnswerPayload } from '../../../components/question-renderer';
import { useAnswerDraft, recoverPendingAnswerSubmission } from '../../../lib/answer-draft';
import { AnswerDraftStatus } from '../../../components/answer-draft-status';
import './studio.css';
import '../today/today.css';
import { StudyNav } from '../../../components/study-nav';
import { LearningProgressSelector, ProgressSelection } from '../../../components/learning-progress-selector';
import { ReportHistory } from '../../../components/report-history';
import { ReportHighlights } from '../../../components/report-highlights';
import { ReportLinks, SourceReportLink } from '../../../components/report-links';
import { ReportAnalysisUpdate } from '../../../components/report-analysis-update';
import { GuidancePlanOperations } from '../../../components/guidance-plan-operations';
import { GuidanceManager, ReviewScheduleEditor } from '../../../components/guidance-manager';
import { RetentionReadinessSummary } from '../../../components/retention-evidence';
import { TeachingGuide } from '../../../components/teaching-guide';
import { useSessionUser } from '../../../lib/session-user';
import { AssistantWidget } from '../../../components/assistant-widget';
import { QuestionFaceView } from '../../../components/question-face-view';
import { answerInputConfiguration } from '@study-agent/contracts';
import { useGuidanceCreation } from '../../../lib/guidance-creation';
import { AssessmentBlueprintCard } from '../../../components/assessment-blueprint';
import { VerificationObservationReport } from '../../../components/verification-observations';
import { KnowledgeReportWorkspace } from '../../../components/knowledge-report-workspace';
import type { ReportPlanRead } from '../../../components/report-plan-path';
import { learningContextIssue, readLearningContext } from '../../../lib/learning-context';
import { ControlledContrastPlanner } from '../../../components/controlled-contrast-planner';
import { requestControlledCopyExit } from '../../../components/controlled-copy-exit';
import { readTeachingPracticeLocation, teachingPracticeCourseHref } from '../../../lib/teaching-practice-navigation';
import { WorkspaceDialog } from '../../studio/workspace-dialog';
import { upgradeCourseRevision } from '../../../lib/course-upgrade-copy';

type Child = { id: string; nickname: string; grade: number };
type Session = { id: string; status: 'in_progress' | 'paused' | 'completed' | 'aborted'; subject: Subject; scopeSnapshot: LearningScope;
  controlled?:{feedbackHeld:boolean;notice:string;evidencePurpose:'controlled_cause_observation'};
  revision: number; blueprint?: AssessmentBlueprint;
  paperReviewOrigin?: DiagnosticBlueprintView['paperReviewOrigin'];
  reportOrigin?: DiagnosticSession['reportOrigin'];
  teachingOrigin?: DiagnosticSession['teachingOrigin'];
  routing: { mode: 'adaptive'; currentItemId: string | null; notice: string; decisions?: DiagnosticRoutingDecision[] } | null;
  answeredCount: number; totalCount: number; startedAt: string;
  items: Array<{ id: string; atomId: string; questionId: string; dimension: string; atomName: string; answered: boolean; reason: string }> };
type Review = ReviewTask & { atomName: string; due: boolean };
type Retrospective = { fingerprint: string; reviewed: boolean; followupSessionIds: string[]; measurementContext?: { notice: string };
  comparisons: Array<{ atomId: string; atomName: string; outcome: string; note: string; retentionSamples: number }> };
const subjects: Array<[Subject, string]> = [['math', '数学'], ['chinese', '语文'], ['english', '英语'], ['chemistry', '化学']];
const outcomeNames: Record<string, string> = { awaiting_retest: '等待复测', different_definitions: '知识定义待核对，暂不比较', different_dimensions: '测量维度或量规不同', insufficient: '证据待补充', uncertain: '变化尚不确定', improved: '观察到改善', declined: '需要重新指导' };
const request = <T,>(path: string, body?: unknown, method = 'POST') => apiRequest<T>(path, body === undefined ? {} : { method, body: JSON.stringify(body) }, getAuthToken());
const previewStorageKey = (studentId: string, subject: string, origin?: TextbookTeachingPracticeOrigin, actorId?: string) => origin
  ? JSON.stringify(['study-teaching-blueprint-v1', actorId, studentId, subject, origin]) : `study-blueprint:${studentId}:${subject}`;

export type AssessmentTarget = { session: string } | { blueprint: string } | { review: string };
type EmbeddedAssessment = { studentId: string; subject: Subject; target: AssessmentTarget; onClose: () => void; course?: StudioCourse };

function readReportReturn(params: URLSearchParams) {
  const id = params.get('returnReport'), atomId = params.get('returnAtom');
  return id && id.length <= 180 ? { id, atomId: atomId && atomId.length <= 180 ? atomId : '' } : null;
}

export function AssessmentStudio({ reportOnly = false, embedded }: { reportOnly?: boolean; embedded?: EmbeddedAssessment } = {}) {
  const identity=useSessionUser();
  return <AssessmentWorkspace key={identity?identity.id+':'+identity.role:identity===undefined?'checking':'anonymous'}
    identity={identity} reportOnly={reportOnly} embedded={embedded} />;
}
function AssessmentWorkspace({identity,reportOnly,embedded}:{
  identity:ReturnType<typeof useSessionUser>;reportOnly:boolean;embedded?:EmbeddedAssessment;
}) {
  const router = useRouter();
  const [reportReturn, setReportReturn] = React.useState<ReturnType<typeof readReportReturn>>(null);
  const returnReport = reportReturn?.id, returnAtom = reportReturn?.atomId;
  React.useEffect(() => {
    if (!embedded) setReportReturn(readReportReturn(new URLSearchParams(window.location.search)));
  }, [Boolean(embedded)]);
  const [teachingLocation, setTeachingLocation] = React.useState<ReturnType<typeof readTeachingPracticeLocation> | null>(null);
  const studentMode = identity?.role === 'student';
  const [confirmedScope, setConfirmedScope] = React.useState<LearningScope | null>(null);
  const [controlledTarget,setControlledTarget]=React.useState('');
  const [children, setChildren] = React.useState<Child[]>([]), [studentId, setStudentId] = React.useState('');
  const [subject, setSubject] = React.useState<Subject>('math'), [grade, setGrade] = React.useState(3), [term, setTerm] = React.useState<'upper' | 'lower'>('upper');
  const [nickname, setNickname] = React.useState(''), [textbookVersion, setTextbookVersion] = React.useState('按已学知识点确认');
  const [progress, setProgress] = React.useState<ProgressSelection>({ bookId: '', mode: 'knowledge', lessonIds: [] });
  const [atoms, setAtoms] = React.useState<KnowledgeAtom[]>([]), [learned, setLearned] = React.useState<string[]>([]);
  const [minutes, setMinutes] = React.useState(15), [maxItems, setMaxItems] = React.useState(12);
  const [adaptive, setAdaptive] = React.useState(true), [includePrerequisites, setIncludePrerequisites] = React.useState(true);
  const [intent, setIntent] = React.useState<DiagnosticStart['intent']>('baseline'), [assessmentTargets, setAssessmentTargets] = React.useState<string[]>([]);
  const [blueprint, setBlueprint] = React.useState<DiagnosticBlueprintView | null>(null);
  const [sessions, setSessions] = React.useState<Session[]>([]), [session, setSession] = React.useState<Session | null>(null);
  const [payload, setPayload] = React.useState<QuestionRenderPayload | null>(null), draft = useAnswerDraft(), answer = draft.answer;
  const [answerReadRevision, setAnswerReadRevision] = React.useState(0);
  const [mediaPending, setMediaPending] = React.useState(false);
  const [resourceBlocked, setResourceBlocked] = React.useState(false);
  const [report, setReport] = React.useState<DiagnosticReport | null>(null), [plan, setPlan] = React.useState<GuidancePlanView | null>(null);
  const [analysisNeedsUpdate, setAnalysisNeedsUpdate] = React.useState(true);
  const [reviews, setReviews] = React.useState<Review[]>([]), [retrospective, setRetrospective] = React.useState<Retrospective | null>(null);
  const [screen, setScreen] = React.useState<'setup' | 'preview' | 'assessment' | 'report' | 'plan'>('setup');
  const [busy, setBusy] = React.useState(false), [loading, setLoading] = React.useState(true), [error, setError] = React.useState('');
  const [loggedIn, setLoggedIn] = React.useState(false), [hint, setHint] = React.useState(''), [saved, setSaved] = React.useState('');
  const [reportPlans, setReportPlans] = React.useState<GuidancePlanView[]>([]);
  const [reportPlanRead, setReportPlanRead] = React.useState<ReportPlanRead>({ ownerId: '', studentId: '', subject: '', phase: 'loading' });
  const [planReadRevision, setPlanReadRevision] = React.useState(0);
  const [retrospectiveNote, setRetrospectiveNote] = React.useState('');
  const [endOpen, setEndOpen] = React.useState(false), [endReason, setEndReason] = React.useState('');
  const previewRequest = React.useRef({ signature: '', key: '' }), stateRequest = React.useRef({ signature: '', key: '' });
  const sessionReadGeneration = React.useRef(0);
  React.useEffect(() => () => { sessionReadGeneration.current++; }, []);
  const atomDeepLinkDone = React.useRef(false);
  const [locatedItem, setLocatedItem] = React.useState<{ id: string; payload: QuestionRenderPayload } | null>(null);
  const planCreation=useGuidanceCreation(!studentMode?identity?.id??'':'',studentId,report?.sessionId??'',report?.version??1,screen==='report',value=>visitPlan(value));
  const current = session?.routing ? session.items.find(item => item.id === session.routing!.currentItemId && !item.answered) : session?.items.find((item) => !item.answered);
  const studentOnly = Boolean(session?.controlled || session?.teachingOrigin);
  const answerReady = !!payload && !!answer && draft.matches('diagnostic', session?.id ?? '', current?.id ?? '');
  const canAnswer = answerReady && payload ? (!studentOnly||studentMode)&&answerInputConfiguration(payload.answerSchema).supported && payload.inputAvailability?.supported !== false && !mediaPending && !resourceBlocked && !draft.pendingSubmission && draft.phase !== 'conflict' : false;
  const currentGroup = session?.routing ? `第 ${Math.floor(session.answeredCount / (session.blueprint?.groupSize ?? 3)) + 1} 小组` :
    session?.blueprint?.groups.find(group => group.itemIds.includes(current?.id ?? ''))?.title ?? `第 ${Math.floor((session?.answeredCount ?? 0) / 4) + 1} 小组`;
  const child = children.find((item) => item.id === studentId);
  const subjectName = subjects.find(([key]) => key === subject)?.[1];
  const assessmentScroll = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    if (embedded) assessmentScroll.current?.scrollTo({ top: 0, behavior: 'instant' });
    else window.scrollTo({ top: 0, behavior: 'instant' });
  }, [Boolean(embedded), screen, current?.id]);

  function replaceAssessmentSearch(params: URLSearchParams) {
    if (!embedded) window.history.replaceState({}, '', '?' + params.toString());
  }
  function reportAccessLost() {
    if (embedded) embedded.onClose();
    else window.location.replace('/learn?subject=' + encodeURIComponent(report?.subject ?? subject));
  }
  function closeAssessment() {
    if (!embedded || busy) return;
    requestControlledCopyExit(() => { void execute(async () => {
      if (!answerReady || await draft.prepareToLeave()) embedded.onClose();
    }); });
  }
  function visitPlan(value: GuidancePlanView) {
    if (embedded) { setPlan(value); setScreen('plan'); return; }
    router.push('/studio/tasks?' + new URLSearchParams({ studentId: value.studentId, subject: value.subject, view: 'plan', planId: value.id, returnReport: report?.sessionId ?? value.baselineSessionId }));
  }
  function reportLocation(id: string, selectedStudent = studentId, selectedSubject = subject) {
    const params = new URLSearchParams({ studentId: selectedStudent, subject: selectedSubject, session: id });
    const previous = new URLSearchParams(window.location.search);
    for (const key of ['item', 'reportAtom', 'reportVersion']) if (previous.get('session') === id && previous.get(key)) params.set(key, previous.get(key)!);
    const source = reportReturn ?? readReportReturn(previous);
    if (source?.id === id && source.atomId) params.set('reportAtom', source.atomId);
    else if (source && source.id !== id) {
      params.set('returnReport', source.id);
      if (source.atomId) params.set('returnAtom', source.atomId);
    }
    return '/studio/reports?' + params;
  }

  function traceLessonHref(node: StudyTraceNode) {
    const course = embedded?.course;
    if (!course || !report || course.status === 'draft') return;
    const matches = course.units.flatMap(unit => unit.lessons.filter(lesson => lesson.kind === 'learn' &&
      ((lesson.atomId === node.id && lesson.teaching?.atomVersion === node.version && lesson.teaching.teaching.reviewStatus === 'approved') ||
        lesson.textbookTeaching?.targets.some(target => target.atomId === node.id && target.version === node.version))));
    if (matches.length !== 1) return;
    return '/studio/classroom?' + new URLSearchParams({ studioCourseId: course.id, courseRevision: String(upgradeCourseRevision(course)),
      lesson: matches[0].id, returnReport: report.sessionId, returnAtom: node.id });
  }

  async function execute(fn: () => Promise<void>) {
    setBusy(true); setError('');
    try { await fn(); } catch (caught) { setError(caught instanceof Error ? caught.message : '操作暂未完成，请重试'); }
    finally { setBusy(false); }
  }
  async function openSession(next: Session, recover = true, requestedItemId: string | null = null) {
    if (embedded && (next.scopeSnapshot.studentId !== embedded.studentId || next.subject !== embedded.subject)) {
      throw new Error('评测与课程的学习档案或学科不一致。');
    }
    const generation = ++sessionReadGeneration.current;
    if (recover && !reportOnly) await recoverPendingAnswerSubmission('diagnostic', next.id);
    if (generation !== sessionReadGeneration.current) return;
    next = await request<Session>(`/diagnostics/sessions/${next.id}`);
    if (generation !== sessionReadGeneration.current) return;
    if (reportOnly && !['completed', 'aborted'].includes(next.status)) throw new Error('这组测评尚未形成报告，请从知识诊断继续原作答。');
    if (!embedded && !reportOnly && ['completed', 'aborted'].includes(next.status)) { router.replace(reportLocation(next.id, next.scopeSnapshot.studentId, next.subject)); return; }
    if (!reportOnly && window.location.pathname === '/studio/tasks') { const params = new URLSearchParams({ studentId: next.scopeSnapshot.studentId, subject: next.subject, session: next.id });if (returnReport) params.set('returnReport', returnReport);router.push('/studio/assessment?' + params);return; }
    if (!recover) draft.confirmed();
    setStudentId(next.scopeSnapshot.studentId); setSubject(next.subject); setGrade(next.scopeSnapshot.grade); setTerm(next.scopeSnapshot.term);
    draft.reset(); setAnswerReadRevision(value => value + 1); setSession(next); setReport(null); setPayload(null); setHint(''); setBlueprint(null); setEndOpen(false); setLocatedItem(null);
    setSessions(rows => [next, ...rows.filter(row => row.id !== next.id)].sort((a, b) => b.startedAt.localeCompare(a.startedAt)));
    try {
      if (!embedded) sessionStorage.removeItem(previewStorageKey(next.scopeSnapshot.studentId, next.subject, next.teachingOrigin, identity?.id));
    } catch { /* Storage is optional; the server remains authoritative. */ }
    const location = new URLSearchParams({ studentId: next.scopeSnapshot.studentId, subject: next.subject, session: next.id });
    const previous = new URLSearchParams(window.location.search), reportAtom = previous.get('reportAtom');
    const source = reportReturn ?? readReportReturn(previous);
    if (!embedded && source) {
      location.set('returnReport', source.id);
      if (source.atomId) location.set('returnAtom', source.atomId);
    }
    if (['completed', 'aborted'].includes(next.status) && previous.get('session') === next.id && reportAtom && reportAtom.length <= 180) location.set('reportAtom', reportAtom);
    if (previous.get('session') === next.id && /^\d{1,9}$/.test(previous.get('reportVersion') ?? '')) location.set('reportVersion', previous.get('reportVersion')!);
    replaceAssessmentSearch(location);
    if (['completed', 'aborted'].includes(next.status)) { const savedReport = await request<DiagnosticReport>(`/diagnostics/sessions/${next.id}/report`); if (generation !== sessionReadGeneration.current) return; setReport(savedReport); setScreen('report'); }
    else setScreen('assessment');
    if (generation !== sessionReadGeneration.current || !requestedItemId) return;
    const target = next.items.find(item => item.id === requestedItemId);
    const activeItem = next.routing ? next.routing.currentItemId : next.items.find(item => !item.answered)?.id;
    if (!target || !target.answered && target.id !== activeItem) {
      setError('这道题尚未开放或不属于原评测，请按当前核查顺序继续。'); return;
    }
    if (target.answered) {
      const original = await request<{ payload: QuestionRenderPayload }>(`/diagnostics/sessions/${next.id}/items/${encodeURIComponent(target.id)}`);
      if (generation !== sessionReadGeneration.current) return;
      setLocatedItem({ id: target.id, payload: original.payload });
    }
    location.set('item', target.id); replaceAssessmentSearch(location);
  }

  React.useEffect(() => {
    // The identity boundary remounts this workspace when checking settles. Do
    // not rewrite an inaccessible deep link in the temporary checking mount.
    if (!identity) {
      if (identity === null) { setLoading(false); setLoggedIn(false); }
      return;
    }
    let alive = true;
    (async () => {
      try {
        if (embedded) {
          const list = await loadLearners();
          if (!alive) return;
          const { studentId, subject, target } = embedded;
          if (!list.some(child => child.id === studentId)) throw new Error('无法访问课程的学习档案。');
          setLoggedIn(true); setChildren(list); setStudentId(studentId); setSubject(subject); atomDeepLinkDone.current = true;
          if ('session' in target) {
            const restored = await request<Session>(`/diagnostics/sessions/${encodeURIComponent(target.session)}`);
            if (alive) await openSession(restored);
          } else if ('blueprint' in target) {
            const restored = await request<DiagnosticBlueprintView>(`/diagnostics/blueprints/${encodeURIComponent(target.blueprint)}`);
            if (!alive) return;
            if (restored.studentId !== studentId || restored.scopeSnapshot.subject !== subject) throw new Error('评测与课程的学习档案或学科不一致。');
            setBlueprint(restored); setIntent(restored.blueprint.intent); setScreen('preview');
          } else {
            await showBlueprint({ studentId, subject, intent: 'retest', includePrerequisites: false, reviewTaskId: target.review }, target.review);
          }
          return;
        }
        const issue=learningContextIssue(window.location.search);if(issue)throw new Error(issue);
        if (identity && readLearningContext(identity.id, window.location.search).audience === 'self') throw new Error('知识诊断与儿童报告需要选择孩子档案，请返回工作台选择学习对象。');
        const list = await loadLearners();
        if (!alive) return;
        setLoggedIn(true); setChildren(list);
        const params = new URLSearchParams(window.location.search), requested = params.get('studentId')??params.get('student');
        const teaching = readTeachingPracticeLocation(window.location.search); setTeachingLocation(teaching);
        const requestedSubject = params.get('subject');
        if (subjects.some(([key]) => key === requestedSubject)) setSubject(requestedSubject as Subject);
        const selected = list.find((item) => item.id === requested) ?? list[0];
        if (requested && !list.some(item => item.id === requested)) {
          // Never interpret an old family's deep link as a request to open this family's latest plan.
          const safe = new URLSearchParams(); if (selected) safe.set('studentId', selected.id);
          if (subjects.some(([key]) => key === requestedSubject)) safe.set('subject', requestedSubject!);
          window.history.replaceState({}, '', '?' + safe.toString());
          setError('无法访问链接中的孩子，已返回当前账号的学习进度。'); setScreen('setup');
          if (selected) { setStudentId(selected.id); setGrade(selected.grade); } return;
        }
        if (selected) { setStudentId(selected.id); setGrade(selected.grade); }
        const sessionId = params.get('session');
        if (sessionId && selected) {
          const restored = await request<Session>(`/diagnostics/sessions/${encodeURIComponent(sessionId)}`);
          if (!alive) return;
          if (requested && restored.scopeSnapshot.studentId !== requested || requestedSubject && restored.subject !== requestedSubject) throw new Error('原测评与链接中的学习档案或学科不一致，请从报告列表重新选择。');
          setSubject(restored.subject); await openSession(restored, true, params.get('item'));
        } else if (selected) {
          const selectedSubject = subjects.some(([key]) => key === requestedSubject) ? requestedSubject! : 'math';
          const previewId = params.get('blueprint');
          let pending: string | null = null;
          if (teaching.kind === 'invalid') throw new Error(teaching.message);
          try { pending = !previewId ? sessionStorage.getItem(previewStorageKey(selected.id, selectedSubject, teaching.kind === 'teaching' ? teaching.origin : undefined, identity?.id)) : null; }
          catch { /* A disabled browser store must not prevent loading the learning record. */ }
          if (previewId || pending) {
            const restored = previewId ? await request<DiagnosticBlueprintView>(`/diagnostics/blueprints/${encodeURIComponent(previewId)}`)
              : await request<DiagnosticBlueprintView>('/diagnostics/blueprints', JSON.parse(pending!));
            if (!alive) return;
            setStudentId(restored.studentId); setSubject(restored.scopeSnapshot.subject); setBlueprint(restored); setIntent(restored.blueprint.intent); setScreen('preview');
          }
        }
      } catch (caught) { if (alive) setError(caught instanceof Error ? caught.message : '请先登录'); }
      finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
  }, []);

  React.useEffect(() => {
    if (!studentId) return;
    let alive = true;
    setReportPlans([]); setReportPlanRead({ ownerId: identity?.id ?? '', studentId, subject, phase: 'loading' });
    Promise.all([request<LearningScope | null>(`/students/${studentId}/learning-scope?subject=${subject}`),
      request<Session[]>(`/diagnostics/sessions?studentId=${studentId}&subject=${subject}`),
      request<GuidancePlanView[]>(`/diagnostics/students/${studentId}/plans?subject=${subject}`)])
      .then(([scope, history, plans]) => {
        if (!alive) return;
        setReportPlans(plans); setReportPlanRead({ ownerId: identity?.id ?? '', studentId, subject, phase: 'ready' });
        setConfirmedScope(scope);
        if (scope) { setGrade(scope.grade); setTerm(scope.term); setLearned(scope.learnedAtomIds); setMinutes(scope.minutesPerSession); setTextbookVersion(scope.textbookVersion);
          setProgress({ bookId: scope.textbookVolumeId ?? '', mode: scope.progressMode ?? 'knowledge', lessonIds: scope.selectedLessonIds ?? [] }); }
        else { setLearned([]); setProgress({ bookId: '', mode: 'knowledge', lessonIds: [] }); setGrade(children.find((item) => item.id === studentId)?.grade ?? 3); }
        const requestedPlan = embedded ? null : new URLSearchParams(window.location.search).get('planId');
        if (requestedPlan && !plans.some(p => p.id === requestedPlan)) {
          const safe = new URLSearchParams({ studentId, subject }); window.history.replaceState({}, '', '?' + safe.toString());
          setSessions(history); setPlan(null); setRetrospective(null); setScreen('setup'); setError('链接中的指导计划不属于当前孩子，已返回学习进度。'); return;
        }
        setSessions(history); setPlan(plans.find(p => p.id === requestedPlan) ?? plans[0] ?? null); setRetrospective(null);
        if (!embedded && new URLSearchParams(window.location.search).get('view') === 'plan' && plans[0]) setScreen('plan');
      }).catch((caught) => { if (!alive) return; if (caught instanceof ApiRequestError && [401, 403].includes(caught.status)) { reportAccessLost(); return; } setReportPlanRead({ ownerId: identity?.id ?? '', studentId, subject, phase: 'error' }); setError(caught.message); });
    return () => { alive = false; };
  }, [studentId, subject, children, planReadRevision, identity?.id, Boolean(embedded)]);

  React.useEffect(() => {
    let alive = true; setReviews([]);
    if (plan) request<Review[]>(`/diagnostics/plans/${plan.id}/reviews`).then(items => { if (alive) setReviews(items); })
      .catch(caught => { if (alive) setError(caught.message); });
    return () => { alive = false; };
  }, [plan?.id, plan?.revision, screen]);

  React.useEffect(() => {
    if (!loggedIn) return;
    let alive = true;
    request<KnowledgeAtom[]>(`/diagnostics/curriculum?subject=${subject}&grade=${grade}&term=${term}`)
      .then((items) => { if (alive) setAtoms(items); }).catch((caught) => { if (alive) setError(caught.message); });
    return () => { alive = false; };
  }, [loggedIn, grade, term, subject]);

  React.useEffect(() => {
    if (atomDeepLinkDone.current || loading || !teachingLocation || !confirmedScope || !atoms.length || session || blueprint) return;
    if (teachingLocation.kind !== 'none') {
      atomDeepLinkDone.current = true;
      if (teachingLocation.kind === 'invalid') { setError(teachingLocation.message); return; }
      setIntent('unit'); setMaxItems(20); setAdaptive(false); setIncludePrerequisites(false);
      void execute(() => showBlueprint({ studentId: confirmedScope.studentId, subject: confirmedScope.subject, intent: 'unit', maxItems: 20,
        includePrerequisites: false, adaptive: false, teachingOrigin: teachingLocation.origin }, confirmedScope.id)); return;
    }
    const atomId = new URLSearchParams(window.location.search).get('atom');
    if (!atomId) { atomDeepLinkDone.current = true; return; }
    if (!confirmedScope.learnedAtomIds.includes(atomId) || !atoms.some(atom => atom.id === atomId)) {
      setError('计划中的知识点已不在当前确认范围内，请先复核学习进度'); atomDeepLinkDone.current = true; return;
    }
    atomDeepLinkDone.current = true; setIntent('micro'); setMaxItems(4); setAdaptive(true); setAssessmentTargets([atomId]);
    void execute(() => showBlueprint({ studentId: confirmedScope.studentId, subject: confirmedScope.subject, intent: 'micro',
      maxItems: 4, includePrerequisites: true, adaptive: true, targetAtomIds: [atomId] }, confirmedScope.id));
  }, [confirmedScope, atoms, session, blueprint, loading, teachingLocation]);

  React.useEffect(() => {
    if (!session || session.status !== 'in_progress' || !current) return;
    let alive = true;
    draft.reset(); setPayload(null); setHint(''); setSaved('');
    const path = `/diagnostics/sessions/${session.id}/items/${encodeURIComponent(current.id)}`;
    request<{ payload: QuestionRenderPayload; draft: StudentAnswerPayload | null; draftState: AnswerDraftState }>(path)
      .then((result) => {
        if (!alive) return;
        setPayload(result.payload); draft.open({ kind: 'diagnostic', sessionId: session.id, itemId: current.id, path,
          responsesPath: `/diagnostics/sessions/${session.id}/responses`, state: result.draftState }, result.draft ?? createEmptyAnswerPayload(result.payload));
      }).catch((caught) => { if (alive) setError(caught.message); });
    return () => { alive = false; };
  }, [session?.id, session?.status, current?.id, answerReadRevision]);

  function changeAnswer(next: StudentAnswerPayload) {
    draft.change(next);
  }

  async function createChild() {
    await execute(async () => {
      const created = await request<{ profile: Child }>('/students', { nickname, grade, preferredSessionMinutes: minutes,
        defaultVersionMap: { math: 'common', chinese: 'common', english: 'common' } });
      setChildren((items) => [...items, created.profile]); setStudentId(created.profile.id); setNickname('');
    });
  }
  async function startAssessment() {
    await execute(async () => {
      const allowed = new Set(atoms.map((atom) => atom.id));
      const ids = progress.mode === 'textbook' ? learned : learned.filter((id) => allowed.has(id));
      if (!ids.length) throw new Error('请先勾选孩子已经学习的知识点');
      const proposedScope = { subject, grade, term, textbookVolumeId: progress.bookId || null, textbookVersion,
        progressMode: progress.mode, selectedLessonIds: progress.mode === 'textbook' ? progress.lessonIds : [],
        learnedAtomIds: ids, currentAtomId: ids.at(-1), minutesPerSession: minutes };
      if (studentMode) {
        await request(`/students/${studentId}/progress-proposals`, { scope: proposedScope, baseScopeVersion: confirmedScope?.version ?? 0, requestKey: crypto.randomUUID() });
        setSaved('已把你的进度告诉家长。确认前继续使用原来的学习范围。'); return;
      }
      const unchanged = confirmedScope && Object.entries(proposedScope).every(([key, value]) => JSON.stringify(value) === JSON.stringify(confirmedScope[key as keyof LearningScope]));
      const scope = unchanged ? confirmedScope : await request<LearningScope>(`/students/${studentId}/learning-scope`, proposedScope, 'PUT');
      setConfirmedScope(scope); await prepareBlueprint(scope!);
    });
  }
  async function prepareBlueprint(scope: LearningScope) {
    const targets = assessmentTargets.filter(id => scope.learnedAtomIds.includes(id));
    if (intent === 'unit' && !targets.length) throw new Error('请先选择本单元要观察的知识点');
    const command: DiagnosticStart = { studentId: scope.studentId, subject: scope.subject, intent, maxItems, includePrerequisites,
      ...(['unit', 'micro'].includes(intent) && targets.length ? { targetAtomIds: targets } : {}) };
    await showBlueprint(command, scope.id);
  }
  async function showBlueprint(command: DiagnosticStart, context: string, reportAtom?: string) {
    const configured = { ...command, adaptive: command.intent === 'retest' || command.teachingOrigin ? false : command.adaptive ?? adaptive };
    const signature = JSON.stringify([context, configured]);
    if (previewRequest.current.signature !== signature) previewRequest.current = { signature, key: crypto.randomUUID() };
    const body = { ...configured, requestKey: previewRequest.current.key };
    try { if (!embedded) {
      const key = previewStorageKey(command.studentId, command.subject, command.teachingOrigin, identity?.id), text = JSON.stringify(body); sessionStorage.setItem(key, text);
      if (command.teachingOrigin && sessionStorage.getItem(key) !== text) throw new Error();
    } } catch { if (command.teachingOrigin) throw new Error('本机暂时无法保留这份完整的原检查请求，请保持当前课程入口，恢复浏览器存储后重试。'); }
    const next = await request<DiagnosticBlueprintView>('/diagnostics/blueprints', body);
    const params = new URLSearchParams({ studentId: command.studentId, subject: command.subject, blueprint: next.id });
    const source = report && (reportOnly || reportAtom) ? { id: report.sessionId, atomId: reportAtom ?? '' } : reportReturn;
    if (source) {
      params.set('returnReport', source.id);
      if (source.atomId) params.set('returnAtom', source.atomId);
    }
    if (reportOnly || window.location.pathname === '/studio/tasks') { router.push('/studio/assessment?' + params);return; }
    setBlueprint(next); setScreen('preview');
    if (!embedded) setReportReturn(source);
    replaceAssessmentSearch(params);
  }
  async function leaveBlueprint() {
    if (embedded && screen === 'preview' && report) { setBlueprint(null); setScreen('report'); return; }
    if (embedded) { closeAssessment(); return; }
    if (reportOnly || window.location.pathname === '/studio/tasks') { router.push('/studio/assessment?' + new URLSearchParams({ studentId, subject }));return; }
    if (screen === 'assessment' && answerReady && !await draft.prepareToLeave()) return;
    sessionReadGeneration.current++;
    draft.reset();
    previewRequest.current = { signature: '', key: '' }; setBlueprint(null); setLocatedItem(null); setScreen('setup');
    if (intent === 'verification' || intent === 'retest') { setIntent('baseline'); setMaxItems(12); }
    try { sessionStorage.removeItem(previewStorageKey(studentId, subject, blueprint?.teachingOrigin, identity?.id)); } catch { /* No local state is required. */ }
    const params = new URLSearchParams({ studentId, subject });
    if (returnReport) params.set('returnReport', returnReport);
    if (returnAtom) params.set('returnAtom', returnAtom);
    window.history.replaceState({}, '', '?' + params);
  }
  async function changeSessionState(action: 'pause' | 'resume' | 'abort') {
    if (!session) return;
    await execute(async () => {
      const reason = action === 'abort' ? endReason : action === 'pause' ? '暂时休息，保留原题组和已经写出的思路。' : '休息结束，按原范围与原题组继续独立作答。';
      const signature = JSON.stringify([session.id, session.revision, action, reason]);
      if (stateRequest.current.signature !== signature) {
        if (session.status === 'in_progress' && current && answer && (!studentOnly || studentMode)) await draft.flush();
        stateRequest.current = { signature, key: crypto.randomUUID() };
      }
      const next = await request<Session>(`/diagnostics/sessions/${session.id}/state`, { action, expectedRevision: session.revision,
        requestKey: stateRequest.current.key, reason });
      setSession(next); setEndOpen(false); setSessions(rows => rows.map(row => row.id === next.id ? next : row));
      if (action === 'abort') {
        if (embedded) await openSession(next, false);
        else router.replace(reportLocation(session.id));
      }
    });
  }
  async function respond(disposition: 'answered' | 'dont_know' | 'skip') {
    if (!session || !current || !answerReady) return;
    if(studentOnly&&!studentMode){setError(session.teachingOrigin?'本课独立检查请由孩子本人通过学习码作答。':'这组成对任务请由孩子本人通过学习码作答。');return;}
    const epoch = draft.epoch;
    await execute(async () => {
      await draft.submit(disposition);
      const next = await request<Session>(`/diagnostics/sessions/${session.id}`);
      if (!draft.isCurrent(epoch)) return;
      draft.confirmed();
      setSession(next);
      if (next.answeredCount === next.totalCount) await completeSession(next.id);
    });
  }
  async function completeSession(id: string) {
    await request<DiagnosticReport>(`/diagnostics/sessions/${id}/complete`, {});
    if (embedded && session) await openSession(session, false);
    else router.replace(reportLocation(id));
  }
  async function verify(hypothesis?: DiagnosticHypothesis, atomId?: string, reportAtom?: string) {
    const originalPlan = screen === 'plan' ? plan : null;
    await execute(async () => {
      const baseline = originalPlan ? await request<Session>(`/diagnostics/sessions/${encodeURIComponent(originalPlan.baselineSessionId)}`) : null;
      const targeted = !!reportAtom && !hypothesis;
      const targetAtomId = hypothesis?.atomId ?? atomId;
      const reportOrigin = screen === 'report' && report?.version && targetAtomId
        ? { sessionId: report.sessionId, version: report.version, atomId: reportAtom ?? targetAtomId, targetAtomId } : undefined;
      await showBlueprint({ studentId, subject, intent: 'verification', maxItems: targeted ? 6 : 8,
        ...(reportOrigin ? { reportOrigin } : {}),
        includePrerequisites: !targeted && !baseline?.teachingOrigin,
        ...(targeted ? { adaptive: false } : {}),
        ...(originalPlan ? { planId: originalPlan.id } : {}),
        ...(baseline?.teachingOrigin ? { teachingOrigin: baseline.teachingOrigin } : {}),
        ...(hypothesis ? { hypothesisId: hypothesis.id } : { targetAtomIds: atomId ? [atomId] : learned }) },
        originalPlan?.id ?? report?.sessionId ?? 'verification', reportOrigin?.atomId ?? reportAtom);
    });
  }
  async function reviewTask(review: Review) {
    await execute(async () => {
      if (review.sessionId) await openSession(await request<Session>(`/diagnostics/sessions/${encodeURIComponent(review.sessionId)}`));
      else await showBlueprint({ studentId, subject, intent: 'retest', includePrerequisites: false, reviewTaskId: review.id }, review.id);
    });
  }
  async function updatePlan(status: 'active' | 'paused' | 'completed') {
    if (!plan) return;
    await execute(async () => {
      setPlan(await request<GuidancePlanView>(`/diagnostics/plans/${plan.id}`, { status, expectedRevision: plan.revision ?? 1, requestKey: crypto.randomUUID() }, 'PATCH'));
      setReviews(await request<Review[]>(`/diagnostics/plans/${plan.id}/reviews`));
    });
  }

  const paperReviewOrigin = blueprint?.paperReviewOrigin ?? session?.paperReviewOrigin;
  if (reportOnly && !report) return <main className="learning-studio"><StudyNav current="reports" context={{ studentId: studentId || undefined, subject }} /><section className="workspace-page"><h1>原测评报告</h1>{loading ? <p role="status">正在读取原会话和报告…</p> : <p role={error ? 'alert' : 'status'}>{error || '还没有可读取的报告。'}</p>}<Link className="workspace-button" href={'/studio/reports?' + new URLSearchParams({ studentId, subject })}>返回报告列表</Link></section></main>;
  const content = <>
    {!embedded && <StudyNav current={reportOnly || screen === 'report' ? 'reports' : screen === 'plan' ? 'today' : 'assessment'}
      context={{ studentId: studentId || undefined, subject }} />}
    <div className="studio-layout" data-report={screen === 'report'}><header className="workspace-page-heading"><h1>{screen==='report'?'学习报告':screen==='plan'?'指导计划':'知识诊断'}</h1></header>
      {(session?.teachingOrigin||blueprint?.teachingOrigin||teachingLocation?.kind==='teaching')&&<div className="workspace-page-controls"><Link className="workspace-button" href={teachingPracticeCourseHref((session?.teachingOrigin??blueprint?.teachingOrigin??(teachingLocation?.kind==='teaching'?teachingLocation.origin:undefined))!,studentId,subject)}>返回原课程</Link></div>}
      {(reportOnly || returnReport) && <div className="workspace-page-controls">{reportOnly && <Link className="workspace-button" href={'/studio/reports?' + new URLSearchParams({ studentId, subject })}>返回报告列表</Link>}{returnReport && <Link className="workspace-button" href={reportLocation(returnReport)}>返回来源报告</Link>}</div>}
      <aside className="studio-rail"><span className="studio-eyebrow">LEARNING / INSIGHT</span><h1>把知识<br /><em>学扎实。</em></h1>
        <p>从学到了哪里开始，找到卡住的那一步，再用新题看看是否真的掌握。</p>
        <ol className="studio-steps">{[['setup', '确认学习进度'], ['assessment', '完成一组评测'], ['report', '看懂知识与原因'], ['plan', '指导、复测与复盘']].map(([key, title], index) =>
          <li key={key} data-active={screen === key || screen === 'preview' && key === 'setup'}><span>{String(index + 1).padStart(2, '0')}</span>{title}</li>)}</ol>
        {child && <div className="studio-child"><span className="studio-avatar">{child.nickname.slice(0, 1)}</span><div><strong>{child.nickname}</strong><small>{grade}年级 · {subjectName}</small></div></div>}
        {screen !== 'setup' && <button className="studio-text-button" disabled={busy} onClick={leaveBlueprint}>返回学习进度与历史</button>}
      </aside>
      <section className="studio-main" aria-busy={busy || loading}>
        {error && <div role="alert" className="studio-error">{error}<button aria-label="收起提示" onClick={() => setError('')}>×</button></div>}
        {teachingLocation?.kind==='teaching'&&screen==='setup'&&confirmedScope&&<section className="studio-card" aria-label="原课时独立检查"><h2>本课独立检查</h2><p>先核对原课全部目标、准确教学版本与本次题组；其余内容继续保留待核查。</p><button className="studio-primary" disabled={busy||loading} onClick={()=>void execute(()=>showBlueprint({studentId:confirmedScope.studentId,subject:confirmedScope.subject,intent:'unit',maxItems:20,includePrerequisites:false,adaptive:false,teachingOrigin:teachingLocation.origin},confirmedScope.id))}>重新核对本课题组</button></section>}
        {paperReviewOrigin && <section className="studio-card" aria-label="独立新题的原卷来源"><p>这组新题用于独立核对已学知识。原题再练、自我反思与本组证据分别保留。</p><a className="studio-secondary" href={'/library/practice/review?' + new URLSearchParams({ session: paperReviewOrigin.sessionId, item: paperReviewOrigin.itemId })}>返回原首答与反思 ↗</a></section>}
        {loading ? <div className="studio-empty">正在取回你的学习记录…</div> : !loggedIn ? <div className="studio-empty"><h2>从孩子的学习档案开始</h2><p>登录后即可保存进度、评测与指导计划。</p><LoginLink className="studio-primary">登录或创建家长账号</LoginLink></div> : <>
          {screen === 'setup' && !embedded && <>
            <div className="studio-section-head"><span className="studio-eyebrow">01 / 学习起点</span><h2>先告诉我们，学到哪里了。</h2><p>只测已学内容。还没有测到的知识点，会保留为未知。</p></div>
            <div className="studio-config">
              {children.length > 0 ? <label>孩子<select value={studentId} onChange={(event) => { const next=event.target.value;requestControlledCopyExit(()=>{setStudentId(next);setSession(null);setReport(null);}); }}>
                {children.map((item) => <option key={item.id} value={item.id}>{item.nickname}</option>)}</select></label> : <label>孩子的昵称<input value={nickname} onChange={(event) => setNickname(event.target.value)} placeholder="例如：小禾" maxLength={50} /></label>}
              <label>当前年级<select value={grade} onChange={(event) => { setGrade(Number(event.target.value)); setProgress({ bookId: '', mode: 'knowledge', lessonIds: [] }); setLearned([]); }}>{(subject === 'chemistry' ? [9] : [1, 2, 3, 4, 5, 6]).map((value) => <option key={value} value={value}>{value}年级</option>)}</select></label>
              <label>学期<select value={term} onChange={(event) => { setTerm(event.target.value as 'upper' | 'lower'); setProgress({ bookId: '', mode: 'knowledge', lessonIds: [] }); setLearned([]); }}><option value="upper">上学期</option><option value="lower">下学期</option></select></label>
              <label>每次时间<select value={minutes} onChange={(event) => setMinutes(Number(event.target.value))}>{[5, 10, 15, 20, 30].map((value) => <option key={value} value={value}>{value}分钟</option>)}</select></label>
            </div>
            {!children.length ? <button className="studio-primary" disabled={busy || !nickname.trim()} onClick={createChild}>建立学习档案</button> : <>
              <div className="studio-subjects" role="group" aria-label="学科">{subjects.map(([key, title]) => <button key={key} aria-pressed={subject === key} onClick={() => requestControlledCopyExit(()=>{setSubject(key);setSession(null);setReport(null);})}>{title}</button>)}</div>
              <LearningProgressSelector subject={subject} grade={grade} term={term} selection={progress} onChange={setProgress}
                version={textbookVersion} onVersion={setTextbookVersion} onLearned={setLearned} />
              <div className="studio-point-heading"><h3>{progress.mode === 'textbook' ? '已学课时对应的知识点' : '勾选已经学过的知识点'}</h3>{progress.mode === 'knowledge' && <button className="studio-text-button" onClick={() => setLearned(atoms.filter((atom) => atom.grade === grade).map((atom) => atom.id))}>选择本年级能力点</button>}</div>
              <div className="studio-points">{[...new Set(atoms.map(atom => atom.grade))].sort((a, b) => a - b).map((value) => <fieldset key={value}>
                <legend>{value}年级{value < grade ? ' · 前期基础' : ''}</legend>{atoms.filter((atom) => atom.grade === value).map((atom) => <label key={atom.id}>
                  <input type="checkbox" disabled={progress.mode === 'textbook'} checked={learned.includes(atom.id)} onChange={(event) => setLearned((items) => event.target.checked ? [...items, atom.id] : items.filter((id) => id !== atom.id))} />
                  <span><strong>{atom.name}</strong><small>{atom.objective}</small></span></label>)}</fieldset>)}</div>
              {!atoms.length && <p className="studio-muted">当前范围还没有已发布的原子知识点，可在内容工作台补充。</p>}
              <div className="assessment-choices"><label>这次想怎样了解孩子<select value={intent} onChange={event => { const value = event.target.value as DiagnosticStart['intent']; setIntent(value); setMaxItems(({ baseline: 12, unit: 8, phase: 20, micro: 4, verification: 6, retest: 4 })[value]); setAssessmentTargets([]); }}>
                <option value="baseline">起点评测 · 了解当前基础</option><option value="unit">单元评测 · 观察本单元知识</option><option value="phase">阶段回顾 · 在已学范围抽样</option><option value="micro">三分钟微测 · 只看当前目标</option></select></label>
                {['unit', 'micro'].includes(intent) && <fieldset className="assessment-targets"><legend>{intent === 'micro' ? '本次目标（最多3点，可留空使用当前知识点）' : '选择本单元要观察的知识点'}</legend>{atoms.filter(atom => (studentMode ? confirmedScope?.learnedAtomIds ?? [] : learned).includes(atom.id)).map(atom => <label key={atom.id}><input type="checkbox" checked={assessmentTargets.includes(atom.id)} disabled={intent === 'micro' && assessmentTargets.length >= 3 && !assessmentTargets.includes(atom.id)} onChange={event => setAssessmentTargets(ids => event.target.checked ? [...ids, atom.id] : ids.filter(id => id !== atom.id))} /><span>{atom.name}</span></label>)}</fieldset>}
              </div>
              <div className="assessment-routing-options"><label><input type="checkbox" checked={adaptive} onChange={event => setAdaptive(event.target.checked)} />按这次作答逐步选择核查顺序</label><label><input type="checkbox" checked={includePrerequisites} onChange={event => setIncludePrerequisites(event.target.checked)} />加入必要的前置基础核查，先在预览中确认</label><p>基础核查会单独标明。范围与题量确认后保持一致，选题顺序会在结束记录中保留。</p></div>
              <div className="studio-start"><div><strong>已选 {learned.filter((id) => atoms.some((atom) => atom.id === id)).length} 个点</strong><label>本组最多<select value={maxItems} onChange={(event) => setMaxItems(Number(event.target.value))}>{[2, 4, 6, 8, 12, 20, 30].map((value) => <option key={value} value={value}>{value}题</option>)}</select></label></div>
                <button className="studio-primary" onClick={startAssessment} disabled={busy || !learned.length}>{busy ? '正在准备…' : studentMode ? '把这个进度告诉家长' : '确认进度，查看题组'} <span aria-hidden="true">↗</span></button></div>
              {studentMode && <><p role="status" className="studio-notice">{saved || '可以选择自己的年级和已学内容，请家长一起确认后，用新范围评测。'}</p>{confirmedScope && <button className="studio-primary" disabled={busy} onClick={() => execute(() => prepareBlueprint(confirmedScope!))}>按已确认的范围查看题组 →</button>}</>}<p className="studio-footnote">题量由时长和可用题目共同决定。基础题为规则估计材料，教材完整覆盖与标准化常模尚需独立验证。</p>
            </>}
            {sessions.length > 0 && <section className="studio-history"><h3>继续上一次，或回看报告</h3>{sessions.slice(0, 6).map((item) => <button key={item.id} onClick={() => requestControlledCopyExit(()=>{void execute(() => openSession(item));})} disabled={busy}>
              <span>{new Date(item.startedAt).toLocaleDateString('zh-CN')} · {item.scopeSnapshot.grade}年级</span><strong>{item.status === 'completed' ? '查看报告' : item.status === 'aborted' ? '查看已答记录' : `${item.status === 'paused' ? '恢复评测' : '继续评测'} ${item.answeredCount}/${item.totalCount}`} ↗</strong></button>)}</section>}
            {plan && <button className="studio-plan-shortcut" onClick={() => visitPlan(plan)}>已有指导计划 · {plan.status === 'active' ? '正在执行' : '查看与确认'} <span>↗</span></button>}
            {confirmedScope&&confirmedScope.studentId===studentId&&confirmedScope.subject===subject&&identity&&<details className="studio-report-scope"><summary>按已确认范围，单独核对任务条件</summary><label>核对目标<select value={confirmedScope.learnedAtomIds.includes(controlledTarget)?controlledTarget:confirmedScope.currentAtomId??confirmedScope.learnedAtomIds[0]} onChange={event=>{const next=event.target.value;requestControlledCopyExit(()=>setControlledTarget(next));}}>{confirmedScope.learnedAtomIds.map(id=><option key={id} value={id}>{atoms.find(atom=>atom.id===id)?.name??id}</option>)}</select></label><ControlledContrastPlanner ownerId={identity.id} studentId={studentId} subject={subject} atomId={confirmedScope.learnedAtomIds.includes(controlledTarget)?controlledTarget:confirmedScope.currentAtomId??confirmedScope.learnedAtomIds[0]} disabled={busy} onOpenSession={id=>void execute(async()=>openSession(await request<Session>(`/diagnostics/sessions/${encodeURIComponent(id)}`)))}/></details>}
          </>}
          {screen === 'preview' && blueprint && <AssessmentBlueprintCard preview={blueprint} busy={busy} onBack={leaveBlueprint} onStart={() => execute(async () => openSession(await request<Session>(`/diagnostics/blueprints/${encodeURIComponent(blueprint.id)}/start`, {})))} />}
          {locatedItem && session && <section className="studio-question" aria-label="从历史对话定位的题目">
            <span className="studio-eyebrow">原题回看</span><h2>已定位到当时讨论的题目。</h2>
            <p>这里显示原评测冻结的题面。首次作答保持原记录，回看不会重新提交或改变当前核查顺序。</p>
            <QuestionFaceView payload={locatedItem.payload} stem="原评测题目" />
            <button className="studio-secondary" onClick={() => {
              setLocatedItem(null);
              const params = new URLSearchParams(window.location.search); params.delete('item'); params.set('studentId', studentId);
              params.set('subject', session.subject); params.set('session', session.id); replaceAssessmentSearch(params);
            }}>{['completed', 'aborted'].includes(session.status) ? '回到本组报告与原作答' : '回到当前核查进度'}</button>
          </section>}
          {!locatedItem && screen === 'assessment' && session && <>
            {session.teachingOrigin&&!studentMode&&<p className="studio-notice" role="status">本课独立检查请由孩子使用自己的学习码作答。家长可以查看进度、暂停，或保留已答记录后结束本组。</p>}{session.controlled&&<p className="studio-notice" role="status">{session.controlled.notice}{!studentMode&&' 请孩子使用自己的学习码继续；家长可查看进度、暂停或保留已答记录后结束本组。'}</p>}
            <div className="studio-section-head"><span className="studio-eyebrow">02 / 一次只看一步</span><div className="studio-question-meta"><h2>{current?.atomName ?? '这一组已完成'}</h2><span>{session.answeredCount + (current ? 1 : 0)} / {session.totalCount}</span></div><p>先独立想一想。暂时不会也可以如实记录。</p></div>
            <div className="studio-progress" role="progressbar" aria-label="评测进度" aria-valuemin={0} aria-valuemax={session.totalCount} aria-valuenow={session.answeredCount}><span style={{ width: `${session.answeredCount / session.totalCount * 100}%` }} /></div>
            {session.status === 'in_progress' && current ? <div className="studio-question"><div className="studio-question-top"><span>{currentGroup}</span><small aria-live="polite">{draft.label}</small></div>
              {answerReady && payload && answer ? <fieldset className="daily-answer-field" disabled={busy || draft.pendingSubmission || studentOnly&&!studentMode}><legend className="visually-hidden">本题作答</legend><QuestionRenderer disabled={busy || draft.pendingSubmission || studentOnly&&!studentMode} key={`${session.id}:${current.id}:${draft.state?.baseHash}`} renderPayload={payload} answer={answer} onChange={changeAnswer} mediaTarget={{ kind: 'diagnostic', sessionId: session.id, itemId: current!.id }} onPendingChange={setMediaPending} onDisplayIssueChange={setResourceBlocked} /></fieldset> : <p>正在打开题目…</p>}
              <AnswerDraftStatus draft={draft} schema={payload?.answerSchema} onRecover={() => respond('answered')} onReadActivity={async () => { await openSession(session, false); }} />
              {hint && <div className="studio-hint" role="status">{hint}</div>}
              <div className="studio-answer-actions"><button className="studio-text-button" disabled={busy || draft.pendingSubmission || studentOnly&&!studentMode} onClick={() => execute(async () => {
                const epoch = draft.epoch, result = await request<{ hint: string }>(`/diagnostics/sessions/${session.id}/items/${encodeURIComponent(current.id)}/hint`, {}); if (draft.isCurrent(epoch)) setHint(result.hint);
              })}>给我一点提示</button><div><button className="studio-secondary" disabled={busy || !canAnswer} onClick={() => respond('dont_know')}>暂时不会</button><button className="studio-primary" disabled={busy || !answer || !canAnswer} onClick={() => respond('answered')}>{busy ? '保存中…' : '提交，下一步'} →</button></div></div>
              <button className="studio-text-button studio-skip" disabled={busy || !answerReady || draft.pendingSubmission || studentOnly&&!studentMode} onClick={() => respond('skip')}>题目显示不清或有问题，先跳过</button>
            </div> : session.status === 'in_progress' ? <button className="studio-primary" disabled={busy || studentOnly&&!studentMode} onClick={() => execute(() => completeSession(session.id))}>生成本次报告</button> : null}
            {session.status === 'paused' && <div className="assessment-paused"><span className="studio-eyebrow">先休息一下</span><h3>思路和进度都已保存。</h3><p>回来后继续同一组题目。暂停期间保留草稿、首次作答与提示记录。</p><button className="studio-primary" disabled={busy} onClick={() => changeSessionState('resume')}>准备好了，继续这一组 →</button></div>}
            <div className="assessment-state-controls">{session.status === 'in_progress' && <button className="studio-secondary" disabled={busy || mediaPending} onClick={() => changeSessionState('pause')}>保存草稿，休息一下</button>}<button className="studio-text-button" disabled={busy || mediaPending} onClick={() => setEndOpen(!endOpen)}>提前结束本组</button><button className="studio-text-button" disabled={busy} onClick={() => execute(async () => { if (answerReady && !draft.pendingSubmission && (!studentOnly || studentMode)) await draft.flush(); await openSession(session); })}>刷新当前状态</button></div>
            {endOpen && <form className="assessment-stop" onSubmit={event => { event.preventDefault(); void changeSessionState('abort'); }}><h3>保留这次已经完成的部分。</h3><p>已提交的表现和草稿继续保存，未答题保持未知。本组结束后不能再续答，可从当前范围另开一组新题。</p><label>这次提前结束的原因<textarea required minLength={5} maxLength={1000} rows={3} value={endReason} onChange={event => setEndReason(event.target.value)} placeholder="例如：今天已经疲劳，休息后再用新题继续观察。" /></label><div><button className="studio-primary" disabled={busy || mediaPending || endReason.trim().length < 5}>保留已答记录，结束本组</button><button type="button" className="studio-text-button" disabled={busy} onClick={() => setEndOpen(false)}>继续这一组</button></div></form>}
            <p className="studio-footnote">首次提交会保留为测量证据；提示记录会单独计入。随时可以离开，回来继续。</p>
          </>}
          {!locatedItem && screen === 'report' && report && <>
            <ReportHighlights report={report} key={report.sessionId + ':' + (report.version ?? 1)} onStart={() => void leaveBlueprint()} />
            <details className="studio-report-scope"><summary>查看报告原摘要</summary><p>{report.summary}</p></details>
            {report.scopeSnapshot && <details className="studio-report-scope"><summary>本次范围：{report.scopeSnapshot.grade}年级 · {report.scopeSnapshot.term === 'upper' ? '上学期' : '下学期'} · {report.scopeSnapshot.textbookVersion}</summary><p>按评测开始时确认的范围测量：{report.scopeSnapshot.learnedAtomIds.length} 个知识点，{report.scopeSnapshot.selectedLessonIds?.length ?? 0} 个已学课时。</p>{(report.scopeSnapshot.uncoveredLessonIds?.length ?? 0) > 0 && <p>其中 {report.scopeSnapshot.uncoveredLessonIds!.length} 个课时尚缺已审核的知识映射，报告不评价这些课时。</p>}{report.scopeSnapshot.selectedLessonSnapshots?.map((lesson) => <p key={lesson.id}>{lesson.chapterName} / {lesson.name}{report.scopeSnapshot!.uncoveredLessonIds?.includes(lesson.id) && ' · 尚未覆盖'}</p>)}</details>}
            {report.status === 'aborted' && <div className="assessment-partial" role="status"><strong>本组提前结束，仅记录已答部分。</strong><p>未作答的内容保持未知。可查看当时的具体表现，重新评测后再建立指导计划。</p></div>}
            <ReportAnalysisUpdate key={JSON.stringify([identity?.id, identity?.role, report.studentId, report.sessionId, report.version ?? 1,
              report.measurementVersion, report.familyIdentityVersion, report.estimates.map(row => row.algorithmVersion)])} report={report} studentMode={!!studentMode}
              ownerId={identity?.id ?? ''} ownerRole={identity?.role ?? ''}
              onRequiresUpdate={setAnalysisNeedsUpdate} onChange={next => requestControlledCopyExit(()=>setReport(current =>
                current?.sessionId === next.sessionId && (current.version ?? 1) <= (next.version ?? 1) ? next : current))} />
            {session?.reportOrigin && <SourceReportLink origin={session.reportOrigin} report={report} />}
            {report.status === 'completed' && <ReportLinks key={`${report.sessionId}:${report.version ?? 1}`} report={report} onAccessLost={reportAccessLost} />}
            <ReportHistory key={`${report.sessionId}:${report.version ?? 1}`} sessionId={report.sessionId} />
            {session?.id === report.sessionId && !!session.routing?.decisions?.length && <details className="studio-report-scope"><summary>这组题怎样逐步核查</summary><p>每一步按当时的作答记录安排。选题理由帮助核对过程，不能单独证明深层原因；后续重评分保留原来的选题历史。</p><ol>{session.routing.decisions.map(decision => <li key={decision.sequence}><strong>{session.items.find(item => item.id === decision.itemId)?.atomName ?? '本组知识点'}</strong><p>{decision.reason}</p></li>)}</ol></details>}
            {report.definitionContext && <details className="studio-report-scope"><summary>{report.definitionContext.origin === 'started' ? '测量时采用的知识目标与标准' : '这份历史报告的知识定义尚无法核对'}</summary>
              {report.definitionContext.origin === 'unavailable' && <p>保留历史作答与报告。请按当前范围完成新评测，再判断现在的掌握情况。</p>}
              {report.definitionContext.atoms.map(atom => <div key={atom.id}><strong>{atom.name}</strong><p>目标：{atom.objective}</p><p>达标标准：{atom.successCriterion}</p></div>)}
              {!!report.definitionContext.incompatibleEvidenceIds.length && <p>{report.definitionContext.incompatibleEvidenceIds.length} 条历史作答采用了不同知识定义，已从本报告掌握估计中分开。</p>}
              {!!report.definitionContext.unverifiedEvidenceIds.length && <p>{report.definitionContext.unverifiedEvidenceIds.length} 条历史作答无法核对原定义，保留记录并继续补充新证据。</p>}
            </details>}
            <div className="studio-report-stats"><div><strong>{report.scoredCount}<small> / {report.totalCount}</small></strong><span>已评分题目</span></div><div><strong>{report.rawScore === null ? '待评分' : `${report.rawScore}%`}</strong><span>本次题目得分</span></div><div><strong>{report.unmeasuredAtomIds.length}</strong><span>尚未测到的点</span></div></div>
            {['rule-estimate-v3','rule-estimate-v4'].includes(report.measurementVersion ?? '') && report.evidence.some(row => row.disposition === 'dont_know') &&
              <p className="studio-footnote">上方保留原任务记分，其中“暂时不会”记录为0分；下方知识掌握估计只采用实际作答，自述不计入能力样本。</p>}
            <KnowledgeReportWorkspace key={`${identity?.id}:${report.sessionId}:${report.version ?? 1}`} ownerId={identity?.id ?? ''} report={report}
              plans={reportPlans} currentPlan={plan} planRead={reportPlanRead} busy={busy} analysisNeedsUpdate={analysisNeedsUpdate}
              curriculum={atoms} scope={confirmedScope} embedded={Boolean(embedded)} lessonHref={traceLessonHref}
              onPreviewPoint={(hypothesis, atomId, rootId) => { void verify(hypothesis, atomId, rootId); }}
              onRetryPlans={() => setPlanReadRevision(value => value + 1)} onVerify={(hypothesis, atomId) => { void verify(hypothesis, atomId); }}
              onOpenPlan={!studentMode ? next => visitPlan(next) : undefined} onAccessLost={reportAccessLost} />
            <VerificationObservationReport result={report.verification} names={new Map(report.estimates.map(estimate => [estimate.atomId, estimate.atomName]))} studentId={report.studentId} />
            {report.status === 'aborted' || report.definitionContext?.origin === 'unavailable' ? <div className="studio-report-next"><div><h3>重新了解当前的知识掌握。</h3><p>{report.status === 'aborted' ? '这份记录保留了提前结束前的表现。完成一轮新评测后，再制定当前的指导计划。' : '这份历史报告未保存知识定义。先完成新评测，再制定当前的指导计划。'}</p></div><button className="studio-primary" disabled={busy} onClick={() => void leaveBlueprint()}>确认范围并重新评测 ↗</button></div> : !studentMode ? <div className="studio-report-next"><div><h3>让评测变成下一步行动。</h3><p>计划包含指导活动、成功标准与间隔复测。</p></div><button className="studio-primary" disabled={busy || analysisNeedsUpdate || planCreation.busy || !!planCreation.pending || !planCreation.ready} onClick={() => void planCreation.create(minutes)}>{planCreation.busy ? '正在保存规则计划…' : '制定指导计划'} ↗</button>
              <div className="guidance-create-recovery">{planCreation.error && <p className="studio-error" role="alert">{planCreation.error}</p>}{planCreation.storageNotice && <p role="status">{planCreation.storageNotice}</p>}
                {planCreation.pending && <p>原请求预算{planCreation.pending.minutesPerDay}分钟，创建结果尚待确认。<button className="studio-secondary" disabled={planCreation.busy} onClick={() => void planCreation.create(minutes,true)}>读取原计划创建结果</button></p>}
                {(planCreation.pending || planCreation.rejected || planCreation.storageNotice) && <button className="studio-text-button" onClick={planCreation.download}>下载原创建命令</button>}</div></div> : <div className="studio-hint"><strong>这次的观察已经保存。</strong><p>请家长查看报告，一起确认下一步指导；也可以继续完成新的验证任务。</p><Link className="studio-secondary" href="/student/today">回到今日学习 ↗</Link></div>}<p className="studio-footnote">{report.modelNotice}</p>
          </>}
          {screen === 'plan' && plan && identity && <GuidancePlanOperations key={identity.id+':'+plan.id} ownerId={identity.id} plan={plan} studentMode={studentMode} disabled={busy} canComplete={reviews.some(row=>row.planId===plan.id)&&reviews.filter(row=>row.planId===plan.id).every(row=>row.status==='completed')} onChange={value=>setPlan(current=>current?.id===value.id&&((current.revision??1)>(value.revision??1)||(current.revision??1)===(value.revision??1)&&current.impact.currentReportVersion>value.impact.currentReportVersion)?current:value)} onReviewsChange={async()=>setReviews(await request<Review[]>('/diagnostics/plans/'+plan.id+'/reviews'))}>{operations=><>
            <div className="studio-section-head"><span className="studio-eyebrow">04 / 指导 · 验证 · 复盘</span><h2>每天 {plan.minutesPerDay} 分钟，<br />把一步走稳。</h2><p>{plan.summary}</p></div>
            <div className="studio-plan-toolbar"><span className="studio-badge">{plan.status==='active'?'正在执行':plan.status==='paused'?'已暂停':plan.status==='completed'?'本轮已结束':'待家长确认'}</span>{operations.status}</div>
            {!studentMode && <GuidanceManager plan={plan} onChange={setPlan} />}
            {plan.actions.map((action, index) => <article className="studio-action" key={action.id}><span className="studio-action-number">0{index + 1}</span><div><span className="studio-eyebrow">约 {action.minutes} 分钟 / {action.evidenceIds.length} 条依据</span><h3>{action.title}</h3><p>{action.activity}</p><TeachingGuide snapshot={action.teachingSnapshot} showObservation={!studentMode} /><div className="studio-criterion"><strong>怎样算走稳了</strong><p>{action.successCriterion}</p></div><button className="studio-secondary" disabled={busy || plan.status !== 'active' || plan.impact?.needsReview} onClick={() => verify(undefined, action.atomId)}>做新题验证 ↗</button></div></article>)}
            <h3 className="studio-line-title">留出间隔，再看是否保持</h3><div className="studio-reviews">{reviews.some(r => r.planId === plan.id) ? reviews.filter(r => r.planId === plan.id).map((review) => <div key={review.id}><span className="studio-review-day">D+{review.intervalDays}</span><div><strong>{review.atomName}</strong><small>{new Date(review.dueAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</small><RetentionReadinessSummary readiness={review.retentionReadiness}/></div><button className="studio-text-button" disabled={busy || (review.status === 'pending' && (!review.due || plan.status !== 'active' || plan.impact?.needsReview || review.retentionReadiness?.canStart===false))} onClick={() => reviewTask(review)}>{review.status === 'completed' ? '查看' : review.retentionReadiness?.canStart===false&&!review.sessionId?'核对间隔':review.due ? '开始复测 ↗' : '等待到期'}</button>{!studentMode && <ReviewScheduleEditor review={review} plan={plan} onChange={async () => setReviews(await request<Review[]>(`/diagnostics/plans/${plan.id}/reviews`))} />}</div>) : <p className="studio-muted">确认计划后，会安排次日、3日、7日和14日复测。</p>}</div>
            {operations.retrospective}
            {plan.aiStatus === 'unavailable' && <p className="studio-footnote">建立计划时未取得AI说明；原活动和复测安排已保存，可以继续使用。</p>}
          </>}</GuidancePlanOperations>}
        </>}
      </section>
    </div>
    {!embedded && loggedIn && studentId && !(screen === 'assessment' && session?.status === 'paused') && <AssistantWidget userRole={locatedItem || screen === 'assessment' || studentMode ? 'student' : 'parent'} studentId={studentId} subject={subject}
      pageContext={locatedItem || screen === 'assessment' ? 'assessment' : 'review'}
      contextRefType={locatedItem || screen === 'assessment' && current || screen === 'report' ? 'diagnostic' : screen === 'plan' && plan ? 'plan' : null}
      contextRefId={locatedItem || screen === 'assessment' && current || screen === 'report' ? session?.id : screen === 'plan' ? plan?.id : null}
      contextItemId={locatedItem?.id ?? (screen === 'assessment' ? current?.id : null)}
      title="学习观察助教" subtitle={screen === 'assessment' ? '提示会与独立作答分开记录' : '从具体证据，看清下一步'} />}
  </>;
  if (!embedded) return <main className="learning-studio">{content}</main>;
  return <WorkspaceDialog busy={busy} onClose={closeAssessment}>
    <section className="learning-studio course-assessment-dialog" role="dialog" aria-modal="true" aria-label="课程评测与报告" ref={assessmentScroll}>
      <header className="course-assessment-toolbar"><button type="button" className="studio-secondary" onClick={closeAssessment} disabled={busy}>返回课程</button></header>
      {content}
    </section>
  </WorkspaceDialog>;
}
