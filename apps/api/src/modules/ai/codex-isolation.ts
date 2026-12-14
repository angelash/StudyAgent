/**
 * Codex CLI settings shared by every server-side model call. The CLI is used only as a
 * model client: no shell, browser, MCP, image viewing, web search or inherited shell
 * environment. Callers still pass an empty working directory and an allowlisted env.
 */
export const CODEX_DISABLED_FEATURES = ['shell_tool', 'shell_snapshot', 'apps', 'plugins', 'remote_plugin', 'hooks', 'memories',
  'browser_use', 'browser_use_external', 'browser_use_full_cdp_access', 'in_app_browser', 'computer_use',
  'image_generation', 'multi_agent', 'goals', 'code_mode_host', 'skill_mcp_dependency_install', 'tool_suggest',
  'view_image', 'code_mode', 'auth_elicitation', 'tool_call_mcp_elicitation'] as const;

export function codexIsolationArgs(): string[] {
  const args = ['-c', 'web_search="disabled"', '-c', 'tools.view_image=false', '-c', 'shell_environment_policy.inherit="none"',
    '-c', 'history.persistence="none"', '-c', 'project_doc_max_bytes=0'];
  for (const feature of CODEX_DISABLED_FEATURES) args.push('-c', 'features.' + feature + '=false');
  return args;
}

/** Keep the selected CLI profile and its configured provider credentials, without discovering the operator's personal skills. */
export function isolatedCodexEnvironment(allowlisted: NodeJS.ProcessEnv, cwd: string): NodeJS.ProcessEnv {
  return { ...allowlisted, HOME: cwd, USERPROFILE: cwd, TMP: cwd, TEMP: cwd, TMPDIR: cwd };
}
