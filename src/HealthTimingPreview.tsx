import { healthTiming } from './health-timing';
import type { Health } from './model';

export function HealthTimingPreview({ health }: { health: Health }) {
  if (health.type === 'none') return null;
  const { delay, window, byWindow } = healthTiming(health);
  const valid = Number.isInteger(delay) && delay >= 0 && delay <= 3600 &&
    [health.timeout, health.interval, window].every((seconds) => Number.isInteger(seconds) && seconds > 0) &&
    (!byWindow || window <= 3600);
  return <section className="health-timing-preview" aria-label="健康检查时间轴">
    <h3>检查时间轴</h3>
    {valid ? <>
      <ol role="list">
        <li><strong>启动完成</strong><small>{delay ? `等待 ${delay} 秒` : '立即开始探测'}</small></li>
        <li><strong>开始探测</strong><small>单次最多 {health.timeout} 秒</small>
          <small>未通过后等待 {health.interval} 秒再试</small></li>
        <li><strong>{byWindow ? '等待窗口结束' : '达到重试上限'}</strong>
          <small>{byWindow ? `从首次探测起最多 ${window} 秒` : `最多探测 ${health.retries} 次，总窗口 ${window} 秒`}</small></li>
      </ol>
      <div className="health-timing-outcomes">
        <span className="task-tone-success">✓ 探测通过，继续部署</span>
        <span className="task-tone-failed">× {byWindow ? '到期未通过，判定失败' : '探测次数用尽仍未通过，判定失败'}</span>
      </div>
    </> : <p className="note">请填写有效的启动等待、单次超时、最长等待窗口和重试间隔。</p>}
  </section>;
}
