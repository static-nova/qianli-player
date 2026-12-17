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

export function AudioEffectsPopover({ isDark }: { isDark: boolean }) {
  const settings = useUiStore((s) => s.settings);
  const updateSettings = useUiStore((s) => s.updateSettings);
  const ambientColors = useUiStore((s) => s.ambientColors);

  const sleepTimerEndAt = usePlayerStore((s) => s.sleepTimerEndAt);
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
    sleepTimerEndAt !== null;

  const summaryParts: string[] = [];
  if (settings.eqEnabled) summaryParts.push('均衡器');
  if (settings.loudnessNormalization) summaryParts.push('响度均衡');
  if (settings.playbackRate !== 1) summaryParts.push(formatRateLabel(settings.playbackRate));
  if (remainingMin !== null) {
    summaryParts.push(remainingMin > 0 ? `定时 ${remainingMin} 分` : '即将暂停');
  }
  const buttonTitle =
    summaryParts.length > 0 ? `音效与工具（${summaryParts.join(' · ')}）` : '音效与工具';

  const handleSelectPreset = (presetId: EqPresetId) => {
    const bands = getEqPresetBands(presetId);
    updateSettings({
      eqPreset: presetId,
      eqBands: bands,
      eqEnabled: presetId === 'flat' ? settings.eqEnabled : true
    });
  };

  const handleBandChange = (index: number, nextDb: number) => {
    const nextBands = [...settings.eqBands];
    nextBands[index] = nextDb;
    updateSettings({
      eqEnabled: true,
      eqPreset: 'custom',
      eqBands: nextBands
    });
  };

  const handleResetEq = () => {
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
        className="qianli-press-icon qianli-ripple relative w-7 h-7 lg:w-8 lg:h-8 rounded-full flex items-center justify-center acrylic-hover shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        style={{
          background: open
            ? isDark
              ? 'rgba(255, 255, 255, 0.14)'
              : 'rgba(15, 23, 42, 0.08)'
            : 'transparent',
          color: open || hasActiveEffects ? 'var(--text-primary)' : 'var(--text-secondary)'
        }}
      >
        <SlidersHorizontal className="w-[14px] h-[14px]" strokeWidth={1.85} />
        {hasActiveEffects && (
          <span
            className="w-1.5 h-1.5 rounded-full absolute top-1 right-1"
            style={{ background: 'var(--settings-accent)' }}
            aria-hidden="true"
          />
        )}
      </button>

      {popoverRendered && (
        <div className="absolute bottom-full right-0 mb-2.5 z-30">
          <div
            data-state={popoverState}
            role="dialog"
            aria-label="音效与播放工具"
            className="am-popover w-[356px] max-w-[calc(100vw-32px)] max-h-[min(460px,calc(100vh-116px))] overflow-y-auto thin-scroll rounded-2xl backdrop-blur-2xl"
            style={{
              background: 'var(--modal-bg)',
              border: '1px solid var(--dock-border)',
              boxShadow: 'var(--shadow-dock)'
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
                    className="qianli-press relative w-9 h-5 rounded-full shrink-0 flex items-center px-0.5 cursor-pointer transition-colors"
                    style={{
                      background: settings.eqEnabled ? 'var(--pill-active-bg)' : 'var(--surface-2)',
                      border: '1px solid var(--border-subtle)'
                    }}
                  >
                    <span
                      className="block w-3.5 h-3.5 rounded-full shadow-sm transition-transform duration-200"
                      style={{
                        background: settings.eqEnabled ? 'var(--pill-active-text)' : 'var(--text-secondary)',
                        transform: settings.eqEnabled ? 'translateX(15px)' : 'translateX(0)'
                      }}
                    />
                  </button>
                </div>
              </div>

              {/* 6 档预设胶囊 */}
              <div className="grid grid-cols-6 gap-1 mb-3">
                {EQ_PRESETS.map((preset) => {
                  const active = settings.eqPreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleSelectPreset(preset.id)}
                      className="qianli-press qianli-ripple h-6 rounded-lg text-[11px] font-medium cursor-pointer transition-colors"
                      style={{
                        background: active ? 'var(--pill-active-bg)' : 'var(--pill-bg)',
                        color: active ? 'var(--pill-active-text)' : 'var(--text-secondary)'
                      }}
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
                              bottom: `${barBottom}%`,
                              height: `${barHeight}%`,
                              background: settings.eqEnabled
                                ? `linear-gradient(180deg, ${ambientColors[0]}, ${ambientColors[1]})`
                                : 'var(--text-muted)'
                            }}
                          />
                          <span
                            className="absolute left-1/2 -translate-x-1/2 translate-y-1/2 w-2.5 h-2.5 rounded-full shadow-sm"
                            style={{
                              bottom: `${pct}%`,
                              background: settings.eqEnabled ? 'var(--text-primary)' : 'var(--text-secondary)'
                            }}
                          />
                        </div>

                        <input
                          type="range"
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
              <div className="grid grid-cols-6 gap-1">
                {PLAYBACK_RATE_OPTIONS.map((rate) => {
                  const active = Math.abs(settings.playbackRate - rate) < 0.001;
                  return (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => updateSettings({ playbackRate: rate })}
                      className="qianli-press qianli-ripple h-6 rounded-lg text-[11px] font-medium tabular-nums cursor-pointer"
                      style={{
                        background: active ? 'var(--pill-active-bg)' : 'var(--pill-bg)',
                        color: active ? 'var(--pill-active-text)' : 'var(--text-secondary)'
                      }}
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
                    ? '未开启'
                    : remainingMin > 0
                      ? `剩余 ${remainingMin} 分钟`
                      : '即将暂停'}
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {SLEEP_TIMER_OPTIONS.map((opt) => {
                  const active =
                    opt.minutes === null
                      ? sleepTimerEndAt === null
                      : remainingMin !== null &&
                        opt.minutes !== null &&
                        Math.abs(remainingMin - opt.minutes) <= 1 &&
                        sleepTimerEndAt !== null &&
                        sleepTimerEndAt - nowMs <= opt.minutes * 60_000 + 5_000 &&
                        sleepTimerEndAt - nowMs > (opt.minutes - 15) * 60_000;
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => setSleepTimer(opt.minutes)}
                      className="qianli-press qianli-ripple h-6 rounded-lg text-[11px] font-medium cursor-pointer"
                      style={{
                        background: active ? 'var(--pill-active-bg)' : 'var(--pill-bg)',
                        color: active ? 'var(--pill-active-text)' : 'var(--text-secondary)'
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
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
                  className="qianli-press relative w-9 h-5 rounded-full shrink-0 flex items-center px-0.5 cursor-pointer transition-colors"
                  style={{
                    background: settings.loudnessNormalization
                      ? 'var(--pill-active-bg)'
                      : 'var(--surface-2)',
                    border: '1px solid var(--border-subtle)'
                  }}
                >
                  <span
                    className="block w-3.5 h-3.5 rounded-full shadow-sm transition-transform duration-200"
                    style={{
                      background: settings.loudnessNormalization
                        ? 'var(--pill-active-text)'
                        : 'var(--text-secondary)',
                      transform: settings.loudnessNormalization ? 'translateX(15px)' : 'translateX(0)'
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
