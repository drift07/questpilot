import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';

// Covers every supported provider's key format and leaves out anything that could break out of
// the line or be reinterpreted by dotenv (whitespace, quotes, #, $, backslash).
const SAFE_KEY = /^[A-Za-z0-9_\-.~+/=:]{8,512}$/;

export function isSafeKeyValue(value: string): boolean {
  return SAFE_KEY.test(value);
}

/** Sets one variable in .env text, leaving every other line and the newline style untouched. */
export function upsertEnvLine(source: string, name: string, value: string): string {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const line = `${name}=${value}`;
  const isTarget = (l: string) => new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`).test(l);

  const lines = source === '' ? [] : source.split(/\r?\n/);
  const first = lines.findIndex(isTarget);
  if (first === -1) {
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
    return [...lines, line, ''].join(eol);
  }
  // dotenv keeps the last duplicate, so a leftover one would override the saved key.
  return lines
    .map((l, i) => (i === first ? line : l))
    .filter((l, i) => i <= first || !isTarget(l))
    .join(eol);
}

let writeQueue: Promise<void> = Promise.resolve();

/** Writes through a temporary file so a crash cannot leave a half-written .env behind. */
export function saveEnvKey(envPath: string, name: string, value: string): Promise<void> {
  if (!isSafeKeyValue(value)) {
    return Promise.reject(new Error('That does not look like an API key.'));
  }
  const write = async () => {
    const current = await readFile(envPath, 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return '';
      throw err;
    });
    const tempPath = `${envPath}.${randomUUID()}.local`;
    try {
      await writeFile(tempPath, upsertEnvLine(current, name, value), { mode: 0o600 });
      await rename(tempPath, envPath);
    } catch (err) {
      await rm(tempPath, { force: true });
      throw err;
    }
  };
  const result = writeQueue.then(write);
  writeQueue = result.catch(() => {});
  return result;
}
