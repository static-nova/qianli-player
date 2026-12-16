import { useEffect, useMemo, useRef } from 'react';
import { ArrowUpRight, Link2, Loader2, Music2, Play, Plus, Search, X } from 'lucide-react';
import { detectShareTarget } from '@shared/share-url';
import type { ProviderId } from '@shared/types';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { TrackRow } from './TrackRow';

interface SearchViewProps {
  focusSeq: number;
}

const FILTER_OPTIONS: Array<{ value: ProviderId | 'all'; label: string }> = [
  { value: 'all', label: '全部双平台' },
  { value: 'netease', label: '仅网易云' },
  { value: 'qishui', label: '仅汽水音乐' }
];

export function SearchView({ focusSeq }: SearchViewProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  const searchKeyword = useLibraryStore((s) => s.searchKeyword);
  const searchFilter = useLibraryStore((s) => s.searchFilter);
  const searchResults = useLibraryStore((s) => s.searchResults);
  const searching = useLibraryStore((s) => s.searching);
  const resolvedShare = useLibraryStore((s) => s.resolvedShare);
  const setSearchKeyword = useLibraryStore((s) => s.setSearchKeyword);
  const setSearchFilter = useLibraryStore((s) => s.setSearchFilter);
  const executeSearch = useLibraryStore((s) => s.executeSearch);
  const clearResolvedShare = useLibraryStore((s) => s.clearResolvedShare);
  const selectPlaylist = useLibraryStore((s) => s.selectPlaylist);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  const currentTrack = currentIndex >= 0 ? queue[currentIndex] : null;
  const detectedShare = useMemo(() => detectShareTarget(searchKeyword), [searchKeyword]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusSeq]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void executeSearch();
  };

  return (
    <div className="h-full overflow-y-auto thin-scroll pb-[112px]">
      <div className="px-7 pt-6 pb-4 space-y-4">
        {/* 磨砂搜索栏 */}
        <form onSubmit={handleSubmit} className="relative flex items-center gap-2.5">
          <div
            className="flex-1 h-11 px-3.5 rounded-2xl flex items-center gap-2.5 transition-colors"
            style={{
              background: 'var(--surface-2)',
              border: '1px solid var(--divider)'
            }}
          >
            <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--text-secondary)' }} />
            <input
              ref={inputRef}
              type="text"
              value={searchKeyword}
              onChange={(e) => {
                setSearchKeyword(e.target.value);
                if (resolvedShare) clearResolvedShare();
              }}
              placeholder="搜索网易云 / 汽水歌曲、歌手，或粘贴分享链接直达…"
              className="flex-1 bg-transparent border-none outline-none text-[13.5px]"
              style={{ color: 'var(--text-primary)' }}
            />
            {searchKeyword && (
              <button
                type="button"
                onClick={() => {
                  setSearchKeyword('');
                  clearResolvedShare();
                  void executeSearch('');
                  inputRef.current?.focus();
                }}
                aria-label="清空搜索"
                className="p-1 rounded-full hover:bg-white/10 transition-colors cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="submit"
            disabled={searching || !searchKeyword.trim()}
            className="h-11 px-5 rounded-2xl text-[13px] font-medium transition-opacity hover:opacity-90 disabled:opacity-40 cursor-pointer shrink-0"
            style={{
              background: 'var(--accent-btn-bg)',
              color: 'var(--accent-btn-text)'
            }}
          >
            {searching ? '检索中…' : detectedShare ? '解析直达' : '搜索'}
          </button>
        </form>

        {/* 分享链接实时识别横幅 */}
        {detectedShare && !resolvedShare && (
          <div
            className="px-4 py-3 rounded-2xl flex items-center justify-between gap-3 animate-fade-soft"
            style={{
              background: 'var(--surface-2)',
              border: '1px solid var(--divider)'
            }}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Link2
                className="w-4 h-4 shrink-0"
                style={{
                  color:
                    detectedShare.provider === 'netease'
                      ? 'var(--badge-netease-text)'
                      : 'var(--badge-qishui-text)'
                }}
              />
              <div className="min-w-0">
                <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  检测到{detectedShare.provider === 'netease' ? '网易云音乐' : '汽水音乐'}
                  {detectedShare.kind === 'playlist'
                    ? '歌单分享链接'
                    : detectedShare.kind === 'track'
                      ? '单曲分享链接'
                      : '分享短链'}
                </div>
                <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {detectedShare.url}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void executeSearch()}
              disabled={searching}
              className="h-8 px-3.5 rounded-xl text-[12px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
              style={{
                background: 'var(--accent-btn-bg)',
                color: 'var(--accent-btn-text)'
              }}
            >
              <span>直达解析</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* 已解析的分享直达卡片 */}
        {resolvedShare && (resolvedShare.track || resolvedShare.playlist) && (
          <div
            className="p-4 rounded-2xl flex items-center justify-between gap-4 animate-fade-soft"
            style={{
              background: 'var(--surface-2)',
              border: '1px solid var(--border-subtle)'
            }}
          >
            {resolvedShare.track ? (
              <>
                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    className="w-12 h-12 rounded-xl overflow-hidden shrink-0 flex items-center justify-center"
                    style={{ background: 'var(--surface-1)' }}
                  >
                    {resolvedShare.track.coverUrl ? (
                      <img
                        src={resolvedShare.track.coverUrl}
                        alt={resolvedShare.track.title}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Music2 className="w-5 h-5" style={{ color: 'var(--text-muted)' }} />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="text-[10px] px-1.5 py-[1px] rounded-md font-medium"
                        style={{
                          background:
                            resolvedShare.provider === 'netease'
                              ? 'var(--badge-netease-bg)'
                              : 'var(--badge-qishui-bg)',
                          color:
                            resolvedShare.provider === 'netease'
                              ? 'var(--badge-netease-text)'
                              : 'var(--badge-qishui-text)'
                        }}
                      >
                        分享直达 · {resolvedShare.provider === 'netease' ? '网易云' : '汽水'}
                      </span>
                    </div>
                    <div
                      className="text-[14px] font-semibold truncate mt-0.5"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {resolvedShare.track.title}
                    </div>
                    <div className="text-[12px] truncate" style={{ color: 'var(--text-secondary)' }}>
                      {resolvedShare.track.artists.join(' / ')}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void playTrack(resolvedShare.track!)}
                    className="h-8 px-3.5 rounded-xl text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    style={{
                      background: 'var(--accent-btn-bg)',
                      color: 'var(--accent-btn-text)'
                    }}
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>立即播放</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => addToQueue(resolvedShare.track!)}
                    className="h-8 px-3 rounded-xl text-[12px] inline-flex items-center gap-1 cursor-pointer"
                    style={{
                      background: 'var(--pill-bg)',
                      color: 'var(--text-primary)'
                    }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>加入队列</span>
                  </button>
                </div>
              </>
            ) : resolvedShare.playlist ? (
              <>
                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    className="w-12 h-12 rounded-xl overflow-hidden shrink-0 flex items-center justify-center"
                    style={{ background: 'var(--surface-1)' }}
                  >
                    {resolvedShare.playlist.coverUrl ? (
                      <img
                        src={resolvedShare.playlist.coverUrl}
                        alt={resolvedShare.playlist.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Music2 className="w-5 h-5" style={{ color: 'var(--text-muted)' }} />
                    )}
                  </div>
                  <div className="min-w-0">
                    <span
                      className="text-[10px] px-1.5 py-[1px] rounded-md font-medium"
                      style={{
                        background:
                          resolvedShare.provider === 'netease'
                            ? 'var(--badge-netease-bg)'
                            : 'var(--badge-qishui-bg)',
                        color:
                          resolvedShare.provider === 'netease'
                            ? 'var(--badge-netease-text)'
                            : 'var(--badge-qishui-text)'
                      }}
                    >
                      歌单直达 · {resolvedShare.provider === 'netease' ? '网易云' : '汽水'}
                    </span>
                    <div
                      className="text-[14px] font-semibold truncate mt-0.5"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {resolvedShare.playlist.name}
                    </div>
                    <div className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                      共 {resolvedShare.playlist.trackCount} 首曲目
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void selectPlaylist(resolvedShare.playlist!)}
                  className="h-8 px-4 rounded-xl text-[12px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
                  style={{
                    background: 'var(--accent-btn-bg)',
                    color: 'var(--accent-btn-text)'
                  }}
                >
                  <span>打开歌单</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </>
            ) : null}
          </div>
        )}

        {/* 来源过滤胶囊 */}
        <div className="flex items-center gap-2">
          {FILTER_OPTIONS.map((opt) => {
            const active = searchFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setSearchFilter(opt.value)}
                className="h-7 px-3 rounded-full text-[12px] font-medium transition-colors cursor-pointer"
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

      {/* 结果区域 */}
      <div className="px-5">
        {searching ? (
          <div className="py-16 flex flex-col items-center justify-center gap-2.5">
            <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--text-secondary)' }} />
            <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
              正在聚合检索曲库…
            </span>
          </div>
        ) : searchResults.length > 0 ? (
          <div className="space-y-0.5">
            {searchResults.map((track, idx) => (
              <TrackRow
                key={track.uid}
                track={track}
                index={idx}
                isCurrent={currentTrack?.uid === track.uid}
                isPlaying={isPlaying}
                onPlay={() => void playTrack(track)}
                onEnqueue={() => addToQueue(track)}
              />
            ))}
          </div>
        ) : !searchKeyword.trim() ? (
          <div className="py-16 text-center space-y-2">
            <Search className="w-8 h-8 mx-auto opacity-30" style={{ color: 'var(--text-secondary)' }} />
            <p className="text-[13.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
              双平台并行搜索 · 分享链接直达
            </p>
            <p className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
              输入歌名或歌手回车搜索，或直接粘贴 music.163.com / qishui.douyin.com 分享链
            </p>
          </div>
        ) : !resolvedShare ? (
          <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
            按回车开始搜索，或未找到匹配结果
          </div>
        ) : null}
      </div>
    </div>
  );
}
