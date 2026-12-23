import { SlidingPill } from './SlidingIndicator';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Gauge, RotateCcw, SlidersHorizontal, Speaker, Timer, Volume2 } from 'lucide-react';
import {
  EQ_BAND_LABELS,
  EQ_MAX_DB,
  EQ_MIN_DB,
  EQ_PRESETS,
  PLAYBACK_RATE_OPTIONS,
  getEqPresetBands
} from '@shared/audio-eq';
import type { EqPresetId } from '@shared/types';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { usePresence } from '@renderer/utils/use-presence';

const POPOVER_CLOSE_MS = 170;
const SLEEP_TIMER_OPTIONS: ReadonlyArray<{ label: string; minutes: number | null }> = [
  { label: '关闭', minutes: null },
  { label: '15分', minutes: 15 },
  { label: '30分', minutes: 30 },
  { label: '45分', minutes: 45 },
  { label: '60分', minutes: 60 }
];

interface AudioOutputOption {
  deviceId: string;
  label: string;
}

function formatDb(val: number): string {
  if (val > 0) return `+${Number.isInteger(val) ? val : val.toFixed(1)}`;
  if (val < 0) return `${Number.isInteger(val) ? val : val.toFixed(1)}`;
  return '0';
}

function formatRateLabel(rate: number): string {
  return Number.isInteger(rate) ? `${rate.toFixed(1)}x` : `${rate}x`;
}

function computeRemainingMinutes(endAt: number | null, nowMs: number): number | null {
  if (endAt === null) return null;
  const diff = endAt - nowMs;
  if (diff <= 0) return 0;
  return Math.max(1, Math.ceil(diff / 60_000));
}

