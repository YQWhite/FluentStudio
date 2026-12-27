import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { driver, type Driver } from 'driver.js';
import { toast } from 'sonner';
import 'driver.js/dist/driver.css';
import '../styles/workspace-tour.css';
import { Button, Modal } from '../design/ui';
import type { Tab } from '../studio/types';
import type { StudioController } from './useStudioController';

const storageKey = 'fluentstudio.workspace-tour.v1';
type TourStep = { page: Tab; target: string; title: string; description: string; fallback?: string };
const steps: TourStep[] = [
  { page: 'overview', target: '[data-tour="program-preview"]', title: '节目预览', description: '查看 HUD 实时画面，检查场景和图层效果。' },
  { page: 'overview', target: '[data-tour="broadcast-controls"]', title: '播出控制', description: '切换播出场景、HUD 输出和画面图层。' },
  { page: 'overview', target: '[data-tour="match-output"]', title: '当前比赛与输出', description: '查看赛事、比分、连接和输出尺寸。' },
  { page: 'overview', target: '[data-tour="overview-settings"]', title: '其他工作台设置', description: '这里可切换播出设置、音频和模拟演练。' },
  { page: 'observer', target: '[data-tour="automatic-director"]', title: '自动导播', description: '管理自动切人、自动运镜和导播状态。' },
  { page: 'observer', target: '.fo-observer-workspace [data-section-id="cinematic"]', title: '位置运镜与调度', description: '设置镜头位置、路线和触发方式。' },
  { page: 'replay', target: '[data-tour="kill-replay"]', title: '击杀回放', description: '配置击杀片段采集、延迟和上屏播放。' },
  { page: 'voice', target: '[data-tour="voice-capture"]', title: '语音捕获', description: '关联语音 BOT、队伍和选手身份。' },
  { page: 'listenin', target: '[data-tour="in-game-interaction"]', title: '局内互动', description: '剪选语音片段，管理字幕与聊天信息。' },
  { page: 'tournament', target: '[data-tour="tournament-management"]', title: '锦标赛管理', description: '管理赛程、队伍和比赛，加载下一场。' },
  { page: 'match', target: '[data-tour="match-configuration"]', title: '比赛配置', description: '准备双方阵容、地图 BP 和赛事包装。' },
  { page: 'customize', target: '[data-tour="assets-layout"]', title: '素材与布局', description: '绑定选手头像、立绘和摄像头。' },
  { page: 'canvas', target: '[data-tour="canvas-editor"]', title: '画布编辑', description: '调整 HUD 图层、位置和显示规则。' },
  { page: 'setup', target: '[data-tour="software-settings"]', title: '软件设置', description: '管理连接、外观、语言、更新和引导。' },
  { page: 'overview', target: '[data-tour="program-preview"]', title: '回到导播工作台', description: '从这里检查节目画面和播出状态。' },
  { page: 'overview', target: '[data-tour="launch-cs2-observer"]', fallback: '[data-tour="overview-quick-actions"]', title: '一键启动 CS2 观战', description: '使用 HLAE 配置启动 CS2 观战。' },
  { page: 'overview', target: '[data-tour="enable-screen-mask"]', title: '开启屏幕遮罩', description: '需要遮挡桌面时开启；比赛画面继续输出。' },
];

function waitForTarget(selector: string, fallback?: string, timeout = 12000): Promise<Element> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const check = () => {
      const element = document.querySelector(selector) ?? (fallback ? document.querySelector(fallback) : null);
      if (element && element.getClientRects().length) return resolve(element);
      if (performance.now() - started >= timeout) return reject(new Error('引导目标未显示：' + selector));
      window.setTimeout(check, 80);
    };
    check();
  });
}

function readTourState() {
  try { return localStorage.getItem(storageKey); } catch { return null; }
}
function writeTourState(value: 'completed' | 'skipped') {
  try { localStorage.setItem(storageKey, value); } catch {}
}

