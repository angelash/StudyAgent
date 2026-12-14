import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '../../../web/lib/api';
import { craftCommandRun, craftPath, readCraftCommand, refusedCourseWrite } from '../../../web/lib/course-craft-recovery';

describe('course craft recovery', () => {
  const command = { path: craftPath, body: { requestKey: 'original-key', prompt: '观察和比较', modelId: 'test' } };
  it('distinguishes an explicit API refusal before enqueueing from an unacknowledged write', () => {
    const refused = new ApiRequestError('disabled', 503, 'service_unavailable');
    expect(refusedCourseWrite(refused, craftPath)).toBe(true);
    expect(refusedCourseWrite(refused, craftPath + '/id/answers')).toBe(false);
    expect(refusedCourseWrite(new ApiRequestError('conflict', 409), craftPath)).toBe(true);
    for (const error of [new Error('failed'), new DOMException('timeout', 'TimeoutError'),
      new ApiRequestError('proxy', 503), new ApiRequestError('timeout', 504), new ApiRequestError('unknown', 500)]) {
      expect(refusedCourseWrite(error, craftPath)).toBe(false);
    }
  });
  it('retains the exact payload and rejects mismatched learner or subject on restore', () => {
    const adult = JSON.stringify(command);
    const child = JSON.stringify({ ...command, body: { ...command.body, studentId: 'a', subject: 'math' } });
    expect(readCraftCommand(adult, '', 'math')).toEqual(command);
    expect(readCraftCommand(adult, 'a', 'math')).toBeNull();
    expect(readCraftCommand(child, '', 'math')).toBeNull();
    expect(readCraftCommand(child, 'b', 'math')).toBeNull();
    expect(readCraftCommand(child, 'a', 'english')).toBeNull();
    expect(readCraftCommand(child, 'a', 'math')).toEqual(JSON.parse(child));
  });
  it('identifies the original run and never replays arbitrary stored paths', () => {
    const read = (path: string) => readCraftCommand(JSON.stringify({ ...command, path }), '', 'math');
    expect(craftCommandRun(read(craftPath + '/run_1/outline-revision')!)).toBe('run_1');
    expect(read(craftPath + '/../answers')).toBeNull();
    expect(read('/auth/logout')).toBeNull();
    expect(readCraftCommand('bad-json', '', 'math')).toBeNull();
  });
});
