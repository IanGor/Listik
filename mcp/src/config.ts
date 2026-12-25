import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { normalizeServer } from '../../src/sync/client';

export interface ListikConfig {
  server: string;
  docId: string;
  passphrase: string;
}

export const defaultConfigPath = (): string =>
  process.env.LISTIK_CONFIG ?? join(homedir(), '.config', 'listik-mcp', 'config.json');

export const defaultCacheDir = (): string =>
  process.env.LISTIK_CACHE_DIR ?? join(homedir(), '.cache', 'listik-mcp');

function readConfigFile(path: string): Partial<ListikConfig> {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<ListikConfig>;
    return {
      server: typeof raw.server === 'string' ? raw.server : undefined,
      docId: typeof raw.docId === 'string' ? raw.docId : undefined,
      passphrase: typeof raw.passphrase === 'string' ? raw.passphrase : undefined,
    };
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(`Failed to read Listik config at ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function loadConfig(overrides: Partial<ListikConfig> = {}, configPath = defaultConfigPath()): ListikConfig {
  const file = readConfigFile(configPath);
  const server = (overrides.server ?? process.env.LISTIK_SERVER ?? file.server ?? '').trim();
  const docId = (overrides.docId ?? process.env.LISTIK_DOC_ID ?? file.docId ?? '').trim();
  const passphrase = overrides.passphrase ?? process.env.LISTIK_PASSPHRASE ?? file.passphrase ?? '';

  const missing: string[] = [];
  if (!server) missing.push('server (LISTIK_SERVER)');
  if (!docId) missing.push('docId (LISTIK_DOC_ID)');
  if (!passphrase) missing.push('passphrase (LISTIK_PASSPHRASE)');

  if (missing.length) {
    throw new Error(
      `Listik is not configured: missing ${missing.join(', ')}. ` +
      `Run "listik-cli login" to save credentials to ${configPath}, or set LISTIK_SERVER, LISTIK_DOC_ID, and LISTIK_PASSPHRASE.`,
    );
  }

  return { server: normalizeServer(server), docId, passphrase };
}

export function writeFileAtomicSecure(path: string, data: string): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, path);
}

export function saveConfig(config: ListikConfig, configPath = defaultConfigPath()): void {
  const normalized: ListikConfig = {
    server: normalizeServer(config.server),
    docId: config.docId.trim(),
    passphrase: config.passphrase,
  };
  writeFileAtomicSecure(configPath, `${JSON.stringify(normalized, null, 2)}\n`);
}

export function cachePathFor(config: ListikConfig, cacheDir = defaultCacheDir()): string {
  const key = createHash('sha256')
    .update(`${normalizeServer(config.server)}|${config.docId}|${config.passphrase}`)
    .digest('hex')
    .slice(0, 16);
  return join(cacheDir, `${key}.json`);
}
