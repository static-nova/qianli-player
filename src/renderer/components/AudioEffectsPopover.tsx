import { SlidingPill } from './SlidingIndicator';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Clock3, Gauge, RotateCcw, SlidersHorizontal, Speaker, Timer, Volume2 } from 'lucide-react';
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

  const isEqFlat =
    settings.eqPreset === 'flat' && settings.eqBands.every((band) => Math.abs(band) < 0.001);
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
            className="am-popover am-popover-vibrancy am-popover-surface w-[376px] max-w-[calc(100vw-32px)] max-h-[min(548px,calc(100vh-96px))] overflow-y-auto thin-scroll rounded-[18px]"
          >
            {/* 1. 10 段均衡器 */}
            <div className="px-3.5 pt-3 pb-2.5" style={{ borderBottom: '1px solid var(--divider)' }}>
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <SlidersHorizontal
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: settings.eqEnabled ? 'var(--am-accent-text)' : 'var(--text-secondary)' }}
                  />
                  <span
                    className="text-[12.5px] font-semibold tracking-[-0.01em] truncate"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    10 段均衡器
                  </span>
                  {settings.eqPreset === 'custom' && settings.eqEnabled && (
                    <span
                      className="text-[10px] px-1.5 py-[1px] rounded-full font-medium shrink-0"
                      style={{
                        background: 'var(--am-accent-soft)',
                        color: 'var(--am-accent-text)'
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
                    data-btn="secondary"
                    className={`qianli-press inline-flex items-center gap-1 h-[22px] px-2 rounded-full text-[11px] font-medium cursor-pointer acrylic-hover ${
                      isEqFlat ? 'opacity-50' : 'opacity-100'
                    }`}
                    style={{
                      background: 'var(--surface-1)',
                      border: '1px solid var(--divider)',
                      color: 'var(--text-secondary)'
                    }}
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>复位</span>
                  </button>

                  <button
                    type="button"
                    role="switch"
                    data-btn="switch"
                    aria-checked={settings.eqEnabled}
                    aria-label="开启 10 段均衡器"
                    onClick={() => updateSettings({ eqEnabled: !settings.eqEnabled })}
                    className="am-switch focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                  >
                    <span className="am-switch-thumb" />
                  </button>
                </div>
              </div>

              {/* 6 档预设胶囊 */}
              <div
                className="relative isolate grid grid-cols-6 gap-0.5 p-[3px] rounded-[9px] mb-2"
                style={{
                  background: 'var(--surface-1)',
                  border: '1px solid var(--divider)'
                }}
              >
                <SlidingPill className="rounded-[7px]" />
                {EQ_PRESETS.map((preset) => {
                  const active = settings.eqPreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-btn="secondary"
                      data-active={active ? 'true' : 'false'}
                      onClick={() => handleSelectPreset(preset.id)}
                      className="am-segmented-item qianli-press qianli-ripple h-6 rounded-[7px] text-[11px] font-medium cursor-pointer"
                      style={active ? undefined : { color: 'var(--text-secondary)' }}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              {/* 10 段声学凹槽工作台 */}
              <div
                className={`relative rounded-[12px] px-2 py-2 transition-opacity ${
                  settings.eqEnabled ? 'opacity-100' : 'opacity-45'
                }`}
                style={{
                  background: 'var(--well-bg)',
                  border: '1px solid var(--well-border)',
                  boxShadow: 'var(--well-shadow)'
                }}
              >
                <div className="relative grid grid-cols-10 gap-0.5">
                  {/* 连续 0 dB 参考基准线与上下极值微刻度 */}
                  <div
                    className="pointer-events-none absolute inset-x-1 top-[15px] h-[68px] flex flex-col justify-between"
                    aria-hidden="true"
                  >
                    <div
                      className="w-full border-t border-dotted"
                      style={{
                        borderColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)'
                      }}
                    />
                    <div
                      className="w-full border-t border-dashed"
                      style={{
                        borderColor: isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.16)'
                      }}
                    />
                    <div
                      className="w-full border-t border-dotted"
                      style={{
                        borderColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)'
                      }}
                    />
                  </div>

                  {EQ_BAND_LABELS.map((freqLabel, idx) => {
                    const val = settings.eqBands[idx] ?? 0;
                    const pct = ((val - EQ_MIN_DB) / (EQ_MAX_DB - EQ_MIN_DB)) * 100;
                    const zeroPct = 50;
                    const barBottom = Math.min(pct, zeroPct);
                    const barHeight = Math.abs(pct - zeroPct);
                    const isDraggingBand = manualBand === idx;
                    return (
                      <div key={freqLabel} className="relative z-10 flex flex-col items-center">
                        <span
                          className="text-[9.5px] font-medium tabular-nums leading-none h-[11px] mb-1 flex items-center"
                          style={{
                            color:
                              val !== 0 && settings.eqEnabled
                                ? isDraggingBand
                                  ? 'var(--am-accent-text)'
                                  : 'var(--text-primary)'
                                : 'var(--text-muted)'
                          }}
                        >
                          {formatDb(val)}
                        </span>

                        <div className="relative w-7 h-[68px] flex items-center justify-center">
                          {/* 轨道与双向增益光柱 */}
                          <div
                            className="pointer-events-none relative w-[3.5px] h-[60px] rounded-full"
                            style={{
                              background: isDark ? 'rgba(255,255,255,0.13)' : 'rgba(15,23,42,0.13)'
                            }}
                          >
                            <div
                              className="absolute inset-x-0 rounded-full"
                              style={{
                                transition: isDraggingBand
                                  ? 'none'
                                  : 'bottom 260ms var(--spring-gentle), height 260ms var(--spring-gentle)',
                                bottom: `${barBottom}%`,
                                height: `${barHeight}%`,
                                background: settings.eqEnabled
                                  ? 'var(--am-accent)'
                                  : 'var(--text-muted)',
                                boxShadow:
                                  settings.eqEnabled && barHeight > 0
                                    ? '0 0 6px color-mix(in srgb, var(--am-accent) 45%, transparent)'
                                    : 'none'
                              }}
                            />
                            <span
                              className="absolute left-1/2 w-3 h-3 rounded-full"
                              style={{
                                transition: isDraggingBand
                                  ? 'transform 120ms ease, box-shadow 120ms ease'
                                  : 'bottom 260ms var(--spring-gentle), transform 120ms ease, box-shadow 120ms ease',
                                bottom: `${pct}%`,
                                transform: isDraggingBand
                                  ? 'translate(-50%, 50%) scale(1.15)'
                                  : 'translate(-50%, 50%) scale(1)',
                                background: settings.eqEnabled ? '#ffffff' : 'var(--text-secondary)',
                                boxShadow: isDraggingBand
                                  ? '0 0 0 3px var(--am-accent-soft), 0 1px 4px rgba(0, 0, 0, 0.38)'
                                  : '0 1px 4px rgba(0, 0, 0, 0.38), 0 0 0 0.5px rgba(0, 0, 0, 0.14)'
                              }}
                            />
                          </div>

                          <input
                            type="range"
                            onPointerDown={() => setManualBand(idx)}
                            onPointerUp={() => setManualBand(null)}
                            onPointerCancel={() => setManualBand(null)}
                            min={EQ_MIN_DB}
                            max={EQ_MAX_DB}
                            step={0.5}
                            value={val}
                            aria-label={`${freqLabel} Hz 增益`}
                            onChange={(e) => handleBandChange(idx, Number(e.target.value))}
                            className="absolute w-[64px] h-7 -rotate-90 opacity-0 cursor-pointer"
                          />
                        </div>

                        <span
                          className="text-[9.5px] tabular-nums leading-none mt-1"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {freqLabel}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* 2. 倍速播放 */}
            <div className="px-3.5 py-2" style={{ borderBottom: '1px solid var(--divider)' }}>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="flex items-center gap-1.5">
                  <Gauge className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
                  <span className="text-[12px] font-semibold tracking-[-0.01em]" style={{ color: 'var(--text-primary)' }}>
                    倍速播放
                  </span>
                </div>
                <span
                  className="text-[10.5px] font-medium tabular-nums px-1.5 py-[1px] rounded-full"
                  style={{
                    background: settings.playbackRate !== 1 ? 'var(--am-accent-soft)' : 'transparent',
                    color: settings.playbackRate !== 1 ? 'var(--am-accent-text)' : 'var(--text-muted)'
                  }}
                >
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
                <SlidingPill className="rounded-[7px]" />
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
            <div className="px-3.5 py-2" style={{ borderBottom: '1px solid var(--divider)' }}>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="flex items-center gap-1.5">
                  <Timer className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
                  <span className="text-[12px] font-semibold tracking-[-0.01em]" style={{ color: 'var(--text-primary)' }}>
                    睡眠定时
                  </span>
                </div>
                <span
                  className="text-[10.5px] font-medium tabular-nums px-1.5 py-[1px] rounded-full"
                  style={{
                    background:
                      remainingMin !== null || boundary ? 'var(--am-accent-soft)' : 'transparent',
                    color:
                      remainingMin !== null || boundary ? 'var(--am-accent-text)' : 'var(--text-muted)'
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
                <SlidingPill className="rounded-[7px]" />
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
              <div
                className="relative isolate grid grid-cols-2 gap-0.5 p-[3px] rounded-[9px] mt-1.5"
                style={{
                  background: 'var(--surface-1)',
                  border: '1px solid var(--divider)'
                }}
              >
                <SlidingPill className="rounded-[7px]" />
                {(['track', 'queue'] as const).map((mode) => {
                  const disabled = currentIndex < 0 || (mode === 'queue' && isFmQueue);
                  const disabledReason =
                    currentIndex < 0
                      ? '请先选择要播放的歌曲'
                      : mode === 'queue' && isFmQueue
                        ? '私人 FM 没有固定终点，请选择播完本首'
                        : undefined;
                  const active = boundary === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      disabled={disabled}
                      title={disabledReason}
                      className="am-segmented-item qianli-press qianli-ripple h-6 rounded-[7px] text-[11px] font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      data-active={active ? 'true' : 'false'}
                      style={active ? undefined : { color: 'var(--text-secondary)' }}
                      onClick={() => setSleepTimer(mode, quit, fade)}
                    >
                      {mode === 'track' ? '播完本首' : '播完队列'}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-1.5 mt-1.5">
                <div
                  className="am-search-field flex-1 min-w-0 h-7 px-2.5 rounded-[8px] flex items-center gap-1.5"
                  style={{
                    background: 'var(--surface-1)',
                    border: '1px solid var(--divider)'
                  }}
                >
                  <Clock3 className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
                  <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                    定时至
                  </span>
                  <input
                    type="time"
                    aria-label="结束时间"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                    className="am-time-input flex-1 min-w-0 bg-transparent text-[11.5px] outline-none"
                  />
                </div>
                <button
                  type="button"
                  disabled={!time}
                  className="qianli-press qianli-ripple h-7 px-2.5 rounded-[8px] text-[11px] font-medium shrink-0 cursor-pointer acrylic-hover disabled:opacity-40 disabled:cursor-not-allowed"
                  style={
                    time
                      ? {
                          background: 'var(--am-accent-soft)',
                          border: '1px solid var(--am-accent-border)',
                          color: 'var(--am-accent-text)'
                        }
                      : {
                          background: 'var(--surface-1)',
                          border: '1px solid var(--divider)',
                          color: 'var(--text-secondary)'
                        }
                  }
                  onClick={() => {
                    const [hour, minute] = time.split(':').map(Number);
                    const target = new Date();
                    target.setHours(hour, minute, 0, 0);
                    if (+target <= Date.now()) target.setDate(target.getDate() + 1);
                    setSleepTimer((+target - Date.now()) / 60000, quit, fade);
                  }}
                >
                  设为结束时间
                </button>
              </div>
              <div
                className="flex items-center justify-between gap-2 mt-1.5 pt-1.5 text-[11px]"
                style={{ borderTop: '1px dashed var(--divider)' }}
              >
                <label
                  className={`inline-flex items-center gap-1.5 select-none transition-opacity ${
                    boundary ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'
                  }`}
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <input
                    type="checkbox"
                    className="am-checkbox"
                    checked={fade}
                    disabled={!!boundary}
                    onChange={(e) =>
                      setSleepTimer(
                        sleepTimerEndAt ? Math.max(1 / 60, (sleepTimerEndAt - Date.now()) / 60000) : null,
                        quit,
                        e.target.checked
                      )
                    }
                  />
                  <span>倒计时最后 15 秒淡出</span>
                </label>
                <label
                  className="inline-flex items-center gap-1.5 cursor-pointer select-none"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <input
                    type="checkbox"
                    className="am-checkbox"
                    checked={quit}
                    onChange={(e) =>
                      setSleepTimer(
                        boundary ??
                          (sleepTimerEndAt ? Math.max(1 / 60, (sleepTimerEndAt - Date.now()) / 60000) : null),
                        e.target.checked,
                        fade
                      )
                    }
                  />
                  <span>结束后退出浅璃</span>
                </label>
              </div>
            </div>

            {/* 4. 响度均衡 & 输出设备 */}
            <div className="px-3.5 pt-2 pb-3 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Volume2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
                  <div className="min-w-0">
                    <div className="text-[12px] font-semibold tracking-[-0.01em] truncate" style={{ color: 'var(--text-primary)' }}>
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
                  data-btn="switch"
                  aria-checked={settings.loudnessNormalization}
                  aria-label="开启响度均衡"
                  onClick={() =>
                    updateSettings({ loudnessNormalization: !settings.loudnessNormalization })
                  }
                  className="am-switch focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <span className="am-switch-thumb" />
                </button>
              </div>

              <div className="flex items-center justify-between gap-2.5">
                <div className="flex items-center gap-1.5 shrink-0">
                  <Speaker className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
                  <span className="text-[12px] font-semibold tracking-[-0.01em]" style={{ color: 'var(--text-primary)' }}>
                    输出设备
                  </span>
                </div>
                <select
                  aria-label="音频输出设备"
                  value={settings.audioOutputDeviceId}
                  onChange={(e) => updateSettings({ audioOutputDeviceId: e.target.value })}
                  className="am-select min-w-0 flex-1 max-w-[224px] h-7 rounded-[8px] text-[11.5px] truncate cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <option value="">系统默认输出设备</option>
                  {settings.audioOutputDeviceId &&
                    !outputDevices.some((d) => d.deviceId === settings.audioOutputDeviceId) && (
                      <option value={settings.audioOutputDeviceId}>已保存设备（未连接）</option>
                    )}
                  {outputDevices.map((dev) => (
                    <option key={dev.deviceId} value={dev.deviceId}>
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
