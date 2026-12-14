'use strict';
// Dedicated scratch cluster only. No externally supplied URL, controller, port or credentials.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { Pool } = require('pg');
const assert = require('node:assert/strict');
const base = path.resolve('data/qa/learning-load');
const root = path.join(base, 'pg'), cluster = path.join(root, 'cluster');
const binary = path.resolve('data/tools/postgresql-17.11-5/pgsql/bin');
const config = path.join(root, 'credentials.local'), port = 15479, host = '127.0.0.1';
const identity = 'studyagent-perf-v1', admin = 'perf_private_admin', role = 'perf_private_api';
const seedName = /^perf_(smoke|full)_seed_[a-f0-9]{12}$/;
const runName = /^perf_(smoke|full)_run_[a-f0-9]{12}$/;

function isLocalDatabase(name, url) {
  if ((!seedName.test(name) && !runName.test(name)) || typeof url !== 'string') return false;
  const prefix = 'postgresql://' + role + ':', suffix = '@' + host + ':' + port + '/' + name;
  return url.startsWith(prefix) && url.endsWith(suffix) && /^[a-f0-9]{64}$/.test(url.slice(prefix.length, -suffix.length));
}

function validateLocation(location) {
  for (let cursor = location; ; cursor = path.dirname(cursor)) {
    assert(!fs.lstatSync(cursor, { throwIfNoEntry: false })?.isSymbolicLink(), 'Unexpected linked QA location');
    if (cursor === path.dirname(cursor)) break;
  }
}
function program(name, args) {
  const executable = path.join(binary, name + '.exe');
  validateLocation(executable);
  const env = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'WINDIR', 'COMSPEC', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']
    .filter(key => process.env[key]).map(key => [key, process.env[key]]));
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: root, env: { ...env, TEMP: root, TMP: root },
      windowsHide: true, shell: false, stdio: ['ignore', 'ignore', 'ignore'] });
    child.once('error', () => reject(Error(name + '_start_failed')));
    child.once('exit', code => code === 0 ? resolve() : reject(Error(name + '_failed')));
  });
}
async function available() {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(Error('dedicated_port_is_in_use')));
    server.listen(port, host, () => server.close(resolve));
  });
}
function read() {
  validateLocation(config); validateLocation(cluster);
  const data = JSON.parse(fs.readFileSync(config, 'utf8'));
  assert(data.identity === identity && data.port === port && data.cluster === cluster &&
    /^[a-f0-9]{64}$/.test(data.admin) && /^[a-f0-9]{64}$/.test(data.role) && fs.readFileSync(path.join(cluster, 'PG_VERSION'), 'utf8').trim() === '17');
  return data;
}
function verifyPid() {
  const file = path.join(cluster, 'postmaster.pid');
  validateLocation(file);
  const [pid, dir, timestamp, socket] = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  assert(Number(pid) > 0 && Number(timestamp) > 0 && path.resolve(dir) === cluster && Number(socket) === port);
  return Number(pid);
}
async function start() {
  validateLocation(root);
  validateLocation(path.join(root, 'postgres.log'));
  await available();
  const fresh = !fs.existsSync(root);
  if (fresh) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const data = { identity, port, cluster, admin: randomBytes(32).toString('hex'), role: randomBytes(32).toString('hex') };
    const pw = path.join(root, 'initial.tmp');
    fs.writeFileSync(pw, data.admin, { flag: 'wx', mode: 0o600 });
    try {
      await program('initdb', ['-D', cluster, '-U', admin, '--pwfile=' + pw, '--auth=scram-sha-256', '--locale=C', '--encoding=UTF8', '--no-instructions']);
    } finally { fs.unlinkSync(pw); }
    fs.writeFileSync(config, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
  }
  const data = read();
  assert(!fs.existsSync(path.join(cluster, 'postmaster.pid')), 'Unexpected existing postmaster file');
  await program('pg_ctl', ['start', '-D', cluster, '-l', path.join(root, 'postgres.log'), '-w', '-t', '40',
    '-o', '-p ' + port + ' -h ' + host + ' -c log_min_error_statement=panic -c log_parameter_max_length_on_error=0']);
  const pid = verifyPid();
  const control = new Pool({ host, port, database: 'postgres', user: admin, password: data.admin, ssl: false, max: 2, connectionTimeoutMillis: 5000 });
  const createdHere = new Set();
  async function stop() {
    await control.end();
    assert.equal(verifyPid(), pid);
    await program('pg_ctl', ['stop', '-D', cluster, '-m', 'fast', '-w', '-t', '40']);
  }
  try {
    const owner = (await control.query("SELECT current_setting('data_directory') AS dir, inet_server_port() AS port, current_user, current_setting('server_version') AS version")).rows[0];
    assert(path.resolve(owner.dir) === cluster && owner.port === port && owner.current_user === admin);
    if (fresh) await control.query("CREATE ROLE " + role + " LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '" + data.role + "'");
    const rights = (await control.query('SELECT rolsuper,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname=$1', [role])).rows[0];
    assert(rights && !rights.rolsuper && !rights.rolcreatedb && !rights.rolcreaterole);
    return {
      version: owner.version, port, stop,
      async database(name, template) {
        if (template) assert(runName.test(name) && seedName.test(template) && name.split('_')[1] === template.split('_')[1]);
        else assert(seedName.test(name));
        await control.query('CREATE DATABASE ' + name + ' OWNER ' + role + (template ? ' TEMPLATE ' + template : ''));
        createdHere.add(name);
        return 'postgresql://' + role + ':' + data.role + '@' + host + ':' + port + '/' + name;
      },
      async remove(name) {
        assert(runName.test(name) && createdHere.has(name));
        await control.query('DROP DATABASE ' + name);
        createdHere.delete(name);
      },
      async sampling(name) {
        assert(runName.test(name) && createdHere.has(name));
        const result = await control.query("SELECT count(*) FILTER (WHERE wait_event_type='Lock')::int AS waiting, " +
          "count(*) FILTER (WHERE state='active')::int AS active FROM pg_stat_activity WHERE datname=$1 AND usename=$2", [name, role]);
        return result.rows[0];
      },
    };
  } catch (error) { await stop(); throw error; }
}
module.exports = { start, validateLocation, base, isLocalDatabase };
