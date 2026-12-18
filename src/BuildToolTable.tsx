import { CircleX } from 'lucide-react';
import { useState } from 'react';
import { CompactStatus, compactVersion, shortReason } from './compact-list';
import { MoreMenu, type MenuAction } from './EntityActions';
import { Modal } from './ui';

export type BuildToolCheck = { ok: boolean; text: string };

type ToolRow = {
  id: string;
  name: string;
  path: string;
  references: string[];
  check?: BuildToolCheck;
  checking: boolean;
  waiting?: boolean;
  actions: MenuAction[];
};

export function BuildToolTable({ kind, rows, onCopy, onOpen }: {
  kind: 'jdk' | 'maven';
  rows: ToolRow[];
  onCopy?: (value: string) => void;
  onOpen?: (path: string) => void;
}) {
  const title = kind === 'jdk' ? 'JDK' : 'Maven';
  const [references, setReferences] = useState<{ name: string; services: string[] }>();
  return <>
    <table className={'compact-table ' + kind + '-table'} aria-label={'本机 ' + title + ' 列表'}>
      <colgroup><col className="tool-state-col" /><col className="tool-name-col" />
        <col className="tool-version-col" /><col /><col className="tool-refs-col" /><col className="tool-menu-col" /></colgroup>
      <thead><tr><th scope="col">状态</th><th scope="col">名称</th><th scope="col">实际版本</th>
        <th scope="col">{kind === 'jdk' ? '安装路径' : '可执行文件'}</th><th scope="col">关联服务</th>
        <th scope="col"><span className="compact-visually-hidden">操作</span></th></tr></thead>
      <tbody>{rows.map((row) => {
        const { checking, check } = row;
        const status = checking ? '检测中' : check ? (check.ok ? '可用' : '不可用') : row.waiting ? '等待检测' : '未检测';
        const tone = checking ? 'progress' : check ? (check.ok ? 'good' : 'warn') : 'neutral';
        const detail = check?.ok && kind === 'maven' ? '使用系统 Java 环境\n' + check.text : check?.text;
        const menu = [
          ...row.actions.filter((action) => !action.destructive),
          ...(row.references.length ? [{ label: '查看关联服务', onClick: () => setReferences({
            name: row.name, services: row.references,
          }) }] : []),
          ...(onCopy ? [{ label: '复制路径', onClick: () => onCopy(row.path) }] : []),
          ...(onOpen ? [{ label: '打开安装目录', onClick: () => onOpen(row.path) }] : []),
          ...row.actions.filter((action) => action.destructive),
        ];
        return <tr key={row.id} className="compact-data-row" aria-label={title + ' ' + row.name}>
          <td>{!checking && check && !check.ok
            ? <span className="compact-status bad" title={shortReason(check.text)}><CircleX size={14} />不可用</span>
            : <CompactStatus label={status} tone={tone} detail={detail} />}</td>
          <td><strong className="compact-ellipsis" title={row.name}>{row.name}</strong></td>
          <td><span className="compact-ellipsis compact-mono" title={detail}>
            {check?.ok ? compactVersion(check.text, kind) : '—'}
          </span></td>
          <td><span className="compact-ellipsis compact-path" title={row.path}>{row.path}</span></td>
          <td title={row.references.join('、')}>{row.references.length} 个服务</td>
          <td><MoreMenu label={'更多 ' + title + ' 操作 · ' + row.name} actions={menu} /></td>
        </tr>;
      })}</tbody>
    </table>
    {references && <Modal title={references.name + ' · 关联服务'} onClose={() => setReferences(undefined)}>
      <ul>{references.services.map((name, index) => <li key={index}>{name}</li>)}</ul>
    </Modal>}
  </>;
}
