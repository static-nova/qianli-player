import { useState, type ReactNode } from 'react';
import {
  AlignLeft,
  AppWindow,
  Check,
  Disc3,
  Monitor,
  Moon,
  Palette,
  PanelLeft,
  Settings,
  Sparkles,
  Sun,
  UserRound,
  X
} from 'lucide-react';
import { AUDIO_QUALITY_OPTIONS } from '@shared/audio-quality';
import type {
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

const TABS: ReadonlyArray<{ id: SettingsTab; label: string; icon: typeof Palette }> = [
  { id: 'appearance', label: '外观', icon: Palette },
  { id: 'playback', label: '播放', icon: Disc3 },
  { id: 'lyrics', label: '歌词', icon: AlignLeft },
  { id: 'window', label: '窗口', icon: AppWindow },
  { id: 'account', label: '账号', icon: UserRound }
];

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  desc: string;
}> = [
  { value: 'dark', label: '暗夜磨砂', desc: '深邃低眩光亚克力' },
  { value: 'light', label: '冰透浅色', desc: '清透柔和浅霜质感' },
  { value: 'system', label: '跟随系统', desc: '自动匹配 Windows 日夜' }
];

const MATERIAL_OPTIONS: ReadonlyArray<{
  value: WindowMaterial;
  label: string;
  desc: string;
}> = [
  { value: 'acrylic', label: '亚克力', desc: '高透磨砂玻璃质感' },
  { value: 'mica', label: '云母 Mica', desc: 'Win11 原生柔和壁纸采样' },
  { value: 'tabbed', label: '云母 Tabbed', desc: '更深邃的壁纸材质层次' },
  { value: 'solid', label: '纯色低耗', desc: '关闭透明合成，拖拽更顺滑' }
];

