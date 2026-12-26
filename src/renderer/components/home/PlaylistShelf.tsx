import { useState } from 'react';
import { ChevronLeft, ChevronRight, Play } from 'lucide-react';
import { artworkName, SafeViewTransition as ViewTransition } from '@renderer/utils/view-transition';
import { formatPlayCount } from '@renderer/utils/format';
import type { UnifiedPlaylist } from '@shared/types';
import { useUiStore } from '@renderer/stores/ui-store';
import { useDisplayedEntry } from '../NavigationPage';
import { TrackArtwork } from '../TrackArtwork';

const shelfPages = new WeakMap<ReturnType<typeof useDisplayedEntry>, Map<string, number>>();

interface PlaylistShelfProps {
  title: string;
  items: UnifiedPlaylist[];
  collapsed: boolean;
  loading?: boolean;
  onOpenPlaylist: (pl: UnifiedPlaylist) => void;
  onPlayPlaylist: (pl: UnifiedPlaylist) => void;
}

export function PlaylistShelf({
  title,
  items,
  collapsed,
  loading,
  onOpenPlaylist,
  onPlayPlaylist
}: PlaylistShelfProps) {
  const morph = useUiStore((s) => s.morphArtwork);
  const setMorphArtwork = useUiStore((s) => s.setMorphArtwork);
  const entry = useDisplayedEntry();
  const columns = collapsed ? 6 : 5;
  const maxPage = Math.max(0, Math.ceil(items.length / columns) - 1);

  const [page, setPage] = useState(() => shelfPages.get(entry)?.get(title) ?? 0);
  const safePage = Math.min(page, maxPage);
  const visible = items.slice(safePage * columns, safePage * columns + columns);

  const changePage = (next: number) => {
    const clamped = Math.min(maxPage, Math.max(0, next));
    setPage(clamped);
    let entryPages = shelfPages.get(entry);
    if (!entryPages) {
      entryPages = new Map();
      shelfPages.set(entry, entryPages);
    }
    entryPages.set(title, clamped);
  };

  if (items.length === 0 && !loading) return null;

  return (
    <section className="mb-8">
      <div className="flex items-center justify-between mb-3.5">
        <h2
          className="text-[18px] font-semibold tracking-[-0.02em]"
          style={{ color: 'var(--text-primary)' }}
        >
          {title}
        </h2>
        {maxPage > 0 && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={safePage === 0}
              onClick={() => changePage(safePage - 1)}
              aria-label={`上一页 ${title}`}
              data-btn="icon"
              className="qianli-press-icon qianli-ripple w-7 h-7 rounded-full flex items-center justify-center acrylic-hover disabled:opacity-25 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={safePage >= maxPage}
              onClick={() => changePage(safePage + 1)}
              aria-label={`下一页 ${title}`}
              data-btn="icon"
              className="qianli-press-icon qianli-ripple w-7 h-7 rounded-full flex items-center justify-center acrylic-hover disabled:opacity-25 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {items.length === 0 ? (
        <div
          className={`grid gap-4 ${collapsed ? 'grid-cols-6' : 'grid-cols-5'}`}
          aria-hidden="true"
        >
          {Array.from({ length: columns }).map((_, idx) => (
            <div key={idx} className="space-y-2">
              <div className="aspect-square rounded-[12px]" style={{ background: 'var(--surface-1)' }} />
              <div className="h-3.5 w-3/4 rounded" style={{ background: 'var(--surface-1)' }} />
            </div>
          ))}
        </div>
      ) : (
        <div className={`grid gap-4 ${collapsed ? 'grid-cols-3 md:grid-cols-6' : 'grid-cols-2 md:grid-cols-5'}`}>
          {visible.map((pl, idx) => {
            const slot = `shelf-${title}-${safePage}-${idx}`;
            const plays = formatPlayCount(pl.playCount);
            return (
              <article
                key={pl.uid}
                className="group min-w-0 cursor-pointer"
                onClick={() => {
                  setMorphArtwork({ uid: pl.uid, slot });
                  onOpenPlaylist(pl);
                }}
              >
                <div
                  className="am-artwork-ring relative aspect-square rounded-[12px] overflow-hidden mb-2.5"
                  style={{ background: 'var(--surface-2)' }}
                >
                  <ViewTransition name={artworkName(morph, pl.uid, slot)} default="none" share="glaze-art-morph">
                    <div className="w-full h-full overflow-hidden">
                      <TrackArtwork
                        src={pl.coverUrl}
                        alt={pl.name}
                        fallback="disc"
                        iconClassName="w-7 h-7 opacity-35"
                        imgClassName="w-full h-full object-cover scale-[1.016] transition-transform duration-300 ease-out group-hover:scale-[1.03]"
                      />
                    </div>
                  </ViewTransition>

                  {plays && (
                    <span
                      className="absolute top-2 right-2 px-1.5 py-[2px] rounded-md text-[10px] font-medium tabular-nums text-white"
                      style={{ background: 'rgba(0, 0, 0, 0.48)' }}
                    >
                      {plays}
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPlayPlaylist(pl);
                    }}
                    aria-label={`播放 ${pl.name}`}
                    data-btn="icon"
                    className="qianli-card-fab qianli-ripple absolute bottom-2.5 right-2.5 w-8 h-8 rounded-full flex items-center justify-center shadow-md cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                  </button>
                </div>

                <h3
                  className="text-[13px] font-medium leading-[1.35] line-clamp-2"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {pl.name}
                </h3>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
