import { useDisplayedEntry } from './NavigationPage';
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  RefreshCw,
  Search,
  X
} from 'lucide-react';
import { PlayIcon, ShuffleIcon } from './PlaybackIcons';
import type { UnifiedTrack } from '@shared/types';
import { filterPlaylistTracks, useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { openTrackContextMenu } from './TrackContextMenu';
import { VirtualTrackList } from './VirtualTrackList';
import { SlidingPill } from './SlidingIndicator';

type LocalSortKey = 'default' | 'title' | 'artist' | 'duration';

const SORT_OPTIONS: Array<{ key: LocalSortKey; label: string }> = [
  { key: 'default', label: '默认' },
  { key: 'title', label: '歌名' },
  { key: 'artist', label: '歌手' },
  { key: 'duration', label: '时长' }
];

function shuffleCopy(tracks: UnifiedTrack[]): UnifiedTrack[] {
  const copy = [...tracks];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function getFolderDisplayName(folderPath: string): string {
  const normalized = folderPath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || folderPath;
}

export function LocalMusicView() {
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const offlineFolders = useLibraryStore(s => s.offlineFolders);
  const localFolders = useLibraryStore((s) => s.localFolders);
  const localTracks = useLibraryStore((s) => s.localTracks);
  const loadingLocal = useLibraryStore((s) => s.loadingLocal);
  const fetchLocalLibrary = useLibraryStore((s) => s.fetchLocalLibrary);
  const pickLocalMusicFolder = useLibraryStore((s) => s.pickLocalMusicFolder);
  const rescanLocalLibrary = useLibraryStore((s) => s.rescanLocalLibrary);
  const removeLocalFolder = useLibraryStore((s) => s.removeLocalFolder);

  const currentTrackUid = usePlayerStore((s) =>
    s.currentIndex >= 0 ? s.queue[s.currentIndex]?.uid ?? null : null
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  const showToast = useUiStore((s) => s.showToast);

  const entry = useDisplayedEntry();
  const [query, setQuery] = useState(entry.localState?.query ?? '');
  const [sortBy, setSortBy] = useState<LocalSortKey>(entry.localState?.sortBy ?? 'default');
  useEffect(() => { entry.localState = { query, sortBy }; }, [entry, query, sortBy]);

  useEffect(() => {
    void fetchLocalLibrary();
  }, [fetchLocalLibrary]);

  const displayedTracks = useMemo(() => {
    const filtered = filterPlaylistTracks(localTracks, query);
    if (sortBy === 'default') return filtered;
    const copy = [...filtered];
    if (sortBy === 'title') {
      copy.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
    } else if (sortBy === 'artist') {
      copy.sort((a, b) =>
        (a.artists[0] ?? '').localeCompare(b.artists[0] ?? '', 'zh-CN')
      );
    } else if (sortBy === 'duration') {
      copy.sort((a, b) => b.durationMs - a.durationMs);
    }
    return copy;
  }, [localTracks, query, sortBy]);

  const handlePlayRow = useCallback(
    (track: UnifiedTrack) => {
      void playTrack(track, displayedTracks);
    },
    [playTrack, displayedTracks]
  );

  const handleEnqueueRow = useCallback(
    (track: UnifiedTrack) => {
      addToQueue(track);
    },
    [addToQueue]
  );

  const handleTrackContextMenu = useCallback(
    (track: UnifiedTrack, e: MouseEvent<HTMLDivElement>) => {
      openTrackContextMenu({
        track,
        x: e.clientX,
        y: e.clientY,
        onPlay: handlePlayRow
      });
    },
    [handlePlayRow]
  );

  const handlePlayAll = () => {
    if (displayedTracks.length === 0) return;
    void playTrack(displayedTracks[0], displayedTracks);
  };

  const handleShuffle = () => {
    if (displayedTracks.length === 0) return;
    const shuffled = shuffleCopy(displayedTracks);
    showToast('已随机混排 · 本地音乐');
    void playTrack(shuffled[0], shuffled);
  };

  return (
    <div ref={scrollRef} className="h-full overflow-y-auto thin-scroll pb-7">
      <div className="w-full max-w-[var(--stage-max-width)] mx-auto">
        {/* Apple Music 风格本地音乐头部 */}
        <div className="px-[var(--stage-gutter)] pt-3 pb-6 flex flex-col sm:flex-row sm:items-end gap-6">
          <div
            className="am-artwork-hero w-[132px] h-[132px] sm:w-[148px] sm:h-[148px] xl:w-[164px] xl:h-[164px] rounded-[12px] shrink-0 flex items-center justify-center"
            style={{
              background: 'linear-gradient(145deg, rgba(100, 210, 255, 0.16) 0%, var(--surface-2) 100%)'
            }}
          >
            <HardDrive className="w-12 h-12" style={{ color: 'var(--badge-local-text)' }} />
          </div>

          <div className="min-w-0 flex-1 pb-0.5">
            <h1 className="am-display-title text-[26px] xl:text-[30px] font-bold leading-tight" style={{ color: 'var(--text-primary)' }}>
              本地音乐
            </h1>

            <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[12.5px]">
              <span className="font-semibold" style={{ color: 'var(--badge-local-text)' }}>
                本地曲库
              </span>
              <span style={{ color: 'var(--text-muted)' }}>·</span>
              <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {query.trim()
                  ? `筛选 ${displayedTracks.length} / ${localTracks.length} 首曲目`
                  : `共 ${localTracks.length} 首曲目`}
              </span>
              {localFolders.length > 0 && (
                <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  · {localFolders.length} 个目录
                </span>
              )}
            </div>

            <p className="text-[12.5px] mt-1.5" style={{ color: 'var(--text-secondary)' }}>
              支持 MP3 / FLAC / WAV / OGG / M4A / AAC / OPUS 及同名 .lrc 歌词，无缝衔接 EQ 与桌面歌词
            </p>

            <div className="flex flex-wrap items-center gap-2.5 mt-5">
              <button
                type="button"
                onClick={() => void pickLocalMusicFolder()}
                disabled={loadingLocal}
                data-ripple="accent"
                className="am-btn-primary qianli-ripple h-9 px-5 rounded-[10px] text-[13px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                <span>添加文件夹</span>
              </button>

              <button
                type="button"
                onClick={handlePlayAll}
                disabled={displayedTracks.length === 0}
                className="am-btn-secondary qianli-ripple track-list-action"
              >
                <PlayIcon />
                <span>播放全部</span>
              </button>

              <button
                type="button"
                onClick={handleShuffle}
                disabled={displayedTracks.length === 0}
                className="am-btn-secondary qianli-ripple track-list-action"
              >
                <ShuffleIcon />
                <span>随机混排</span>
              </button>

              <button
                type="button"
                onClick={() => void rescanLocalLibrary()}
                disabled={loadingLocal || localFolders.length === 0}
                className="qianli-press qianli-ripple h-9 px-3.5 rounded-[10px] text-[12.5px] font-medium inline-flex items-center gap-1.5 acrylic-hover disabled:opacity-40 cursor-pointer"
                style={{
                  background: 'var(--surface-1)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--divider)'
                }}
              >
                {loadingLocal ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>重新扫描</span>
              </button>
            </div>
          </div>
        </div>

        {/* 已授权目录标签条 */}
        {localFolders.length > 0 && (
          <div className="px-[var(--stage-gutter)] pb-4">
            <div className="flex flex-wrap items-center gap-2">
              {localFolders.map((folder) => (
                <div
                  key={folder}
                  title={folder}
                  className="max-w-full sm:max-w-[360px] h-7 pl-2.5 pr-1 rounded-full inline-flex items-center gap-1.5 text-[11.5px]"
                  style={{
                    background: 'var(--surface-1)',
                    border: '1px solid var(--divider)',
                    color: 'var(--text-secondary)'
                  }}
                >
                  <FolderOpen className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--badge-local-text)' }} />
                  <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                    {getFolderDisplayName(folder)}{offlineFolders.includes(folder) && ' · 离线'}
                  </span>
                  <span className="hidden md:inline truncate opacity-65 text-[10.5px]">{folder}</span>
                  <button
                    type="button"
                    disabled={loadingLocal}
                    onClick={() => void removeLocalFolder(folder)}
                    title={`移除目录 ${folder}`}
                    aria-label={`移除目录 ${folder}`}
                    data-btn="icon"
                    data-size="xs"
                    data-tone="danger"
                    className="qianli-press-icon w-5 h-5 rounded-full flex items-center justify-center acrylic-hover disabled:opacity-40 cursor-pointer shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 本地搜索与排序工具栏 */}
        {localTracks.length > 0 && (
          <div className="px-[var(--stage-gutter)] pb-4 flex flex-wrap items-center justify-between gap-3">
            <div
              className="am-search-field relative flex-1 min-w-[200px] max-w-[320px] h-8 rounded-xl flex items-center px-2.5 gap-2"
              style={{
                background: 'var(--surface-1)',
                border: '1px solid var(--divider)'
              }}
            >
              <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选歌名 / 歌手 / 专辑"
                aria-label="筛选本地曲目"
                className="flex-1 min-w-0 bg-transparent text-[12px] outline-none placeholder:opacity-55"
                style={{ color: 'var(--text-primary)' }}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="清空筛选"
                  data-btn="icon"
                  data-size="xs"
                  className="qianli-press-icon w-4 h-4 rounded-full flex items-center justify-center acrylic-hover cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            <div
              className="relative isolate inline-flex items-center p-[3px] rounded-[9px] gap-0.5"
              style={{
                background: 'var(--surface-1)',
                border: '1px solid var(--divider)'
              }}
            >
              <SlidingPill className="rounded-[7px]" />
              {SORT_OPTIONS.map((opt) => {
                const active = sortBy === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    data-active={active ? 'true' : 'false'}
                    data-btn="secondary"
                    onClick={() => setSortBy(opt.key)}
                    className="am-segmented-item qianli-press qianli-ripple h-[26px] px-2.5 rounded-[7px] text-[11.5px] font-medium cursor-pointer"
                    style={active ? undefined : { color: 'var(--text-secondary)' }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 曲目列表 / 空态 */}
        <div className="px-[calc(var(--stage-gutter)-12px)]">
          {loadingLocal && localTracks.length === 0 ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2.5">
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--text-secondary)' }} />
              <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                正在扫描本地音频文件与内嵌标签…
              </span>
            </div>
          ) : localFolders.length === 0 ? (
            <div className="py-16 flex flex-col items-center justify-center text-center px-6">
              <div
                className="w-14 h-14 rounded-2xl flex items-center justify-center mb-4"
                style={{
                  background: 'var(--surface-1)',
                  border: '1px solid var(--divider)'
                }}
              >
                <FolderOpen className="w-6 h-6" style={{ color: 'var(--badge-local-text)' }} />
              </div>
              <p className="text-[14px] font-medium" style={{ color: 'var(--text-primary)' }}>
                尚未添加本地音乐文件夹
              </p>
              <p className="text-[12px] mt-1.5 max-w-[360px]" style={{ color: 'var(--text-muted)' }}>
                点击上方「添加文件夹」授权目录后，将自动扫描音频文件、解析内嵌封面与同名 .lrc 歌词
              </p>
            </div>
          ) : localTracks.length === 0 ? (
            <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              已授权目录中未发现支持的音频文件（MP3 / FLAC / WAV / OGG / M4A / AAC / OPUS）
            </div>
          ) : displayedTracks.length === 0 ? (
            <div className="py-16 text-center space-y-2">
              <p className="text-[13px]" style={{ color: 'var(--text-muted)' }}>
                没有匹配「{query}」的本地曲目
              </p>
              <button
                type="button"
                onClick={() => setQuery('')}
                className="qianli-press h-8 px-3.5 rounded-lg text-[12px] cursor-pointer"
                style={{
                  background: 'var(--surface-2)',
                  color: 'var(--text-primary)'
                }}
              >
                清空筛选
              </button>
            </div>
          ) : (
            <VirtualTrackList
              tracks={displayedTracks}
              scrollContainerRef={scrollRef}
              currentTrackUid={currentTrackUid}
              isPlaying={isPlaying}
              onPlayTrack={handlePlayRow}
              onEnqueueTrack={handleEnqueueRow}
              onTrackContextMenu={handleTrackContextMenu}
            />
          )}
        </div>
      </div>
    </div>
  );
}
