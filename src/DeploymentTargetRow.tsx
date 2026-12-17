import { ChevronDown, Circle, CircleCheck, CircleX, Minus, Pencil, ScrollText, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { HashValue } from './DeployDetails';
import { HoverTip } from './design/ui/hover-tip';
import { Button } from './design/ui/button';
import { Checkbox } from './design/ui/checkbox';
import { BackupFields } from './forms';
import { fmtTime, modeLabel, remoteJar, serverAddress, type Backup, type Server, type Target } from './model';
import { deploymentTime, knownCommit } from './presentation';
import { Badge, Switch } from './ui';
import { EntityIcon } from './entity-icons';

// 只展示上次部署留下的结果，不能根据当前健康检查配置推断历史结果。
function deploymentHealth(state: string, deployed: boolean) {
  if (!deployed) return { label: '未部署', tone: 'neutral', Icon: Circle, tip: '尚无此目标的部署记录。' };
  switch (state) {
    case '上次检查通过':
    case '检查通过':
      return { label: '检查通过', tone: 'good', Icon: CircleCheck, tip: '上次部署或回滚时健康检查通过，不代表当前运行状态。' };
    case '上次健康检查失败':
    case '检查失败':
      return { label: '检查失败', tone: 'bad', Icon: CircleX, tip: '上次健康检查失败，请查看部署日志。' };
    case '未配置健康检查':
    case '健康未验证':
    case '未检测':
    case '未检查':
      return { label: '健康未验证', tone: 'neutral', Icon: Minus, tip: '上次部署未验证服务是否可用。' };
    default:
      return { label: '状态待核实', tone: 'warn', Icon: TriangleAlert,
        tip: state === '部署失败，运行状态待核实' ? '上次替换文件后部署失败，请在运维页核实服务状态。' : '无法确认上次部署结果，请查看部署记录。' };
  }
}

export function DeploymentTargetRow({ target, server, checked, onChecked, open, onOpen,
  backup, onBackup, overridden, onRestore, onCopy, onEdit, onLogs, children }: {
  target: Target;
  server?: Server;
  checked: boolean;
  onChecked: () => void;
  open: boolean;
  onOpen: () => void;
  backup: Backup;
  onBackup: (backup: Backup) => void;
  overridden: boolean;
  onRestore: () => void;
  onCopy: (value: string) => void;
  onEdit?: () => void;
  onLogs?: () => void;
  children?: ReactNode;
}) {
  const t = target;
  const deployedAt = deploymentTime(t.lastDeploy);
  const time = deployedAt && fmtTime(deployedAt);
  const { label, tone, Icon, tip } = deploymentHealth(t.healthState, !!deployedAt);
  const environment = t.production ? '正式环境' : '非正式环境';
  return (
    <article className={'deployment-target' + (checked ? ' checked' : '')}>
      <div className="target-compact deployment-target-main">
        <Checkbox aria-label={'选择' + t.name} aria-description={environment} checked={checked} onCheckedChange={onChecked} />
        <span className="record-icon"><EntityIcon kind="target" icon={t.icon} size={18} strokeWidth={1.5} /></span>
        <button className="target-identity" aria-expanded={open}
          aria-label={(open ? '收起' : '展开') + t.name + '详情'} aria-description={environment} onClick={onOpen}>
          <strong>
            <span className="target-identity-name" title={t.name}>{t.name}</span>
            {t.production && <Badge kind="warn">正式</Badge>}
          </strong>
          <small>{server ? serverAddress(server) + ' · ' + server.name : '未关联服务器'}</small>
        </button>
        <div className="target-artifact">
          <Badge>{modeLabel(t.mode)}</Badge>
          <HashValue label="Git 提交" value={t.currentCommit || knownCommit(t.version, t.currentHash)} onCopy={onCopy} />
        </div>
        <div className="target-health">
          <HoverTip content={tip} side="top" disableHoverableContent>
            <span className={'compact-status ' + tone} tabIndex={0}>
              <Icon size={14} aria-hidden="true" /><span>{label}</span>
            </span>
          </HoverTip>
          {time ? (
            <HoverTip content={'上次部署时间：' + time} disableHoverableContent>
              <time dateTime={deployedAt} tabIndex={0}>{time.slice(5, 16)}</time>
            </HoverTip>
          ) : <time>—</time>}
        </div>
        <div className="target-backup" title={overridden ? '本次覆盖' : '目标默认'}>
          <Switch label={t.name + '备份'} checked={backup.enabled}
            onChange={(enabled) => onBackup({ ...backup, enabled })} />
        </div>
        <div className="deployment-target-actions">
          {onLogs && <Button variant="ghost" size="icon-compact" aria-label={'查看线上日志 · ' + t.name}
            title="查看线上日志" onClick={onLogs}><ScrollText size={15} /></Button>}
          {onEdit && <Button variant="ghost" size="icon-compact" aria-label={'编辑' + t.name}
            onClick={onEdit}><Pencil size={15} /></Button>}
          <Button variant="ghost" size="icon-compact" aria-label={'本次策略 · ' + t.name}
            aria-expanded={open} onClick={onOpen}><ChevronDown size={15} /></Button>
        </div>
      </div>
      {open && (
        <div className="target-override">
          <p className="path">{remoteJar(t)}</p>
          <HashValue label="JAR 指纹" value={t.currentHash} onCopy={onCopy} />
          <BackupFields value={backup} onChange={onBackup} />
          {children}
          {!backup.enabled && <p className="warning">未启用备份，失败时不能依赖本次备份恢复。</p>}
          <Button variant="link" size="compact" onClick={onRestore}>恢复该目标默认策略</Button>
        </div>
      )}
    </article>
  );
}
