import { ServiceUnavailableException } from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';

// Discovery and execution must resolve the same top-level settings. Ignore
// assignments inside provider/MCP tables or multiline instruction blocks.
export function profileSettings(configPath: string) {
  const text = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
  const tables = new Map<string, Map<string, string>>(); let table = '', multiline: string | null = null;
  tables.set('', new Map());
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (multiline) { if (line.includes(multiline)) multiline = null; continue; }
    const assignment = line.match(/^([A-Za-z_][\w-]*)\s*=\s*(.*)$/);
    if (assignment && /^(?:"""|''')/.test(assignment[2])) {
      const quote = assignment[2].slice(0, 3);
      if (!assignment[2].slice(3).includes(quote)) multiline = quote;
      continue;
    }
    const heading = line.match(/^\[([^\[\]]+)\]\s*(?:#.*)?$/);
    if (heading) { table = heading[1].trim(); if (!tables.has(table)) tables.set(table, new Map()); continue; }
    if (assignment) tables.get(table)?.set(assignment[1], assignment[2]);
  }
  function string(value: string | undefined) {
    if (value === undefined) return undefined;
    const match = value.match(/^("(?:[^"\\]|\\.)*"|'[^']*')\s*(?:#.*)?$/);
    if (!match) throw new ServiceUnavailableException('小九文本连接配置格式不支持，请核对原provider设置');
    try { return match[1][0] === '"' ? JSON.parse(match[1]) as string : match[1].slice(1, -1); }
    catch { throw new ServiceUnavailableException('小九文本连接配置字符串无效'); }
  }
  return { tables, string };
}