export function WorkspaceTour({ controller }: { controller: StudioController }) {
  const [promptOpen, setPromptOpen] = useState(false);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const activeDriver = useRef<Driver | null>(null);
  const mounted = useRef(true);
  const currentTab = useRef(controller.tab);
  useLayoutEffect(() => { currentTab.current = controller.tab; }, [controller.tab]);

  const prepare = useCallback(async (step: TourStep | undefined) => {
    if (!step) return;
    if (currentTab.current !== step.page) controller.navigate(step.page);
    await waitForTarget(step.target, step.fallback);
  }, [controller.navigate]);

  const skip = useCallback(() => {
    writeTourState('skipped');
    const current = activeDriver.current;
    activeDriver.current = null;
    current?.destroy();
  }, []);

  const finish = useCallback(() => {
    writeTourState('completed');
    const current = activeDriver.current;
    activeDriver.current = null;
    current?.destroy();
    if (currentTab.current !== 'overview') controller.navigate('overview');
    window.setTimeout(() => { if (mounted.current) setWelcomeOpen(true); }, 180);
  }, [controller]);

  const startTour = useCallback(async () => {
    if (controller.hasDraft) {
      toast.warning('先保存或放弃当前修改，再开始引导。');
      return;
    }
    setPromptOpen(false);
    try {
      await prepare(steps[0]);
      if (!mounted.current) return;
      const availableSteps = steps;
      const instance = driver({
        animate: !matchMedia('(prefers-reduced-motion: reduce)').matches,
        duration: 380,
        overlayColor: 'rgba(7, 10, 16, .76)',
        overlayOpacity: .76,
        smoothScroll: true,
        scrollIntoView: { block: 'center', inline: 'nearest' },
        allowClose: true,
        allowScroll: true,
        allowKeyboardControl: true,
        stagePadding: 8,
        stageRadius: 8,
        popoverClass: 'fluent-workspace-tour-popover',
        showProgress: true,
        progressText: '{{current}} / {{total}}',
        nextBtnText: '下一步',
        prevBtnText: '上一步',
        doneBtnText: '完成',
        closeBtnLabel: '跳过引导',
        steps: availableSteps.map(step => ({
          element: step.fallback ? () => document.querySelector(step.target) ?? document.querySelector(step.fallback!)! : step.target,
          popover: { title: step.title, description: step.description, side: 'bottom', align: 'start' },
        })),
        onNextClick: (_element, _step, options) => {
          const index = options.index ?? options.driver.getActiveIndex() ?? 0;
          const next = index + 1;
          void prepare(availableSteps[next]).then(() => options.driver.drive(next)).catch(() => skip());
        },
        onPrevClick: (_element, _step, options) => {
          const index = options.index ?? options.driver.getActiveIndex() ?? 0;
          const previous = index - 1;
          if (previous < 0) return;
          void prepare(availableSteps[previous]).then(() => options.driver.drive(previous)).catch(() => skip());
        },
        onDoneClick: () => finish(),
        onCloseClick: () => skip(),
      });
      activeDriver.current = instance;
      instance.drive(0);
    } catch {
      skip();
    }
  }, [controller.hasDraft, finish, prepare, skip]);

  useEffect(() => {
    mounted.current = true;
    if (readTourState() === 'completed' || readTourState() === 'skipped') return () => { mounted.current = false; };
    let timer: number;
    const showWhenClear = () => {
      timer = window.setTimeout(() => {
        if (document.querySelector('dialog[open], .nx-dialog[aria-modal="true"]')) showWhenClear();
        else if (mounted.current) setPromptOpen(true);
      }, 500);
    };
    showWhenClear();
    return () => { mounted.current = false; clearTimeout(timer); activeDriver.current?.destroy(); activeDriver.current = null; };
  }, []);

  useEffect(() => {
    const replay = () => { setWelcomeOpen(false); void startTour(); };
    window.addEventListener('fluent-start-workspace-tour', replay);
    return () => window.removeEventListener('fluent-start-workspace-tour', replay);
  }, [startTour]);

  return <>
    <Modal open={promptOpen} onOpenChange={setPromptOpen} title="软件引导" description="按转播流程介绍主要页面。可跳过，也可在软件设置中重新播放。" className="fluent-tour-choice">
      <div className="fluent-tour-choice-actions"><Button variant="primary" onClick={() => void startTour()}>开始引导</Button><Button variant="ghost" onClick={() => { writeTourState('skipped'); setPromptOpen(false); }}>跳过</Button></div>
    </Modal>
    <Modal open={welcomeOpen} onOpenChange={setWelcomeOpen} title="欢迎使用 Fluent Studio" description="引导已完成；需要时可在软件设置中重新播放。" className="fluent-tour-welcome">
      <div className="fluent-tour-welcome-brand"><img src="/assets/branding/fluentstudio.svg" alt="Fluent Studio"/><strong>欢迎使用 Fluent Studio</strong><span>QQ群：1141548689</span></div>
      <Button variant="primary" onClick={() => setWelcomeOpen(false)}>回到导播工作台</Button>
    </Modal>
  </>;
}
