import { mkdir, stat } from 'node:fs/promises';
import { snapshotJar, resolveBuild, gitInfo } from './files';
import { runProcess } from './process';
import { createTransport } from './ssh';
import type { EngineDependencies, CredentialProvider } from './capabilities';
import { redactCredentials } from '../src/credential-redaction';
export class MemoryCredentials implements CredentialProvider {
  constructor(private values: Record<string, string>) {}
  get(id: string) {
    return this.values[id];
  }
  clear() {
    this.values = {};
  }
  redact(text: string) {
    return redactCredentials(text, Object.values(this.values));
  }
}
export function nativeCapabilities(
  values: Record<string, string>,
  sources: import('./files').SnapshotSource[] = [],
): EngineDependencies {
  return {
    clock: { now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
    commands: { run: runProcess, resolveBuild, gitInfo },
    files: {
      mkdir: (dir) => mkdir(dir, { recursive: true }).then(() => undefined),
      stat: (file) => stat(file).catch(() => undefined),
      snapshot: (file, id, dir, signal) => snapshotJar(file, id, dir, signal, sources),
    },
    credentials: new MemoryCredentials(values),
    remote: createTransport,
  };
}
