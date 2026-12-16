import { Music2, Trash2, X } from 'lucide-react';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';

export function QueueDrawer() {
  const queueOpen = useUiStore((s) => s.queueOpen);
  const setQueueOpen = useUiStore((s) => s.setQueueOpen);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playIndex = usePlayerStore((s) => s.playIndex);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);

  if (!queueOpen) return null;

  const neteaseCount = queue.filter((t) => t.provider === 'netease').length;
  const qishuiCount = queue.filter((t) => t.provider === 'qishui').length;

  return (
    <>
      {/* 轻薄点击遮罩 */}
      <div
        className="fixed inset-0 z-20"
        onClick={() => setQueueOpen(false)}
        aria-hidden="true"
      />

      {/* 右侧磨砂滑出抽屉 */}
      <aside
        className="fixed top-[56px] right-4 bottom-[100px] w-[348px] rounded-2xl z-30 flex flex-col overflow-hidden backdrop-blur-2xl animate-slide-right"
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
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                双平台混排队列
              </h2>
              <span
                className="text-[11px] px-1.5 py-0.5 rounded-md tabular-nums"
                style={{ background: 'var(--pill-bg)', color: 'var(--text-secondary)' }}
              >
                {queue.length}
              </span>
            </div>
            {(neteaseCount > 0 || qishuiCount > 0) && (
              <div className="text-[11px] mt-0.5 tabular-nums" style={{ color: 'var(--text-muted)' }}>
                网易云 {neteaseCount} · 汽水 {qishuiCount}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1">
            {queue.length > 0 && (
              <button
                type="button"
                onClick={clearQueue}
                title="清空队列"
                className="h-7 px-2 rounded-lg text-[11.5px] inline-flex items-center gap-1 transition-colors acrylic-hover cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>清空</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setQueueOpen(false)}
              title="关闭队列"
              aria-label="关闭队列"
              className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors acrylic-hover cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 队列曲目列表 */}
        <div className="flex-1 min-h-0 overflow-y-auto thin-scroll p-2 space-y-0.5">
          {queue.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6">
              <Music2 className="w-8 h-8 opacity-30 mb-2.5" style={{ color: 'var(--text-secondary)' }} />
              <p className="text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                播放队列为空
              </p>
              <p className="text-[11.5px] mt-1" style={{ color: 'var(--text-muted)' }}>
                可在歌单或搜索页点击 + 将双平台歌曲混排加入
              </p>
            </div>
          ) : (
            queue.map((track, idx) => {
              const isCurrent = idx === currentIndex;
              const isNetease = track.provider === 'netease';
              return (
                <div
                  key={track.uid}
                  role="button"
                  tabIndex={0}
                  onClick={() => void playIndex(idx)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      void playIndex(idx);
                    }
                  }}
                  className="group px-2.5 py-2 rounded-xl flex items-center gap-2.5 transition-colors cursor-pointer"
                  style={{
                    background: isCurrent ? 'var(--surface-2)' : 'transparent'
                  }}
                  onMouseEnter={(e) => {
                    if (!isCurrent) e.currentTarget.style.background = 'var(--surface-hover)';
                  }}
                  onMouseLeave={(e) => {
                    if (!isCurrent) e.currentTarget.style.background = 'transparent';
                  }}
                >
                  <div className="w-5 shrink-0 flex items-center justify-center">
                    {isCurrent && isPlaying ? (
                      <div className="flex items-end gap-[2px] h-3">
                        <span
                          className="w-[2px] h-full rounded-full eq-bar-1"
                          style={{
                            background: isNetease
                              ? 'var(--badge-netease-text)'
                              : 'var(--badge-qishui-text)'
                          }}
                        />
                        <span
                          className="w-[2px] h-full rounded-full eq-bar-2"
                          style={{
                            background: isNetease
                              ? 'var(--badge-netease-text)'
                              : 'var(--badge-qishui-text)'
                          }}
                        />
                        <span
                          className="w-[2px] h-full rounded-full eq-bar-3"
                          style={{
                            background: isNetease
                              ? 'var(--badge-netease-text)'
                              : 'var(--badge-qishui-text)'
                          }}
                        />
                      </div>
                    ) : (
                      <span
                        className="text-[11px] tabular-nums"
                        style={{ color: isCurrent ? 'var(--text-primary)' : 'var(--text-muted)' }}
                      >
                        {idx + 1}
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
                      <span
                        className="text-[9.5px] px-1 py-[1px] rounded font-medium shrink-0"
                        style={{
                          background: isNetease
                            ? 'var(--badge-netease-bg)'
                            : 'var(--badge-qishui-bg)',
                          color: isNetease
                            ? 'var(--badge-netease-text)'
                            : 'var(--badge-qishui-text)'
                        }}
                      >
                        {isNetease ? '云' : '汽'}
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
                    title="从队列移除"
                    aria-label={`从队列移除 ${track.title}`}
                    className="w-6 h-6 rounded-md flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity acrylic-hover shrink-0 cursor-pointer"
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
