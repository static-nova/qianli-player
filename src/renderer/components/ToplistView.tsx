import { artworkName, SafeViewTransition as ViewTransition } from '@renderer/utils/view-transition';
import { PROVIDER_META } from '@shared/providers';
import { useEffect, useMemo, useState } from 'react';
import { Disc3, Loader2, Play, RefreshCw, Trophy } from 'lucide-react';
import { useLibraryStore } from '@renderer/stores/library-store';
import { useUiStore } from '@renderer/stores/ui-store';

function formatPlayCount(count?: number): string {
  if (!count || count <= 0) return '';
  if (count >= 100_000_000) return `${(count / 100_000_000).toFixed(1)}亿`;
  if (count >= 10_000) return `${(count / 10_000).toFixed(count >= 1_000_000 ? 0 : 1)}万`;
  return String(count);
}

export function ToplistView() {
  const morph = useUiStore((s) => s.morphArtwork);
  const setMorphArtwork = useUiStore((s) => s.setMorphArtwork);
  const provider = useUiStore((s) => s.activeProvider);
  const meta = PROVIDER_META[provider];
  const toplists = useLibraryStore((s) =>
    s.toplistsByProvider[provider].length > 0
      ? s.toplistsByProvider[provider]
      : s.toplistProvider === provider
        ? s.toplists
        : s.toplistsByProvider[provider]
  );
  const loadingToplists = useLibraryStore(
    (s) => s.loadingToplistsByProvider[provider] || (s.toplistProvider === provider && s.loadingToplists)
  );
  const fetchToplists = useLibraryStore((s) => s.fetchToplists);
  const selectPlaylist = useLibraryStore((s) => s.selectPlaylist);
  const playPlaylistDirect = useLibraryStore((s) => s.playPlaylistDirect);

  const [brokenCovers, setBrokenCovers] = useState<Record<string, boolean>>({});
  const markBroken = (uid: string) => {
    setBrokenCovers((prev) => (prev[uid] ? prev : { ...prev, [uid]: true }));
  };

  useEffect(() => {
    void fetchToplists(false, provider);
  }, [fetchToplists, provider]);

  const officialCharts = useMemo(
    () => toplists.filter((item) => item.previewTracks.length > 0),
    [toplists]
  );
  const globalCharts = useMemo(
    () => toplists.filter((item) => item.previewTracks.length === 0),
    [toplists]
  );

  return (
    <div className="h-full overflow-y-auto thin-scroll pt-2 pb-7">
      <div className="w-full max-w-[var(--stage-max-width)] mx-auto px-[var(--stage-gutter)]">
        {/* Apple Music 风格排行榜大标题头部 */}
        <div
          className="flex items-end justify-between gap-4 pb-3.5 mb-6"
          style={{ borderBottom: '1px solid var(--divider)' }}
        >
          <div>
            <div className="flex items-center gap-1.5 text-[11.5px] font-medium mb-0.5" style={{ color: 'var(--text-muted)' }}>
              <Trophy className="w-3.5 h-3.5" style={{ color: 'var(--am-accent)' }} />
              <span>{meta.name}官方及全球热门榜单</span>
            </div>
            <h1 className="am-display-title text-[26px] xl:text-[30px] font-bold leading-tight" style={{ color: 'var(--text-primary)' }}>
              排行榜
            </h1>
          </div>

          <button
            type="button"
            onClick={() => void fetchToplists(true, provider)}
            disabled={loadingToplists}
            className="qianli-press qianli-ripple h-8 px-3 rounded-[9px] text-[12px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-50 cursor-pointer shrink-0"
            style={{
              background: 'var(--surface-1)',
              border: '1px solid var(--divider)',
              color: 'var(--text-secondary)'
            }}
          >
            {loadingToplists ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>刷新</span>
          </button>
        </div>

        {loadingToplists && toplists.length === 0 ? (
          <div role="status" className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            <span className="sr-only">正在同步{meta.name}排行榜…</span>
            {Array.from({ length: 6 }, (_, i) => (
              <div className="glaze-skeleton h-[134px] rounded-2xl" key={i} />
            ))}
          </div>
        ) : toplists.length === 0 ? (
          <div className="py-20 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
            暂未获取到排行榜数据，请点击右上角「刷新」重试
          </div>
        ) : (
          <div className="glaze-reveal space-y-7">
            {/* 官方榜 */}
            {officialCharts.length > 0 && (
              <section>
                <h2 className="text-[15px] font-bold tracking-tight mb-3" style={{ color: 'var(--text-primary)' }}>
                  官方榜
                </h2>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                  {officialCharts.map((item, index) => {
                    const slot = `official-${index}`;
                    const pl = item.playlist;
                    const showImg = Boolean(pl.coverUrl) && !brokenCovers[pl.uid];
                    return (
                      <div
                        key={pl.uid}
                        onClick={() => {
                          setMorphArtwork({ uid: pl.uid, slot });
                          void selectPlaylist(pl);
                        }}
                        className="qianli-card-lift group p-3.5 rounded-2xl flex items-center gap-4 cursor-pointer acrylic-hover min-w-0"
                        style={{
                          background: 'var(--surface-1)',
                          border: '1px solid var(--divider)'
                        }}
                      >
                        <div
                          className="am-artwork-ring relative w-[104px] h-[104px] rounded-[10px] overflow-hidden shrink-0 flex items-center justify-center"
                          style={{
                            background: 'var(--surface-2)'
                          }}
                        >
                          {showImg ? (
                            <ViewTransition name={artworkName(morph, pl.uid, slot)} default="none" share="glaze-art-morph">
                              <div className="w-full h-full overflow-hidden">
                                <img
                                  src={pl.coverUrl}
                                  alt={pl.name}
                                  loading="lazy"
                                  onError={() => markBroken(pl.uid)}
                                  className="w-full h-full object-cover scale-[1.016] transition-transform duration-500 group-hover:scale-[1.03]"
                                />
                              </div>
                            </ViewTransition>
                          ) : (
                            <Disc3 className="w-8 h-8 opacity-35" style={{ color: 'var(--text-secondary)' }} />
                          )}
                          {item.updateFrequency && (
                            <span className="absolute top-1.5 left-1.5 px-1.5 py-[1px] rounded-md text-[9.5px] font-medium text-white bg-black/45 backdrop-blur-md">
                              {item.updateFrequency}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void playPlaylistDirect(pl);
                            }}
                            title={`立即播放 ${pl.name}`}
                            aria-label={`立即播放 ${pl.name}`}
                            data-btn="icon"
                            className="qianli-card-fab qianli-ripple absolute bottom-2 right-2 w-8 h-8 rounded-full flex items-center justify-center shadow-lg cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                          </button>
                        </div>

                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="text-[14.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                              {pl.name}
                            </h3>
                            {pl.playCount ? (
                              <span className="text-[10.5px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                                {formatPlayCount(pl.playCount)}
                              </span>
                            ) : null}
                          </div>

                          <div className="space-y-1">
                            {item.previewTracks.slice(0, 3).map((pt, idx) => (
                              <div
                                key={`${pl.uid}-${idx}`}
                                className="text-[12px] truncate flex items-center gap-1.5"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                <span
                                  className="text-[11px] font-bold tabular-nums w-3 shrink-0"
                                  style={{ color: idx === 0 ? meta.badgeText : 'var(--text-muted)' }}
                                >
                                  {idx + 1}
                                </span>
                                <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                                  {pt.first}
                                </span>
                                {pt.second && (
                                  <span className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                    - {pt.second}
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* 全球榜 / 精选榜 */}
            {globalCharts.length > 0 && (
              <section>
                <h2 className="text-[15px] font-bold tracking-tight mb-3" style={{ color: 'var(--text-primary)' }}>
                  {officialCharts.length > 0 ? '全球榜与特色榜' : '全部榜单'}
                </h2>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5">
                  {globalCharts.map((item, index) => {
                    const slot = `global-${index}`;
                    const pl = item.playlist;
                    const showImg = Boolean(pl.coverUrl) && !brokenCovers[pl.uid];
                    const badgeText = item.updateFrequency || formatPlayCount(pl.playCount);
                    return (
                      <div
                        key={pl.uid}
                        onClick={() => {
                          setMorphArtwork({ uid: pl.uid, slot });
                          void selectPlaylist(pl);
                        }}
                        className="qianli-card-lift group cursor-pointer min-w-0"
                      >
                        <div
                          className="am-artwork-ring relative aspect-square rounded-[10px] overflow-hidden mb-2 flex items-center justify-center"
                          style={{
                            background: 'var(--surface-2)'
                          }}
                        >
                          {showImg ? (
                            <ViewTransition name={artworkName(morph, pl.uid, slot)} default="none" share="glaze-art-morph">
                              <div className="w-full h-full overflow-hidden">
                                <img
                                  src={pl.coverUrl}
                                  alt={pl.name}
                                  loading="lazy"
                                  onError={() => markBroken(pl.uid)}
                                  className="w-full h-full object-cover scale-[1.016] transition-transform duration-500 group-hover:scale-[1.03]"
                                />
                              </div>
                            </ViewTransition>
                          ) : (
                            <Disc3 className="w-9 h-9 opacity-35" style={{ color: 'var(--text-secondary)' }} />
                          )}
                          {badgeText && (
                            <span className="absolute top-2 right-2 px-1.5 py-[2px] rounded-full text-[9.5px] font-semibold text-white bg-black/45 backdrop-blur-md tabular-nums">
                              {badgeText}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void playPlaylistDirect(pl);
                            }}
                            title={`立即播放 ${pl.name}`}
                            aria-label={`立即播放 ${pl.name}`}
                            data-btn="icon"
                            className="qianli-card-fab qianli-ripple absolute bottom-2.5 right-2.5 w-8 h-8 rounded-full flex items-center justify-center shadow-lg cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                          </button>
                        </div>
                        <div className="text-[12.5px] font-medium leading-[1.36] line-clamp-2" style={{ color: 'var(--text-primary)' }}>
                          {pl.name}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
