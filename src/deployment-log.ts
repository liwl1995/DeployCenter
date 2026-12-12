import { seconds, type RunTarget, type Step } from './model';
import { logLevel, type LogLine } from './log-model';
import { stepNames } from './step-names';

export type DeploymentLogStage = {
  name: string;
  steps: Step[];
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped' | 'warning';
  duration: string;
  summary: string;
  unreached: boolean;
  ungroupedStep?: string;
};

export type DeploymentLog = {
  running: boolean;
  stages: DeploymentLogStage[];
  upload?: RunTarget['upload'];
  groupCommandOutput?: boolean;
  untimedStep?: string;
  onCopy: (text: string) => void;
};

export type DeploymentLogRow =
  | { kind: 'phase'; id: string; stage: DeploymentLogStage; warnings: number; collapsible: boolean }
  | { kind: 'step'; id: string; step: Step; time?: number }
  | { kind: 'output'; id: string; count: number; error: boolean; open: boolean }
  | { kind: 'upload'; id: string; line?: LogLine }
  | { kind: 'command'; id: string; line: LogLine; untimed?: boolean }
  | { kind: 'line'; id: string; line: LogLine; errorOutput?: boolean; untimed?: boolean };

export const entryLevel = (line: LogLine) => line.level ?? logLevel(line.text);

/** 只标记部署中心明确写出的成功结论，探测响应码、命令原文等仍按实际日志展示。 */
export const isDeploymentSuccess = (line: LogLine) => {
  const text = line.text.trim();
  if (line.kind === 'output')
    return line.stepKey === 'health' && /^第 \d+ 次探测 · HTTP GET 2\d{2} · 通过$/.test(text);
  return /^目标结果：(健康检查通过|检查通过)。?$/.test(text) ||
    /^本机健康检查第 \d+ 次：通过$/.test(text) ||
    /^(SSH 连接已建立：|JAR 完整性校验通过，SHA-256：|旧版本备份已保存：)/.test(text) ||
    /^(远端预检通过|远端文件大小与 SHA-256 均一致)。?$/.test(text);
};

export function deploymentLogRows(
  log: DeploymentLog,
  entries: LogLine[],
  visible: LogLine[],
  collapsed: ReadonlySet<string>,
  outputs: ReadonlyMap<string, boolean>,
  openLiveOutput: boolean,
  filtered: boolean,
  liveUpload: boolean,
  located?: string,
): DeploymentLogRow[] {
  const accepted = new Set(visible.map((line) => line.id));
  const byStep = new Map<string, LogLine[]>();
  const unknown: LogLine[] = [];
  const labels = new Map<string, string>();
  const keys = new Set<string>();
  for (const { steps } of log.stages) {
    for (const step of steps) {
      keys.add(step.key);
      labels.set(step.label, step.key);
      if (stepNames[step.key]) labels.set(stepNames[step.key], step.key);
    }
  }
  for (const line of entries) {
    const key = line.stepKey || labels.get(line.step || '') ||
      (!line.step && line.id.startsWith('build:') ? 'build' : '');
    if (!keys.has(key)) {
      if (accepted.has(line.id)) unknown.push(line);
      continue;
    }
    const group = byStep.get(key);
    if (group) group.push(line);
    else byStep.set(key, [line]);
  }
  const rows: DeploymentLogRow[] = [];
  const append = (line: LogLine, errorOutput = false) => {
    const untimed = !!log.untimedStep && line.stepKey === log.untimedStep;
    if (line.kind === 'upload') rows.push({ kind: 'upload', id: line.id, line });
    else if (line.kind === 'command') rows.push({ kind: 'command', id: line.id, line, untimed });
    else {
      if (line.command)
        rows.push({ kind: 'command', id: 'command:' + line.id, line });
      rows.push({ kind: 'line', id: line.id, line, errorOutput, untimed: untimed && line.kind === 'output' });
    }
  };
  for (const [index, stage] of log.stages.entries()) {
    const steps = stage.steps.filter((step) => {
      const items = byStep.get(step.key) || [];
      return filtered ? items.some((line) => accepted.has(line.id))
        : items.length > 0 || (!stage.unreached && !!step.status && step.status !== 'pending');
    });
    if (filtered ? !steps.length : stage.status === 'pending' && !stage.unreached && !steps.length) continue;
    const id = 'phase:' + index;
    const warnings = stage.steps.reduce(
      (count, step) => count + (byStep.get(step.key) || []).filter((line) => entryLevel(line) === 'warning').length,
      0,
    );
    rows.push({ kind: 'phase', id, stage, warnings, collapsible: steps.length > 0 });
    if (collapsed.has(id)) continue;

    for (const step of steps) {
      const items = byStep.get(step.key) || [];
      if (step.key !== stage.ungroupedStep)
        rows.push({ kind: 'step', id: 'step:' + step.key, step,
          time: items.find((line) => line.time !== undefined)?.time ?? step.startedAt });
      let previousCommand: string | undefined;
      for (let cursor = 0; cursor < items.length;) {
        const line = items[cursor++];
        if (!accepted.has(line.id)) continue;
        // 步骤标题承担开始、结束和计时，带明确原因的结果行继续展示。
        if (line.kind === 'step' && /^(?:开始|完成)：/.test(line.text)) continue;
        const isOutput = line.kind === 'output' &&
          (log.groupCommandOutput || step.key === 'build' || step.status === 'failed' || line.source === 'remote');
        if (isOutput) {
          const block = [line];
          while (items[cursor]?.kind === 'output') {
            const next = items[cursor++];
            if (accepted.has(next.id)) block.push(next);
          }
          const error = step.status === 'failed' &&
            (log.groupCommandOutput || block.some((item) => entryLevel(item) === 'error'));
          const id = 'output:' + line.id;
          const open = block.some((item) => item.id === located) ||
            (outputs.get(id) ?? (filtered || error || openLiveOutput));
          rows.push({ kind: 'output', id, count: block.length, error, open });
          if (open) block.forEach((item) => append(item, error));
          continue;
        }
        if (line.command && line.command === previousCommand) append({ ...line, command: undefined });
        else append(line);
        previousCommand = line.command;
      }
      if (step.key !== 'upload' || filtered) continue;
      if (items.some((line) => line.kind === 'upload')) continue;
      if (liveUpload) rows.push({ kind: 'upload', id: 'upload:live' });
      if (step.status === 'success' && log.upload?.total && log.upload.bytes >= log.upload.total) {
        const size = (log.upload.total / 1048576).toFixed(1);
        const average = log.upload.speed > 0 ? ' · 平均 ' + (log.upload.speed / 1048576).toFixed(1) + ' MB/s' : '';
        rows.push({
          kind: 'upload', id: 'upload:history',
          line: { id: 'upload:history', time: step.endedAt, text: '上传完成 · 100% · ' + size + ' / ' + size + ' MB' +
            average + (step.elapsed === undefined ? '' : ' · 耗时 ' + seconds(step.elapsed)) },
        });
      }
    }
  }
  if (unknown.length) {
    const stage: DeploymentLogStage = {
      name: '其他输出', steps: [], status: 'pending', summary: '步骤未记录', duration: '—', unreached: false,
    };
    const id = 'phase:other';
    rows.push({ kind: 'phase', id, stage, warnings: 0, collapsible: true });
    if (!collapsed.has(id)) unknown.forEach((line) => append(line));
  }
  return rows;
}
