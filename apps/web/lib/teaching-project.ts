export const teachingProject = 'teaching-portal-project';
export const teachingProjectName = '小九工作台 · StudyAgent 项目';

export type TeachingScope = 'course' | 'classroom' | 'linked-classroom';
export const teachingDisclosure = {
  course: '小九会读取指定的临时教学任务文件，处理主题、偏好、所选来源和课程规划。不会附带孩子档案或测量结果。',
  classroom: '发送本轮提问、所选讲法和当前讲解句，不发送作答记录。合计最多 2050 个 UTF-8 字节。',
  'linked-classroom': '仅发送你输入的本轮提问，不发送课堂资料和档案信息。请勿输入孩子的姓名等隐私。',
};

export function teachingTransport(page: string, api: string) {
  const safe = (url: URL) => url.protocol === 'https:' ||
    url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  try { return safe(new URL(page)) && safe(new URL(api + '/api', page)); }
  catch { return false; }
}

// Grant only this specific submission. The caller must stop on null, including on recovery.
export function teachingConsent(scope: TeachingScope, actorId: string, text: string, action: string,
  confirm: (prompt: string) => boolean) {
  const lines = [action + ' · ' + teachingProjectName, teachingDisclosure[scope],
    '对话会在小九中可见，项目可能使用本机工具。请勿提交隐私信息。', text, '确认发送到小九吗？'];
  if (!actorId || !confirm(lines.join('\n\n'))) return null;
  return { 'X-Study-Actor': actorId, 'X-Study-Teaching': 'confirm-project' };
}
