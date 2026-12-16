// A pasted link must identify its own learning scope, even without the original tab's sessionStorage.
export function courseCraftHref(studentId: string | null, subject: string | null, runId?: string | null) {
  const params = new URLSearchParams({ view: 'home', mode: 'craft' });
  if (studentId) {
    if (!subject) throw Error('缺少建课学科，请从原学习档案打开。');
    params.set('student', studentId);
    params.set('subject', subject);
  } else {
    params.set('courseScope', 'adult');
  }
  if (runId) params.set('craft', runId);
  return '/studio?' + params;
}
