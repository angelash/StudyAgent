/** Only fixed runtime settings belong here. API keys, database settings and runtime injection options stay in the parent. */
const system = ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'SYSTEMDRIVE', 'LANG', 'LC_ALL', 'TEMP', 'TMP', 'TMPDIR'];
const python = ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOME', 'LD_LIBRARY_PATH'];
const skill = ['CODEX_HOME', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE'];

export function childEnvironment(kind: 'native' | 'document' | 'image', directory?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const keys = kind === 'native' ? system : kind === 'document' ? [...system, ...python] : [...system, ...python, ...skill];
  for (const key of keys) if (process.env[key] !== undefined) env[key] = process.env[key];
  if (directory) Object.assign(env, { TEMP: directory, TMP: directory, TMPDIR: directory });
  if (kind !== 'native') env.PYTHONDONTWRITEBYTECODE = '1';
  if (kind === 'document') Object.assign(env, { HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' });
  return env;
}
