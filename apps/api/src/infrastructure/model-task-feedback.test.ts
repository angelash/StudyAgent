import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../../../web/lib/api';
import { modelTaskFailure, taskErrorText, taskRequest } from '../../../web/lib/model-task-feedback';
import { resetSharedResources, sharedRequest } from '../../../web/lib/shared-resource';

describe('learner-facing model task feedback', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  it.each([
    ['gateway_client', '网关授权'], ['gateway_model', '模型的调用权限'], ['gateway_rate', '频繁'],
    ['gateway_timeout', '规定时间'], ['gateway_upstream', '暂时不可用'], ['gateway_invalid_output', '未通过校验'],
    ['assistant_api_rejected', '拒绝'], ['assistant_api_rate_limited', '频率限制'], ['assistant_api_timeout', '超时'],
    ['assistant_api_invalid_output', '未通过校验'], ['assistant_api_unavailable', '暂时不可用'],
    ['assistant_api_configuration', '配置'], ['course_output_withheld:minor_contact_request', '教学安全检查'],
    ['source_check_question_repeated', '不同情境'], ['course_checkpoint_incompatible', '新建课程'],
  ])('explains %s without displaying the internal code', (code, expected) => {
    const text = modelTaskFailure(code);
    expect(text).toContain(expected);
    expect(text).not.toContain(code);
    expect(taskErrorText(new ApiRequestError('unexpected internal text', 503, code))).toBe(text);
  });
  it('does not describe permission and rate refusals as broken connections', () => {
    expect(taskErrorText(new ApiRequestError('Forbidden', 403))).toContain('无权');
    expect(taskErrorText(new ApiRequestError('too many requests', 429))).toContain('频繁');
    expect(modelTaskFailure('unknown_internal_error')).toBeNull();
    expect(taskErrorText(new Error('Request failed: 503'))).not.toContain('Request failed');
  });
  it('times out a stalled receipt without cancelling or repeating the durable job', async () => {
    vi.useFakeTimers();
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((_input, options) => new Promise((_resolve, reject) => {
      options!.signal!.addEventListener('abort', () => reject(new DOMException('stop', 'AbortError')), { once: true });
    }));
    const controller = new AbortController();
    const request = taskRequest('/learning/course-craft', { method: 'POST', signal: controller.signal, body: '{}' });
    const result = expect(request).rejects.toThrow('核对原请求');
    await vi.advanceTimersByTimeAsync(30_000);
    await result;
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(controller.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('preserves an intentional stop instead of reporting a network error or timeout', async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, options) => new Promise((_resolve, reject) => {
      options!.signal!.addEventListener('abort', () => reject(new DOMException('stop', 'AbortError')), { once: true });
    }));
    const controller = new AbortController();
    const request = taskRequest('/ai/assistant/sessions', { signal: controller.signal });
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['/ai/models', '/ai/model-status'])('releases stalled %s and ignores its late result after retry', async path => {
    vi.useFakeTimers();
    resetSharedResources();
    let release!: (value: Response) => void;
    const delayed = new Promise<Response>(resolve => { release = resolve; });
    const fetch = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(delayed)
      .mockResolvedValueOnce(Response.json({ data: 'fresh' }));
    const reads = [sharedRequest(path), sharedRequest(path)].map(read => expect(read).rejects.toThrow('读取状态超时'));
    await vi.advanceTimersByTimeAsync(30_000);
    await Promise.all(reads);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(await sharedRequest(path)).toBe('fresh');
    release(Response.json({ data: 'stale' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(await sharedRequest(path)).toBe('fresh');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