/** Apple Music 风格三段垂直均衡器图标（统一 1.7px 线宽与圆润滑钮） */
function DockEqIcon() {
  return (
    <svg
      className="w-[16px] h-[16px]"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6.5 5v4.5M6.5 13.5V19" />
      <circle cx="6.5" cy="11.5" r="1.9" fill="currentColor" stroke="none" />
      <path d="M12 5v9.5M12 18.5V19" />
      <circle cx="12" cy="16.2" r="1.9" fill="currentColor" stroke="none" />
      <path d="M17.5 5v2.2M17.5 11.2V19" />
      <circle cx="17.5" cy="9.2" r="1.9" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function AudioEffectsPopover({ isDark }: { isDark: boolean }) {
  const settings = useUiStore((s) => s.settings);
  const updateSettings = useUiStore((s) => s.updateSettings);

  const sleepTimerEndAt = usePlayerStore((s) => s.sleepTimerEndAt);
  const sleepTimerDurationMin = usePlayerStore((s) => s.sleepTimerDurationMin);
  const boundary = usePlayerStore((s) => s.sleepBoundary);
  const quit = usePlayerStore((s) => s.sleepQuit);
  const fade = usePlayerStore((s) => s.sleepFade);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isFmQueue = usePlayerStore((s) => s.isFmQueue);
  const [time, setTime] = useState('');
  const setSleepTimer = usePlayerStore((s) => s.setSleepTimer);

  const [open, setOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [outputDevices, setOutputDevices] = useState<AudioOutputOption[]>([]);
  const { rendered: popoverRendered, stateAttr: popoverState } = usePresence(open, POPOVER_CLOSE_MS);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const loadAudioOutputDevices = useCallback(async () => {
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
      const outputs: AudioOutputOption[] = [];
      let unnamedIndex = 1;
      for (const dev of devices) {
        if (dev.kind !== 'audiooutput') continue;
        if (!dev.deviceId || dev.deviceId === 'default' || dev.deviceId === 'communications') {
          continue;
        }
        outputs.push({
          deviceId: dev.deviceId,
          label: dev.label?.trim() || `音频输出设备 ${unnamedIndex++}`
        });
      }
      setOutputDevices(outputs);
    } catch {
      setOutputDevices([]);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setNowMs(Date.now());
    void loadAudioOutputDevices();

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (wrapRef.current && target && !wrapRef.current.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, loadAudioOutputDevices]);

  useEffect(() => {
    if (!open || sleepTimerEndAt === null) return;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 10_000);
    return () => clearInterval(timer);
  }, [open, sleepTimerEndAt]);

  const remainingMin = computeRemainingMinutes(sleepTimerEndAt, nowMs);
  const hasActiveEffects =
    settings.eqEnabled ||
    settings.loudnessNormalization ||
    settings.playbackRate !== 1 ||
    boundary !== null || sleepTimerEndAt !== null;

  const summaryParts: string[] = [];
  if (settings.eqEnabled) summaryParts.push('均衡器');
  if (settings.loudnessNormalization) summaryParts.push('响度均衡');
  if (settings.playbackRate !== 1) summaryParts.push(formatRateLabel(settings.playbackRate));
  if (boundary) summaryParts.push(boundary === 'track' ? '播完本首' : '播完队列');
  if (remainingMin !== null) {
    summaryParts.push(remainingMin > 0 ? `定时 ${remainingMin} 分` : '即将暂停');
  }
  const buttonTitle =
    summaryParts.length > 0 ? `音效与工具（${summaryParts.join(' · ')}）` : '音效与工具';

  const [manualBand, setManualBand] = useState<number | null>(null);
  const handleSelectPreset = (presetId: EqPresetId) => {
    setManualBand(null);
    const bands = getEqPresetBands(presetId);
    updateSettings({
      eqPreset: presetId,
      eqBands: bands,
      eqEnabled: presetId === 'flat' ? settings.eqEnabled : true
    });
  };

  const handleBandChange = (index: number, nextDb: number) => {
    setManualBand(index);
    const nextBands = [...settings.eqBands];
    nextBands[index] = nextDb;
    updateSettings({
      eqEnabled: true,
      eqPreset: 'custom',
      eqBands: nextBands
    });
  };

  const handleResetEq = () => {
    setManualBand(null);
    updateSettings({
      eqPreset: 'flat',
      eqBands: getEqPresetBands('flat')
    });
  };

  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={buttonTitle}
        aria-label="音效与工具"
        aria-expanded={open}
        className="qianli-press-icon qianli-ripple relative w-[30px] h-[30px] lg:w-8 lg:h-8 rounded-full flex items-center justify-center acrylic-hover shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        style={{
          background: open ? 'var(--surface-2)' : 'transparent',
          color: open || hasActiveEffects ? 'var(--am-accent-text)' : 'var(--text-secondary)'
        }}
      >
        <DockEqIcon />
        <span
          data-active={hasActiveEffects}
          className="glaze-active-dot w-[3.5px] h-[3.5px] rounded-full absolute bottom-[2.5px]"
          style={{ background: 'var(--am-accent)' }}
          aria-hidden="true"
        />
      </button>

      {popoverRendered && (
        <div className="absolute bottom-full right-0 mb-2.5 z-30">
          <div
            data-state={popoverState}
            role="dialog"
            aria-label="音效与播放工具"
            className="am-popover am-glass-vibrancy w-[356px] max-w-[calc(100vw-32px)] max-h-[min(460px,calc(100vh-116px))] overflow-y-auto thin-scroll rounded-[16px]"
            style={{
              background: 'var(--modal-bg)',
              border: '1px solid var(--dock-border)',
              boxShadow: 'var(--shadow-dock), inset 0 1px 0 var(--dock-specular)'
            }}
          >
            {/* 1. 10 段均衡器 */}
            <div className="p-3.5" style={{ borderBottom: '1px solid var(--divider)' }}>
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <SlidersHorizontal
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: 'var(--settings-accent)' }}
                  />
                  <span
                    className="text-[12.5px] font-semibold truncate"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    10 段均衡器
                  </span>
                  {settings.eqPreset === 'custom' && settings.eqEnabled && (
                    <span
                      className="text-[10px] px-1.5 py-[1px] rounded-full font-medium shrink-0"
                      style={{
                        background: 'var(--settings-accent-soft)',
                        color: 'var(--settings-accent)'
                      }}
                    >
                      自定义
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleResetEq}
                    title="均衡器复位归零"
                    className="qianli-press inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium cursor-pointer acrylic-hover"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>复位</span>
                  </button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.eqEnabled}
                    aria-label="开启 10 段均衡器"
                    onClick={() => updateSettings({ eqEnabled: !settings.eqEnabled })}
                    className="qianli-press relative w-[36px] h-[20px] rounded-full shrink-0 flex items-center p-[2px] cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    style={{
                      background: settings.eqEnabled ? 'var(--am-accent)' : 'var(--surface-2)',
                      boxShadow: settings.eqEnabled
                        ? 'inset 0 1px 1px rgba(0, 0, 0, 0.14)'
                        : 'inset 0 0 0 1px var(--border-subtle)'
                    }}
                  >
                    <span
                      className="qianli-switch-thumb block w-[16px] h-[16px] rounded-full"
                      style={{
                        background: '#ffffff',
                        boxShadow: '0 1px 3px rgba(0, 0, 0, 0.28)',
                        transform: settings.eqEnabled ? 'translateX(16px)' : 'translateX(0)'
                      }}
                    />
                  </button>
                </div>
              </div>

              {/* 6 档预设胶囊 */}
              <div
                className="relative isolate grid grid-cols-6 gap-0.5 p-[3px] rounded-[9px] mb-3"
                style={{
                  background: 'var(--surface-1)',
                  border: '1px solid var(--divider)'
                }}
              >
                <SlidingPill />
                {EQ_PRESETS.map((preset) => {
                  const active = settings.eqPreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-active={active ? 'true' : 'false'}
                      onClick={() => handleSelectPreset(preset.id)}
                      className="am-segmented-item qianli-press qianli-ripple h-6 rounded-[7px] text-[11px] font-medium cursor-pointer transition-colors"
                      style={active ? undefined : { color: 'var(--text-secondary)' }}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              {/* 10 段垂直滑块 */}
              <div
                className={`grid grid-cols-10 gap-0.5 pt-1 transition-opacity ${
                  settings.eqEnabled ? 'opacity-100' : 'opacity-45'
                }`}
              >
                {EQ_BAND_LABELS.map((freqLabel, idx) => {
                  const val = settings.eqBands[idx] ?? 0;
                  const pct = ((val - EQ_MIN_DB) / (EQ_MAX_DB - EQ_MIN_DB)) * 100;
                  const zeroPct = 50;
                  const barBottom = Math.min(pct, zeroPct);
                  const barHeight = Math.abs(pct - zeroPct);
                  return (
                    <div key={freqLabel} className="flex flex-col items-center">
                      <span
                        className="text-[9.5px] tabular-nums leading-none mb-1.5"
                        style={{
                          color: val !== 0 && settings.eqEnabled ? 'var(--text-primary)' : 'var(--text-muted)'
                        }}
                      >
                        {formatDb(val)}
                      </span>

                      <div className="relative w-7 h-[82px] flex items-center justify-center">
                        {/* 轨道与 0 dB 中线 */}
                        <div
                          className="pointer-events-none relative w-[3px] h-[74px] rounded-full"
                          style={{
                            background: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.12)'
                          }}
                        >
                          <span
                            className="absolute left-1/2 -translate-x-1/2 top-1/2 -translate-y-1/2 w-2 h-[1px]"
                            style={{ background: 'var(--text-muted)', opacity: 0.45 }}
                          />
                          <div
                            className="absolute inset-x-0 rounded-full"
                            style={{
                              transition: manualBand === idx ? 'none' : 'bottom 260ms var(--spring-gentle), height 260ms var(--spring-gentle)',
                              bottom: `${barBottom}%`,
                              height: `${barHeight}%`,
                              background: settings.eqEnabled
                                ? 'var(--am-accent)'
                                : 'var(--text-muted)'
                            }}
                          />
                          <span
                            className="absolute left-1/2 -translate-x-1/2 translate-y-1/2 w-2.5 h-2.5 rounded-full shadow-sm"
                            style={{
                              transition: manualBand === idx ? 'none' : 'bottom 260ms var(--spring-gentle)',
                              bottom: `${pct}%`,
                              background: settings.eqEnabled ? 'var(--text-primary)' : 'var(--text-secondary)'
                            }}
                          />
                        </div>

                        <input
                          type="range"
                          onPointerDown={() => setManualBand(idx)}
                          min={EQ_MIN_DB}
                          max={EQ_MAX_DB}
                          step={0.5}
                          value={val}
                          aria-label={`${freqLabel} Hz 增益`}
                          onChange={(e) => handleBandChange(idx, Number(e.target.value))}
                          className="absolute w-[78px] h-7 -rotate-90 opacity-0 cursor-pointer"
                        />
                      </div>

                      <span
                        className="text-[9.5px] tabular-nums leading-none mt-1.5"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {freqLabel}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 2. 倍速播放 */}
            <div className="px-3.5 py-2.5" style={{ borderBottom: '1px solid var(--divider)' }}>
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-1.5">
                  <Gauge className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
                  <span className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    倍速播放
                  </span>
                </div>
                <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {formatRateLabel(settings.playbackRate)}
                </span>
              </div>
              <div
                className="relative isolate grid grid-cols-6 gap-0.5 p-[3px] rounded-[9px]"
                style={{
                  background: 'var(--surface-1)',
                  border: '1px solid var(--divider)'
                }}
              >
                <SlidingPill />
                {PLAYBACK_RATE_OPTIONS.map((rate) => {
                  const active = Math.abs(settings.playbackRate - rate) < 0.001;
                  return (
                    <button
                      key={rate}
                      type="button"
                      data-active={active ? 'true' : 'false'}
                      onClick={() => updateSettings({ playbackRate: rate })}
                      className="am-segmented-item qianli-press qianli-ripple h-6 rounded-[7px] text-[11px] font-medium tabular-nums cursor-pointer"
                      style={active ? undefined : { color: 'var(--text-secondary)' }}
                    >
                      {formatRateLabel(rate)}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3. 睡眠定时 */}
            <div className="px-3.5 py-2.5" style={{ borderBottom: '1px solid var(--divider)' }}>
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-1.5">
                  <Timer className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
                  <span className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    睡眠定时
                  </span>
                </div>
                <span
                  className="text-[11px] tabular-nums"
                  style={{
                    color: remainingMin !== null ? 'var(--settings-accent)' : 'var(--text-muted)'
                  }}
                >
                  {remainingMin === null
                    ? boundary ? (boundary === 'track' ? '本首结束' : '队列结束') + (quit ? '后退出' : '后暂停') : '未开启'
                    : remainingMin > 0
                      ? `剩余 ${remainingMin} 分钟`
                      : quit ? '即将退出' : '即将暂停'}
                </span>
              </div>
              <div
                className="relative isolate grid grid-cols-5 gap-0.5 p-[3px] rounded-[9px]"
                style={{
                  background: 'var(--surface-1)',
                  border: '1px solid var(--divider)'
                }}
              >
                <SlidingPill />
                {SLEEP_TIMER_OPTIONS.map((opt) => {
                  const active =
                    opt.minutes === null
                      ? sleepTimerEndAt === null && !boundary
                      : sleepTimerEndAt !== null && sleepTimerDurationMin === opt.minutes;
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      data-active={active ? 'true' : 'false'}
                      onClick={() => setSleepTimer(opt.minutes, opt.minutes ? quit : false, fade)}
                      className="am-segmented-item qianli-press qianli-ripple h-6 rounded-[7px] text-[11px] font-medium cursor-pointer"
                      style={active ? undefined : { color: 'var(--text-secondary)' }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <div className="relative isolate flex gap-2 text-xs">
                <SlidingPill />
                {(['track', 'queue'] as const).map((mode) => {
                  const disabled = currentIndex < 0 || (mode === 'queue' && isFmQueue);
                  const disabledReason =
                    currentIndex < 0
                      ? '请先选择要播放的歌曲'
                      : mode === 'queue' && isFmQueue
                        ? '私人 FM 没有固定终点，请选择播完本首'
                        : undefined;
                  return (
                    <button
                      key={mode}
                      type="button"
                      disabled={disabled}
                      title={disabledReason}
                      className="flex-1 h-7 rounded-lg am-segmented-item acrylic-hover disabled:opacity-50 disabled:cursor-not-allowed"
                      data-active={boundary === mode}
                      onClick={() => setSleepTimer(mode, quit, fade)}
                    >
                      {mode === 'track' ? '播完本首' : '播完队列'}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-2 text-xs">
                <input type="time" aria-label="结束时间" value={time} onChange={e => setTime(e.target.value)}
                  className="flex-1 bg-[var(--surface-1)] rounded-lg px-2 h-7"/>
                <button type="button" disabled={!time} className="px-2 h-7 rounded-lg acrylic-hover disabled:opacity-50"
                  onClick={() => {
                    const [hour, minute] = time.split(':').map(Number);
                    const target = new Date();
                    target.setHours(hour, minute, 0, 0);
                    if (+target <= Date.now()) target.setDate(target.getDate()+1);
                    setSleepTimer((+target-Date.now())/60000, quit, fade);
                  }}>设为结束时间</button>
              </div>
              <div className="flex items-center justify-between text-[11px]">
                <label className="flex items-center gap-1"><input type="checkbox" checked={fade} disabled={!!boundary}
                  onChange={e => setSleepTimer(sleepTimerEndAt ? Math.max(1 / 60, (sleepTimerEndAt - Date.now()) / 60000) : null, quit, e.target.checked)}/>倒计时最后 15 秒淡出</label>
                <label className="flex items-center gap-1"><input type="checkbox" checked={quit}
                  onChange={e => setSleepTimer(boundary ?? (sleepTimerEndAt ? Math.max(1 / 60, (sleepTimerEndAt - Date.now()) / 60000) : null), e.target.checked, fade)}/>结束后退出浅璃</label>
              </div>
            </div>

            {/* 4. 响度均衡 & 输出设备 */}
            <div className="px-3.5 py-2.5 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Volume2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
                  <div className="min-w-0">
                    <div className="text-[12px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                      响度均衡
                    </div>
                    <div className="text-[10.5px] truncate" style={{ color: 'var(--text-muted)' }}>
                      平滑对齐响度至 -16 dBFS
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.loudnessNormalization}
                  aria-label="开启响度均衡"
                  onClick={() =>
                    updateSettings({ loudnessNormalization: !settings.loudnessNormalization })
                  }
                  className="qianli-press relative w-[36px] h-[20px] rounded-full shrink-0 flex items-center p-[2px] cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  style={{
                    background: settings.loudnessNormalization
                      ? 'var(--am-accent)'
                      : 'var(--surface-2)',
                    boxShadow: settings.loudnessNormalization
                      ? 'inset 0 1px 1px rgba(0, 0, 0, 0.14)'
                      : 'inset 0 0 0 1px var(--border-subtle)'
                  }}
                >
                  <span
                    className="qianli-switch-thumb block w-[16px] h-[16px] rounded-full"
                    style={{
                      background: '#ffffff',
                      boxShadow: '0 1px 3px rgba(0, 0, 0, 0.28)',
                      transform: settings.loudnessNormalization ? 'translateX(16px)' : 'translateX(0)'
                    }}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-1.5 shrink-0">
                  <Speaker className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
                  <span className="text-[12px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    输出设备
                  </span>
                </div>
                <select
                  aria-label="音频输出设备"
                  value={settings.audioOutputDeviceId}
                  onChange={(e) => updateSettings({ audioOutputDeviceId: e.target.value })}
                  className="min-w-0 flex-1 max-w-[215px] h-7 px-2 rounded-lg text-[11.5px] truncate cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  style={{
                    background: 'var(--pill-bg)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)'
                  }}
                >
                  <option value="" style={{ background: isDark ? '#181c27' : '#ffffff' }}>
                    系统默认输出设备
                  </option>
                  {settings.audioOutputDeviceId &&
                    !outputDevices.some((d) => d.deviceId === settings.audioOutputDeviceId) && (
                      <option
                        value={settings.audioOutputDeviceId}
                        style={{ background: isDark ? '#181c27' : '#ffffff' }}
                      >
                        已保存设备（未连接）
                      </option>
                    )}
                  {outputDevices.map((dev) => (
                    <option
                      key={dev.deviceId}
                      value={dev.deviceId}
                      style={{ background: isDark ? '#181c27' : '#ffffff' }}
                    >
                      {dev.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
