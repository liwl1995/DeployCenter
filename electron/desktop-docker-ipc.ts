import { z } from 'zod';
import type { Server } from '../src/model';
import type { DesktopEvent } from '../src/platform';
import { dockerRunFieldLabel } from '../src/docker-run-validation';
import type { Storage } from './storage';
import type { DockerManagement } from './docker-management';
import { dockerReadSchema, dockerWriteSchema } from './docker-command';
import { exportDockerLoadedLogs } from './log-export';
import { sameServer } from './workspace';
import { text, type RegisterDesktopHandler } from './desktop-ipc';

export function registerDockerHandlers(handle: RegisterDesktopHandler, {
  dockerManagement, storage, getServer, emit, chooseLogExportFile, interrupted,
}: {
  dockerManagement: DockerManagement;
  storage: Storage;
  getServer: (value: unknown) => Server;
  emit: (event: DesktopEvent) => void;
  chooseLogExportFile: (name: string) => Promise<string | undefined>;
  interrupted: () => boolean;
}) {
  handle('docker-close-log', (value) => dockerManagement.closeLogConnection(z.uuid().parse(value)));
  handle('docker-cancel-inventory', (value) => dockerManagement.cancelInventory(z.uuid().parse(value)));
  handle('docker-export-loaded-logs', (name, content) => exportDockerLoadedLogs(name, content, chooseLogExportFile));
  handle('docker-read', async (serverId, supplied, raw) => {
    const server = getServer(serverId);
    const secret = text(supplied, 8192);
    const credentialUnchanged = storage.credentialSaveGuard(server.id);
    const request = dockerReadSchema.parse(raw);
    const result = await dockerManagement.read(storage.database(), server, secret, request, (snapshot) => {
      if (request.kind === 'list' && request.requestId) emit({ kind: 'docker-inventory', requestId: request.requestId, snapshot });
    });
    if (result.kind !== 'list' || !secret || server.auth === 'alias' || server.credentialMode !== 'windows') return result;
    // 仅在凭据已通过连接验证且服务器身份未变时保存。
    await storage.saveCredential(server.id, secret, () => {
      if (interrupted() || !credentialUnchanged()) return false;
      const current = storage.database().servers.find((entry) => entry.id === server.id);
      return !!current && current.credentialMode === 'windows' && sameServer(server, current);
    });
    return { ...result, credentialSaved: true };
  });
  handle('docker-start', (serverId, supplied, raw, approval) => {
    const parsed = dockerWriteSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const label = issue.path[0] === 'config' ? dockerRunFieldLabel(issue.path.slice(1)) + '：' : '';
      throw new Error(label + (issue.path[0] === 'config' || issue.code === 'custom' ? issue.message : 'Docker 操作参数无效，请检查输入。'));
    }
    return dockerManagement.start(storage.database(), getServer(serverId), text(supplied, 8192), parsed.data, text(approval, 1000));
  });
  handle('docker-jobs', () => dockerManagement.listJobs());
  handle('docker-restore-compose-registration', () => dockerManagement.restoreComposeRegistration());
  handle('docker-cancel', (value) => dockerManagement.cancel(text(value, 100)));
}
