import { useState } from 'react';
import { Disc3, Heart, Loader2, Play, Search, Shuffle } from 'lucide-react';
import type { UnifiedTrack } from '@shared/types';
import { useAuthStore } from '@renderer/stores/auth-store';
import { useLibraryStore } from '@renderer/stores/library-store';
import { usePlayerStore } from '@renderer/stores/player-store';
import { useUiStore } from '@renderer/stores/ui-store';
import { TrackRow } from './TrackRow';

function shuffleCopy(tracks: UnifiedTrack[]): UnifiedTrack[] {
  const copy = [...tracks];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function PlaylistView() {
  const statuses = useAuthStore((s) => s.statuses);
  const activePlaylist = useLibraryStore((s) => s.activePlaylist);
  const activeTracks = useLibraryStore((s) => s.activeTracks);
  const loadingTracks = useLibraryStore((s) => s.loadingTracks);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  const openAuthModal = useUiStore((s) => s.openAuthModal);
  const setActiveView = useUiStore((s) => s.setActiveView);
  const showToast = useUiStore((s) => s.showToast);

  const [coverBrokenUid, setCoverBrokenUid] = useState<string | null>(null);

  const currentTrack = currentIndex >= 0 ? queue[currentIndex] : null;
  const anyLoggedIn = statuses.netease.loggedIn || statuses.qishui.loggedIn;

  // 双平台均未登录且无已选歌单时的简约欢迎引导
  if (!activePlaylist && !anyLoggedIn) {
    return (
      <div className="h-full overflow-y-auto thin-scroll flex flex-col items-center justify-center px-8 pb-[104px] text-center animate-fade-soft">
        <div
          className="w-14 h-14 rounded-2xl flex items-center justify-center mb-5"
          style={{
            background: 'var(--surface-1)',
            border: '1px solid var(--divider)'
          }}
        >
          <span
            className="w-5 h-5 rounded-[6px] rotate-45 inline-block"
            style={{
              background: 'linear-gradient(135deg, rgba(125,211,252,0.95), rgba(244,114,182,0.88))'
            }}
          />
        </div>

        <h1
          className="text-[24px] font-semibold tracking-tight"
          style={{ color: 'var(--text-primary)' }}
        >
          欢迎来到浅璃 · GLAZE
        </h1>
        <p
          className="text-[13px] max-w-[420px] mt-2 leading-relaxed"
          style={{ color: 'var(--text-secondary)' }}
        >
          连接你的网易云音乐与汽水音乐账号，统一浏览歌单、无缝混排播放，或在全屏流光歌词中静享片刻。
        </p>

        <div className="flex flex-wrap items-center justify-center gap-3 mt-7">
          <button
            type="button"
            onClick={() => openAuthModal('netease')}
            className="h-10 px-5 rounded-xl text-[13px] font-medium flex items-center gap-2 transition-opacity hover:opacity-90 cursor-pointer"
            style={{
              background: 'var(--accent-btn-bg)',
              color: 'var(--accent-btn-text)'
            }}
          >
            <span
              className="w-4 h-4 rounded-[5px] inline-flex items-center justify-center text-[10px] font-semibold"
              style={{ background: 'rgba(244,63,94,0.2)', color: '#e11d48' }}
            >
              云
            </span>
            <span>扫码登录网易云</span>
          </button>

          <button
            type="button"
            onClick={() => openAuthModal('qishui')}
            className="h-10 px-5 rounded-xl text-[13px] font-medium flex items-center gap-2 transition-colors hover:opacity-90 cursor-pointer"
            style={{
              background: 'var(--surface-2)',
              color: 'var(--text-primary)',
              border: '1px solid var(--divider)'
            }}
          >
            <span
              className="w-4 h-4 rounded-[5px] inline-flex items-center justify-center text-[10px] font-semibold"
              style={{ background: 'var(--badge-qishui-bg)', color: 'var(--badge-qishui-text)' }}
            >
              汽
            </span>
            <span>授权登录汽水音乐</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setActiveView('search')}
          className="mt-5 inline-flex items-center gap-1.5 text-[12px] transition-opacity hover:opacity-80 cursor-pointer"
          style={{ color: 'var(--text-muted)' }}
        >
          <Search className="w-3.5 h-3.5" />
          <span>暂不登录，直接搜索歌曲或粘贴分享链接</span>
        </button>
      </div>
    );
  }

  // 已登录但尚未选择歌单
  if (!activePlaylist) {
    return (
      <div className="h-full flex flex-col items-center justify-center px-8 pb-[104px] text-center">
        <Disc3 className="w-10 h-10 mb-3 opacity-35" style={{ color: 'var(--text-secondary)' }} />
        <p className="text-[14px] font-medium" style={{ color: 'var(--text-primary)' }}>
          从左侧选择任意歌单开始聆听
        </p>
        <p className="text-[12px] mt-1.5" style={{ color: 'var(--text-muted)' }}>
          也可以按 Ctrl+K 打开双平台聚合搜索
        </p>
      </div>
    );
  }

  const isNetease = activePlaylist.provider === 'netease';
  const showCoverImg = Boolean(activePlaylist.coverUrl) && coverBrokenUid !== activePlaylist.uid;
  const playableTracks = activeTracks.filter((t) => t.playable);

  const handlePlayAll = () => {
    const list = playableTracks.length > 0 ? playableTracks : activeTracks;
    if (list.length === 0) return;
    void playTrack(list[0], list);
  };

  const handleShufflePlay = () => {
    const base = playableTracks.length > 0 ? playableTracks : activeTracks;
    if (base.length === 0) return;
    const shuffled = shuffleCopy(base);
    showToast(`已随机混排 · ${activePlaylist.name}`);
    void playTrack(shuffled[0], shuffled);
  };

  return (
    <div className="h-full overflow-y-auto thin-scroll pb-[112px]">
      {/* 大留白歌单头部 */}
      <div className="px-8 pt-7 pb-6 flex items-end gap-6">
        <div
          className="w-[140px] h-[140px] rounded-2xl overflow-hidden shrink-0 flex items-center justify-center shadow-lg"
          style={{
            background: 'var(--surface-1)',
            border: '1px solid var(--border-subtle)'
          }}
        >
          {showCoverImg ? (
            <img
              src={activePlaylist.coverUrl}
              alt={activePlaylist.name}
              onError={() => setCoverBrokenUid(activePlaylist.uid)}
              className="w-full h-full object-cover"
            />
          ) : activePlaylist.isLiked ? (
            <Heart
              className="w-12 h-12"
              style={{ color: isNetease ? 'var(--badge-netease-text)' : 'var(--badge-qishui-text)' }}
            />
          ) : (
            <Disc3 className="w-12 h-12 opacity-40" style={{ color: 'var(--text-secondary)' }} />
          )}
        </div>

        <div className="min-w-0 flex-1 pb-0.5">
          <div className="flex items-center gap-2 mb-2">
            <span
              className="text-[11px] px-2 py-0.5 rounded-full font-medium"
              style={{
                background: isNetease ? 'var(--badge-netease-bg)' : 'var(--badge-qishui-bg)',
                color: isNetease ? 'var(--badge-netease-text)' : 'var(--badge-qishui-text)'
              }}
            >
              {isNetease ? '网易云音乐' : '汽水音乐'}
            </span>
            {activePlaylist.isLiked && (
              <span
                className="text-[11px] px-2 py-0.5 rounded-full"
                style={{ background: 'var(--pill-bg)', color: 'var(--text-secondary)' }}
              >
                我喜欢
              </span>
            )}
            <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
              {activeTracks.length || activePlaylist.trackCount} 首曲目
            </span>
          </div>

          <h1
            className="text-[24px] font-semibold tracking-tight truncate"
            style={{ color: 'var(--text-primary)' }}
          >
            {activePlaylist.name}
          </h1>

          {activePlaylist.description && (
            <p
              className="text-[12.5px] mt-1.5 line-clamp-2 max-w-[560px]"
              style={{ color: 'var(--text-secondary)' }}
            >
              {activePlaylist.description}
            </p>
          )}

          <div className="flex items-center gap-2.5 mt-4">
            <button
              type="button"
              onClick={handlePlayAll}
              disabled={activeTracks.length === 0}
              className="h-9 px-4 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-opacity hover:opacity-90 disabled:opacity-40 cursor-pointer"
              style={{
                background: 'var(--accent-btn-bg)',
                color: 'var(--accent-btn-text)'
              }}
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>播放全部</span>
            </button>

            <button
              type="button"
              onClick={handleShufflePlay}
              disabled={activeTracks.length === 0}
              className="h-9 px-4 rounded-xl text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-colors hover:opacity-90 disabled:opacity-40 cursor-pointer"
              style={{
                background: 'var(--surface-2)',
                color: 'var(--text-primary)',
                border: '1px solid var(--divider)'
              }}
            >
              <Shuffle className="w-3.5 h-3.5" />
              <span>随机混排</span>
            </button>
          </div>
        </div>
      </div>

      {/* 曲目列表 */}
      <div className="px-5">
        {loadingTracks ? (
          <div className="py-16 flex flex-col items-center justify-center gap-2.5">
            <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--text-secondary)' }} />
            <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
              正在同步歌单曲目…
            </span>
          </div>
        ) : activeTracks.length === 0 ? (
          <div className="py-16 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
            该歌单暂无可显示的曲目
          </div>
        ) : (
          <div className="space-y-0.5">
            {activeTracks.map((track, idx) => (
              <TrackRow
                key={track.uid}
                track={track}
                index={idx}
                isCurrent={currentTrack?.uid === track.uid}
                isPlaying={isPlaying}
                onPlay={() => void playTrack(track, activeTracks)}
                onEnqueue={() => addToQueue(track)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
