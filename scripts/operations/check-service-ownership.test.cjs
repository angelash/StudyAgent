const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { assess, chain, parseOptions, registrations } = require('./check-service-ownership.cjs');

const ports = { api: 4217, web: 3217 };
const row = (id, parent, role, born = id) => ({ id, parent, role, born });
function serviceSet() {
  return {
    ports,
    processes: [row(1, 0, 'daemon'), row(2, 1, 'api'), row(3, 1, 'web'), row(4, 1, 'health')],
    listeners: [{ port: ports.api, id: 2 }, { port: ports.web, id: 3 }],
    apps: ['api', 'web', 'health'].map((role, i) => (
      { id: i + 2, role, online: true, restarts: 0, cwdMatches: true, entryMatches: true }
    )),
  };
}

test('a cold machine must have no registrations, matching processes or listeners', () => {
  const machine = { ports, processes: [], apps: [], listeners: [] };
  assert.equal(assess(machine).code, 3);
  machine.listeners.push({ id: 5, port: ports.api });
  assert.equal(assess(machine).code, 1);
  machine.listeners = [];
  machine.processes.push(row(8, 0, 'health'));
  assert.equal(assess(machine).code, 1);
});

test('a direct listener and its IPv4/IPv6 aliases count once', () => {
  const machine = serviceSet();
  machine.listeners.push({ port: ports.api, id: 2 });
  assert.equal(assess(machine).code, 0);
});

test('a web server may listen through multiple descendants of its own registered wrapper', () => {
  const machine = serviceSet();
  machine.processes.push(row(5, 3, null), row(6, 5, null));
  machine.listeners[1].id = 6;
  const result = assess(machine);
  assert.equal(result.code, 0);
  assert.deepEqual(result.services.web.listeners[0].chain, [6, 5, 3, 1]);
});

test('same PM2 parent does not authorize a sibling API listener or second health watcher', () => {
  const machine = serviceSet();
  machine.processes.push(row(8, 1, 'api'), row(9, 1, 'health'));
  machine.listeners[0].id = 8;
  const result = assess(machine);
  assert.equal(result.code, 1);
  assert.deepEqual(result.issues, ['api_extra_instance', 'api_listener_mismatch', 'health_extra_instance']);
});

test('stale and cyclic ancestry stop before reusing a parent', () => {
  const machine = serviceSet();
  machine.processes.push(row(7, 2, null, 1));
  machine.listeners[0].id = 7;
  assert.ok(assess(machine).issues.includes('api_listener_mismatch'));
  const table = new Map([[8, row(8, 9, null, 4)], [9, row(9, 8, null, 4)]]);
  assert.deepEqual(chain(table, 8), [8, 9]);
});

test('incorrect checkout, unavailable process, missing port, duplicate registrations and worker all block', () => {
  const machine = serviceSet();
  machine.apps[0].cwdMatches = false;
  machine.apps[0].online = false;
  machine.apps.push({ ...machine.apps[1] });
  machine.processes.push(row(8, 1, 'worker'));
  machine.listeners.shift();
  const result = assess(machine);
  for (const code of ['api_not_online', 'api_unexpected_target', 'api_listener_count', 'web_registration_count', 'worker_registration_count'])
    assert.ok(result.issues.includes(code));
  assert.equal(result.code, 1);
});

test('PID and environment projection does not return secrets, paths or unmatched applications', () => {
  const root = path.resolve(__dirname, '../..');
  const pm2_env = { pm_cwd: root, pm_exec_path: path.join(root, 'apps/api/dist/apps/api/src/main.js'),
    status: 'online', restart_time: 7, STUDY_WORKER_ENABLED: 'false', secret: 'should-never-be-returned' };
  assert.deepEqual(registrations([{ name: 'study-agent-api', pid: 7, pm2_env }, { name: 'unrelated', pid: 8, pm2_env }]), [
    { role: 'api', id: 7, online: true, restarts: 7, cwdMatches: true, entryMatches: true, workerSetting: 'disabled' },
  ]);
});

test('port selection is deterministic and accepts only distinct numeric TCP ports', () => {
  assert.deepEqual(parseOptions([], {}, {}), { ports: { api: 4000, web: 3000 }, ownershipOnly: false });
  assert.deepEqual(parseOptions(['--ownership-only', '--api-port', '4217'], { API_PORT: '4001' }, { WEB_PORT: '3217' }),
    { ports, ownershipOnly: true });
  for (const args of [['--api-port', '3000'], ['--api-port', '0'], ['--web-port', '65536'], ['--api-port', '4;5'], ['--unknown']])
    assert.throws(() => parseOptions(args, {}, {}));
});
