import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  AlignLeft,
  AppWindow,
  Check,
  Disc3,
  HardDrive,
  Palette,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserRound,
  X
} from 'lucide-react';
import { PLAYBACK_RATE_OPTIONS } from '@shared/audio-eq';
import { AUDIO_QUALITY_OPTIONS } from '@shared/audio-quality';
import {
  DESKTOP_LYRICS_FONT_SIZE_MAX,
  DESKTOP_LYRICS_FONT_SIZE_MIN,
  DESKTOP_LYRICS_OPACITY_MAX,
  DESKTOP_LYRICS_OPACITY_MIN
} from '@shared/settings';
import type {
  AudioCacheStats,
  CloseAction,
  LyricAlign,
  LyricFontSize,
  SmartTransitionDuration,
  ThemePreference,
  WindowMaterial
} from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { usePresence } from '@renderer/utils/use-presence';

type SettingsTab = 'appearance' | 'playback' | 'lyrics' | 'window' | 'account';

interface TabMeta {
  id: SettingsTab;
  short: string;
  title: string;
  desc: string;
  subtitle: string;
  icon: typeof Palette;
}

const TABS: ReadonlyArray<TabMeta> = [
  {
    id: 'appearance',
    short: '外观',
    title: '外观与材质',
    desc: '主题、玻璃材质与流光',
    subtitle: '自定义窗口玻璃质感、日夜主题与动态流光氛围',
    icon: Palette
  },
  {
    id: 'playback',
    short: '播放',
    title: '播放与音质',
    desc: '音质、音效与磁盘缓存',
    subtitle: '精细掌控音源优先级、无缝过渡混音、倍速输出设备与本地缓存',
    icon: Disc3
  },
  {
    id: 'lyrics',
    short: '歌词',
    title: '沉浸歌词与桌面词',
    desc: '字号、译文、桌面悬浮词',
    subtitle: '所见即所得调校全屏沉浸歌词排版与桌面透明悬浮歌词',
    icon: AlignLeft
  },
  {
    id: 'window',
    short: '窗口',
    title: '窗口与系统',
    desc: '托盘行为、开机自启',
    subtitle: '管理主窗口关闭动作与 Windows 系统级自启驻留',
    icon: AppWindow
  },
  {
    id: 'account',
    short: '账号',
    title: '音乐账号',
    desc: '网易云授权与安全加密',
    subtitle: '管理平台登录状态、歌单同步与本地安全凭证库',
    icon: UserRound
  }
];

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  desc: string;
}> = [
  { value: 'dark', label: '暗夜磨砂', desc: '深邃低眩光亚克力，夜间沉浸聆听' },
  { value: 'light', label: '冰透浅色', desc: '清透柔和浅霜质感，贴合明亮桌面' },
  { value: 'system', label: '跟随系统', desc: '随 Windows 日夜外观自动切换' }
];

const MATERIAL_OPTIONS: ReadonlyArray<{
  value: WindowMaterial;
  label: string;
  desc: string;
  swatch: string;
}> = [
  {
    value: 'acrylic',
    label: '亚克力',
    desc: '高透磨砂玻璃质感',
    swatch: 'linear-gradient(135deg, rgba(56,189,248,0.34), rgba(129,140,248,0.22))'
  },
  {
    value: 'mica',
    label: '云母 Mica',
    desc: 'Win11 原生壁纸采样',
    swatch: 'linear-gradient(135deg, rgba(148,163,184,0.34), rgba(56,189,248,0.16))'
  },
  {
    value: 'tabbed',
    label: '云母 Tabbed',
    desc: '深邃高对比桌面层次',
    swatch: 'linear-gradient(135deg, rgba(51,65,85,0.55), rgba(30,41,59,0.35))'
  },
  {
    value: 'solid',
    label: '纯色低耗',
    desc: '关闭透明合成更顺滑',
    swatch: 'linear-gradient(135deg, #1e2436, #111521)'
  }
];

const CLOSE_ACTION_CARDS: ReadonlyArray<{
  value: CloseAction;
  title: string;
  desc: string;
}> = [
  {
    value: 'tray',
    title: '最小化到系统托盘',
    desc: '隐藏主窗口但保持后台流畅播放，单击托盘图标瞬间唤回'
  },
  {
    value: 'quit',
    title: '直接退出浅璃',
    desc: '关闭窗口时同时结束播放与后台进程，释放内存占用'
  }
];

const LYRIC_FONT_OPTIONS: ReadonlyArray<{ value: LyricFontSize; label: string }> = [
  { value: 'sm', label: '紧凑' },
  { value: 'md', label: '标准' },
  { value: 'lg', label: '大字' }
];

const LYRIC_ALIGN_OPTIONS: ReadonlyArray<{ value: LyricAlign; label: string }> = [
  { value: 'left', label: '左对齐' },
  { value: 'center', label: '居中' }
];

const SMART_TRANSITION_DURATION_OPTIONS: ReadonlyArray<{
  value: `${SmartTransitionDuration}`;
  label: string;
}> = [
  { value: '0', label: '自动' },
  { value: '3', label: '3s' },
  { value: '5', label: '5s' },
  { value: '8', label: '8s' },
  { value: '12', label: '12s' }
];

const PLAYBACK_RATE_SEGMENT_OPTIONS: ReadonlyArray<{ value: string; label: string }> =
  PLAYBACK_RATE_OPTIONS.map((rate) => ({
    value: String(rate),
    label: Number.isInteger(rate) ? `${rate.toFixed(1)}x` : `${rate}x`
  }));

const AUDIO_CACHE_LIMIT_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '0', label: '关闭' },
  { value: '256', label: '256MB' },
  { value: '512', label: '512MB' },
  { value: '1024', label: '1GB' },
  { value: '2048', label: '2GB' }
];

function formatCacheSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function ThemePreviewThumb({ type }: { type: ThemePreference }) {
  if (type === 'dark') {
    return (
      <div
        className="qianli-settings-theme-preview rounded-xl mb-3 p-2.5 flex flex-col justify-between relative overflow-hidden"
        style={{
          background: 'linear-gradient(135deg, #121826, #1d263b)',
          border: '1px solid rgba(255, 255, 255, 0.12)'
        }}
      >
        <div className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-sky-400/75" />
          <span className="h-1.5 w-12 rounded-full bg-white/35" />
        </div>
        <div className="flex items-end justify-between gap-2">
          <div className="space-y-1.5 flex-1">
            <span className="block h-1.5 w-3/4 rounded-full bg-white/45" />
            <span className="block h-1 w-1/2 rounded-full bg-white/20" />
          </div>
          <span className="w-5 h-5 rounded-full bg-white/90 shrink-0" />
        </div>
      </div>
    );
  }

  if (type === 'light') {
    return (
      <div
        className="qianli-settings-theme-preview rounded-xl mb-3 p-2.5 flex flex-col justify-between relative overflow-hidden"
        style={{
          background: 'linear-gradient(135deg, #eef4fc, #ffffff)',
          border: '1px solid rgba(15, 23, 42, 0.10)'
        }}
      >
        <div className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-sky-500/75" />
          <span className="h-1.5 w-12 rounded-full bg-slate-800/30" />
        </div>
        <div className="flex items-end justify-between gap-2">
          <div className="space-y-1.5 flex-1">
            <span className="block h-1.5 w-3/4 rounded-full bg-slate-900/40" />
            <span className="block h-1 w-1/2 rounded-full bg-slate-900/18" />
          </div>
          <span className="w-5 h-5 rounded-full bg-slate-900/85 shrink-0" />
        </div>
      </div>
    );
  }

  return (
    <div
      className="qianli-settings-theme-preview rounded-xl mb-3 relative overflow-hidden flex"
      style={{ border: '1px solid var(--border-subtle)' }}
    >
      <div
        className="w-1/2 h-full p-2.5 flex flex-col justify-between"
        style={{ background: 'linear-gradient(135deg, #121826, #1d263b)' }}
      >
        <span className="w-2 h-2 rounded-full bg-sky-400/80" />
        <span className="block h-1.5 w-4/5 rounded-full bg-white/45" />
      </div>
      <div
        className="w-1/2 h-full p-2.5 flex flex-col justify-between items-end"
        style={{ background: 'linear-gradient(135deg, #eef4fc, #ffffff)' }}
      >
        <span className="w-2 h-2 rounded-full bg-amber-400" />
        <span className="block h-1.5 w-4/5 rounded-full bg-slate-900/35" />
      </div>
    </div>
  );
}

