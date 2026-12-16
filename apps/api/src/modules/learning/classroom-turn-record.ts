import type { ClassroomTurnView } from '@study-agent/contracts';
import type { PortalLink } from '../ai/portal-conversation';

// Never part of a turn response or account export.
export type ClassroomProject = {
  version: string; requestId: string; sequence: number; generation: number; loginId: string;
  attempted?: boolean; prior?: PortalLink; link?: PortalLink; desktopModelId?: string;
};

export type ClassroomTurnRecord = Omit<ClassroomTurnView, 'status' | 'task' | 'projectReceipt' | 'desktopModelId'> & {
  ownerUserId: string; studentId: string | null; taskId: string; inputHash: string;
  status: 'queued' | 'running' | 'completed'; lessonHash: string;
  authorization: { role: string; bindingId?: string; guardianId?: string; accessId?: string; accessVersion?: number; project?: ClassroomProject };
  context: string; history: Array<{ role: 'user' | 'assistant'; content: string }>;
};
