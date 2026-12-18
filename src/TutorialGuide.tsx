import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { Button } from './design/ui/button';
import { SegmentedControl, type SegmentedItem } from './design/ui/segmented-control';
import { Modal } from './ui';
import type { WorkspacePage } from './workspace-model';
import build from './tutorial/build.png';
import server from './tutorial/server.png';
import service from './tutorial/service.png';
import target from './tutorial/target.png';
import deploy from './tutorial/deploy.png';
import schedule from './tutorial/schedule.png';
import manifest from './tutorial/manifest.png';
import containers from './tutorial/containers.png';
import icons from './tutorial/icons.png';

type Lesson = {
  title: string;
  image: string;
  imageSize: [width: number, height: number];
  alt: string;
  instructions: string[];
  page: WorkspacePage;
  action: string;
};

const lessons: Lesson[] = [
  {
    title: '配置构建环境',
    image: build,
    imageSize: [768, 175],
    alt: '构建环境页面，标出添加 JDK 按钮',
    instructions: [
      '在「构建环境」点击「添加 JDK」，选择项目需要的完整 JDK 安装目录。',
      '在「Maven 管理」添加本机 Maven，再到服务的构建配置里选择。项目也可使用自己的 Maven Wrapper。',
    ],
    page: 'tools',
    action: '去构建环境',
  },
  {
    title: '添加服务器',
    image: server,
    imageSize: [768, 162],
    alt: '服务器列表，标出添加服务器和测试连接按钮',
    instructions: [
      '在「服务器」点击「添加服务器」，填写主机、端口和登录方式。',
      '保存后点击「测试连接」。首次连接时，先向管理员核对 SSH 主机指纹，再确认信任。',
    ],
    page: 'servers',
    action: '去服务器',
  },
  {
    title: '添加服务',
    image: service,
    imageSize: [768, 162],
    alt: '服务管理列表，标出添加服务按钮',
    instructions: [
      '在「服务管理」点击「添加服务」，填写服务名称和本机项目目录。',
      '选择项目所需的 JDK 和 Maven，填写构建产物的 JAR 目录与文件名。',
    ],
    page: 'services',
    action: '去服务管理',
  },
  {
    title: '添加部署目标',
    image: target,
    imageSize: [768, 162],
    alt: '部署目标列表，标出添加部署目标按钮',
    instructions: [
      '在「部署目标」选择服务，点击「添加部署目标」，关联服务器并填写远端部署目录。',
      '按目标实际运行方式选择普通 JAR 或 Docker JAR，再配置启停和健康检查。',
    ],
    page: 'targets',
    action: '去部署目标',
  },
  {
    title: '完成第一次部署',
    image: deploy,
    imageSize: [768, 67],
    alt: '服务工作台底部，标出试运行和部署按钮',
    instructions: [
      '选择「重新构建」或「使用现有 JAR」，勾选目标后先点击「试运行（远程只读）」核对环境。',
      '试运行通过后，核对目标和备份选择，再发起部署。正式环境需要输入目标名称确认。',
    ],
    page: 'deploy',
    action: '去部署工作台',
  },
];

const topics: Lesson[] = [
  {
    title: '发布计划',
    image: schedule,
    imageSize: [768, 120],
    alt: '部署操作栏的发布选项菜单，显示定时发布入口',
    instructions: [
      '在部署工作台选好目标，打开底部「发布选项 → 定时发布」，设置时间并确认。应用会先准备产物并检查连接。',
      '到「发布计划」查看准备日志和部署任务，也可调整时间。定时发布需保持电脑开机、应用运行且网络畅通，错过不补发。',
    ],
    page: 'schedules',
    action: '去发布计划',
  },
  {
    title: '发布清单',
    image: manifest,
    imageSize: [768, 121],
    alt: '发布清单的编排、确认、执行流程，标出添加服务按钮',
    instructions: [
      '在「发布清单」添加至少两个服务，为每个服务选择部署目标和构建方式，再拖动调整顺序。',
      '点击「下一步：确认」，复核目标和失败处理方式后开始发布。应用会按顺序逐个发布，可从服务行查看执行日志。',
    ],
    page: 'release-manifest',
    action: '去发布清单',
  },
  {
    title: '容器管理',
    image: containers,
    imageSize: [768, 218],
    alt: '选中示例服务器后的容器列表，显示镜像和 Compose 项目等页签',
    instructions: [
      '先在页头选择服务器。点击容器行可查看状态和日志，也可对独立容器执行启停、重启等操作。',
      '在「镜像」拉取镜像，也可用「运行容器」填写端口、挂载和环境变量。',
      '在「Compose 项目」查看或管理整组服务；网络、数据卷和镜像工具各有独立页签。',
    ],
    page: 'images',
    action: '去容器管理',
  },
  {
    title: '自定义图标',
    image: icons,
    imageSize: [660, 208],
    alt: '更换服务图标弹窗，包含搜索、颜色和图标选择',
    instructions: [
      '在「服务管理」「部署目标」或「服务器」列表里，点击名称左侧的图标。',
      '可搜索图标并选择颜色，点选后立即应用。想换回原样时点击「恢复默认」。',
    ],
    page: 'services',
    action: '去服务管理',
  },
];

