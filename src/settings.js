// Remembers the chosen printer, and each printer's own paper, between runs.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function settingsPath(env = process.env, platform = process.platform) {
  const base = platform === 'win32' ? env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming')
    : platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
      : env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config');
  return path.join(base, 'tillroll', 'settings.json');
}

// A missing or broken file means starting fresh, never failing to start.
export function loadSettings(file) {
  const empty = { printer: null, papers: {} };
  if (!file) return empty;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const papers = data?.papers && typeof data.papers === 'object' && !Array.isArray(data.papers) ? data.papers : {};
    return { printer: typeof data?.printer === 'string' ? data.printer : null, papers };
  } catch {
    return empty;
  }
}

export function saveSettings(file, settings) {
  if (!file) return true;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`);
    renameSync(temp, file);
    return true;
  } catch {
    return false;
  }
}
