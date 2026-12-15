import { apiRequest, ApiRequestError } from './api';

// Task codes come from multiple providers. Never display unknown codes or provider diagnostics.
const failures = new Map<string, string>([
  ['assistant_portal_failed', '小九项目暂时无法处理。请核对工作台、项目映射与本人的教学授权。'],
  ['assistant_portal_uncertain', '小九可能已执行这次任务。请先在小九核对 StudyAgent 项目会话，不能重发同一任务。仍需建课时，请另起一个学习主题。'],
  ['classroom_project_uncertain', '请先在小九核对本次提问。确认需要继续时，请另行发问。'],
  ['classroom_project_unavailable', '请核对小九工作台、项目映射与教学授权，并刷新教学连接。'],
  ['gateway_client', '小九网关拒绝了当前客户端的授权。请联系管理员核对网关授权，或改用其他连接。'],
  ['gateway_model', '当前账号没有这个小九模型的调用权限。请选择有权限的模型重新提交，或在授权恢复后重试原任务。'],
  ['gateway_rate', '小九模型调用过于频繁，请稍后重试。'],
  ['gateway_timeout', '小九模型未在规定时间内返回结果。请稍后重试，或缩小本次范围。'],
  ['gateway_upstream', '小九模型服务暂时不可用，请稍后重试。'],
  ['gateway_invalid_output', '小九模型的结果不完整或未通过校验。请调整内容或切换模型后重新提交。'],
  ['assistant_api_rejected', '模型 API 拒绝了请求。请检查密钥、模型权限和剩余额度。'],
  ['assistant_api_rate_limited', '模型 API 已达到调用频率限制，请稍后再试。'],
  ['assistant_api_timeout', '等待模型 API 返回结果超时。请稍后重试或缩小本次范围。'],
  ['assistant_api_unavailable', '模型 API 暂时不可用，请稍后重试或切换模型。'],
  ['assistant_api_invalid_output', '模型 API 返回的内容不完整或未通过校验。请调整内容或切换模型。'],
  ['assistant_api_configuration', '模型 API 配置不可用。请核对配置后刷新模型列表。'],
  ['course_checkpoint_incompatible', '保存的进度与当前课程不匹配，无法从原进度继续。请核对资料后新建课程。'],
  ['course_model_changed', '当前模型与原任务不一致。请核对原模型，或改用其他模型新建课程。'],
  ['course_diagnosis_outdated', '蓝图所用的学习范围已变化，请按当前范围重新规划。'],
  ['course_compilation_source_changed', '生成过程中资料已变化，请重新选择资料并核对范围。'],
  ['source_check_question_repeated', '题干与随堂题或其他题组重复，请重新准备不同情境的题目。'],
]);

export function modelTaskFailure(code?: string | null) {
  if (!code) return null;
  if (/^(course|source_check|craft)_output_withheld(?:$|:)/.test(code))
    return '生成内容未通过教学安全检查。请核对主题和来源后重新生成。';
  if (/^course_(?:stage_input_too_large|source_context_too_large|compilation_\w+_budget)$/.test(code))
    return '本次资料超出生成范围，请减少选中的页数或拆分学习目标后重新提交。';
  return failures.get(code) ?? null;
}

export function taskErrorText(error: unknown) {
  if (error instanceof ApiRequestError) {
    const known = modelTaskFailure(error.code);
    if (known) return known;
    if (error.status === 401) return '登录已失效，请重新登录后核对原任务。';
    if (error.status === 429) return '当前请求过于频繁，请稍后再试。';
    if (error.status === 403 && !/\p{Script=Han}/u.test(error.message)) return '当前账号无权执行这项操作，请核对账号和学习档案。';
  }
  return error instanceof Error && /\p{Script=Han}/u.test(error.message) ? error.message
    : '暂时无法确认操作结果。请先读取最新状态，再决定是否重试。';
}

/** Limits waiting for one HTTP receipt. The durable job and any original request key stay intact. */
export async function taskRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const timeout = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, timeout.signal]) : timeout.signal;
  const timer = setTimeout(() => timeout.abort(), 30_000);
  // End the wait even if a transport ignores cancellation and delivers an old response later.
  let stop: () => void;
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(new DOMException('请求已停止', 'AbortError'));
    signal.addEventListener('abort', stop, { once: true });
  });
  try {
    if (signal.aborted) throw new DOMException('请求已停止', 'AbortError');
    return await Promise.race([apiRequest<T>(path, { ...options, signal }), stopped]);
  }
  catch (error) {
    if (options.signal?.aborted) throw new DOMException('请求已停止', 'AbortError');
    if (timeout.signal.aborted) throw Error(options.method && options.method !== 'GET'
      ? '等待服务端确认超时。请先核对原请求的处理结果。' : '读取状态超时。请重新读取，已保存的任务不会被取消。');
    throw error;
  } finally { clearTimeout(timer); signal.removeEventListener('abort', stop!); }
}