const sections: SegmentedItem<'basics' | 'features' | 'shortcuts'>[] = [
  { value: 'basics', label: '基础部署' },
  { value: 'features', label: '功能指南' },
  { value: 'shortcuts', label: '快捷键' },
];
const topicItems = topics.map(({ title }, index) => ({ value: index, label: title }));

export function TutorialGuide({
  onClose, onNavigate, isPageVisible,
}: {
  onClose: () => void;
  onNavigate: (page: WorkspacePage) => void;
  isPageVisible: (page: WorkspacePage) => boolean;
}) {
  const [section, setSection] = useState<'basics' | 'features' | 'shortcuts'>('basics');
  const [index, setIndex] = useState(0);
  const [topic, setTopic] = useState(0);
  const basic = section === 'basics';
  const last = index === lessons.length - 1;
  const body = useRef<HTMLDivElement>(null);
  const activeIndex = basic ? index : topic;
  const pages = basic ? lessons : topics;
  const current = pages[activeIndex];
  const currentVisible = isPageVisible(current.page);
  useEffect(() => {
    body.current?.parentElement?.scrollTo(0, 0);
  }, [section, activeIndex]);

  return (
    <Modal title="教学向导" onClose={onClose} wide footer={
      basic ? <div className="tutorial-actions">
        <Button variant="ghost" onClick={onClose}>跳过</Button>
        <div className="tutorial-navigation">
          <Button variant="neutral" disabled={!index} onClick={() => setIndex(index - 1)}>
            <ArrowLeft size={16} />上一步
          </Button>
          <Button data-autofocus onClick={() => last ? onClose() : setIndex(index + 1)}>
            {last ? '完成' : '下一步'}{!last && <ArrowRight size={16} />}
          </Button>
        </div>
      </div> : <div className="tutorial-feature-actions">
        <Button variant="neutral" onClick={onClose}>关闭</Button>
        {section === 'features' && <Button onClick={() => onNavigate(currentVisible ? current.page : 'settings')}>
          {currentVisible ? current.action : '去通用设置'}<ArrowRight size={16} />
        </Button>}
      </div>
    }>
      <div className="tutorial-body" data-section={section} ref={body}>
        <div className="tutorial-toolbar">
          <SegmentedControl aria-label="教程分类" size="sm" items={sections} value={section} onValueChange={setSection} />
          {section === 'shortcuts' ? null : basic ? <p className="muted">第 {index + 1} 步 / 共 {lessons.length} 步</p> : (
            <SegmentedControl aria-label="功能主题" size="sm" items={topicItems} value={topic} onValueChange={setTopic} />
          )}
        </div>
        {section === 'shortcuts' ? <div className="tutorial-pages">
          <section className="tutorial-lesson">
            <h3>全局操作</h3>
            <p><kbd>Ctrl + K</kbd>　打开全局搜索。弹窗打开时不可用。</p>
            <h3>发布清单</h3>
            <p><kbd>Alt + ↑</kbd> / <kbd>Alt + ↓</kbd>　聚焦排序手柄后，上移或下移服务。</p>
            <h3>设置 · 部署与构建</h3>
            <p><kbd>Enter</kbd>　保存陈旧锁阈值。</p>
            <p><kbd>Esc</kbd>　恢复该输入框原值。</p>
          </section>
        </div> : <>
        <p className="compact-visually-hidden" aria-live="polite">
          {basic && `第 ${index + 1} 步：`}{current.title}
        </p>
        <div className="tutorial-pages">
          {pages.map((lesson, step) => {
            const active = step === activeIndex;
            return (
              <section key={lesson.title} className="tutorial-lesson" aria-hidden={!active} inert={!active}>
                <h3>{lesson.title}</h3>
                <img className="tutorial-image" src={lesson.image} alt={lesson.alt}
                  width={lesson.imageSize[0]} height={lesson.imageSize[1]} />
                <ol>
                  {lesson.instructions.map((instruction) => <li key={instruction}>{instruction}</li>)}
                </ol>
                {basic && (
                  <Button className="tutorial-link" variant="link" disabled={!active} onClick={() => onNavigate(lesson.page)}>
                    {lesson.action}<ArrowRight size={16} />
                  </Button>
                )}
                {!basic && !isPageVisible(lesson.page) && <p className="muted">此菜单已隐藏，可在「通用 → 侧栏」开启。</p>}
              </section>
            );
          })}
        </div>
        </>}
      </div>
    </Modal>
  );
}
