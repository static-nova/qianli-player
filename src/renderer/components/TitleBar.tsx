import { Minus, Moon, Square, Sun, X } from 'lucide-react';
import { useLibraryStore } from '@renderer/stores/library-store';
import { useUiStore } from '@renderer/stores/ui-store';

export function TitleBar() {
  const theme = useUiStore((s) => s.theme);
  const toggleTheme = useUiStore((s) => s.toggleTheme);
  const activeView = useUiStore((s) => s.activeView);
  const activePlaylist = useLibraryStore((s) => s.activePlaylist);

  const contextLabel =
    activeView === 'search'
      ? '双平台聚合搜索'
      : activePlaylist
        ? activePlaylist.name
        : '简约双平台曲库';

  return (
    <header
      className="h-[44px] shrink-0 flex items-center justify-between pl-4 pr-0 app-drag relative z-20"
      style={{ borderBottom: '1px solid var(--divider)' }}
    >
      {/* 左侧品牌标识与当前上下文 */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <svg
            className="w-5 h-5 shrink-0"
            viewBox="0 0 120 120"
            fill="none"
            aria-hidden="true"
            style={{ filter: 'drop-shadow(0 1px 3px rgba(15, 23, 42, 0.16))' }}
          >
            <defs>
              <linearGradient id="tb-glaze-base" x1="0" y1="0" x2="120" y2="120" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#FFFFFF" />
                <stop offset="100%" stopColor="#EFF6FC" />
              </linearGradient>
              <linearGradient id="tb-glaze-note" x1="36" y1="26" x2="84" y2="94" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#38BDF8" />
                <stop offset="55%" stopColor="#0EA5E9" />
                <stop offset="100%" stopColor="#0284C7" />
              </linearGradient>
            </defs>
            <rect
              x="4"
              y="4"
              width="112"
              height="112"
              rx="28"
              fill="url(#tb-glaze-base)"
              stroke="#0F172A"
              strokeOpacity="0.10"
              strokeWidth="2"
            />
            <ellipse
              cx="48"
              cy="76"
              rx="11.5"
              ry="8.6"
              transform="rotate(-18 48 76)"
              fill="#38BDF8"
              fillOpacity="0.22"
              stroke="url(#tb-glaze-note)"
              strokeWidth="5.4"
            />
            <path
              d="M57.8 73.2V34.2C57.8 33.1 58.8 32.3 60 32.6C69.6 35.4 77.8 41 81 49.6C82.2 53.2 80.6 56.8 77.6 58.4"
              stroke="url(#tb-glaze-note)"
              strokeWidth="5.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M57.8 45C65.2 47.2 71 51 73.5 55.8"
              stroke="#7DD3FC"
              strokeWidth="3"
              strokeLinecap="round"
            />
          </svg>
          <span
            className="text-[13px] font-semibold tracking-[0.04em]"
            style={{ color: 'var(--text-primary)' }}
          >
            浅璃
          </span>
          <span
            className="text-[10px] font-medium tracking-[0.22em] uppercase"
            style={{ color: 'var(--text-muted)' }}
          >
            · GLAZE
          </span>
        </div>

        <span
          className="h-3 w-[1px] shrink-0"
          style={{ background: 'var(--divider)' }}
        />

        <span
          className="text-[12px] truncate max-w-[320px]"
          style={{ color: 'var(--text-secondary)' }}
        >
          {contextLabel}
        </span>
      </div>

      {/* 右侧主题切换与 Win11 原生风格窗口控制 */}
      <div className="flex items-center h-full app-no-drag shrink-0">
        <button
          type="button"
          onClick={toggleTheme}
          title={theme === 'dark' ? '切换浅色冰透模式' : '切换暗夜磨砂模式'}
          className="h-7 px-2.5 mr-2 rounded-lg flex items-center gap-1.5 text-[11px] transition-colors cursor-pointer"
          style={{
            background: 'var(--surface-1)',
            color: 'var(--text-secondary)',
            border: '1px solid var(--divider)'
          }}
        >
          {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          <span>{theme === 'dark' ? '冰透' : '暗夜'}</span>
        </button>

        <button
          type="button"
          onClick={() => void window.qianliAPI.minimizeWindow()}
          title="最小化"
          aria-label="最小化"
          className="w-[46px] h-[44px] flex items-center justify-center transition-colors acrylic-hover cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void window.qianliAPI.toggleMaximizeWindow()}
          title="最大化 / 还原"
          aria-label="最大化或还原"
          className="w-[46px] h-[44px] flex items-center justify-center transition-colors acrylic-hover cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
        >
          <Square className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={() => void window.qianliAPI.closeWindow()}
          title="隐藏到系统托盘"
          aria-label="隐藏到系统托盘"
          className="w-[46px] h-[44px] flex items-center justify-center transition-colors hover:bg-rose-500/85 hover:text-white cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
}
