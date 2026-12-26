import { navigateHistory } from '@renderer/utils/navigation';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useUiStore } from '@renderer/stores/ui-store';

/** 光学等重 1.45px 细线窗口控制图标（最小化 / 最大化 / 关闭） */
function WinMinimizeIcon() {
  return (
    <svg className="w-[15px] h-[15px]" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M5 10.25H15"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

function WinMaximizeIcon() {
  return (
    <svg className="w-[15px] h-[15px]" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect
        x="5.25"
        y="5.25"
        width="9.5"
        height="9.5"
        rx="2.2"
        stroke="currentColor"
        strokeWidth="1.45"
      />
    </svg>
  );
}

function WinRestoreIcon() {
  return (
    <svg className="w-[15px] h-[15px]" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect
        x="4.75"
        y="6.75"
        width="8.25"
        height="8.25"
        rx="1.8"
        stroke="currentColor"
        strokeWidth="1.45"
      />
      <path
        d="M7.5 6.75V6.15C7.5 5.38 8.13 4.75 8.9 4.75H13.85C14.62 4.75 15.25 5.38 15.25 6.15V11.1C15.25 11.87 14.62 12.5 13.85 12.5H13"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
    </svg>
  );
}

function WinCloseIcon() {
  return (
    <svg className="w-[15px] h-[15px]" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M5.75 5.75L14.25 14.25M14.25 5.75L5.75 14.25"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 顶部独立窗口拖拽栏与右上角无框原生风窗控（样式切换已收纳至左下角设置） */
export function TitleBar() {
  const closeAction = useUiStore((s) => s.settings.closeAction);
  const windowMaximized = useUiStore((s) => s.windowMaximized);
  const windowFocused = useUiStore((s) => s.windowFocused);
  const canBack = useUiStore((s) => s.navIndex > 0);
  const canForward = useUiStore((s) => s.navIndex < s.navHistory.length - 1);
  const closeLabel = closeAction === 'quit' ? '退出浅璃' : '隐藏到系统托盘';
  const maxLabel = windowMaximized ? '还原窗口' : '最大化';

  return (
    <header style={{ viewTransitionName: 'glaze-chrome-titlebar' }} className="qianli-titlebar-stage h-[44px] shrink-0 pr-0 flex items-center justify-between app-drag relative z-20">
      <div className="app-no-drag flex items-center">
        {(['back', 'forward'] as const).map((direction) => {
          const back = direction === 'back';
          const Icon = back ? ChevronLeft : ChevronRight;
          const label = back ? '后退' : '前进';
          return (
            <button
              key={direction}
              type="button"
              data-navigation={direction}
              data-btn="icon"
              disabled={back ? !canBack : !canForward}
              aria-label={label}
              title={label + (back ? ' (Alt + ←)' : ' (Alt + →)')}
              onClick={() => navigateHistory(direction)}
              className="qianli-press-icon qianli-ripple acrylic-hover app-no-drag size-8 rounded-lg grid place-items-center text-[var(--text-secondary)] enabled:cursor-pointer disabled:opacity-30"
            >
              <Icon className="size-[18px]" strokeWidth={2} />
            </button>
          );
        })}
      </div>
      <div
        className={`app-no-drag flex items-center h-full transition-opacity duration-200 ${
          windowFocused ? 'opacity-100' : 'opacity-65'
        }`}
      >
        <button
          type="button"
          onClick={() => void window.qianliAPI.minimizeWindow()}
          title="最小化"
          aria-label="最小化"
          data-btn="chrome"
          className="qianli-press-win qianli-ripple w-[46px] h-[44px] flex items-center justify-center acrylic-hover text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-white/30 cursor-pointer"
        >
          <WinMinimizeIcon />
        </button>

        <button
          type="button"
          onClick={() => void window.qianliAPI.toggleMaximizeWindow()}
          title={maxLabel}
          aria-label={maxLabel}
          data-btn="chrome"
          className="qianli-press-win qianli-ripple w-[46px] h-[44px] flex items-center justify-center acrylic-hover text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-white/30 cursor-pointer"
        >
          {windowMaximized ? <WinRestoreIcon /> : <WinMaximizeIcon />}
        </button>

        <button
          type="button"
          onClick={() => void window.qianliAPI.closeWindow()}
          title={closeLabel}
          aria-label={closeLabel}
          data-btn="chrome"
          data-tone="danger"
          className="qianli-press-win qianli-ripple w-[46px] h-[44px] flex items-center justify-center text-[var(--text-secondary)] hover:bg-rose-500/85 hover:text-white active:bg-rose-600/90 focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-rose-400/60 cursor-pointer"
        >
          <WinCloseIcon />
        </button>
      </div>
    </header>
  );
}
