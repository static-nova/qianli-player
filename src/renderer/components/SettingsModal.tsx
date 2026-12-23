import { SlidingPill } from './SlidingIndicator';
import { ONLINE_PROVIDERS, getProviderDescriptor, hasProviderCapability } from '@shared/providers';
import { SettingsBackup } from './SettingsBackup';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlignLeft,
  AudioLines,
  AppWindow,
  Check,
  ChevronRight,
  Disc3,
  Download,
  FolderOpen,
  HardDrive,
  Info,
  Minimize2,
  Palette,
  PanelLeft,
  Power,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserRound,
  X
} from 'lucide-react';
import { PLAYBACK_RATE_OPTIONS } from '@shared/audio-eq';
import {
  clampQualityForProvider,
  getProviderQualityOptions,
  type AudioQualityOption
} from '@shared/audio-quality';
import {
  DEFAULT_APP_SETTINGS,
  DESKTOP_LYRICS_FONT_SIZE_MAX,
  DESKTOP_LYRICS_FONT_SIZE_MIN,
  DESKTOP_LYRICS_OPACITY_MAX,
  DESKTOP_LYRICS_OPACITY_MIN
} from '@shared/settings';
import type {
  AppDiagnosticsInfo,
  AudioCacheStats,
  CloseAction,
  LyricAlign,
  LyricFontSize,
  SmartTransitionDuration,
  ThemePreference,
  UpdateCheckResult,
  UpdateDownloadProgress,
  WindowMaterial
} from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { switchActiveProvider } from '@renderer/stores/provider-switch';
import { useUiStore } from '@renderer/stores/ui-store';
import { usePresence } from '@renderer/utils/use-presence';

type SettingsTab = 'appearance' | 'playback' | 'lyrics' | 'window' | 'account' | 'about';

