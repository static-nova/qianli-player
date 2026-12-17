import { useEffect, useRef } from 'react';
import { Music2, Trash2, X } from 'lucide-react';
import type { ProviderId } from '@shared/types';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useActiveQueue } from '@renderer/stores/use-active-queue';
import { useUiStore } from '@renderer/stores/ui-store';
import { usePresence } from '@renderer/utils/use-presence';

const CLOSE_DURATION_MS = 250;

const PROVIDER_META: Record<
  ProviderId,
  { name: string; badgeBg: string; badgeText: string }
> = {
  netease: {
    name: '网易云音乐',
    badgeBg: 'var(--badge-netease-bg)',
    badgeText: 'var(--badge-netease-text)'
  }
};

export function QueueDrawer() {
  const queueOpen = useUiStore((s) => s.queueOpen);
  const setQueueOpen = useUiStore((s) => s.setQueueOpen);

  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playIndex = usePlayerStore((s) => s.playIndex);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);

  const { activeProvider, items, currentIndex } = useActiveQueue();

  const { rendered, stateAttr } = usePresence(queueOpen, CLOSE_DURATION_MS);
  const listRef = useRef<HTMLDivElement | null>(null);
  const activeItemRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!queueOpen || !rendered) return;
    const container = listRef.current;
    const item = activeItemRef.current;
    if (!container || !item) return;
    const targetTop = item.offsetTop - (container.clientHeight - item.clientHeight) / 2;
    container.scrollTop = Math.max(0, targetTop);
  }, [queueOpen, rendered, currentIndex]);

  if (!rendered) return null;

  const providerMeta = activeProvider ? PROVIDER_META[activeProvider] : null;

  return (
    <>
      {/* 轻薄点击遮罩 */}
      <div
        data-state={stateAttr}
        className="queue-backdrop fixed inset-0 z-20"
        onClick={() => setQueueOpen(false)}
        aria-hidden="true"
      />

      {/* 右下角锚定展开的磨砂播放列表抽屉 */}
      <aside
        data-state={stateAttr}
        aria-label={providerMeta ? `${providerMeta.name}播放列表` : '播放列表'}
        className="queue-drawer-panel fixed top-[56px] right-4 bottom-[100px] w-[348px] xl:w-[388px] rounded-2xl z-30 flex flex-col overflow-hidden backdrop-blur-2xl"
        style={{
          background: 'var(--modal-bg)',
          border: '1px solid var(--dock-border)',
          boxShadow: 'var(--shadow-dock)'
        }}
      >
        {/* 头部 */}
        <div
          className="px-4 py-3.5 flex items-center justify-between shrink-0"
          style={{ borderBottom: '1px solid var(--divider)' }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                播放列表
              </h2>
              <span
                className="text-[11px] px-1.5 py-0.5 rounded-md tabular-nums"
                style={{ background: 'var(--pill-bg)', color: 'var(--text-secondary)' }}
              >
                {items.length}
              </span>
            </div>
            {providerMeta && (
              <div className="flex items-center gap-1.5 mt-1">
                <span
                  className="text-[10px] px-1.5 py-[1px] rounded-md font-medium"
                  style={{
                    background: providerMeta.badgeBg,
                    color: providerMeta.badgeText
                  }}
                >
                  {providerMeta.name}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {items.length > 0 && (
              <button
                type="button"
                onClick={() => clearQueue(activeProvider ?? undefined)}
                title={providerMeta ? `清空${providerMeta.name}播放列表` : '清空播放列表'}
                className="qianli-press qianli-ripple h-7 px-2 rounded-lg text-[11.5px] inline-flex items-center gap-1 acrylic-hover cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>清空</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setQueueOpen(false)}
              title="关闭播放列表"
              aria-label="关闭播放列表"
              className="qianli-press-icon qianli-ripple w-7 h-7 rounded-lg flex items-center justify-center acrylic-hover cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 队列曲目列表 */}
        <div
          ref={listRef}
          data-state={stateAttr}
          className="queue-drawer-body relative flex-1 min-h-0 overflow-y-auto thin-scroll p-2 space-y-0.5"
        >
          {items.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6">
              <Music2 className="w-8 h-8 opacity-30 mb-2.5" style={{ color: 'var(--text-secondary)' }} />
              <p className="text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                {providerMeta ? `${providerMeta.name}播放列表为空` : '播放列表为空'}
              </p>
              <p className="text-[11.5px] mt-1" style={{ color: 'var(--text-muted)' }}>
                {providerMeta
                  ? `可在${providerMeta.name}歌单或搜索页添加歌曲`
                  : '可在歌单或搜索页选择歌曲加入播放列表'}
              </p>
            </div>
          ) : (
            items.map(({ track, queueIndex }, displayIdx) => {
              const isCurrent = queueIndex === currentIndex;
              return (
                <div
                  key={track.uid}
                  ref={isCurrent ? activeItemRef : null}
                  role="button"
                  tabIndex={0}
                  data-current={isCurrent ? 'true' : 'false'}
                  onClick={() => void playIndex(queueIndex)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      void playIndex(queueIndex);
                    }
                  }}
                  className="qianli-press-row qianli-ripple group px-2.5 py-2 rounded-xl flex items-center gap-2.5 cursor-pointer"
                >
                  <div className="w-5 shrink-0 flex items-center justify-center">
                    {isCurrent && isPlaying ? (
                      <div className="flex items-end gap-[2px] h-3">
                        <span
                          className="w-[2px] h-full rounded-full eq-bar-1"
                          style={{ background: 'var(--badge-netease-text)' }}
                        />
                        <span
                          className="w-[2px] h-full rounded-full eq-bar-2"
                          style={{ background: 'var(--badge-netease-text)' }}
                        />
                        <span
                          className="w-[2px] h-full rounded-full eq-bar-3"
                          style={{ background: 'var(--badge-netease-text)' }}
                        />
                      </div>
                    ) : (
                      <span
                        className="text-[11px] tabular-nums"
                        style={{ color: isCurrent ? 'var(--text-primary)' : 'var(--text-muted)' }}
                      >
                        {displayIdx + 1}
                      </span>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="text-[12.5px] font-medium truncate"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {track.title}
                      </span>
                      {track.isPreviewOnly && (
                        <span
                          className="text-[9.5px] px-1 py-[1px] rounded font-medium shrink-0"
                          style={{
                            background: 'var(--badge-preview-bg)',
                            color: 'var(--badge-preview-text)'
                          }}
                        >
                          试听
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                      {track.artists.join(' / ')}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeFromQueue(track.uid);
                    }}
                    title="从列表移除"
                    aria-label={`从列表移除 ${track.title}`}
                    className="qianli-press-icon qianli-ripple w-6 h-6 rounded-md flex items-center justify-center opacity-0 group-hover:opacity-100 acrylic-hover shrink-0 cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>
    </>
  );
}
