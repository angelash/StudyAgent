#!/usr/bin/env node
// Windows, read only. 0 owned and healthy, 1 conflict/unready, 2 unknown, 3 absent.
// --ownership-only skips HTTP, for use before recovery. Never start PM2 to inspect it.
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const scripts = {
  api: 'apps/api/dist/apps/api/src/main.js',
  web: 'scripts/run-web.cjs',
  health: 'scripts/operations/daemon-health.cjs',
  worker: 'apps/api/dist/apps/api/src/worker.js',
};
const rpcPipe = String.raw`\\.\pipe\rpc.sock`;

function parseOptions(args, env, file) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === '--ownership-only') options.ownershipOnly = true;
    else if (key === '--api-port' || key === '--web-port') {
      if (!/^\d+$/.test(args[i + 1])) throw Error('invalid_port');
      options[key] = args[++i];
    } else throw Error('unknown_option');
  }
  const port = value => {
    if (!/^\d+$/.test(value) || +value < 1 || +value > 65535) throw Error('invalid_port');
    return +value;
  };
  const api = port(options['--api-port'] ?? env.API_PORT ?? file.API_PORT ?? 4000);
  const web = port(options['--web-port'] ?? env.WEB_PORT ?? file.WEB_PORT ?? env.PORT ?? file.PORT ?? 3000);
  if (api === web) throw Error('same_port');
  return { ports: { api, web }, ownershipOnly: Boolean(options.ownershipOnly) };
}

// Collect no environment or command lines in the report. Restrict script matches to this checkout.
function inventory(ports) {
  const ps = String.raw`
    $ErrorActionPreference='Stop'
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    $scripts=ConvertFrom-Json '${JSON.stringify(scripts)}'
    $base=(Get-Location).Path.Replace('\','/')+'/'
    $listeners=@(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in ${ports.api},${ports.web} } |
      ForEach-Object { @{ port=$_.LocalPort; id=$_.OwningProcess } })
    $processes=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name,CommandLine |
      ForEach-Object {
        $role=$null
        if ($_.Name -eq 'node.exe' -and $_.CommandLine) {
          $cmd=$_.CommandLine.Replace('\','/')
          if ($cmd -match '/pm2/lib/Daemon\.js(?=["\s]|$)') { $role='daemon' }
          foreach ($entry in $scripts.PSObject.Properties) {
            if ($cmd -match ('(?:^|["\s])'+[regex]::Escape($base+$entry.Value)+'(?=["\s]|$)')) { $role=$entry.Name }
          }
        }
        @{id=$_.ProcessId; parent=$_.ParentProcessId; born=([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(); role=$role}
      })
    @{ listeners=$listeners; processes=$processes } | ConvertTo-Json -Depth 3 -Compress`;
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8', cwd: root, windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(output.trim());
}

function registrations(rows) {
  const matches = (value, file) => typeof value === 'string' && path.resolve(value).toLowerCase() === file.toLowerCase();
  return rows.flatMap(row => {
    const role = Object.keys(scripts).find(name => row.name === 'study-agent-' + name);
    if (!role) return [];
    const env = row.pm2_env;
    return [{ role, id: Number(row.pid), online: env.status === 'online', restarts: Number(env.restart_time),
      cwdMatches: matches(env.pm_cwd, root), entryMatches: matches(env.pm_exec_path, path.resolve(root, scripts[role])),
      ...(role === 'api' ? { workerSetting: env.STUDY_WORKER_ENABLED === 'false' ? 'disabled' :
        env.STUDY_WORKER_ENABLED === 'true' ? 'enabled' : 'unspecified' } : {}) }];
  });
}

// PM2's CLI and connect() can bootstrap a daemon. Only issue the read RPC on an existing pipe.
function readPm2() {
  const modulePath = path.join(process.env.APPDATA, 'npm/node_modules/pm2');
  const load = name => require(require.resolve(name, { paths: [modulePath] }));
  const socket = load('pm2-axon').socket('req');
  const client = new (load('pm2-axon-rpc').Client)(socket);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(true), 5000);
    let done = false;
    function finish(error, rows) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.close();
      if (error || !Array.isArray(rows)) return reject(Error('rpc_unavailable'));
      try { resolve(registrations(rows)); } catch { reject(Error('rpc_invalid')); }
    }
    socket.once('error', () => finish(true));
    socket.once('reconnect attempt', () => finish(true));
    socket.once('connect', () => client.call('getMonitorData', {}, finish));
    socket.connect(rpcPipe);
  });
}