function SettingSwitchRow({
  title,
  desc,
  checked,
  disabled = false,
  onChange
}: {
  title: string;
  desc: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-4 py-3 first:pt-0.5 last:pb-0.5 ${
        disabled ? 'opacity-45' : ''
      }`}
    >
      <div className="min-w-0">
        <div className="qianli-settings-row-title font-medium" style={{ color: 'var(--text-primary)' }}>
          {title}
        </div>
        <div
          className="qianli-settings-row-desc leading-snug mt-0.5"
          style={{ color: 'var(--text-muted)' }}
        >
          {desc}
        </div>
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={title}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="qianli-settings-switch qianli-press relative rounded-full shrink-0 flex items-center cursor-pointer disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        style={{
          background: checked ? 'var(--pill-active-bg)' : 'var(--surface-2)',
          border: '1px solid var(--border-subtle)'
        }}
      >
        <span
          className="qianli-switch-thumb block rounded-full shadow-sm"
          style={{
            background: checked ? 'var(--pill-active-text)' : 'var(--text-secondary)'
          }}
        />
      </button>
    </div>
  );
}

function SettingSegmented<T extends string>({
  options,
  value,
  disabled = false,
  onChange
}: {
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  disabled?: boolean;
  onChange: (next: T) => void;
}) {
  return (
    <div
      className={`inline-flex items-center p-1 rounded-xl shrink-0 ${disabled ? 'opacity-45' : ''}`}
      style={{
        background: 'var(--pill-bg)',
        border: '1px solid var(--divider)'
      }}
    >
      {options.map((item) => {
        const active = value === item.value;
        return (
          <button
            key={item.value}
            type="button"
            disabled={disabled}
            onClick={() => onChange(item.value)}
            className="qianli-press qianli-ripple h-7 px-3 rounded-[9px] text-[12px] font-medium whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            style={{
              background: active ? 'var(--pill-active-bg)' : 'transparent',
              color: active ? 'var(--pill-active-text)' : 'var(--text-secondary)'
            }}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

function GlassCard({
  children,
  className = '',
  style
}: {
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <div className={`qianli-settings-card ${className}`} style={style}>
      {children}
    </div>
  );
}

function CardHeader({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex items-center justify-between gap-2 mb-3.5">
      <span
        className="qianli-settings-section-label font-semibold"
        style={{ color: 'var(--text-primary)' }}
      >
        {title}
      </span>
      {hint && (
        <span className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
          {hint}
        </span>
      )}
    </div>
  );
}

const MODAL_CLOSE_MS = 210;

export function SettingsModal() {
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const settings = useUiStore((s) => s.settings);
  const theme = useUiStore((s) => s.theme);
  const updateSettings = useUiStore((s) => s.updateSettings);
  const showToast = useUiStore((s) => s.showToast);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const openAuthModal = useUiStore((s) => s.openAuthModal);

  const audioQuality = usePlayerStore((s) => s.audioQuality);
  const setAudioQuality = usePlayerStore((s) => s.setAudioQuality);
  const neteaseStatus = useAuthStore((s) => s.statuses.netease);

  const [activeTab, setActiveTab] = useState<SettingsTab>('appearance');
  const [brokenAvatarUrl, setBrokenAvatarUrl] = useState<string | null>(null);
  const [outputDevices, setOutputDevices] = useState<Array<{ deviceId: string; label: string }>>([]);
  const [cacheStats, setCacheStats] = useState<AudioCacheStats | null>(null);
  const [isClearingCache, setIsClearingCache] = useState(false);
  const { rendered, stateAttr } = usePresence(settingsOpen, MODAL_CLOSE_MS);

  const refreshOutputDevices = useCallback(async () => {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.enumerateDevices !== 'function'
    ) {
      setOutputDevices([]);
      return;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const outputs: Array<{ deviceId: string; label: string }> = [];
      let idx = 1;
      for (const dev of devices) {
        if (dev.kind !== 'audiooutput') continue;
        if (!dev.deviceId || dev.deviceId === 'default' || dev.deviceId === 'communications') {
          continue;
        }
        outputs.push({
          deviceId: dev.deviceId,
          label: dev.label?.trim() || `音频输出设备 ${idx++}`
        });
      }
      setOutputDevices(outputs);
    } catch {
      setOutputDevices([]);
    }
  }, []);

  const refreshCacheStats = useCallback(async () => {
    if (typeof window === 'undefined' || !window.qianliAPI?.getCacheStats) return;
    try {
      const res = await window.qianliAPI.getCacheStats();
      if (res?.ok && res.data) {
        setCacheStats(res.data);
      }
    } catch {
      // 忽略缓存统计查询异常
    }
  }, []);

  useEffect(() => {
    if (!settingsOpen || activeTab !== 'playback') return;
    void refreshOutputDevices();
    void refreshCacheStats();
  }, [settingsOpen, activeTab, refreshOutputDevices, refreshCacheStats]);

  const handleCacheLimitChange = async (maxMb: number) => {
    updateSettings({ audioCacheMaxMb: maxMb });
    if (typeof window !== 'undefined' && window.qianliAPI?.setAudioCacheMaxMb) {
      try {
        const res = await window.qianliAPI.setAudioCacheMaxMb(maxMb);
        if (res?.ok && res.data) {
          setCacheStats(res.data);
          return;
        }
      } catch {
        // 降级刷新
      }
    }
    void refreshCacheStats();
  };

  const handleClearAudioCache = async () => {
    if (isClearingCache || typeof window === 'undefined' || !window.qianliAPI?.clearAudioCache) return;
    setIsClearingCache(true);
    try {
      const res = await window.qianliAPI.clearAudioCache();
      if (res?.ok) {
        showToast('已清空本地音频缓存');
      } else {
        showToast(res?.error?.message ?? '清空缓存失败');
      }
      await refreshCacheStats();
    } finally {
      setIsClearingCache(false);
    }
  };

  if (!rendered) return null;

  const activeTabMeta = TABS.find((t) => t.id === activeTab) ?? TABS[0];
  const isNeteaseHealthy = neteaseStatus.loggedIn && !neteaseStatus.expired;
  const showAvatar = Boolean(neteaseStatus.avatarUrl) && brokenAvatarUrl !== neteaseStatus.avatarUrl;

  const accountSubtitle = isNeteaseHealthy
    ? neteaseStatus.vipLabel
      ? `${neteaseStatus.vipLabel} · 已连接`
      : '已连接 · 凭证加密'
    : neteaseStatus.expired
      ? '登录态已失效'
      : '点击登录同步歌单';

  const lyricPreviewScale =
    settings.lyricFontSize === 'sm'
      ? { main: 17, aux: 11.5, dim: 14 }
      : settings.lyricFontSize === 'lg'
        ? { main: 25, aux: 14, dim: 18 }
        : { main: 21, aux: 12.5, dim: 16 };

  return (
    <div
      data-state={stateAttr}
      className="qianli-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm p-4"
      onClick={() => setSettingsOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="应用设置"
        data-state={stateAttr}
        className="qianli-modal-panel qianli-settings-panel overflow-hidden backdrop-blur-2xl flex relative"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶部极轻高光描边 */}
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-px z-10"
          style={{
            background: 'linear-gradient(90deg, transparent, var(--dock-specular), transparent)'
          }}
        />

        {/* 左侧自适应琉璃导航栏（176px → 204px → 256px） */}
        <aside className="qianli-settings-rail shrink-0 flex flex-col justify-between min-h-0">
          <div className="space-y-5 min-h-0 flex-1 flex flex-col">
            {/* 品牌标题区 */}
            <div className="px-2 pt-0.5 flex items-center gap-2.5 shrink-0">
              <div
                className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
                style={{
                  background: 'var(--settings-accent-soft)',
                  border: '1px solid var(--settings-accent-border)',
                  color: 'var(--settings-accent)'
                }}
              >
                <Settings className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div
                  className="text-[15px] font-bold tracking-tight truncate"
                  style={{ color: 'var(--text-primary)' }}
                >
                  偏好设置
                </div>
                <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                  浅璃 · Glaze
                </div>
              </div>
            </div>

            {/* 分类导航 */}
            <nav className="space-y-1.5 overflow-y-auto thin-scroll pr-0.5" aria-label="设置分类">
              {TABS.map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    aria-current={active ? 'page' : undefined}
                    className="qianli-press qianli-ripple w-full px-2.5 py-2.5 rounded-2xl flex items-center gap-3 text-left cursor-pointer"
                    style={{
                      background: active ? 'var(--settings-card-hover)' : 'transparent',
                      border: active
                        ? '1px solid var(--settings-border-strong)'
                        : '1px solid transparent'
                    }}
                  >
                    <span
                      className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-colors"
                      style={{
                        background: active ? 'var(--pill-active-bg)' : 'var(--pill-bg)',
                        color: active ? 'var(--pill-active-text)' : 'var(--text-secondary)'
                      }}
                    >
                      <Icon className="w-4 h-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-[13px] font-semibold truncate"
                        style={{
                          color: active ? 'var(--text-primary)' : 'var(--text-secondary)'
                        }}
                      >
                        {tab.short}
                      </div>
                      <div
                        className="qianli-settings-rail-desc text-[11px] truncate mt-0.5"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {tab.desc}
                      </div>
                    </div>
                  </button>
                );
              })}
            </nav>
          </div>

          {/* 左下角账号微状态 + 版本胶囊 */}
          <div className="space-y-2 pt-3 shrink-0" style={{ borderTop: '1px solid var(--divider)' }}>
            <button
              type="button"
              onClick={() => setActiveTab('account')}
              className="qianli-press qianli-ripple w-full p-2 rounded-xl flex items-center gap-2.5 text-left cursor-pointer"
              style={{
                background: 'var(--settings-card-bg)',
                border: '1px solid var(--border-subtle)'
              }}
            >
              <div
                className="w-8 h-8 rounded-full overflow-hidden flex items-center justify-center shrink-0 text-xs font-bold"
                style={{
                  background: isNeteaseHealthy
                    ? 'linear-gradient(135deg, #fb7185, #e11d48)'
                    : 'var(--surface-2)',
                  color: isNeteaseHealthy ? '#ffffff' : 'var(--text-secondary)'
                }}
              >
                {showAvatar && neteaseStatus.avatarUrl ? (
                  <img
                    src={neteaseStatus.avatarUrl}
                    alt=""
                    onError={() => setBrokenAvatarUrl(neteaseStatus.avatarUrl ?? null)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <UserRound className="w-4 h-4" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div
                  className="text-[12px] font-semibold truncate"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {neteaseStatus.loggedIn ? neteaseStatus.nickname || '网易云音乐账号' : '未登录账号'}
                </div>
                <div className="flex items-center gap-1.5 text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      background: isNeteaseHealthy
                        ? 'var(--status-success)'
                        : neteaseStatus.expired
                          ? 'var(--status-warning)'
                          : 'var(--text-muted)'
                    }}
                  />
                  <span className="truncate">{accountSubtitle}</span>
                </div>
              </div>
            </button>

            <div
              className="px-2 flex items-center justify-between text-[10.5px]"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>版本 v0.1.0</span>
              <span
                className="px-1.5 py-0.5 rounded-md"
                style={{ background: 'var(--pill-bg)' }}
              >
                Esc 关闭
              </span>
            </div>
          </div>
        </aside>

        {/* 右侧主内容画布 */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* 吸顶分类标题栏 */}
          <div className="qianli-settings-header shrink-0 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <h2
                className="qianli-settings-title font-bold tracking-tight truncate"
                style={{ color: 'var(--text-primary)' }}
              >
                {activeTabMeta.title}
              </h2>
              <p
                className="qianli-settings-subtitle mt-0.5 truncate"
                style={{ color: 'var(--text-muted)' }}
              >
                {activeTabMeta.subtitle}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setSettingsOpen(false)}
              title="关闭设置 (Esc)"
              aria-label="关闭设置"
              className="qianli-press-icon qianli-ripple w-9 h-9 rounded-full flex items-center justify-center shrink-0 acrylic-hover focus:outline-none cursor-pointer"
              style={{
                background: 'var(--pill-bg)',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border-subtle)'
              }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* 滚动内容区 */}
          <div
            key={activeTab}
            className="qianli-view-enter qianli-settings-body flex-1 min-h-0 overflow-y-auto thin-scroll flex flex-col"
          >
            {activeTab === 'appearance' && (
              <>
                <GlassCard>
                  <CardHeader title="界面主题" hint="支持随系统日夜自动切换" />
                  <div className="grid grid-cols-3 gap-3">
                    {THEME_OPTIONS.map((opt) => {
                      const active = settings.themePreference === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => updateSettings({ themePreference: opt.value })}
                          aria-pressed={active}
                          className="qianli-press qianli-ripple p-3 rounded-2xl text-left cursor-pointer focus:outline-none"
                          style={{
                            background: active ? 'var(--settings-card-hover)' : 'transparent',
                            border: active
                              ? '1.5px solid var(--text-primary)'
                              : '1px solid var(--border-subtle)'
                          }}
                        >
                          <ThemePreviewThumb type={opt.value} />
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="qianli-settings-row-title font-semibold"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {opt.label}
                            </span>
                            {active && (
                              <span
                                className="w-4 h-4 rounded-full flex items-center justify-center shrink-0"
                                style={{
                                  background: 'var(--accent-btn-bg)',
                                  color: 'var(--accent-btn-text)'
                                }}
                              >
                                <Check className="w-2.5 h-2.5" strokeWidth={3} />
                              </span>
                            )}
                          </div>
                          <div
                            className="qianli-settings-row-desc mt-0.5 leading-snug"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {opt.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </GlassCard>

                <GlassCard>
                  <CardHeader title="Windows 窗口材质" hint="即时生效" />
                  <div className="qianli-settings-material-grid grid gap-2.5">
                    {MATERIAL_OPTIONS.map((opt) => {
                      const active = settings.windowMaterial === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => updateSettings({ windowMaterial: opt.value })}
                          aria-pressed={active}
                          className="qianli-press qianli-ripple p-3 rounded-2xl text-left cursor-pointer flex flex-col justify-between gap-2.5"
                          style={{
                            background: active ? 'var(--settings-card-hover)' : 'transparent',
                            border: active
                              ? '1.5px solid var(--text-primary)'
                              : '1px solid var(--border-subtle)'
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="w-7 h-7 rounded-xl shrink-0"
                              style={{
                                background: opt.swatch,
                                border: '1px solid var(--settings-border-strong)'
                              }}
                            />
                            {active && (
                              <span
                                className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full"
                                style={{
                                  background: 'var(--settings-accent-soft)',
                                  color: 'var(--settings-accent)'
                                }}
                              >
                                当前
                              </span>
                            )}
                          </div>
                          <div>
                            <div
                              className="qianli-settings-row-title font-semibold"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {opt.label}
                            </div>
                            <div
                              className="qianli-settings-row-desc mt-0.5 leading-snug"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {opt.desc}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </GlassCard>

                <div className="qianli-settings-two-col grid gap-4">
                  <GlassCard>
                    <SettingSwitchRow
                      title="封面动态流光背景"
                      desc="提取专辑双色光球呼吸动效，关闭可显著降低笔记本 GPU 功耗"
                      checked={settings.ambientGlow}
                      onChange={(v) => updateSettings({ ambientGlow: v })}
                    />
                  </GlassCard>

                  <GlassCard className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div
                        className="qianli-settings-row-title font-medium"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        左侧导航栏形态
                      </div>
                      <div
                        className="qianli-settings-row-desc mt-0.5 leading-snug"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        小窗下可收起为纯图标竖列释放主画布空间
                      </div>
                    </div>
                    <SettingSegmented
                      options={[
                        { value: 'expanded', label: '展开' },
                        { value: 'collapsed', label: '收起' }
                      ]}
                      value={sidebarCollapsed ? 'collapsed' : 'expanded'}
                      onChange={(v) => setSidebarCollapsed(v === 'collapsed')}
                    />
                  </GlassCard>
                </div>
              </>
            )}

            {activeTab === 'playback' && (
              <>
                <GlassCard>
                  <CardHeader title="优先播放音质" hint="不可用时自动平滑降级" />
                  <div className="qianli-settings-quality-grid grid gap-2.5">
                    {AUDIO_QUALITY_OPTIONS.map((opt) => {
                      const active = audioQuality === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => void setAudioQuality(opt.value)}
                          title={opt.desc}
                          className="qianli-press qianli-ripple px-3.5 py-2.5 rounded-2xl text-left cursor-pointer flex flex-col gap-1"
                          style={{
                            background: active ? 'var(--pill-active-bg)' : 'var(--pill-bg)',
                            border: active
                              ? '1px solid transparent'
                              : '1px solid var(--border-subtle)'
                          }}
                        >
                          <div className="flex items-center justify-between gap-1.5 min-w-0">
                            <span
                              className="text-[13px] font-semibold truncate"
                              style={{
                                color: active ? 'var(--pill-active-text)' : 'var(--text-primary)'
                              }}
                            >
                              {opt.label}
                            </span>
                            <span
                              className="text-[10px] font-bold px-1.5 py-0.5 rounded-md shrink-0"
                              style={{
                                background: active
                                  ? 'rgba(128, 128, 128, 0.18)'
                                  : opt.premium
                                    ? 'var(--settings-accent-soft)'
                                    : 'var(--surface-2)',
                                color: active
                                  ? 'var(--pill-active-text)'
                                  : opt.premium
                                    ? 'var(--settings-accent)'
                                    : 'var(--text-secondary)'
                              }}
                            >
                              {opt.short}
                            </span>
                          </div>
                          <div
                            className="qianli-settings-quality-desc text-[11px] truncate"
                            style={{
                              color: active ? 'var(--pill-active-text)' : 'var(--text-muted)',
                              opacity: active ? 0.78 : 1
                            }}
                          >
                            {opt.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </GlassCard>

                {/* 智能过渡独立微光高亮卡 */}
                <GlassCard
                  style={{
                    background:
                      'linear-gradient(135deg, var(--settings-accent-soft), var(--settings-card-bg) 55%)',
                    borderColor: settings.smartTransition
                      ? 'var(--settings-accent-border)'
                      : 'var(--border-subtle)'
                  }}
                >
                  <SettingSwitchRow
                    title="智能过渡"
                    desc="Web Audio 采样级双音轨平滑混音，结合尾奏响度检测、低频避让与柔膝限幅"
                    checked={settings.smartTransition}
                    onChange={(v) => updateSettings({ smartTransition: v })}
                  />
                  <div
                    className={`pt-3 mt-1 flex flex-wrap items-center justify-between gap-3 ${
                      !settings.smartTransition ? 'opacity-45' : ''
                    }`}
                    style={{ borderTop: '1px solid var(--divider)' }}
                  >
                    <div className="min-w-0">
                      <div
                        className="qianli-settings-row-title font-medium"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        过渡时长
                      </div>
                      <div
                        className="qianli-settings-row-desc leading-snug mt-0.5"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {!settings.smartTransition
                          ? '需先开启「智能过渡」后生效'
                          : settings.smartTransitionDuration === 0
                            ? '自动适配尾奏与前奏（约 2–8.5 秒，含尾奏静音提前衔接）'
                            : `连播时按 ${settings.smartTransitionDuration} 秒平滑交叉过渡`}
                      </div>
                    </div>
                    <SettingSegmented
                      options={SMART_TRANSITION_DURATION_OPTIONS}
                      value={`${settings.smartTransitionDuration}`}
                      disabled={!settings.smartTransition}
                      onChange={(v) =>
                        updateSettings({
                          smartTransitionDuration: Number(v) as SmartTransitionDuration
                        })
                      }
                    />
                  </div>
                </GlassCard>

                <GlassCard className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div style={{ borderColor: 'var(--divider)' }}>
                    <SettingSwitchRow
                      title="播放 / 暂停淡入淡出"
                      desc="启停音频时平滑渐变音量，耳机聆听更柔和不突兀"
                      checked={settings.audioFade}
                      onChange={(v) => updateSettings({ audioFade: v })}
                    />
                  </div>
                  <div style={{ borderColor: 'var(--divider)' }}>
                    <SettingSwitchRow
                      title="自动跳过 30 秒试听曲目"
                      desc="歌单连播遇到无完整版权试听片段时自动切至下一首"
                      checked={settings.skipPreviewTracks}
                      onChange={(v) => updateSettings({ skipPreviewTracks: v })}
                    />
                  </div>
                  <div style={{ borderColor: 'var(--divider)' }}>
                    <SettingSwitchRow
                      title="记住上次播放进度"
                      desc="重启应用后恢复上次退出前曲目的播放秒数"
                      checked={settings.rememberProgress}
                      onChange={(v) => updateSettings({ rememberProgress: v })}
                    />
                  </div>
                  <div style={{ borderColor: 'var(--divider)' }}>
                    <SettingSwitchRow
                      title="启动后自动继续播放"
                      desc="打开浅璃时自动恢复加载并播放上次停留的曲目"
                      checked={settings.autoPlayOnStartup}
                      onChange={(v) => updateSettings({ autoPlayOnStartup: v })}
                    />
                  </div>
                </GlassCard>

                {/* 响度均衡、播放倍速与音频输出设备 */}
                <GlassCard className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div style={{ borderColor: 'var(--divider)' }}>
                    <SettingSwitchRow
                      title="响度均衡"
                      desc="实时分析播放响度并平滑对齐至 -16 dBFS（±限幅保护），消除不同曲目间的音量落差"
                      checked={settings.loudnessNormalization}
                      onChange={(v) => updateSettings({ loudnessNormalization: v })}
                    />
                  </div>

                  <div
                    className="py-3 flex flex-wrap items-center justify-between gap-3"
                    style={{ borderColor: 'var(--divider)' }}
                  >
                    <div className="min-w-0">
                      <div
                        className="qianli-settings-row-title font-medium"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        播放倍速
                      </div>
                      <div
                        className="qianli-settings-row-desc leading-snug mt-0.5"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        跨曲目保持所选播放速率，亦可在底栏音效浮层随时微调
                      </div>
                    </div>
                    <SettingSegmented
                      options={PLAYBACK_RATE_SEGMENT_OPTIONS}
                      value={String(settings.playbackRate)}
                      onChange={(v) => updateSettings({ playbackRate: Number(v) })}
                    />
                  </div>

                  <div
                    className="pt-3 pb-0.5 flex flex-wrap items-center justify-between gap-3"
                    style={{ borderColor: 'var(--divider)' }}
                  >
                    <div className="min-w-0">
                      <div
                        className="qianli-settings-row-title font-medium"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        音频输出设备
                      </div>
                      <div
                        className="qianli-settings-row-desc leading-snug mt-0.5"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        独立指定播放声卡或耳机，不影响其他系统应用
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <select
                        aria-label="音频输出设备"
                        value={settings.audioOutputDeviceId}
                        onChange={(e) => updateSettings({ audioOutputDeviceId: e.target.value })}
                        className="h-8 px-2.5 rounded-xl text-[12px] max-w-[210px] truncate cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                        style={{
                          background: 'var(--pill-bg)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--divider)'
                        }}
                      >
                        <option
                          value=""
                          style={{ background: theme === 'dark' ? '#181c27' : '#ffffff' }}
                        >
                          系统默认输出设备
                        </option>
                        {settings.audioOutputDeviceId &&
                          !outputDevices.some((d) => d.deviceId === settings.audioOutputDeviceId) && (
                            <option
                              value={settings.audioOutputDeviceId}
                              style={{ background: theme === 'dark' ? '#181c27' : '#ffffff' }}
                            >
                              已保存设备（未连接）
                            </option>
                          )}
                        {outputDevices.map((dev) => (
                          <option
                            key={dev.deviceId}
                            value={dev.deviceId}
                            style={{ background: theme === 'dark' ? '#181c27' : '#ffffff' }}
                          >
                            {dev.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => void refreshOutputDevices()}
                        title="刷新音频设备列表"
                        aria-label="刷新音频设备列表"
                        className="qianli-press-icon w-8 h-8 rounded-xl flex items-center justify-center acrylic-hover cursor-pointer"
                        style={{
                          background: 'var(--pill-bg)',
                          color: 'var(--text-secondary)',
                          border: '1px solid var(--divider)'
                        }}
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </GlassCard>

                {/* 本地音频 LRU 磁盘缓存 */}
                <GlassCard>
                  <CardHeader
                    title="本地音频磁盘缓存"
                    hint={
                      cacheStats
                        ? `已占用 ${formatCacheSize(cacheStats.bytes)} · ${cacheStats.files} 首`
                        : '按 LRU 自动淘汰旧曲目'
                    }
                  />
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div
                          className="qianli-settings-row-title font-medium"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          缓存空间上限
                        </div>
                        <div
                          className="qianli-settings-row-desc leading-snug mt-0.5"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          完整播放后的曲目自动缓存到本地，二次播放与拖动进度零延迟（跳过 30 秒试听）
                        </div>
                      </div>
                      <SettingSegmented
                        options={AUDIO_CACHE_LIMIT_OPTIONS}
                        value={String(settings.audioCacheMaxMb)}
                        onChange={(v) => void handleCacheLimitChange(Number(v))}
                      />
                    </div>

                    <div
                      className="pt-3 flex items-center justify-between gap-3"
                      style={{ borderTop: '1px solid var(--divider)' }}
                    >
                      <div
                        className="flex items-center gap-2 text-[12px] min-w-0"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <HardDrive className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
                        <span className="truncate tabular-nums">
                          {cacheStats
                            ? `当前占用 ${formatCacheSize(cacheStats.bytes)} / ${
                                settings.audioCacheMaxMb === 0
                                  ? '已关闭'
                                  : formatCacheSize(settings.audioCacheMaxMb * 1024 * 1024)
                              }`
                            : '正在读取缓存占用...'}
                        </span>
                      </div>

                      <button
                        type="button"
                        disabled={isClearingCache || (cacheStats !== null && cacheStats.files === 0)}
                        onClick={() => void handleClearAudioCache()}
                        className="qianli-press qianli-ripple h-8 px-3 rounded-xl text-[12px] font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed acrylic-hover"
                        style={{
                          background: 'var(--pill-bg)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--border-subtle)'
                        }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{isClearingCache ? '清理中...' : '清空缓存'}</span>
                      </button>
                    </div>
                  </div>
                </GlassCard>
              </>
            )}

            {activeTab === 'lyrics' && (
              <>
                {/* 沉浸歌词实时效果预览舞台 */}
                <GlassCard
                  className="relative overflow-hidden"
                  style={{ background: 'var(--settings-stage-bg)' }}
                >
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <span
                      className="text-[11px] font-semibold tracking-wider uppercase px-2 py-0.5 rounded-full"
                      style={{
                        background: 'var(--pill-bg)',
                        color: 'var(--text-secondary)'
                      }}
                    >
                      实时效果预览
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      修改下方选项即时生效
                    </span>
                  </div>

                  <div
                    className={`flex flex-col gap-3 py-1 transition-all duration-300 ${
                      settings.lyricAlign === 'center'
                        ? 'text-center items-center'
                        : 'text-left items-start'
                    }`}
                  >
                    <div
                      className="font-bold transition-all duration-300"
                      style={{
                        fontSize: `${lyricPreviewScale.dim}px`,
                        color: 'var(--text-secondary)',
                        opacity: 0.36,
                        filter: settings.lyricBlur ? 'blur(1.8px)' : 'none'
                      }}
                    >
                      あの日の景色を今でも覚えてる
                    </div>
                    <div className="space-y-1">
                      <div
                        className="font-bold leading-snug tracking-tight transition-all duration-300"
                        style={{
                          fontSize: `${lyricPreviewScale.main}px`,
                          color: 'var(--text-primary)'
                        }}
                      >
                        もう少しだけ もう少しだけ
                      </div>
                      {settings.lyricShowRomanization && (
                        <div
                          className="transition-all duration-300"
                          style={{
                            fontSize: `${lyricPreviewScale.aux}px`,
                            color: 'var(--text-muted)'
                          }}
                        >
                          mou sukoshi dake &nbsp; mou sukoshi dake
                        </div>
                      )}
                      {settings.lyricShowTranslation && (
                        <div
                          className="font-medium transition-all duration-300"
                          style={{
                            fontSize: `${lyricPreviewScale.aux}px`,
                            color: 'var(--text-secondary)'
                          }}
                        >
                          只要再多一点点，再向前迈出一点点
                        </div>
                      )}
                    </div>
                    <div
                      className="font-bold transition-all duration-300"
                      style={{
                        fontSize: `${lyricPreviewScale.dim}px`,
                        color: 'var(--text-secondary)',
                        opacity: 0.44,
                        filter: settings.lyricBlur ? 'blur(1.8px)' : 'none'
                      }}
                    >
                      踏み出せたなら 変われるかな
                    </div>
                  </div>
                </GlassCard>

                <div className="qianli-settings-two-col grid gap-4">
                  <GlassCard className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div
                        className="qianli-settings-row-title font-medium"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        沉浸歌词字号
                      </div>
                      <div
                        className="qianli-settings-row-desc mt-0.5"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        调整全屏主歌词与辅助行比例
                      </div>
                    </div>
                    <SettingSegmented
                      options={LYRIC_FONT_OPTIONS}
                      value={settings.lyricFontSize}
                      onChange={(v) => updateSettings({ lyricFontSize: v })}
                    />
                  </GlassCard>

                  <GlassCard className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div
                        className="qianli-settings-row-title font-medium"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        歌词对齐方式
                      </div>
                      <div
                        className="qianli-settings-row-desc mt-0.5"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        经典左对齐或对称居中舞台
                      </div>
                    </div>
                    <SettingSegmented
                      options={LYRIC_ALIGN_OPTIONS}
                      value={settings.lyricAlign}
                      onChange={(v) => updateSettings({ lyricAlign: v })}
                    />
                  </GlassCard>
                </div>

                <GlassCard className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div style={{ borderColor: 'var(--divider)' }}>
                    <SettingSwitchRow
                      title="默认显示歌词翻译"
                      desc="同步展示外文歌曲中文译文（与歌词页右下角开关同步）"
                      checked={settings.lyricShowTranslation}
                      onChange={(v) => updateSettings({ lyricShowTranslation: v })}
                    />
                  </div>
                  <div style={{ borderColor: 'var(--divider)' }}>
                    <SettingSwitchRow
                      title="显示日韩歌词罗马音"
                      desc="解析网易云 romalrc 注音并在主歌词下方展示"
                      checked={settings.lyricShowRomanization}
                      onChange={(v) => updateSettings({ lyricShowRomanization: v })}
                    />
                  </div>
                  <div style={{ borderColor: 'var(--divider)' }}>
                    <SettingSwitchRow
                      title="未唱歌词景深虚化"
                      desc="对前后非当前句应用柔和景深模糊，突出正在演唱的句子"
                      checked={settings.lyricBlur}
                      onChange={(v) => updateSettings({ lyricBlur: v })}
                    />
                  </div>
                </GlassCard>

                {/* 桌面悬浮歌词独立配置卡 */}
                <GlassCard>
                  <CardHeader
                    title="桌面悬浮歌词"
                    hint={
                      settings.desktopLyricsLocked
                        ? '已锁定鼠标穿透 · 可在此或托盘解锁'
                        : '透明置顶 · 悬停可拖拽与播控'
                    }
                  />
                  <div className="divide-y" style={{ borderColor: 'var(--divider)' }}>
                    <div style={{ borderColor: 'var(--divider)' }}>
                      <SettingSwitchRow
                        title="启用桌面悬浮歌词"
                        desc="在桌面顶层无边框通透展示当前歌词，支持逐字扫色与自动记忆位置"
                        checked={settings.desktopLyricsEnabled}
                        onChange={(v) => updateSettings({ desktopLyricsEnabled: v })}
                      />
                    </div>
                    <div style={{ borderColor: 'var(--divider)' }}>
                      <SettingSwitchRow
                        title="锁定窗口（鼠标穿透）"
                        desc={
                          settings.desktopLyricsLocked
                            ? '当前已穿透鼠标事件，可通过此处开关或右键系统托盘随时解锁'
                            : '开启后悬浮歌词完全忽略鼠标点击与悬停，不遮挡底层办公或游戏操作'
                        }
                        checked={settings.desktopLyricsLocked}
                        disabled={!settings.desktopLyricsEnabled && !settings.desktopLyricsLocked}
                        onChange={(v) => updateSettings({ desktopLyricsLocked: v })}
                      />
                    </div>
                  </div>

                  <div
                    className={`qianli-settings-two-col grid gap-4 pt-3.5 mt-2 ${
                      !settings.desktopLyricsEnabled ? 'opacity-50' : ''
                    }`}
                    style={{ borderTop: '1px solid var(--divider)' }}
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="qianli-settings-row-title font-medium"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          桌面歌词字号
                        </span>
                        <span
                          className="text-[11.5px] font-semibold tabular-nums px-2 py-0.5 rounded-lg"
                          style={{
                            background: 'var(--pill-bg)',
                            color: 'var(--text-primary)'
                          }}
                        >
                          {settings.desktopLyricsFontSize}px
                        </span>
                      </div>
                      <input
                        type="range"
                        min={DESKTOP_LYRICS_FONT_SIZE_MIN}
                        max={DESKTOP_LYRICS_FONT_SIZE_MAX}
                        step={1}
                        value={settings.desktopLyricsFontSize}
                        aria-label="桌面歌词字号"
                        onChange={(e) =>
                          updateSettings({ desktopLyricsFontSize: Number(e.target.value) })
                        }
                        className="w-full accent-[var(--settings-accent)] cursor-pointer"
                      />
                      <div
                        className="flex items-center justify-between text-[10.5px] tabular-nums"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <span>{DESKTOP_LYRICS_FONT_SIZE_MIN}px</span>
                        <span>28px 标准</span>
                        <span>{DESKTOP_LYRICS_FONT_SIZE_MAX}px</span>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="qianli-settings-row-title font-medium"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          桌面歌词透明度
                        </span>
                        <span
                          className="text-[11.5px] font-semibold tabular-nums px-2 py-0.5 rounded-lg"
                          style={{
                            background: 'var(--pill-bg)',
                            color: 'var(--text-primary)'
                          }}
                        >
                          {Math.round(settings.desktopLyricsOpacity * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={Math.round(DESKTOP_LYRICS_OPACITY_MIN * 100)}
                        max={Math.round(DESKTOP_LYRICS_OPACITY_MAX * 100)}
                        step={5}
                        value={Math.round(settings.desktopLyricsOpacity * 100)}
                        aria-label="桌面歌词透明度"
                        onChange={(e) =>
                          updateSettings({ desktopLyricsOpacity: Number(e.target.value) / 100 })
                        }
                        className="w-full accent-[var(--settings-accent)] cursor-pointer"
                      />
                      <div
                        className="flex items-center justify-between text-[10.5px] tabular-nums"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <span>{Math.round(DESKTOP_LYRICS_OPACITY_MIN * 100)}%</span>
                        <span>95% 推荐</span>
                        <span>100%</span>
                      </div>
                    </div>
                  </div>
                </GlassCard>
              </>
            )}

            {activeTab === 'window' && (
              <>
                <GlassCard>
                  <CardHeader title="点击关闭按钮时的行为" hint="右上角 × 按钮" />
                  <div className="grid grid-cols-2 gap-3">
                    {CLOSE_ACTION_CARDS.map((opt) => {
                      const active = settings.closeAction === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => updateSettings({ closeAction: opt.value })}
                          aria-pressed={active}
                          className="qianli-press qianli-ripple p-4 rounded-2xl text-left cursor-pointer flex flex-col gap-1.5"
                          style={{
                            background: active ? 'var(--settings-card-hover)' : 'transparent',
                            border: active
                              ? '1.5px solid var(--text-primary)'
                              : '1px solid var(--border-subtle)'
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="qianli-settings-row-title font-semibold"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {opt.title}
                            </span>
                            {active && (
                              <span
                                className="w-4 h-4 rounded-full flex items-center justify-center shrink-0"
                                style={{
                                  background: 'var(--accent-btn-bg)',
                                  color: 'var(--accent-btn-text)'
                                }}
                              >
                                <Check className="w-2.5 h-2.5" strokeWidth={3} />
                              </span>
                            )}
                          </div>
                          <div
                            className="qianli-settings-row-desc leading-relaxed"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {opt.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </GlassCard>

                <GlassCard className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div style={{ borderColor: 'var(--divider)' }}>
                    <SettingSwitchRow
                      title="开机自动启动"
                      desc="登录 Windows 系统时自动启动浅璃"
                      checked={settings.launchAtLogin}
                      onChange={(v) => updateSettings({ launchAtLogin: v })}
                    />
                  </div>
                  <div style={{ borderColor: 'var(--divider)' }}>
                    <SettingSwitchRow
                      title="自启时静默驻留系统托盘"
                      desc={
                        settings.launchAtLogin
                          ? '随开机自启时不弹出主窗口，仅在托盘静默待命'
                          : '需先开启「开机自动启动」后生效'
                      }
                      checked={settings.startMinimizedToTray}
                      disabled={!settings.launchAtLogin}
                      onChange={(v) => updateSettings({ startMinimizedToTray: v })}
                    />
                  </div>
                  <div style={{ borderColor: 'var(--divider)' }}>
                    <SettingSwitchRow
                      title="启用后台全局媒体快捷键"
                      desc="窗口最小化或切至其他应用时，仍可通过键盘媒体键控制播放、暂停与切歌"
                      checked={settings.globalMediaShortcuts}
                      onChange={(v) => updateSettings({ globalMediaShortcuts: v })}
                    />
                  </div>
                </GlassCard>

                <div
                  className="px-4 py-3 rounded-2xl flex items-start gap-2.5 text-[12px] leading-relaxed"
                  style={{
                    background: 'var(--pill-bg)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-secondary)'
                  }}
                >
                  <Sparkles
                    className="w-4 h-4 shrink-0 mt-0.5"
                    style={{ color: 'var(--settings-accent)' }}
                  />
                  <span>
                    即使选择隐藏到系统托盘，也可随时右键托盘图标选择「退出浅璃」彻底结束进程。
                  </span>
                </div>
              </>
            )}

            {activeTab === 'account' && (
              <>
                <GlassCard
                  className="relative overflow-hidden"
                  style={{
                    background: isNeteaseHealthy
                      ? 'linear-gradient(135deg, rgba(244, 63, 94, 0.12), var(--settings-card-bg) 58%)'
                      : 'var(--settings-card-bg)',
                    borderColor: isNeteaseHealthy
                      ? 'rgba(244, 63, 94, 0.24)'
                      : 'var(--border-subtle)'
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-4 min-w-0">
                      <div
                        className="w-14 h-14 rounded-2xl overflow-hidden flex items-center justify-center shrink-0 shadow-md"
                        style={{
                          background: isNeteaseHealthy
                            ? 'linear-gradient(135deg, #fb7185, #e11d48)'
                            : 'var(--surface-2)',
                          color: isNeteaseHealthy ? '#ffffff' : 'var(--text-primary)'
                        }}
                      >
                        {showAvatar && neteaseStatus.avatarUrl ? (
                          <img
                            src={neteaseStatus.avatarUrl}
                            alt=""
                            onError={() => setBrokenAvatarUrl(neteaseStatus.avatarUrl ?? null)}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <UserRound className="w-6 h-6" />
                        )}
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="text-[16px] font-bold truncate"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {neteaseStatus.loggedIn
                              ? neteaseStatus.nickname || '网易云音乐账号'
                              : '网易云音乐未登录'}
                          </span>
                          {isNeteaseHealthy && neteaseStatus.vipLabel && (
                            <span
                              className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full shrink-0"
                              style={{
                                background: 'var(--badge-netease-bg)',
                                color: 'var(--badge-netease-text)'
                              }}
                            >
                              {neteaseStatus.vipLabel}
                            </span>
                          )}
                        </div>
                        <div
                          className="qianli-settings-row-desc mt-1"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {isNeteaseHealthy
                            ? '网易云音乐已连接 · 已同步个人歌单、红心与每日推荐'
                            : neteaseStatus.expired
                              ? '当前登录凭证已过期，请重新扫码或导入 Cookie 恢复同步'
                              : '扫码或导入 Cookie 即可同步个人歌单、红心收藏与每日推荐'}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => openAuthModal('netease')}
                      className="qianli-press qianli-ripple h-9 px-4 rounded-xl text-[12.5px] font-semibold shrink-0 cursor-pointer"
                      style={{
                        background: 'var(--pill-active-bg)',
                        color: 'var(--pill-active-text)'
                      }}
                    >
                      {neteaseStatus.loggedIn ? '管理账号' : '去登录'}
                    </button>
                  </div>
                </GlassCard>

                <div className="qianli-settings-two-col grid gap-4">
                  <GlassCard className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <ShieldCheck
                        className="w-4 h-4 shrink-0"
                        style={{ color: 'var(--status-success)' }}
                      />
                      <span
                        className="qianli-settings-row-title font-semibold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        本地凭证加密保管
                      </span>
                    </div>
                    <div
                      className="qianli-settings-row-desc leading-relaxed"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      所有登录凭证均经系统 safeStorage 加密后原子落盘，绝不明文保存或上传第三方。
                    </div>
                  </GlassCard>

                  <GlassCard className="space-y-1.5">
                    <div
                      className="qianli-settings-row-title font-semibold"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      支持扫码与 Cookie 导入
                    </div>
                    <div
                      className="qianli-settings-row-desc leading-relaxed"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      登录态失效时会自动弹出无打扰提醒，可一键重新扫码恢复全部歌单同步。
                    </div>
                  </GlassCard>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
