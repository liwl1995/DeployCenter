import { Button } from './design/ui/button';
import { Box, FolderOpen, Plus } from 'lucide-react';
import { useState } from 'react';
import type { Database, Preset } from './model';
import { Card, Field, Modal } from './ui';
import { MoreMenu } from './EntityActions';
import { selectedOverrides } from './serial-release';
import { presetReason } from './workspace-model';

export function EmptyServiceWorkspace({ onAdd, onImport }: { onAdd: () => void; onImport: () => void }) {
  return (
    <section className="empty-service-workspace" aria-labelledby="empty-service-heading">
      <div className="empty-service-icon"><Box size={20} strokeWidth={1.5} aria-hidden /></div>
      <h2 id="empty-service-heading">还没有服务</h2>
      <p>添加要部署的 Java 服务，即可在工作台配置部署目标。</p>
      <div className="empty-service-actions">
        <Button size="regular" onClick={onAdd}><Plus size={16} />添加服务</Button>
        <Button variant="neutral" size="regular" onClick={onImport}><FolderOpen size={16} />导入配置</Button>
      </div>
    </section>
  );
}
export function PresetShelf({
  db,
  choice,
  onChange,
  onLoad,
  disabled = false,
  pinnedOnly = false,
}: {
  db: Database;
  choice?: Omit<Preset, 'id' | 'name' | 'pinned'>;
  onChange: (presets: Preset[]) => void;
  onLoad: (p: Preset) => void;
  disabled?: boolean;
  pinnedOnly?: boolean;
}) {
  const [editing, setEditing] = useState<Preset>(),
    [removing, setRemoving] = useState<Preset>();
  const editingTargets = db.targets.filter((target) => target.serviceId === editing?.serviceId);
  const canSave = !!editing?.serviceId && editing.targetIds.some((id) => editingTargets.some((target) => target.id === id));
  const presets = db.presets || [],
    visible = pinnedOnly ? presets.filter((p) => p.pinned) : presets;
  return (
    <Card
      title="部署预设"
      action={
        choice && (
          <Button
            variant="link" size="compact"
            disabled={disabled || !choice.targetIds.length}
            onClick={() => setEditing({ ...structuredClone(choice), id: '', name: '', pinned: true })}
          >
            保存当前选择
          </Button>
        )
      }
    >
      <p className="note">载入后重新检查并进入确认页，正式环境仍需逐项确认名称。</p>
      <div className="preset-list">
        {visible.map((p) => {
          const reason = presetReason(db, p);
          return <div className="list-row" key={p.id}>
            <div className="grow">
              <strong>{p.name}</strong>
              <p className="muted">
                {db.services.find((s) => s.id === p.serviceId)?.name || '服务已删除'} ·{' '}
                {p.targetIds
                  .map((id) => db.targets.find((t) => t.id === id)?.name || '目标已删除')
                  .join('、')}{' '}
                · {p.build === 'rebuild' ? '重新构建' : '使用现有 JAR'}
              </p>
              {reason && <p className="warning">{reason}</p>}
            </div>
            <span>
              <Button
                variant="neutral" size="compact"
                disabled={disabled || !!reason}
                onClick={() => onLoad(p)}
              >
                载入
              </Button>
            </span>
            <MoreMenu
              label={p.name + '预设操作'}
              actions={[
                {
                  label: p.pinned ? '取消固定' : '固定到首页',
                  onClick: () =>
                    onChange(presets.map((v) => (v.id === p.id ? { ...v, pinned: !v.pinned } : v))),
                },
                {
                  label: '编辑预设',
                  onClick: () => setEditing(structuredClone(p)),
                },
                { label: '删除预设', destructive: true, onClick: () => setRemoving(p) },
              ]}
            />
          </div>;
        })}
      </div>
      {!visible.length && (
        <p className="empty">
          {pinnedOnly
            ? '尚无固定预设，在一键部署页保存常用选择。'
            : '尚无预设，可保存当前服务和目标选择。'}
        </p>
      )}
      {editing && (
        <Modal
          title={editing.id ? '编辑部署预设' : '保存部署预设'}
          onClose={() => setEditing(undefined)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const name = editing.name.trim();
              if (!canSave || !name || presets.some((p) => p.id !== editing.id && p.name === name)) return;
              const targetIds = editing.targetIds.filter((id) => editingTargets.some((target) => target.id === id));
              const next = { ...editing, id: editing.id || crypto.randomUUID(), name, targetIds,
                overrides: selectedOverrides(targetIds, editing.overrides) };
              onChange(editing.id ? presets.map((p) => p.id === editing.id ? next : p) : [...presets, next]);
              setEditing(undefined);
            }}
          >
            <Field label="预设名称">
              <input
                required
                maxLength={100}
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                data-autofocus
              />
            </Field>
            {presets.some((p) => p.id !== editing.id && p.name === editing.name.trim()) && (
              <p className="warning">名称已存在。</p>
            )}
            {editing.id && <>
              <Field label="服务">
                <select value={db.services.some((service) => service.id === editing.serviceId) ? editing.serviceId : ''}
                  onChange={(event) => setEditing({ ...editing, serviceId: event.target.value, targetIds: [], overrides: {} })}>
                  <option value="" disabled>请选择服务</option>
                  {db.services.map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}
                </select>
              </Field>
              <Field label="构建方式">
                <select value={editing.build} onChange={(event) => setEditing({ ...editing, build: event.target.value === 'existing' ? 'existing' : 'rebuild' })}>
                  <option value="rebuild">重新构建</option>
                  <option value="existing">使用现有 JAR</option>
                </select>
              </Field>
              <div className="stack" role="group" aria-label="部署目标">
                {editingTargets.map((target) => <label className="check-row" key={target.id}>
                  <input type="checkbox" checked={editing.targetIds.includes(target.id)} onChange={(event) => setEditing({
                    ...editing, targetIds: event.target.checked ? [...editing.targetIds, target.id] : editing.targetIds.filter((id) => id !== target.id),
                  })} />{target.name}{target.production && ' · 正式'}
                </label>)}
              </div>
            </>}
            <p className="note">载入预设后会重新预检并要求确认当前配置。</p>
            <div className="modal-actions">
              <Button variant="neutral" size="compact" type="button" onClick={() => setEditing(undefined)}>
                取消
              </Button>
              <Button variant="default" size="compact" type="submit" disabled={!canSave}>
                保存预设
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {removing && (
        <Modal title="删除预设" onClose={() => setRemoving(undefined)}>
          <p>删除「{removing.name}」？服务、目标和部署历史会保留。</p>
          <div className="modal-actions">
            <Button variant="neutral" size="compact" onClick={() => setRemoving(undefined)}>
              取消
            </Button>
            <Button
              variant="danger" size="compact"
              onClick={() => {
                onChange(presets.filter((p) => p.id !== removing.id));
                setRemoving(undefined);
              }}
            >
              确认删除
            </Button>
          </div>
        </Modal>
      )}
    </Card>
  );
}
