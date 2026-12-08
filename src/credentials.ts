import { type Server } from './model';
import { redactCredentials } from './credential-redaction';
/** 只存活于当前页面内存，不进入任务、配置、日志或序列化对象。 */
export class CredentialSession {
  private values = new Map<string, string>();
  set(values: Record<string, string>) {
    this.clear();
    for (const [id, value] of Object.entries(values)) this.values.set(id, value);
  }
  get(id: string) {
    return this.values.get(id);
  }
  redact(text: string) {
    const details = text
      .replace(/((?:password|passwd|passphrase|token|secret|api[-_]?key|密码|口令|令牌)["']?\s*[:=：]\s*|--(?:password|token|secret)\s+)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|\S+)/gi, '$1[已隐藏]')
      .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[已隐藏]@');
    return redactCredentials(details, this.values.values());
  }
  clear() {
    this.values.clear();
  }
}
export function credentialServers(servers: Server[]): Server[] {
  return [...new Map(servers.filter((s) => s.auth !== 'alias').map((s) => [s.id, s])).values()];
}
