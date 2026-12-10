/** Electron 应以桌面进程启动，测试运行器的 Node 模式不应传给子进程。 */
export function desktopEnvironment(overrides: Record<string, string> = {}) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key.toUpperCase() !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  }
  return { ...env, ...overrides };
}
