import { stripVTControlCharacters } from 'node:util';

const failures: [RegExp, string][] = [
  [/port is already allocated|address already in use|ports are not available|port .*already in use/i, '服务器端口已被占用'],
  [/container name .*already in use|name is already in use|already exists/i, '资源名称已被占用'],
  [/permission denied|operation not permitted|access denied connecting to.*daemon/i, '当前 SSH 用户没有所需的服务器或 Docker 权限'],
  [/unauthorized|authentication required|pull access denied|requested access to the resource is denied|insufficient_scope|no basic auth credentials/i, '镜像仓库拒绝访问，请检查镜像地址和服务器上的仓库登录'],
  [/toomanyrequests|too many requests|rate limit/i, '镜像仓库请求频率超限'],
  [/no such image|manifest unknown|manifest.*not found|no matching manifest/i, '找不到镜像、标签或对应的平台'],
  [/no such container|no such network|no such volume|network .*not found/i, '远端资源已不存在，请刷新列表'],
  [/no space left on device|disk quota exceeded/i, '服务器磁盘空间或配额不足'],
  [/volume is in use|active endpoints|image is being used|resource is in use|container is running/i, '资源仍在运行或被引用'],
  [/cannot connect to the docker daemon|is the docker daemon running/i, '无法连接服务器上的 Docker 服务'],
  [/no such host|temporary failure in name resolution|connection refused|network is unreachable|i\/o timeout|tls handshake timeout/i, '服务器访问 Docker 服务或镜像仓库时连接失败'],
  [/is unhealthy|health check failed|dependency failed to start/i, 'Compose 服务未通过健康检查或依赖服务启动失败'],
  [/yaml:|invalid compose|validating .*compose|no configuration file provided/i, 'Compose 配置无法解析或缺少配置文件'],
];

/** 远端报错可能包含令牌和插值后的配置，只返回本机定义的诊断。 */
export function dockerFailureReason(output: string) {
  const tail = stripVTControlCharacters(output.slice(-16384));
  return failures.find(([pattern]) => pattern.test(tail))?.[1];
}

const stages: Record<string, string> = {
  'pulling fs layer': '等待下载', waiting: '等待', downloading: '下载中', extracting: '解包中',
  'verifying checksum': '校验中', 'download complete': '下载完成', 'pull complete': '拉取完成',
  'already exists': '镜像层已存在', preparing: '准备推送', pushing: '推送中', pushed: '推送完成',
  'layer already exists': '镜像层已存在',
  pulling: '拉取中', pulled: '拉取完成', creating: '创建中', created: '已创建',
  recreating: '重建中', recreated: '已重建', starting: '启动中', started: '已启动',
  running: '运行中', healthy: '健康检查通过', unhealthy: '健康检查失败',
  stopping: '停止中', stopped: '已停止', removing: '移除中', removed: '已移除',
};

export function dockerProgressLine(line: string) {
  const layer = /^([a-f\d]{12,64}):\s+(Pulling fs layer|Waiting|Downloading|Extracting|Verifying Checksum|Download complete|Pull complete|Already exists|Preparing|Pushing|Pushed|Layer already exists)(?:\s+\[[=> ]+\]\s*(\d+(?:\.\d+)?\s*[kMGT]?B\s*\/\s*\d+(?:\.\d+)?\s*[kMGT]?B))?\s*$/i.exec(line);
  if (layer) return '镜像层 ' + layer[1] + ' · ' + stages[layer[2].toLowerCase()] + (layer[3] ? ' ' + layer[3] : '');
  const resource = /^(?:(Container|Network|Volume|Image)\s+)?([\w.-]{1,120})\s+(Pulling|Pulled|Creating|Created|Recreating|Recreated|Starting|Started|Running|Healthy|Unhealthy|Stopping|Stopped|Removing|Removed)$/i.exec(line);
  if (resource && (resource[1] || /^pull(?:ing|ed)$/i.test(resource[3]))) {
    return resource[2] + ' · ' + stages[resource[3].toLowerCase()];
  }
  if (/^Status: Image is up to date for\b/.test(line)) return '镜像已是最新版本';
  if (/^Status: Downloaded newer image for\b/.test(line)) return '已下载新镜像';
  return undefined;
}
