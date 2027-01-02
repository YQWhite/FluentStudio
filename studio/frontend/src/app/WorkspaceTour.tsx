import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { driver } from 'driver.js';
import { useModalSlot } from '../state/modal-queue';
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

type Phase = 'choice' | 'running' | 'welcome' | 'idle';
function initialPhase(): Phase {
  try {
    const value = localStorage.getItem(storageKey);
    if (value === 'completed' || value === 'skipped') return 'idle';
  } catch {}
  return 'choice';
}
function writeTourState(value: 'completed' | 'skipped') {
  try { localStorage.setItem(storageKey, value); } catch {}
}

export function WorkspaceTour({ controller }: { controller: StudioController }) {
  const [phase, setPhase] = useState<Phase>(initialPhase);
  // Keep a single reservation across the choice, lazy page changes, driver.js
  // overlays, and welcome dialog. No pending startup action is acknowledged here.
  const visible = useModalSlot('workspace-tour', phase !== 'idle', -20);
  const currentTab = useRef(controller.tab);
  const { navigate, hasDraft } = controller;
  useLayoutEffect(() => { currentTab.current = controller.tab; }, [controller.tab]);

  const skip = () => {
    writeTourState('skipped');
    setPhase('idle');
  };

  useEffect(() => {
    const replay = () => {
      if (hasDraft) { toast.warning('先保存或放弃当前修改，再开始引导。'); return; }
      setPhase('running');
    };
    window.addEventListener('fluent-start-workspace-tour', replay);
    return () => window.removeEventListener('fluent-start-workspace-tour', replay);
  }, [hasDraft]);

  useEffect(() => {
    if (!visible || phase !== 'running') return;
    let disposed = false, moving = false, timer = 0;
    const close = (complete: boolean) => {
      if (disposed) return;
      disposed = true;
      window.clearTimeout(timer);
      instance.destroy();
      if (!complete) { skip(); return; }
      writeTourState('completed');
      if (currentTab.current !== 'overview') navigate('overview');
      setPhase('welcome');
    };
    const move = (index: number) => {
      const step = steps[index];
      if (!step || disposed || moving) return;
      moving = true;
      if (currentTab.current !== step.page) navigate(step.page);
      const started = performance.now();
      const show = () => {
        if (disposed) return;
        const element = document.querySelector(step.target) ?? (step.fallback ? document.querySelector(step.fallback) : null);
        if (currentTab.current === step.page && element?.getClientRects().length && !document.querySelector('.fluent-tour-choice')) {
          moving = false;
          try { instance.drive(index); }
          catch { close(false); }
        } else if (performance.now() - started >= 12000) {
          close(false);
          toast.warning('引导目标未显示，稍后可在软件设置中重新播放。');
        } else {
          timer = window.setTimeout(show, 80);
        }
      };
      show();
    };
    const instance = driver({
      animate: !matchMedia('(prefers-reduced-motion: reduce)').matches,
      duration: 380,
      overlayColor: 'rgba(7, 10, 16, .76)',
      overlayOpacity: .76,
      smoothScroll: true,
      scrollIntoView: { block: 'center', inline: 'nearest' },
      allowClose: true,
      disableActiveInteraction: true,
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
      steps: steps.map(step => ({
        element: step.fallback ? () => document.querySelector(step.target) ?? document.querySelector(step.fallback!)! : step.target,
        popover: { title: step.title, description: step.description, side: 'bottom', align: 'start' },
      })),
      onNextClick: (_element, _step, options) => move((options.driver.getActiveIndex() ?? 0) + 1),
      onPrevClick: (_element, _step, options) => move((options.driver.getActiveIndex() ?? 0) - 1),
      onDoneClick: () => close(true),
      onCloseClick: () => close(false),
      // Escape and clicking the overlay can destroy Driver without onCloseClick.
      onDestroyed: () => {
        if (disposed) return;
        disposed = true;
        window.clearTimeout(timer);
        skip();
      },
    });
    move(0);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      instance.destroy();
    };
  }, [visible, phase, navigate]);

  return <>
    <Modal open={visible && phase === 'choice'} onOpenChange={open => { if (!open) skip(); }} title="软件引导" description="按转播流程介绍主要页面。可跳过，也可在软件设置中重新播放。" className="fluent-tour-choice">
      <div className="fluent-tour-choice-actions"><Button variant="primary" onClick={() => setPhase('running')}>开始引导</Button><Button variant="ghost" onClick={skip}>跳过</Button></div>
    </Modal>
    <Modal open={visible && phase === 'welcome'} onOpenChange={open => { if (!open) setPhase('idle'); }} title="欢迎使用 Fluent Studio" description="引导已完成，需要时可在软件设置中重新播放。" className="fluent-tour-welcome">
      <div className="fluent-tour-welcome-brand"><img src="/assets/branding/fluentstudio.svg" alt="Fluent Studio"/><strong>欢迎使用 Fluent Studio</strong><span>QQ群：1141548689</span></div>
      <Button variant="primary" onClick={() => setPhase('idle')}>回到导播工作台</Button>
    </Modal>
  </>;
}