const CLOSE_ACTION_OPTIONS: ReadonlyArray<{ value: CloseAction; label: string }> = [
  { value: 'tray', label: '最小化到托盘' },
  { value: 'quit', label: '直接退出应用' }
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
      className={`flex items-center justify-between gap-3 py-2.5 ${
        disabled ? 'opacity-50' : ''
      }`}
    >
      <div className="min-w-0">
        <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
          {title}
        </div>
        <div className="text-[11px] leading-snug mt-0.5" style={{ color: 'var(--text-muted)' }}>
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
        className="qianli-press relative w-10 h-[22px] rounded-full shrink-0 cursor-pointer disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        style={{
          background: checked ? 'var(--pill-active-bg)' : 'var(--surface-2)',
          border: '1px solid var(--divider)'
        }}
      >
        <span
          className="qianli-switch-thumb block w-4 h-4 rounded-full shadow-sm"
          style={{
            background: checked ? 'var(--pill-active-text)' : 'var(--text-secondary)',
            transform: checked ? 'translateX(20px)' : 'translateX(2px)'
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
      className="inline-flex items-center p-0.5 rounded-xl shrink-0"
      style={{
        background: 'var(--surface-1)',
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
            className="qianli-press qianli-ripple h-7 px-2.5 rounded-[9px] text-[11.5px] font-medium cursor-pointer disabled:cursor-not-allowed"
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

function SectionBlock({
  title,
  hint,
  children,
  topBorder = false
}: {
  title: string;
  hint?: string;
  children: ReactNode;
  topBorder?: boolean;
}) {
  return (
    <section
      className={topBorder ? 'pt-4 space-y-2.5' : 'space-y-2.5'}
      style={topBorder ? { borderTop: '1px solid var(--divider)' } : undefined}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>
          {title}
        </span>
        {hint && (
          <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {hint}
          </span>
        )}
      </div>
      {children}
    </section>
  );
}

const MODAL_CLOSE_MS = 210;

export function SettingsModal() {
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const settings = useUiStore((s) => s.settings);
  const updateSettings = useUiStore((s) => s.updateSettings);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const openAuthModal = useUiStore((s) => s.openAuthModal);

  const audioQuality = usePlayerStore((s) => s.audioQuality);
  const setAudioQuality = usePlayerStore((s) => s.setAudioQuality);
  const neteaseStatus = useAuthStore((s) => s.statuses.netease);

  const [activeTab, setActiveTab] = useState<SettingsTab>('appearance');
  const { rendered, stateAttr } = usePresence(settingsOpen, MODAL_CLOSE_MS);

  if (!rendered) return null;

  return (
    <div
      data-state={stateAttr}
      className="qianli-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
      onClick={() => setSettingsOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="应用设置"
        data-state={stateAttr}
        className="qianli-modal-panel w-full max-w-[600px] h-[min(540px,82vh)] rounded-3xl overflow-hidden backdrop-blur-2xl flex flex-col"
        style={{
          background: 'var(--modal-bg)',
          border: '1px solid var(--border-subtle)',
          boxShadow: 'var(--shadow-dock)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 弹窗头部 */}
        <div
          className="px-5 py-3.5 flex items-center justify-between shrink-0"
          style={{ borderBottom: '1px solid var(--divider)' }}
        >
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4" style={{ color: 'var(--text-secondary)' }} />
            <h2
              className="text-[14.5px] font-semibold tracking-tight"
              style={{ color: 'var(--text-primary)' }}
            >
              设置
            </h2>
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen(false)}
            aria-label="关闭设置"
            className="qianli-press-icon qianli-ripple w-7 h-7 rounded-full flex items-center justify-center acrylic-hover focus:outline-none cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 双栏主体：左侧分组导航 + 右侧设置面板 */}
        <div className="flex-1 min-h-0 flex">
          <aside
            className="w-[144px] shrink-0 p-2.5 flex flex-col justify-between"
            style={{ borderRight: '1px solid var(--divider)' }}
          >
            <nav className="space-y-1" aria-label="设置分类">
              {TABS.map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    aria-current={active ? 'page' : undefined}
                    className="qianli-press qianli-ripple w-full h-9 px-3 rounded-xl flex items-center gap-2.5 text-[12.5px] font-medium acrylic-hover cursor-pointer"
                    style={{
                      background: active ? 'var(--nav-active-bg)' : 'transparent',
                      color: active ? 'var(--text-primary)' : 'var(--text-secondary)'
                    }}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="px-2.5 py-1.5 text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
              浅璃 · v0.1.0
            </div>
          </aside>

          <div key={activeTab} className="qianli-view-enter flex-1 min-w-0 overflow-y-auto thin-scroll p-5 space-y-4">
            {activeTab === 'appearance' && (
              <>
                <SectionBlock title="界面主题" hint="支持随系统日夜自动切换">
                  <div className="grid grid-cols-3 gap-2">
                    {THEME_OPTIONS.map((opt) => {
                      const active = settings.themePreference === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => updateSettings({ themePreference: opt.value })}
                          aria-pressed={active}
                          className="qianli-press qianli-ripple p-2.5 rounded-2xl text-left cursor-pointer focus:outline-none"
                          style={{
                            background: active ? 'var(--surface-2)' : 'var(--surface-1)',
                            border: active
                              ? '1.5px solid var(--text-primary)'
                              : '1px solid var(--divider)'
                          }}
                        >
                          <div className="flex items-center justify-between mb-1.5">
                            <span
                              className="w-6 h-6 rounded-lg flex items-center justify-center"
                              style={{
                                background: 'var(--surface-2)',
                                color: 'var(--text-primary)'
                              }}
                            >
                              {opt.value === 'dark' ? (
                                <Moon className="w-3.5 h-3.5" />
                              ) : opt.value === 'light' ? (
                                <Sun className="w-3.5 h-3.5" />
                              ) : (
                                <Monitor className="w-3.5 h-3.5" />
                              )}
                            </span>
                            {active && (
                              <span
                                className="w-4 h-4 rounded-full flex items-center justify-center"
                                style={{
                                  background: 'var(--accent-btn-bg)',
                                  color: 'var(--accent-btn-text)'
                                }}
                              >
                                <Check className="w-2.5 h-2.5" strokeWidth={3} />
                              </span>
                            )}
                          </div>
                          <div className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {opt.label}
                          </div>
                          <div className="text-[10px] mt-0.5 leading-snug" style={{ color: 'var(--text-muted)' }}>
                            {opt.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </SectionBlock>

                <SectionBlock title="Windows 窗口材质" hint="即时生效" topBorder>
                  <div className="grid grid-cols-2 gap-2">
                    {MATERIAL_OPTIONS.map((opt) => {
                      const active = settings.windowMaterial === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => updateSettings({ windowMaterial: opt.value })}
                          aria-pressed={active}
                          className="qianli-press qianli-ripple px-3 py-2 rounded-xl text-left cursor-pointer"
                          style={{
                            background: active ? 'var(--surface-2)' : 'var(--surface-1)',
                            border: active
                              ? '1.5px solid var(--text-primary)'
                              : '1px solid var(--divider)'
                          }}
                        >
                          <div className="text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                            {opt.label}
                          </div>
                          <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {opt.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </SectionBlock>

                <div className="pt-2" style={{ borderTop: '1px solid var(--divider)' }}>
                  <SettingSwitchRow
                    title="封面动态流光背景"
                    desc="随专辑封面提取双色氛围光球，关闭可显著降低笔记本 GPU 功耗"
                    checked={settings.ambientGlow}
                    onChange={(v) => updateSettings({ ambientGlow: v })}
                  />
                </div>

                <div
                  className="pt-3 flex items-center justify-between gap-3"
                  style={{ borderTop: '1px solid var(--divider)' }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <PanelLeft className="w-4 h-4 shrink-0" style={{ color: 'var(--text-secondary)' }} />
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                        左侧导航栏形态
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        小窗下可收起为纯图标竖列释放空间
                      </div>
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
                </div>
              </>
            )}

            {activeTab === 'playback' && (
              <>
                <SectionBlock title="优先播放音质" hint="不可用时自动平滑降级">
                  <div className="grid grid-cols-3 gap-1.5">
                    {AUDIO_QUALITY_OPTIONS.map((opt) => {
                      const active = audioQuality === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => void setAudioQuality(opt.value)}
                          title={opt.desc}
                          className="qianli-press qianli-ripple h-8 px-2.5 rounded-xl text-[11.5px] font-medium truncate cursor-pointer"
                          style={{
                            background: active ? 'var(--pill-active-bg)' : 'var(--surface-1)',
                            color: active ? 'var(--pill-active-text)' : 'var(--text-secondary)',
                            border: active ? '1px solid transparent' : '1px solid var(--divider)'
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </SectionBlock>

                <div className="pt-2 divide-y" style={{ borderTop: '1px solid var(--divider)', borderColor: 'var(--divider)' }}>
                  <SettingSwitchRow
                    title="智能过渡"
                    desc="Web Audio 采样级双音轨平滑混音，结合尾奏响度检测、低频避让与柔膝限幅"
                    checked={settings.smartTransition}
                    onChange={(v) => updateSettings({ smartTransition: v })}
                  />
                  <div
                    className={`flex items-center justify-between gap-3 py-2.5 ${
                      !settings.smartTransition ? 'opacity-50' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                        过渡时长
                      </div>
                      <div className="text-[11px] leading-snug mt-0.5" style={{ color: 'var(--text-muted)' }}>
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
                  <SettingSwitchRow
                    title="播放 / 暂停淡入淡出"
                    desc="启停音频时平滑渐变音量，耳机聆听更柔和不突兀"
                    checked={settings.audioFade}
                    onChange={(v) => updateSettings({ audioFade: v })}
                  />
                  <SettingSwitchRow
                    title="自动跳过 30 秒试听曲目"
                    desc="歌单连播遇到无完整版权试听片段时自动切至下一首"
                    checked={settings.skipPreviewTracks}
                    onChange={(v) => updateSettings({ skipPreviewTracks: v })}
                  />
                  <SettingSwitchRow
                    title="记住上次播放进度"
                    desc="重启应用后恢复上次退出前曲目的播放秒数"
                    checked={settings.rememberProgress}
                    onChange={(v) => updateSettings({ rememberProgress: v })}
                  />
                  <SettingSwitchRow
                    title="启动后自动继续播放"
                    desc="打开浅璃时自动恢复加载并播放上次停留的曲目"
                    checked={settings.autoPlayOnStartup}
                    onChange={(v) => updateSettings({ autoPlayOnStartup: v })}
                  />
                </div>
              </>
            )}

            {activeTab === 'lyrics' && (
              <>
                <div className="flex items-center justify-between gap-3 pb-2">
                  <div>
                    <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      沉浸歌词字号
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      调整全屏沉浸页主歌词与辅助行显示比例
                    </div>
                  </div>
                  <SettingSegmented
                    options={LYRIC_FONT_OPTIONS}
                    value={settings.lyricFontSize}
                    onChange={(v) => updateSettings({ lyricFontSize: v })}
                  />
                </div>

                <div
                  className="pt-3 pb-2 flex items-center justify-between gap-3"
                  style={{ borderTop: '1px solid var(--divider)' }}
                >
                  <div>
                    <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      歌词对齐方式
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      经典左对齐或对称居中舞台排版
                    </div>
                  </div>
                  <SettingSegmented
                    options={LYRIC_ALIGN_OPTIONS}
                    value={settings.lyricAlign}
                    onChange={(v) => updateSettings({ lyricAlign: v })}
                  />
                </div>

                <div className="pt-2 divide-y" style={{ borderTop: '1px solid var(--divider)', borderColor: 'var(--divider)' }}>
                  <SettingSwitchRow
                    title="默认显示歌词翻译"
                    desc="同步展示外文歌曲中文译文（与歌词页右下角开关同步）"
                    checked={settings.lyricShowTranslation}
                    onChange={(v) => updateSettings({ lyricShowTranslation: v })}
                  />
                  <SettingSwitchRow
                    title="显示日韩歌词罗马音"
                    desc="解析网易云 romalrc 注音并在主歌词下方展示"
                    checked={settings.lyricShowRomanization}
                    onChange={(v) => updateSettings({ lyricShowRomanization: v })}
                  />
                  <SettingSwitchRow
                    title="未唱歌词景深虚化"
                    desc="对前后非当前句应用柔和景深模糊，突出正在演唱的句子"
                    checked={settings.lyricBlur}
                    onChange={(v) => updateSettings({ lyricBlur: v })}
                  />
                </div>
              </>
            )}

            {activeTab === 'window' && (
              <>
                <div className="flex items-center justify-between gap-3 pb-2">
                  <div>
                    <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      关闭主窗口时
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      点击右上角关闭按钮后的默认行为
                    </div>
                  </div>
                  <SettingSegmented
                    options={CLOSE_ACTION_OPTIONS}
                    value={settings.closeAction}
                    onChange={(v) => updateSettings({ closeAction: v })}
                  />
                </div>

                <div className="pt-2 divide-y" style={{ borderTop: '1px solid var(--divider)', borderColor: 'var(--divider)' }}>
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
                </div>

                <div
                  className="p-3 rounded-2xl flex items-start gap-2.5 text-[11px] leading-relaxed"
                  style={{
                    background: 'var(--surface-1)',
                    border: '1px solid var(--divider)',
                    color: 'var(--text-muted)'
                  }}
                >
                  <Sparkles className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--text-secondary)' }} />
                  <span>
                    提示：即使选择隐藏到系统托盘，也可随时右键托盘图标选择「退出浅璃」彻底结束进程。
                  </span>
                </div>
              </>
            )}

            {activeTab === 'account' && (
              <SectionBlock title="音乐平台账号" hint="凭证本地加密存储">
                <div
                  className="p-4 rounded-2xl flex items-center justify-between gap-3"
                  style={{
                    background: 'var(--surface-1)',
                    border: '1px solid var(--divider)'
                  }}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                      style={{
                        background: 'var(--surface-2)',
                        color: 'var(--text-primary)'
                      }}
                    >
                      <UserRound className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                        {neteaseStatus.loggedIn ? neteaseStatus.nickname || '网易云音乐账号' : '网易云音乐未登录'}
                      </div>
                      <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {neteaseStatus.loggedIn && !neteaseStatus.expired
                          ? '已连接 · 凭证经系统 safeStorage 加密保存'
                          : '扫码或导入 Cookie 同步歌单与每日推荐'}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => openAuthModal('netease')}
                    className="qianli-press qianli-ripple h-8 px-3.5 rounded-xl text-[12px] font-medium acrylic-hover shrink-0 cursor-pointer"
                    style={{
                      background: 'var(--surface-2)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--divider)'
                    }}
                  >
                    {neteaseStatus.loggedIn ? '管理账号' : '去登录'}
                  </button>
                </div>
              </SectionBlock>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