// A reused parent PID can falsely connect unrelated processes. Stop at a newer parent or a cycle.
function chain(processes, id) {
  const ids = [];
  let child = processes.get(id);
  while (child && !ids.includes(child.id)) {
    ids.push(child.id);
    const parent = processes.get(child.parent);
    if (!parent || parent.born > child.born) break;
    child = parent;
  }
  return ids;
}

function assess({ ports, processes, listeners, apps }) {
  const table = new Map(processes.map(row => [row.id, row]));
  const daemons = processes.filter(row => row.role === 'daemon').map(row => row.id);
  const issues = [], services = {};
  const base = { ports, daemons, issues, services };
  if (!listeners.length && !apps.length && !processes.some(row => Object.hasOwn(scripts, row.role)))
    return { ...base, code: 3, status: 'absent' };
  if (daemons.length !== 1) issues.push('pm2_daemon_count');
  for (const role of Object.keys(scripts)) {
    const rows = apps.filter(row => row.role === role);
    const matching = processes.filter(row => row.role === role).map(row => row.id);
    if (role === 'worker' && !rows.length && !matching.length) continue;
    const app = rows.length === 1 ? rows[0] : null;
    const registeredChain = app ? chain(table, app.id) : [];
    const owners = [...new Set(listeners.filter(row => row.port === ports[role]).map(row => row.id))];
    const paths = owners.map(id => ({ id, chain: chain(table, id) }));
    services[role] = { registrations: rows, registeredChain, matching, listeners: paths };
    const problem = reason => issues.push(role + '_' + reason);
    if (!app) problem('registration_count');
    else {
      if (!app.online) problem('not_online');
      if (!app.cwdMatches || !app.entryMatches) problem('unexpected_target');
      if (!registeredChain.some(id => daemons.includes(id))) problem('unverified_parent');
      if (matching.some(id => !chain(table, id).includes(app.id))) problem('extra_instance');
    }
    if (ports[role]) {
      if (owners.length !== 1) problem('listener_count');
      if (app && paths.some(owner => !owner.chain.includes(app.id))) problem('listener_mismatch');
    }
  }
  return { ...base, code: issues.length ? 1 : 0, status: issues.length ? 'conflict' : 'owned' };
}

async function checkHttp(result) {
  const build = fs.readFileSync(path.join(root, 'apps/web/.next/BUILD_ID'), 'utf8').trim();
  if (!/^[\w-]{1,120}$/.test(build)) throw Error('invalid_build');
  async function probe(port, endpoint, verify) {
    try {
      const response = await fetch('http://127.0.0.1:' + port + endpoint, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      return { status: response.status, valid: response.ok && await verify(response) };
    } catch { return { status: null, valid: false }; }
  }
  const ready = async response => (await response.json())?.data?.status === 'ready';
  const [api, proxy, manifest] = await Promise.all([
    probe(result.ports.api, '/api/ready', ready), probe(result.ports.web, '/api/ready', ready),
    probe(result.ports.web, '/_next/static/' + build + '/_buildManifest.js', async res => (await res.text()).includes('__BUILD_MANIFEST')),
  ]);
  result.http = { api, proxy, manifest, build };
  if (!api.valid || !proxy.valid || !manifest.valid) {
    result.issues.push('http_unready');
    if (!result.code) Object.assign(result, { code: 1, status: 'unready' });
  }
}

async function inspect(options) {
  if (process.platform !== 'win32') throw Error('not_windows');
  const snapshot = inventory(options.ports);
  const pipe = fs.existsSync(rpcPipe);
  if (!pipe && snapshot.processes.some(row => row.role === 'daemon')) throw Error('pm2_unreachable');
  const result = assess({ ...snapshot, ports: options.ports, apps: pipe ? await readPm2() : [] });
  if (!options.ownershipOnly && result.code !== 3) await checkHttp(result);
  return result;
}

if (require.main === module) {
  const write = result => {
    process.exitCode = result.code;
    process.stdout.write(JSON.stringify({ at: new Date().toISOString(), ...result }) + '\n');
  };
  Promise.resolve().then(() => {
    const file = path.join(root, '.env');
    return inspect(parseOptions(process.argv.slice(2), process.env, fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8')) : {}));
  }).then(write, () => write({ code: 2, status: 'unknown', issues: ['inspection_failed'] }));
}
module.exports = { chain, assess, parseOptions, registrations };