function qualityDescription(provider: 'netease' | 'qq', { value, desc }: AudioQualityOption): string {
  if (provider === 'qq') {
    if (value === 'higher') return '128 kbps · MP3';
    if (value === 'standard') return '96 kbps · M4A';
  }
  return desc;
}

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
    desc: '主题、材质与流光',
    subtitle: '选择界面配色、窗口材质和侧栏样式',
    icon: Palette
  },
  {
    id: 'playback',
    short: '播放',
    title: '播放与音质',
    desc: '音质、输出与缓存',
    subtitle: '设置音源优先级、曲目过渡、音频输出和缓存',
    icon: Disc3
  },
  {
    id: 'lyrics',
    short: '歌词',
    title: '沉浸歌词与桌面词',
    desc: '排版与桌面歌词',
    subtitle: '预览全屏歌词排版，调整桌面歌词窗口',
    icon: AlignLeft
  },
  {
    id: 'window',
    short: '窗口',
    title: '窗口与系统',
    desc: '托盘、自启与快捷键',
    subtitle: '设置关闭窗口、开机启动和后台快捷键',
    icon: AppWindow
  },
  {
    id: 'account',
    short: '账号',
    title: '音乐账号',
    desc: '账号登录与同步',
    subtitle: '管理各平台登录状态与歌单同步',
    icon: UserRound
  },
  {
    id: 'about',
    short: '关于',
    title: '关于与诊断',
    desc: '备份、日志与更新',
    subtitle: '备份偏好，查看版本、缓存、诊断日志和软件更新',
    icon: Info
  }
];

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  desc: string;
}> = [
  { value: 'dark', label: '暗夜磨砂', desc: '柔和暗色，适合夜间聆听' },
  { value: 'light', label: '冰透浅色', desc: '清透浅色，适合明亮环境' },
  { value: 'system', label: '跟随系统', desc: '随 Windows 外观自动切换' }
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
    swatch: 'radial-gradient(ellipse at 10% 0%, #d7f9ff, transparent 60%), linear-gradient(125deg, #72b4ce, #adc8ef 54%, #a7a9d8)'
  },
  {
    value: 'aurora',
    label: '极光琉璃',
    desc: '青绿与蓝紫弧光',
    swatch: 'var(--aurora-glass), #142044'
  },
  {
    value: 'sunset',
    label: '暮霞柔雾',
    desc: '杏色与玫瑰柔光',
    swatch: 'var(--sunset-haze), #462942'
  },
  {
    value: 'satin',
    label: '月光缎面',
    desc: '不透明银灰细纹',
    swatch: 'var(--moon-satin)'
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
    desc: '在后台继续播放，单击托盘图标返回'
  },
  {
    value: 'quit',
    title: '直接退出浅璃',
    desc: '停止播放并结束后台进程'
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

/** 用同一幅唱片、歌词和底栏示意图对比主题，跟随系统时各显示一半。 */
function ThemePreviewThumb({ type }: { type: ThemePreference }) {
  const schemes = type === 'system' ? ['dark', 'light'] : [type];
  return (
    <span className="qianli-settings-theme-preview relative block overflow-hidden" aria-hidden="true">
      {schemes.map((scheme) => (
        <svg key={scheme} data-scheme={scheme} viewBox="0 0 180 88" className="absolute inset-0 size-full">
          <circle cx="64" cy="35" r="21" fill="#151b2b" />
          <g fill="none" stroke="white" strokeOpacity=".15">
            <circle cx="64" cy="35" r="18" />
            <circle cx="64" cy="35" r="15" />
            <circle cx="64" cy="35" r="12" />
          </g>
          <circle cx="64" cy="35" r="7" fill="#5bb7dc" />
          <rect x="25" y="12" width="46" height="46" rx="6" fill="#79cbea" />
          <circle cx="55" cy="26" r="8" fill="#fff0c3" />
          <path d="M25 40 36 27 53 42 65 32 71 37V52H25Z" fill="#4097bf" />
          <path d="M25 38 44 45 58 38 71 43V52Q71 58 65 58H31Q25 58 25 52Z" fill="#205887" />
          <path d="M25 52 41 47 54 50 71 45V52Q71 58 65 58H31Q25 58 25 52Z" fill="#14355f" />
          <g fill="currentColor">
            <rect x="99" y="20" width="40" height="3" rx="1.5" opacity=".28" />
            <rect x="99" y="29" width="57" height="5" rx="2.5" opacity=".94" />
            <rect x="99" y="40" width="47" height="3" rx="1.5" opacity=".46" />
            <rect x="99" y="49" width="34" height="3" rx="1.5" opacity=".28" />
            <rect x="24" y="65" width="132" height="15" rx="7.5" opacity=".13" />
            <path d="M72 69v7h1.5v-7zm2 3.5 6 3.5v-7zm34-3.5v7h-1.5v-7zm-2 3.5-6 3.5v-7z" />
            <path fillRule="evenodd" d="M96 72.5a6 6 0 1 1-12 0 6 6 0 1 1 12 0ZM88.5 69.5v6l4.7-3Z" />
            <rect x="34" y="71" width="23" height="3" rx="1.5" opacity=".4" />
            <path d="M128 71v3m4-5v7m4-8v9m4-7v5m4-4v3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity=".7" />
          </g>
        </svg>
      ))}
    </span>
  );
}

function ChoiceLabel({ children, active }: { children: ReactNode; active: boolean }) {
  return (
    <span className="qianli-settings-row-title flex items-center justify-between gap-1 font-semibold">
      {children}
      {active && (
        <span aria-hidden="true" className="qianli-settings-check grid size-4 shrink-0 place-items-center rounded-full">
          <Check className="size-3" strokeWidth={3} />
        </span>
      )}
    </span>
  );
}

function SettingRow({
  title, desc, icon: Icon, muted, children
}: {
  title: string;
  desc: string;
  icon?: typeof Palette;
  muted?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={`qianli-settings-row flex flex-wrap items-center gap-x-4 gap-y-2 ${muted ? 'opacity-55' : ''}`}>
      <div className="flex min-w-0 flex-1 basis-48 items-center gap-3">
        {Icon && <Icon aria-hidden="true" className="size-[18px] shrink-0 text-[var(--settings-ink)]" />}
        <div className="min-w-0">
          <div className="qianli-settings-row-title font-medium">{title}</div>
          <div className="qianli-settings-row-desc mt-0.5">{desc}</div>
        </div>
      </div>
      {children}
    </div>
  );
}

function SettingSwitchRow({
  title, desc, icon, checked, disabled = false, onChange
}: {
  title: string;
  desc: string;
  icon?: typeof Palette;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <SettingRow title={title} desc={desc} icon={icon} muted={disabled}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={title}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="qianli-settings-switch qianli-press flex shrink-0 items-center rounded-full"
      >
        <span className="qianli-switch-thumb block rounded-full bg-white" />
      </button>
    </SettingRow>
  );
}

function SettingSegmented<T extends string>({
  options, value, disabled = false, onChange
}: {
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  disabled?: boolean;
  onChange: (next: T) => void;
}) {
  return (
    <div className="qianli-settings-segmented relative isolate inline-flex max-w-full flex-wrap gap-0.5 rounded-xl p-1">
      <SlidingPill style={{ borderRadius: 8, background: 'var(--pill-active-bg)' }} />
      {options.map((item) => (
        <button
          key={item.value}
          type="button"
          disabled={disabled}
          aria-pressed={value === item.value}
          data-active={value === item.value}
          onClick={() => onChange(item.value)}
          className="am-segmented-item qianli-press qianli-ripple h-7 grow rounded-lg px-3 text-xs font-medium whitespace-nowrap"
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

function GlassCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`qianli-settings-card ${className}`}>{children}</div>;
}

function CardHeader({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="qianli-settings-heading flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h3 className="font-semibold">{title}</h3>
      {hint && <span className="qianli-settings-row-desc">{hint}</span>}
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

  const activeProvider = useUiStore((s) => s.activeProvider);
  const activeMeta = getProviderDescriptor(activeProvider);
  const rawActiveQuality = usePlayerStore((s) => s.audioQualityByProvider?.[activeProvider] ?? s.audioQuality);
  const activeQuality = clampQualityForProvider(activeProvider, rawActiveQuality);
  const qualityOptions = getProviderQualityOptions(activeProvider);
  const setAudioQuality = usePlayerStore((s) => s.setAudioQuality);
  const statuses = useAuthStore((s) => s.statuses);
  const primaryStatus = statuses[activeProvider];
  const supportsRomanization = hasProviderCapability(activeProvider, 'lyrics.romanization');
  const romanizationDesc = supportsRomanization
    ? '在主歌词下方显示平台提供的罗马音'
    : `在主歌词下方显示平台提供的罗马音（当前 ${activeMeta.name} 暂不支持）`;
  const orderedProviders = [
    activeProvider,
    ...ONLINE_PROVIDERS.filter((id) => id !== activeProvider)
  ];

  const [activeTab, setActiveTab] = useState<SettingsTab>('appearance');
  const [brokenAvatarUrl, setBrokenAvatarUrl] = useState<string | null>(null);
  const [outputDevices, setOutputDevices] = useState<Array<{ deviceId: string; label: string }>>([]);
  const [cacheStats, setCacheStats] = useState<AudioCacheStats | null>(null);
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [diagnostics, setDiagnostics] = useState<AppDiagnosticsInfo | null>(null);
  const [isOpeningLogs, setIsOpeningLogs] = useState(false);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [isInstallingUpdate, setIsInstallingUpdate] = useState(false);
  const installingUpdateRef = useRef(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateProgress, setUpdateProgress] = useState<UpdateDownloadProgress | null>(null);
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

  const refreshDiagnostics = useCallback(async () => {
    if (typeof window === 'undefined' || !window.qianliAPI?.getDiagnosticsInfo) return;
    try {
      const res = await window.qianliAPI.getDiagnosticsInfo();
      if (res?.ok && res.data) {
        setDiagnostics(res.data);
      }
    } catch {
      // 忽略诊断信息查询异常
    }
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    void refreshDiagnostics();
  }, [settingsOpen, refreshDiagnostics]);

  useEffect(() => {
    if (!settingsOpen) return;
    if (activeTab === 'playback') {
      void refreshOutputDevices();
      void refreshCacheStats();
    } else if (activeTab === 'about') {
      void refreshCacheStats();
    }
  }, [settingsOpen, activeTab, refreshOutputDevices, refreshCacheStats]);

  useEffect(() => {
    if (!settingsOpen || typeof window === 'undefined' || !window.qianliAPI?.onUpdateProgress) {
      return;
    }
    return window.qianliAPI.onUpdateProgress((progress) => {
      setUpdateProgress(progress);
    });
  }, [settingsOpen]);

  const handleCacheLimitChange = async (maxMb: number) => {
    updateSettings({ audioCacheMaxMb: maxMb });
    await refreshCacheStats();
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

  const handleOpenLogsFolder = async () => {
    if (isOpeningLogs || typeof window === 'undefined' || !window.qianliAPI?.openLogsFolder) return;
    setIsOpeningLogs(true);
    try {
      const res = await window.qianliAPI.openLogsFolder();
      if (res?.ok && res.data) {
        showToast('已打开日志目录');
      } else {
        showToast(res?.error?.message ?? '无法打开日志目录');
      }
    } catch {
      showToast('无法打开日志目录');
    } finally {
      setIsOpeningLogs(false);
    }
  };

  const handleCheckForUpdates = async () => {
    if (isCheckingUpdate || isInstallingUpdate || typeof window === 'undefined' || !window.qianliAPI?.checkForUpdates) {
      return;
    }
    setIsCheckingUpdate(true);
    try {
      const res = await window.qianliAPI.checkForUpdates();
      if (res?.ok && res.data) {
        setUpdateResult(res.data);
      } else {
        setUpdateResult({
          status: 'error',
          currentVersion: diagnostics?.version ?? '',
          message: res?.error?.message ?? '检查更新失败，请稍后重试'
        });
      }
    } catch {
      setUpdateResult({
        status: 'error',
        currentVersion: diagnostics?.version ?? '',
        message: '检查更新失败，请稍后重试'
      });
    } finally {
      setIsCheckingUpdate(false);
    }
  };

  const handleDownloadAndInstallUpdate = async () => {
    if (
      installingUpdateRef.current ||
      isInstallingUpdate ||
      typeof window === 'undefined' ||
      !window.qianliAPI?.downloadAndInstallUpdate
    ) {
      return;
    }
    installingUpdateRef.current = true;
    setIsInstallingUpdate(true);
    setUpdateProgress({ percent: 0, transferredBytes: 0, totalBytes: 0, bytesPerSecond: 0 });
    try {
      const res = await window.qianliAPI.downloadAndInstallUpdate();
      if (!res?.ok || !res.data) {
        showToast(res?.error?.message ?? '更新下载失败，请稍后重试');
        setUpdateProgress(null);
      }
    } catch {
      showToast('更新下载失败，请稍后重试');
      setUpdateProgress(null);
    } finally {
      installingUpdateRef.current = false;
      setIsInstallingUpdate(false);
    }
  };

  if (!rendered) return null;

  const activeTabMeta = TABS.find((t) => t.id === activeTab) ?? TABS[0];
  const isPrimaryHealthy = primaryStatus.loggedIn && !primaryStatus.expired;
  const showAvatar = Boolean(primaryStatus.avatarUrl) && brokenAvatarUrl !== primaryStatus.avatarUrl;

  const accountSubtitle = isPrimaryHealthy
    ? primaryStatus.offline
      ? `${getProviderDescriptor(primaryStatus.provider).shortName} · 离线`
      : primaryStatus.vipLabel
        ? `${primaryStatus.vipLabel} · 已连接`
        : '已连接 · 凭证加密'
    : primaryStatus.expired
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
        <aside className="qianli-settings-rail flex min-h-0 shrink-0 flex-col">
          <div className="qianli-settings-brand flex shrink-0 items-center gap-2.5 px-2">
            <img src="./favicon.svg" alt="" className="size-9 shrink-0" />
            <div>
              <div className="text-base font-bold">偏好设置</div>
              <div className="qianli-settings-row-desc">浅璃 · Glaze</div>
            </div>
          </div>

          <nav className="thin-scroll relative isolate min-h-0 flex flex-col gap-1 overflow-y-auto p-1" aria-label="设置分类">
            <SlidingPill className="glaze-settings-selection" style={{ borderRadius: 10, background: 'var(--nav-active-bg)' }} />
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={active ? 'page' : undefined}
                  data-active={active}
                  className="shrink-0 qianli-nav-item qianli-ripple flex w-full items-center gap-3 rounded-xl px-3 text-left"
                >
                  <Icon aria-hidden="true" className="size-[18px] shrink-0" strokeWidth={active ? 2.1 : 1.85} />
                  <span className="min-w-0">
                    <span className="block text-sm">{tab.short}</span>
                    <span className="qianli-settings-rail-desc qianli-settings-row-desc mt-0.5 font-normal">
                      {tab.desc}
                    </span>
                  </span>
                </button>
              );
            })}
          </nav>

          <div className="mt-auto shrink-0 px-1 pt-3">
            <button
              type="button"
              onClick={() => setActiveTab('account')}
              className="qianli-press qianli-ripple acrylic-hover flex w-full items-center gap-2 rounded-xl px-1.5 py-2.5 text-left"
            >
              <span className="relative shrink-0">
                <span className="grid size-9 place-items-center overflow-hidden rounded-full bg-[var(--surface-2)]">
                  {showAvatar && primaryStatus.avatarUrl ? (
                    <img
                      src={primaryStatus.avatarUrl}
                      alt=""
                      onError={() => setBrokenAvatarUrl(primaryStatus.avatarUrl ?? null)}
                      className="size-full object-cover"
                    />
                  ) : (
                    <UserRound className="size-[18px]" aria-hidden="true" />
                  )}
                </span>
                <span
                  className="absolute right-0 bottom-0 size-2.5 rounded-full border-2 border-[var(--settings-dot-border)]"
                  style={{
                    background: isPrimaryHealthy && !primaryStatus.offline
                      ? 'var(--status-success)'
                      : primaryStatus.expired || primaryStatus.offline
                        ? 'var(--status-warning)'
                        : 'var(--text-muted)'
                  }}
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold">
                  {primaryStatus.loggedIn ? primaryStatus.nickname || getProviderDescriptor(primaryStatus.provider).name + '账号' : '未登录账号'}
                </span>
                <span className="qianli-settings-row-desc mt-0.5 block truncate" title={accountSubtitle}>
                  {accountSubtitle}
                </span>
              </span>
              <ChevronRight className="qianli-settings-account-arrow size-4 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
            </button>
            <div className="qianli-settings-row-desc mx-2 mt-2 flex items-center justify-between border-t border-[var(--divider)] pt-3">
              <span>{diagnostics?.version ? `版本 v${diagnostics.version}` : '版本 读取中...'}</span>
              <span><kbd className="mr-1 rounded bg-[var(--pill-bg)] px-1.5 py-0.5 font-sans">Esc</kbd>关闭</span>
            </div>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="qianli-settings-header flex shrink-0 items-center justify-between gap-4">
            <div key={activeTab} className="min-w-0 glaze-settings-enter">
              <h2 className="qianli-settings-title am-display-title font-bold">{activeTabMeta.title}</h2>
              <p className="qianli-settings-row-desc mt-1">{activeTabMeta.subtitle}</p>
            </div>
            <button
              type="button"
              onClick={() => setSettingsOpen(false)}
              title="关闭设置 (Esc)"
              aria-label="关闭设置"
              className="qianli-press-icon qianli-ripple acrylic-hover grid size-9 shrink-0 place-items-center rounded-full bg-[var(--pill-bg)] text-[var(--text-secondary)]"
            >
              <X className="size-[18px]" />
            </button>
          </div>

          <div
            key={activeTab}
            data-tab={activeTab}
            className="glaze-settings-enter qianli-settings-body thin-scroll flex min-h-0 flex-1 flex-col overflow-y-auto"
          >
            {activeTab === 'appearance' && (
              <>
                <section>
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
                          className="qianli-press qianli-ripple qianli-settings-choice flex flex-col text-left"
                        >
                          <ThemePreviewThumb type={opt.value} />
                          <ChoiceLabel active={active}>{opt.label}</ChoiceLabel>
                          <span className="qianli-settings-row-desc">{opt.desc}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section>
                  <CardHeader title="Windows 窗口材质" hint="即时生效" />
                  <div className="qianli-settings-material-grid grid grid-cols-4 gap-3">
                    {MATERIAL_OPTIONS.map((opt) => {
                      const active = settings.windowMaterial === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => updateSettings({ windowMaterial: opt.value })}
                          aria-pressed={active}
                          className="qianli-press qianli-ripple qianli-settings-choice qianli-material-option flex flex-col text-left"
                        >
                          <span aria-hidden="true" className="qianli-material-swatch" style={{ background: opt.swatch }} />
                          <ChoiceLabel active={active}>{opt.label}</ChoiceLabel>
                          <span className="qianli-settings-row-desc">{opt.desc}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <GlassCard>
                  <SettingSwitchRow
                    icon={Sparkles}
                    title="封面动态流光背景"
                    desc="背景光随专辑封面变换，关闭可降低 GPU 功耗"
                    checked={settings.ambientGlow}
                    onChange={(v) => updateSettings({ ambientGlow: v })}
                  />
                  <SettingRow icon={PanelLeft} title="左侧导航栏形态" desc="收起后只显示图标，为曲库留出更多空间">
                    <SettingSegmented
                      options={[
                        { value: 'expanded', label: '展开' },
                        { value: 'collapsed', label: '收起' }
                      ]}
                      value={sidebarCollapsed ? 'collapsed' : 'expanded'}
                      onChange={(v) => setSidebarCollapsed(v === 'collapsed')}
                    />
                  </SettingRow>
                </GlassCard>
              </>
            )}

            {activeTab === 'playback' && (
              <>
                <section>
                  <CardHeader title={`${activeMeta.name} · 优先播放音质`} hint="不可用时自动平滑降级" />
                  <div className="qianli-settings-quality-grid grid grid-cols-3 gap-2.5">
                    {qualityOptions.map((opt) => {
                      const active = activeQuality === opt.value;
                      const description = qualityDescription(activeProvider, opt);
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => void setAudioQuality(opt.value, activeProvider)}
                          aria-pressed={active}
                          title={description}
                          className="qianli-press qianli-ripple qianli-settings-choice flex min-w-0 flex-col text-left"
                        >
                          <span className="flex items-center justify-between gap-1">
                            <span className="flex items-center gap-1 text-[13px] font-semibold">
                              {opt.label}
                              {active && <Check className="size-3.5 shrink-0 text-[var(--settings-ink)]" strokeWidth={3} />}
                            </span>
                            <span
                              className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${
                                opt.premium
                                  ? 'bg-[var(--settings-accent-soft)] text-[var(--settings-ink)]'
                                  : 'bg-[var(--surface-2)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {opt.short}
                            </span>
                          </span>
                          <span className="qianli-settings-quality-desc qianli-settings-row-desc">
                            {description}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section>
                  <CardHeader title="曲目衔接" />
                  <GlassCard>
                    <SettingSwitchRow
                      title="智能过渡"
                      desc="根据尾奏响度混合前后两首歌，让切换更平滑"
                      checked={settings.smartTransition}
                      onChange={(v) => updateSettings({ smartTransition: v })}
                    />
                    <SettingRow
                      title="过渡时长"
                      muted={!settings.smartTransition}
                      desc={
                        !settings.smartTransition
                          ? '需先开启「智能过渡」后生效'
                          : settings.smartTransitionDuration === 0
                            ? '自动适配尾奏与前奏（约 2–8.5 秒，含尾奏静音提前衔接）'
                            : `连播时按 ${settings.smartTransitionDuration} 秒平滑交叉过渡`
                      }
                    >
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
                    </SettingRow>
                    <SettingSwitchRow
                      title="播放 / 暂停淡入淡出"
                      desc="开始和暂停播放时，让音量逐渐变化"
                      checked={settings.audioFade}
                      onChange={(v) => updateSettings({ audioFade: v })}
                    />
                  </GlassCard>
                </section>

                <section>
                  <CardHeader title="播放行为" />
                  <GlassCard>
                    <SettingSwitchRow
                      title="自动跳过试听曲目"
                      desc="歌单连播时，遇到仅限试听的曲目自动播放下一首"
                      checked={settings.skipPreviewTracks}
                      onChange={(v) => updateSettings({ skipPreviewTracks: v })}
                    />
                    <SettingSwitchRow
                      title="记住上次播放进度"
                      desc="下次打开浅璃时，回到上次退出时的播放位置"
                      checked={settings.rememberProgress}
                      onChange={(v) => updateSettings({ rememberProgress: v })}
                    />
                    <SettingSwitchRow
                      title="启动后自动继续播放"
                      desc="打开浅璃时，自动播放上次停留的曲目"
                      checked={settings.autoPlayOnStartup}
                      onChange={(v) => updateSettings({ autoPlayOnStartup: v })}
                    />
                  </GlassCard>
                </section>

                <section>
                  <CardHeader title="声音与输出" />
                  <GlassCard>
                    <SettingSwitchRow
                      title="响度均衡"
                      desc="将响度平滑调整至 -16 dBFS，减小不同曲目间的音量落差"
                      checked={settings.loudnessNormalization}
                      onChange={(v) => updateSettings({ loudnessNormalization: v })}
                    />
                    <SettingRow title="播放倍速" desc="跨曲目保持所选播放速率，也可在底栏音效面板调整">
                      <SettingSegmented
                        options={PLAYBACK_RATE_SEGMENT_OPTIONS}
                        value={String(settings.playbackRate)}
                        onChange={(v) => updateSettings({ playbackRate: Number(v) })}
                      />
                    </SettingRow>
                    <SettingRow title="音频输出设备" desc="单独选择声卡或耳机，不影响其他应用">
                      <div className="flex max-w-full items-center gap-2">
                        <select
                          aria-label="音频输出设备"
                          value={settings.audioOutputDeviceId}
                          onChange={(e) => updateSettings({ audioOutputDeviceId: e.target.value })}
                          className="h-9 max-w-[220px] min-w-0 cursor-pointer truncate rounded-[10px] border border-[var(--divider)] bg-[var(--pill-bg)] px-2.5 text-xs"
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
                          className="qianli-settings-action qianli-press-icon"
                        >
                          <RefreshCw className="size-4" />
                        </button>
                      </div>
                    </SettingRow>
                  </GlassCard>
                </section>

                <section>
                  <CardHeader
                    title="本地音频磁盘缓存"
                    hint={
                      cacheStats
                        ? `已占用 ${formatCacheSize(cacheStats.bytes)} · ${cacheStats.files} 首`
                        : '按 LRU 自动淘汰旧曲目'
                    }
                  />
                  <GlassCard>
                    <SettingRow title="缓存空间上限" desc="完整播放的曲目会缓存到本地，试听片段除外">
                      <SettingSegmented
                        options={AUDIO_CACHE_LIMIT_OPTIONS}
                        value={String(settings.audioCacheMaxMb)}
                        onChange={(v) => void handleCacheLimitChange(Number(v))}
                      />
                    </SettingRow>
                    <div className="qianli-settings-row flex items-center justify-between gap-3">
                      <div className="qianli-settings-row-desc flex min-w-0 items-center gap-2">
                        <HardDrive className="size-4 shrink-0" />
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
                        disabled={isClearingCache || (cacheStats !== null && cacheStats.files === 0 && cacheStats.bytes === 0)}
                        onClick={() => void handleClearAudioCache()}
                        className="qianli-press qianli-ripple qianli-settings-action"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{isClearingCache ? '清理中...' : '清空缓存'}</span>
                      </button>
                    </div>
                  </GlassCard>
                </section>
              </>
            )}

            {activeTab === 'lyrics' && (
              <>
                <GlassCard className="qianli-settings-stage relative shrink-0 overflow-hidden">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-2 text-[13px] font-semibold">
                      <AudioLines aria-hidden="true" className="size-4 text-[var(--settings-ink)]" />
                      实时效果预览
                    </h3>
                    <span className="qianli-settings-row-desc">修改下方选项即时生效</span>
                  </div>

                  <div
                    className={`flex flex-col gap-3 py-1 motion-safe:transition-all motion-safe:duration-300 ${
                      settings.lyricAlign === 'center'
                        ? 'text-center items-center'
                        : 'text-left items-start'
                    }`}
                  >
                    <div
                      className="font-bold motion-safe:transition-all motion-safe:duration-300"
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
                        className="font-bold leading-snug tracking-tight motion-safe:transition-all motion-safe:duration-300"
                        style={{
                          fontSize: `${lyricPreviewScale.main}px`,
                          color: 'var(--text-primary)'
                        }}
                      >
                        もう少しだけ もう少しだけ
                      </div>
                      {settings.lyricShowRomanization && (
                        <div
                          className="motion-safe:transition-all motion-safe:duration-300"
                          style={{
                            fontSize: `${lyricPreviewScale.aux}px`,
                            color: 'var(--text-secondary)'
                          }}
                        >
                          mou sukoshi dake &nbsp; mou sukoshi dake
                        </div>
                      )}
                      {settings.lyricShowTranslation && (
                        <div
                          className="font-medium motion-safe:transition-all motion-safe:duration-300"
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
                      className="font-bold motion-safe:transition-all motion-safe:duration-300"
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

                <section>
                  <CardHeader title="沉浸歌词" />
                  <GlassCard>
                    <SettingRow title="沉浸歌词字号" desc="调整全屏主歌词与辅助行比例">
                      <SettingSegmented
                        options={LYRIC_FONT_OPTIONS}
                        value={settings.lyricFontSize}
                        onChange={(v) => updateSettings({ lyricFontSize: v })}
                      />
                    </SettingRow>
                    <SettingRow title="歌词对齐方式" desc="经典左对齐或对称居中舞台">
                      <SettingSegmented
                        options={LYRIC_ALIGN_OPTIONS}
                        value={settings.lyricAlign}
                        onChange={(v) => updateSettings({ lyricAlign: v })}
                      />
                    </SettingRow>
                    <SettingSwitchRow
                      title="默认显示歌词翻译"
                      desc="同步展示外文歌曲中文译文（与歌词页右下角开关同步）"
                      checked={settings.lyricShowTranslation}
                      onChange={(v) => updateSettings({ lyricShowTranslation: v })}
                    />
                    <SettingSwitchRow
                      title="显示日韩歌词罗马音"
                      desc={romanizationDesc}
                      checked={settings.lyricShowRomanization}
                      onChange={(v) => updateSettings({ lyricShowRomanization: v })}
                    />
                    <SettingSwitchRow
                      title="未唱歌词景深虚化"
                      desc="对前后非当前句应用柔和景深模糊，突出正在演唱的句子"
                      checked={settings.lyricBlur}
                      onChange={(v) => updateSettings({ lyricBlur: v })}
                    />
                  </GlassCard>
                </section>

                <section>
                  <CardHeader
                    title="桌面悬浮歌词"
                    hint={
                      settings.desktopLyricsLocked
                        ? '已锁定鼠标穿透 · 可在下方解锁'
                        : '拖拽边缘改尺寸 · A-/A+ 或 Ctrl+滚轮 调字号'
                    }
                  />
                  <GlassCard>
                    <SettingSwitchRow
                      title="启用桌面悬浮歌词"
                      desc="在桌面顶层无边框通透展示当前歌词，支持逐字扫色与自动记忆位置"
                      checked={settings.desktopLyricsEnabled}
                      onChange={(v) => updateSettings({ desktopLyricsEnabled: v })}
                    />
                    <SettingSwitchRow
                      title="锁定窗口（鼠标穿透）"
                      desc={
                        settings.desktopLyricsLocked
                          ? '当前已穿透鼠标事件，关闭此开关即可解锁'
                          : '点击和悬停会穿过歌词窗口，直接操作下方应用'
                      }
                      checked={settings.desktopLyricsLocked}
                      disabled={!settings.desktopLyricsEnabled && !settings.desktopLyricsLocked}
                      onChange={(v) => updateSettings({ desktopLyricsLocked: v })}
                    />

                    <div
                      className={`qianli-settings-row grid grid-cols-2 gap-7 ${
                        !settings.desktopLyricsEnabled ? 'opacity-80' : ''
                      }`}
                    >
                      <div>
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <span className="qianli-settings-row-title font-medium">桌面歌词字号</span>
                          <span className="text-[13px] font-semibold text-[var(--settings-ink)] tabular-nums">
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
                          className="block h-6 w-full cursor-pointer accent-[var(--settings-accent)]"
                        />
                        <div className="qianli-settings-row-desc mt-1 flex items-center justify-between tabular-nums">
                          <span>{DESKTOP_LYRICS_FONT_SIZE_MIN}px</span>
                          <span>28px 标准</span>
                          <span>{DESKTOP_LYRICS_FONT_SIZE_MAX}px</span>
                        </div>
                      </div>
                      <div>
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <span className="qianli-settings-row-title font-medium">桌面歌词透明度</span>
                          <span className="text-[13px] font-semibold text-[var(--settings-ink)] tabular-nums">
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
                          className="block h-6 w-full cursor-pointer accent-[var(--settings-accent)]"
                        />
                        <div className="qianli-settings-row-desc mt-1 flex items-center justify-between tabular-nums">
                          <span>{Math.round(DESKTOP_LYRICS_OPACITY_MIN * 100)}%</span>
                          <span>95% 推荐</span>
                          <span>100%</span>
                        </div>
                      </div>
                    </div>
                    <div className="qianli-settings-row flex items-center justify-between gap-4">
                      <p className="qianli-settings-row-desc">
                        拖动桌面歌词窗口的边缘或四角可调整大小，放大字号时窗口会自动增高
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          void (async () => {
                            try {
                              const res = await window.qianliAPI?.resetDesktopLyricsBounds?.();
                              if (!res?.ok || !res.data) {
                                showToast(res?.error?.message ?? '恢复默认大小与位置失败');
                                return;
                              }
                              updateSettings({
                                desktopLyricsFontSize: DEFAULT_APP_SETTINGS.desktopLyricsFontSize,
                                desktopLyricsBounds: res.data
                              });
                              showToast('已恢复桌面歌词默认大小与位置');
                            } catch {
                              showToast('恢复默认大小与位置失败');
                            }
                          })();
                        }}
                        className="qianli-press qianli-ripple qianli-settings-action"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>恢复默认大小与位置</span>
                      </button>
                    </div>
                  </GlassCard>
                </section>
              </>
            )}

            {activeTab === 'window' && (
              <>
                <section>
                  <CardHeader title="点击关闭按钮时的行为" hint="右上角 × 按钮" />
                  <div className="grid grid-cols-2 gap-3">
                    {CLOSE_ACTION_CARDS.map((opt) => {
                      const active = settings.closeAction === opt.value;
                      const Icon = opt.value === 'tray' ? Minimize2 : Power;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => updateSettings({ closeAction: opt.value })}
                          aria-pressed={active}
                          className="qianli-press qianli-ripple qianli-settings-choice flex flex-col gap-1.5 text-left"
                        >
                          <Icon aria-hidden="true" className="mb-1 ml-0.5 size-5 text-[var(--settings-ink)]" />
                          <ChoiceLabel active={active}>{opt.title}</ChoiceLabel>
                          <span className="qianli-settings-row-desc">{opt.desc}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section>
                  <CardHeader title="启动与后台运行" />
                  <GlassCard>
                    <SettingSwitchRow
                      title="开机自动启动"
                      desc="登录 Windows 系统时自动启动浅璃"
                      checked={settings.launchAtLogin}
                      onChange={(v) => updateSettings({ launchAtLogin: v })}
                    />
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
                    <SettingSwitchRow
                      title="启用后台全局媒体快捷键"
                      desc="窗口最小化或切至其他应用时，仍可通过键盘媒体键控制播放、暂停与切歌"
                      checked={settings.globalMediaShortcuts}
                      onChange={(v) => updateSettings({ globalMediaShortcuts: v })}
                    />
                  </GlassCard>
                </section>

                <p className="qianli-settings-row-desc flex items-center gap-2">
                  <Info className="size-4 shrink-0" aria-hidden="true" />
                  即使选择隐藏到系统托盘，也可随时右键托盘图标选择「退出浅璃」彻底结束进程。
                </p>
              </>
            )}

            {activeTab === 'account' && (
              <>
                {orderedProviders.map(provider => {
                  const status = statuses[provider];
                  const descriptor = getProviderDescriptor(provider);
                  const connected = status.loggedIn && !status.expired;
                  const isActivePartition = provider === activeProvider;
                  return (
                    <GlassCard key={provider} className="qianli-settings-profile flex items-center gap-4 py-6">
                      <div className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-full bg-[var(--surface-2)]">
                        {brokenAvatarUrl !== status.avatarUrl && status.avatarUrl ? (
                          <img
                            src={status.avatarUrl}
                            alt=""
                            onError={() => setBrokenAvatarUrl(status.avatarUrl ?? null)}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <UserRound className="w-6 h-6" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-base font-bold" title={status.nickname}>
                            {status.loggedIn
                              ? status.nickname || descriptor.name + '账号'
                              : descriptor.name + '未登录'}
                          </span>
                          {isActivePartition && (
                            <span
                              className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold"
                              style={{ background: 'var(--am-accent-soft)', color: 'var(--am-accent-text)' }}
                            >
                              当前分区
                            </span>
                          )}
                          {connected && status.vipLabel && (
                            <span className="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium" style={{background: descriptor.badgeBg, color: descriptor.badgeText}}>
                              {status.vipLabel}
                            </span>
                          )}
                        </div>
                        <p className="qianli-settings-row-desc mt-1">
                          {connected
                            ? descriptor.name + (status.offline ? ' · 离线' : ' · 已连接')
                            : status.expired
                              ? '当前登录凭证已过期，请重新扫码或导入 Cookie 恢复同步'
                              : '扫码或导入 Cookie 即可同步个人歌单、红心收藏'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {!isActivePartition && (
                          <button
                            type="button"
                            onClick={() => switchActiveProvider(provider)}
                            className="qianli-press qianli-ripple am-btn-secondary h-9 px-3 rounded-[10px] text-[12px] font-medium cursor-pointer"
                          >
                            切换到此平台
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openAuthModal(provider)}
                          className="qianli-press qianli-ripple qianli-settings-action am-btn-primary"
                        >
                          {status.loggedIn ? '管理账号' : '去登录'}
                        </button>
                      </div>
                    </GlassCard>
                  );
                })}

                <GlassCard>
                  <SettingRow
                    icon={ShieldCheck}
                    title="本地凭证加密保管"
                    desc="登录凭证由系统 safeStorage 加密后保存在本机。"
                  />
                  <SettingRow
                    icon={QrCode}
                    title="支持扫码与 Cookie 导入"
                    desc="登录过期后，按提示重新扫码或导入 Cookie 即可恢复同步。"
                  />
                </GlassCard>
              </>
            )}

            {activeTab === 'about' && (
              <>
                <SettingsBackup />

                <GlassCard className="qianli-settings-profile flex flex-wrap items-center gap-4 py-3">
                  <img src="./favicon.svg" alt="" className="size-12 shrink-0" />
                  <div className="min-w-0 flex-1 basis-52">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-bold">浅璃 · Glaze</h3>
                      <span className="text-[13px] font-semibold text-[var(--settings-ink)] tabular-nums">
                        {diagnostics?.version ? `v${diagnostics.version}` : '读取中...'}
                      </span>
                      <span className="qianli-settings-row-desc">
                        {diagnostics ? (diagnostics.isPackaged ? '正式构建' : '开发模式') : '运行中'}
                      </span>
                    </div>
                    <p className="qianli-settings-row-desc mt-1">简约亚克力桌面音乐播放器</p>
                  </div>
                  <dl className="flex gap-6">
                    <div>
                      <dt className="qianli-settings-row-desc">Electron 内核</dt>
                      <dd className="text-[13px] font-medium tabular-nums">
                        {diagnostics?.electronVersion ? `v${diagnostics.electronVersion}` : '读取中...'}
                      </dd>
                    </div>
                    <div>
                      <dt className="qianli-settings-row-desc">运行平台</dt>
                      <dd className="text-[13px] font-medium">{diagnostics?.platform ?? '读取中...'}</dd>
                    </div>
                  </dl>
                </GlassCard>

                <section>
                  <CardHeader
                    title="音频缓存与存储"
                    hint={
                      cacheStats
                        ? `上限 ${
                            settings.audioCacheMaxMb === 0
                              ? '已关闭'
                              : formatCacheSize(settings.audioCacheMaxMb * 1024 * 1024)
                          }`
                        : undefined
                    }
                  />
                  <GlassCard>
                    <SettingRow
                      icon={HardDrive}
                      title={
                        cacheStats
                          ? `已缓存 ${cacheStats.files} 个音频文件 · 共占用 ${formatCacheSize(cacheStats.bytes)}`
                          : '正在统计本地缓存...'
                      }
                      desc="优先清理最久未使用的缓存，可在「播放」中调整空间上限"
                    >
                      <button
                        type="button"
                        disabled={isClearingCache || (cacheStats !== null && cacheStats.files === 0 && cacheStats.bytes === 0)}
                        onClick={() => void handleClearAudioCache()}
                        className="qianli-press qianli-ripple qianli-settings-action"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{isClearingCache ? '清理中...' : '清空缓存'}</span>
                      </button>
                    </SettingRow>
                  </GlassCard>
                </section>

                <section>
                  <CardHeader title="诊断日志" hint="自动脱敏凭证与代理令牌 · 最多保留 3 份滚动日志" />
                  <GlassCard className="flex items-center justify-between gap-4 py-2.5">
                    <div
                      className="min-w-0 flex-1 font-mono text-xs break-all text-[var(--text-secondary)] select-text"
                      title={diagnostics?.logDir}
                    >
                      {diagnostics?.logDir ?? '正在读取日志目录...'}
                    </div>

                    <button
                      type="button"
                      disabled={isOpeningLogs}
                      onClick={() => void handleOpenLogsFolder()}
                      className="qianli-press qianli-ripple qianli-settings-action"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>{isOpeningLogs ? '打开中...' : '打开日志目录'}</span>
                    </button>
                  </GlassCard>
                </section>

                <section>
                  <CardHeader
                    title="软件更新"
                    hint={
                      diagnostics?.version ? `当前版本 v${diagnostics.version}` : '当前版本 读取中...'
                    }
                  />
                  <GlassCard className="space-y-3 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{
                              background:
                                updateResult?.status === 'up-to-date'
                                  ? 'var(--status-success)'
                                  : updateResult?.status === 'available'
                                    ? 'var(--settings-accent)'
                                    : updateResult
                                      ? 'var(--status-warning)'
                                      : 'var(--text-muted)'
                            }}
                          />
                          <span className="qianli-settings-row-title font-medium [overflow-wrap:anywhere]">
                            {isCheckingUpdate
                              ? '正在检查新版本...'
                              : updateResult?.status === 'up-to-date'
                                ? `已是最新版本（v${updateResult.latestVersion ?? updateResult.currentVersion}）`
                                : updateResult?.status === 'available'
                                  ? `发现新版本 v${updateResult.latestVersion ?? '新版本'}`
                                  : updateResult?.status === 'unsupported'
                                    ? updateResult.message || '当前为开发模式或未配置在线更新源'
                                    : updateResult?.status === 'error'
                                      ? updateResult.message || '检查更新失败，请稍后重试'
                                      : '点击右侧按钮检查是否有可用更新'}
                          </span>
                        </div>
                        {updateResult?.status === 'available' && updateResult.releaseNotes && (
                          <div className="qianli-settings-row-desc mt-1 line-clamp-2">
                            {updateResult.releaseNotes}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {updateResult?.status === 'available' && (
                          <button
                            type="button"
                            disabled={isInstallingUpdate || isCheckingUpdate}
                            onClick={() => void handleDownloadAndInstallUpdate()}
                            className="qianli-press qianli-ripple qianli-settings-action am-btn-primary"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>{isInstallingUpdate ? '下载中...' : '下载并安装'}</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isCheckingUpdate || isInstallingUpdate}
                          onClick={() => void handleCheckForUpdates()}
                          className="qianli-press qianli-ripple qianli-settings-action"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${isCheckingUpdate ? 'motion-safe:animate-spin' : ''}`} />
                          <span>{isCheckingUpdate ? '检查中...' : '检查更新'}</span>
                        </button>
                      </div>
                    </div>

                    {(isInstallingUpdate || updateProgress !== null) && (
                      <div
                        className="pt-3 space-y-1.5"
                        style={{ borderTop: '1px solid var(--divider)' }}
                      >
                        <div
                          className="h-2 w-full rounded-full overflow-hidden"
                          style={{ background: 'var(--pill-bg)' }}
                        >
                          <div
                            className="h-full rounded-full motion-safe:transition-all motion-safe:duration-200"
                            style={{
                              width: `${Math.min(100, Math.max(0, updateProgress?.percent ?? 0))}%`,
                              background: 'var(--settings-accent)'
                            }}
                          />
                        </div>
                        <div className="qianli-settings-row-desc flex items-center justify-between tabular-nums">
                          <span>下载进度 {Math.round(updateProgress?.percent ?? 0)}%</span>
                          <span>
                            {updateProgress && updateProgress.totalBytes > 0
                              ? `${formatCacheSize(updateProgress.transferredBytes)} / ${formatCacheSize(
                                  updateProgress.totalBytes
                                )} · ${formatCacheSize(updateProgress.bytesPerSecond)}/s`
                              : '准备下载更新包...'}
                          </span>
                        </div>
                      </div>
                    )}
                  </GlassCard>
                </section>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
