// Next rewrites add forwarding headers. A desktop project requires a genuine loopback
// request, even on a deployment which normally serves /api on the Web origin.
export function desktopProjectOrigin(origin: string, ports: string, path: string, options: RequestInit) {
  const pair = /^([1-9]\d{0,4}):([1-9]\d{0,4})$/.exec(ports);
  if (!pair || +pair[1] > 65535 || +pair[2] > 65535 || pair[1] === pair[2]) return '';
  const host = ['127.0.0.1', 'localhost'].find(name => origin === 'http://' + name + ':' + pair[1]);
  if (!host) return '';
  const method = (options.method ?? 'GET').toUpperCase();
  const direct = 'http://' + host + ':' + pair[2];
  if (method === 'GET' && path === '/ai/assistant/connections') return direct;
  if (method !== 'POST' || !/^\/ai\/assistant\/sessions\/[a-zA-Z0-9_-]+\/turns$/.test(path) ||
      typeof options.body !== 'string') return '';
  try {
    return JSON.parse(options.body)?.modelId === 'personal-portal-project' ? direct : '';
  } catch { return ''; }
}
