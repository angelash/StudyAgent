import { ApiRequestError } from './api';

export const craftPath = '/learning/course-craft';
export type CraftCommand = { path: string; body: Record<string, unknown> };

// An API refusal is distinct from a proxy 503, a lost response or a client timeout.
// The craft start handler looks up the original key before checking model availability.
export function refusedCourseWrite(error: unknown, path: string) {
  if (!(error instanceof ApiRequestError)) return false;
  if ([400, 401, 403, 404, 409, 422, 429].includes(error.status)) return true;
  return path === craftPath && error.status === 503 && error.code === 'service_unavailable';
}

export function readCraftCommand(raw: string | null, studentId: string, subject: string): CraftCommand | null {
  if (!raw) return null;
  try {
    const { path, body } = JSON.parse(raw);
    if (typeof path !== 'string' || typeof body?.requestKey !== 'string' || !body.requestKey) return null;
    if (path === craftPath) {
      if (typeof body.prompt !== 'string' || typeof body.modelId !== 'string') return null;
      if (body.studentId !== (studentId || undefined) || body.subject !== (studentId ? subject : undefined)) return null;
    } else if (!/^\/learning\/course-craft\/[a-zA-Z0-9_-]+\/(answers|outline-revision|outline|adopt-lesson|continue|retry|cancel)$/.test(path)) {
      return null;
    }
    return { path, body };
  } catch { return null; }
}

export function craftCommandRun(command: CraftCommand) {
  return command.path === craftPath ? null : command.path.split('/')[3];
}
