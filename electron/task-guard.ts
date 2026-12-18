/** 只对写入入口互斥，读取、凭据确认、取消和结果核实所需的响应仍可进入。 */
const messages = {
  migration: '正在处理数据目录，请等待完成或在设置页取消迁移',
  cleanup: '正在清理本机文件并保存结果，请等待完成',
  workbench: '正在核实远程工作台，请等待核实结束',
  backup: '正在处理远程备份，请等待操作和审计记录保存完成',
  operations: '服务运维正在执行，请等待结果',
  docker: '容器管理任务正在执行，请等待结束',
  image: '镜像任务正在执行，请等待结束',
  dispatch: '定时发布正在启动，请稍后再操作',
  download: '线上日志正在下载，请完成或取消下载',
  deploy: '部署或发布任务正在执行，请等待结束',
};
export type BusyTasks = Partial<Record<keyof typeof messages, boolean>>;

const writes: Record<string, keyof BusyTasks> = {
  start: 'deploy', recover: 'deploy', 'release-start': 'deploy', 'create-schedule': 'deploy',
  'operations-run': 'operations', 'operations-settle': 'operations',
  'docker-start': 'docker', 'docker-restore-compose-registration': 'docker',
  'download-backup': 'backup', 'apply-backups': 'backup', 'reconcile-backup': 'backup',
  'resolve-workbench': 'workbench', 'takeover-lock': 'workbench',
  'apply-cleanup': 'cleanup', 'apply-history-retention': 'cleanup', 'remove-old-data': 'cleanup',
  'migrate-directory': 'migration', 'switch-directory': 'migration',
  'image-start-import': 'image',
};

export function exitBlock(state: BusyTasks, includeDeployment = true) {
  for (const key of Object.keys(messages) as (keyof BusyTasks)[])
    if (state[key] && (key !== 'deploy' || includeDeployment)) return messages[key];
}

/** 覆盖异步获取凭据至实际任务登记、清理结束至落盘之间的空档。 */
export class TaskGuard {
  private pending?: keyof BusyTasks;

  constructor(private readonly read: () => BusyTasks) {}

  get starting() { return this.pending !== undefined; }

  state(): BusyTasks {
    return { ...this.read(), ...(this.pending && { [this.pending]: true }) };
  }

  async run(name: string, action: () => unknown) {
    const state = this.state();
    const kind = writes[name];
    if (kind || ['restart', 'install-update', 'import-config'].includes(name)) {
      const block = exitBlock({ ...state, download: state.download &&
        (kind === 'migration' || ['restart', 'install-update'].includes(name)) });
      if (block) throw new Error(block);
    }
    if (state.cleanup && ['prepare', 'reschedule', 'image-start-build'].includes(name))
      throw new Error(messages.cleanup);
    if (!kind) return action();
    this.pending = kind;
    try { return await action(); }
    finally { this.pending = undefined; }
  }
}
