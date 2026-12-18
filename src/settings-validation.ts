export function validCapacity(value: number) {
  return Number.isFinite(value) && value >= 0.01 && value <= 1024 && Number(value.toFixed(2)) === value;
}

const reasons: Record<string, string> = {
  ENOENT: '文件或目录不存在，请重新选择',
  EACCES: '权限不足，请检查目录读写权限',
  EPERM: '无权访问文件，请检查权限或关闭占用程序',
  EBUSY: '文件正在使用，请关闭占用程序后重试',
  ENOSPC: '磁盘剩余空间不足',
  ENOTEMPTY: '目录非空，未识别的内容已保留',
  EEXIST: '目标已存在，请选择其他位置',
  SQLITE_BUSY: '数据库正在使用，请稍后重试',
  SQLITE_LOCKED: '数据库已锁定，请稍后重试',
  SQLITE_FULL: '磁盘空间不足，无法写入数据库',
  SQLITE_READONLY: '数据库为只读，请检查写入权限',
};
export function settingsError(error: unknown) {
  const text = String(error).replace(/^(?:Error: )?Error invoking remote method '[^']+': /, '').replace(/^Error: /, '');
  const code = (error as { code?: string })?.code ?? text.match(/\b(?:E[A-Z]+|SQLITE_[A-Z]+)\b/)?.[0];
  if (code && reasons[code]) return reasons[code];
  if (code?.startsWith('SQLITE_') || /SqliteError|database is|database disk/i.test(text)) return '数据库读写失败，请检查权限、空间和数据库状态';
  return /[\u4e00-\u9fa5]/.test(text) ? text : '操作失败，请检查文件和目录权限后重试';
}
