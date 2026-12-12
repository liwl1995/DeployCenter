import { FolderOpen, GitBranch, RotateCcw } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { ArtifactInfo, niceSize } from './ArtifactInfo';
import { BuildArtifactChoice } from './BuildArtifactChoice';
import { HashValue } from './DeployDetails';
import { Button } from './design/ui/button';
import { artifactFor, fmtTime, localJar, type Artifact, type Service, type Task } from './model';
import type { ServiceInfo } from './platform';
import { Badge, Demo } from './ui';

export function DeploymentArtifactPanel({
  service, displayService, artifact, setArtifact, build, setBuild, desktop, fixture, demoMode, localInfo,
  localInfoBusy, localInfoError, jarSelection, pickJar, copy, onRefresh, onUseConfiguredJar,
}: {
  service: Service;
  displayService: Service;
  artifact: Artifact;
  setArtifact: Dispatch<SetStateAction<Artifact>>;
  build: Task['build'];
  setBuild: (build: Task['build']) => void;
  desktop: boolean;
  fixture: boolean;
  demoMode: boolean;
  localInfo?: ServiceInfo;
  localInfoBusy: boolean;
  localInfoError: string;
  jarSelection?: string;
  pickJar: () => Promise<void>;
  copy: (text: string) => Promise<void>;
  onRefresh: () => void;
  onUseConfiguredJar: () => void;
}) {
  return (
    <>
      <BuildArtifactChoice name={build === 'existing' ? artifact.name || service.jarName : service.jarName}
        summary={build === 'existing'
          ? artifact.exists ? niceSize(artifact.size) + ' · ' + fmtTime(artifact.modified) : '尚无可用 JAR'
          : '部署前构建一次，所有目标共用同一份产物'}
        mode={build} onMode={setBuild} onPick={() => void pickJar()} />
      <details className="build-details">
        <summary>构建与产物详情</summary>
        {build === 'rebuild' ? (
          <>
            <p className="code">
              {service.tool === 'auto' ? 'Wrapper 优先，备选 ' : ''}
              {service.tool === 'wrapper' ? '.\\mvnw.cmd' : service.mavenPath || 'mvn.cmd'}{' '}
              {service.args}
              {service.profiles ? ' -P' + service.profiles : ''}
            </p>
            <div className="metadata">
              <span>工作目录：{service.workDir || '.'}</span>
              <span>JDK 仅作用于构建进程</span>
            </div>
            <p className="path">产物：{localJar(service)}</p>
          </>
        ) : (
          <>
            <ArtifactInfo value={artifact} service={displayService} />
            <p className="note">
              {fixture
                ? '测试夹具只提供文件名、大小和修改时间。'
                : '已读取本地文件信息；选择文件或确认部署前会检查 JAR 完整性。'}
            </p>
            <div className="row wrap">
              {fixture && (
                <Button variant="neutral" size="compact" onClick={() => void pickJar()}>
                  <FolderOpen size={16} />
                  选择本地 JAR
                </Button>
              )}
              {fixture && demoMode && (
                <Demo>
                  {' '}
                  <Button
                    variant="link" size="compact"
                    onClick={() => setArtifact(artifactFor(service))}
                  >
                    使用示例产物
                  </Button>
                  <Button
                    variant="link" size="compact"
                    onClick={() =>
                      setArtifact((old) => ({
                        ...old,
                        modified: '2026-11-01T08:00:00+08:00',
                      }))
                    }
                  >
                    查看旧产物提醒
                  </Button>
                </Demo>
              )}
            </div>
          </>
        )}
        <p className="branch build-git-info">
          <span className="build-git-branch">
            <GitBranch size={14} aria-hidden="true" />
            {displayService.git.branch}
          </span>
          <HashValue
            label="Git 提交"
            value={displayService.git.commit}
            onCopy={(value) => void copy(value)}
          />
          {displayService.git.dirty && <Badge kind="warn">有未提交修改</Badge>}
          <span className="muted">
            {desktop
              ? localInfoBusy
                ? '正在读取本地信息…'
                : localInfo
                  ? /^[a-f0-9]{7,64}$/i.test(displayService.git.commit)
                    ? '提交时间：' + fmtTime(displayService.git.time)
                    : '未找到 Git 仓库或本机 Git 不可用'
                  : '等待读取本地信息'
              : 'Git 示例信息'}
          </span>
        </p>
        {desktop && (
          <>
            {localInfo && localInfo.artifactError && (
              <p className="warning" role="status">
                {localInfo.artifactError}
              </p>
            )}
            {localInfoError && (
              <p className="warning" role="alert">
                {localInfoError}
              </p>
            )}
            <div className="row wrap local-info-actions">
              <Button
                variant="neutral" size="compact"
                disabled={localInfoBusy}
                onClick={onRefresh}
              >
                <RotateCcw size={15} />
                刷新 JAR / Git 信息
              </Button>
              {jarSelection && (
                <Button variant="link" size="compact" onClick={onUseConfiguredJar}>
                  使用配置的产物路径
                </Button>
              )}
            </div>
          </>
        )}
      </details>
    </>
  );
}
