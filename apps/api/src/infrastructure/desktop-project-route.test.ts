import { describe, expect, it } from 'vitest';
import { desktopProjectOrigin } from '../../../web/lib/desktop-project-route';

const ports = '3217:4217', site = 'http://127.0.0.1:3217';
const status = '/ai/assistant/connections';
const turns = '/ai/assistant/sessions/assistant_session_27-abc/turns';
const project = { method: 'POST', body: JSON.stringify({ modelId: 'personal-portal-project' }) };

describe('desktop project on same-origin Web deployments', () => {
  for (const host of ['127.0.0.1', 'localhost']) {
    it('uses the same loopback hostname for discovery and a confirmed project turn on ' + host, () => {
      const base = 'http://' + host;
      expect(desktopProjectOrigin(base + ':3217', ports, status, {})).toBe(base + ':4217');
      expect(desktopProjectOrigin(base + ':3217', ports, turns, project)).toBe(base + ':4217');
    });
  }
  it('keeps public, TLS, mismatched or missing origins on the configured proxy', () => {
    for (const origin of ['https://study-agent.iepose.cn', 'http://localhost.example.org:3217', 'https://localhost:3217', '', 'http://127.0.0.1:3099']) {
      expect(desktopProjectOrigin(origin, ports, status, {})).toBe('');
      expect(desktopProjectOrigin(origin, ports, turns, project)).toBe('');
    }
    for (const pair of ['', ':4217', '3217:', '3217:0', '3217:3217', '3217:65536', '3217:4217/path']) {
      expect(desktopProjectOrigin(site, pair, turns, project)).toBe('');
    }
  });
  it('leaves other calls, keys, retries and malformed submissions on their original route', () => {
    for (const path of [turns + '/retry', status + '/deepseek', '/auth/login', status, '/ai/assistant/sessions/../turns']) {
      expect(desktopProjectOrigin(site, ports, path, project)).toBe('');
    }
    for (const body of ['{}', '{', 'null', '{"modelId":"personal-portal-answer"}', '{"modelId":"personal-deepseek"}']) {
      expect(desktopProjectOrigin(site, ports, turns, { method: 'POST', body })).toBe('');
    }
    expect(desktopProjectOrigin(site, ports, turns, {})).toBe('');
  });
});
