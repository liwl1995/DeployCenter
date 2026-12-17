import { useId } from 'react';
import { Button } from './design/ui/button';
import { Field, InputWithEnd, Switch } from './ui';
import { desktop } from './platform';
import type { Target } from './model';

const modes = [
  { value: 'jar', name: '普通 JAR', description: '替换服务器上的 JAR，通过命令停止和启动服务。' },
  { value: 'docker', name: 'Docker JAR', description: '替换宿主机绑定的 JAR，再启动已有容器。' },
] as const;

const showCommandTemplates = false;

export function TargetRuntimeFields({ error, value, update, generateCommand, advancedOpen, onAdvancedOpen }: {
  error: (key: 'start' | 'container' | 'containerJar' | 'timeout' | 'stability') => string | undefined;
  value: Target;
  update: <K extends keyof Target>(key: K, value: Target[K]) => void;
  generateCommand: (action: 'stop' | 'start') => void;
  advancedOpen: boolean;
  onAdvancedOpen: (open: boolean) => void;
}) {
  const id = useId();
  const plain = value.mode === 'jar';
  const timeout = value.commandTimeout ?? 120;
  const observation = value.stabilitySeconds ?? 5;
  const advancedCount = Number(plain && !!value.restart.trim()) + Number(!!desktop && timeout !== 120) +
    Number(!!desktop && !plain && observation !== 5);

  return <div className="target-runtime-fields">
    <fieldset className="target-mode-fieldset" aria-label="部署方式">
      <div className="target-mode-options">
        {modes.map((mode) => <label key={mode.value} data-selected={mode.value === value.mode}>
          <input type="radio" name={id + '-mode'} value={mode.value} checked={mode.value === value.mode}
            aria-labelledby={id + '-' + mode.value} aria-describedby={id + '-' + mode.value + '-detail'}
            onChange={() => update('mode', mode.value)} />
          <span><strong id={id + '-' + mode.value}>{mode.name}</strong>
            <small id={id + '-' + mode.value + '-detail'}>{mode.description}</small></span>
        </label>)}
      </div>
      <p className="note">切换方式时，本次编辑中已填写的内容会保留。</p>
    </fieldset>
    {plain ? <div className="form-grid target-plain-runtime">
      {(['stop', 'start'] as const).map((action) => {
        const label = action === 'stop' ? '停止命令' : '启动命令';
        const required = action === 'start' && !value.restart.trim();
        return <Field error={action === 'start' ? error('start') : undefined} key={action} label={label} hideHelp
          labelAction={showCommandTemplates ? <Button type="button" variant="neutral" size="compact"
            aria-label={'生成' + label} title="适用于支持直接执行 JAR 启停的服务"
            onClick={() => generateCommand(action)}>生成</Button> : undefined}
          hint={action === 'stop' ? '留空时跳过停止命令。' : '已配置替代重启命令时可留空。'}>
          <input className="target-run-command" spellCheck={false} required={required} value={value[action]}
            onChange={(event) => update(action, event.target.value)} />
        </Field>;
      })}
      <p className="note wide">命令通过 SSH 在 {value.directory ? <code className="path">{value.directory}</code> : '远程 JAR 目录'} 下执行。</p>
      <Field label="停止命令非零时" wide>
        <select value={value.stopFailure} onChange={(event) => update('stopFailure', event.target.value as Target['stopFailure'])}>
          <option value="warn">作为警告（允许服务原本未运行）</option>
          <option value="fail">终止部署</option>
        </select>
      </Field>
      <Switch label="替换后执行 chmod +x" description="开启后为替换的 JAR 添加执行权限。"
        checked={value.chmod} onChange={(checked) => update('chmod', checked)} />
    </div> : <div className="form-grid">
      <Field label="容器名称" error={error('container')} wide hint="填写目标服务器上已有的容器名称。">
        <input required value={value.container} placeholder="例如 example-app"
          onChange={(event) => update('container', event.target.value)} />
      </Field>
      <Field label="挂载方式">
        <select value={value.mount} onChange={(event) => update('mount', event.target.value as Target['mount'])}>
          <option value="directory">目录绑定</option>
          <option value="file">单文件绑定</option>
        </select>
      </Field>
      <Field label="容器内 JAR 路径" error={error('containerJar')} hint="填容器内部看到的绝对路径。">
        <input required value={value.containerJar} title={value.containerJar || undefined} placeholder="例如 /app/app.jar"
          onChange={(event) => update('containerJar', event.target.value)} />
      </Field>
    </div>}
    {(desktop || plain) && <details className="workspace-disclosure target-runtime-advanced" open={advancedOpen}
      onToggle={(event) => onAdvancedOpen(event.currentTarget.open)}>
      <summary><strong>高级</strong><span>{advancedCount ? `已自定义 ${advancedCount} 项` : '使用默认设置'}</span></summary>
      <div className="disclosure-body form-grid">
        {plain && <Field label="替代重启命令" wide={!desktop}>
          <input className="target-run-command" spellCheck={false} value={value.restart} placeholder="选填"
            onChange={(event) => update('restart', event.target.value)} />
        </Field>}
        {desktop && !plain && <Field label="容器稳定性观察" error={error('stability')}>
          <InputWithEnd type="number" min="1" max="300" value={observation} aria-description="单位为秒"
            end={<span className="target-time-unit" aria-hidden="true">秒</span>}
            onChange={(event) => update('stabilitySeconds', Number(event.target.value))} />
        </Field>}
        {desktop && <Field label="远程命令超时" error={error('timeout')}>
          <InputWithEnd type="number" min="5" max="3600" value={timeout} aria-description="单位为秒"
            end={<span className="target-time-unit" aria-hidden="true">秒</span>}
            onChange={(event) => update('commandTimeout', Number(event.target.value))} />
        </Field>}
      </div>
    </details>}
  </div>;
}
