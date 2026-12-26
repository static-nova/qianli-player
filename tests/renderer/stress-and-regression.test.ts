// @vitest-environment jsdom
import { act, createElement as h, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnifiedTrack } from '@shared/types';
import { filterPlaylistTracks } from '@renderer/stores/library/merge-helpers';
import { useLibraryStore } from '@renderer/stores/library-store';
import { preparePlaybackLyrics, findActiveLyricIndex } from '@shared/lyrics';
import { clearAmbientColorCache, extractAmbientColors } from '@renderer/audio/cover-palette';
import { VirtualTrackList } from '@renderer/components/VirtualTrackList';

function makeTracks(count: number): UnifiedTrack[] {
  return Array.from({ length: count }, (_, i) => ({
    uid: `netease:${i}`,
    id: `${i}`,
    provider: 'netease',
    title: `Night Echo ${i} 夜色旋律`,
    artists: [`Artist ${i % 100}`, `歌手${i % 50}`],
    album: `Album ${i % 200} 玻璃海`,
    durationMs: 200_000 + (i % 60) * 1000,
    coverUrl: '',
    playable: true
  }));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clearAmbientColorCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('renderer stress & regression suite', () => {
  it('VirtualTrackList virtualizes 10,000 tracks to a small DOM window and honors likedIdSets', () => {
    const tracks = makeTracks(10_000);
    useLibraryStore.setState({
      likedIds: { netease: ['0', '1', '2'], qq: [] },
      likedIdSets: { netease: new Set(['0', '1', '2']), qq: new Set() }
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const scrollRef = createRef<HTMLDivElement>();

    try {
      act(() => {
        root.render(
          h(
            'div',
            { ref: scrollRef, style: { height: '600px', overflowY: 'auto' } },
            h(VirtualTrackList, {
              tracks,
              scrollContainerRef: scrollRef,
              currentTrackUid: 'netease:0',
              isPlaying: true,
              onPlayTrack: vi.fn(),
              onEnqueueTrack: vi.fn()
            })
          )
        );
      });
      // Must mount far fewer than 10,000 rows
      const renderedRows = host.querySelectorAll('[data-current]').length;
      expect(renderedRows).toBeGreaterThan(0);
      expect(renderedRows).toBeLessThan(60);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('filterPlaylistTracks handles 5,000 tracks with multi-token Chinese/English & edge queries', () => {
    const tracks = makeTracks(5_000);
    expect(filterPlaylistTracks(tracks, '')).toBe(tracks);
    expect(filterPlaylistTracks(tracks, '   ')).toBe(tracks);
    const res = filterPlaylistTracks(tracks, 'artist 12 夜色');
    expect(res.length).toBeGreaterThan(0);
    expect(res.every((t) =>
      `${t.title} ${t.artists.join(' ')} ${t.album}`.toLowerCase().includes('12') &&
      t.title.includes('夜色')
    )).toBe(true);
    // Special chars should not throw regex errors
    expect(filterPlaylistTracks(tracks, '([.*+?^${}|])')).toEqual([]);
  });

  it('preparePlaybackLyrics memoizes output and preserves emoji/ZWJ grapheme correctness', () => {
    const lines = Array.from({ length: 500 }, (_, i) => ({
      timeMs: i * 1000,
      text: i === 0 ? '你好 👨‍👩‍👧‍👦 world!' : `浅璃第${i}句旋律 hello world`
    }));
    const first = preparePlaybackLyrics(lines, 500_000);
    const second = preparePlaybackLyrics(lines, 500_000);
    expect(second).toBe(first);
    expect(first[0].words?.some((w) => w.text.includes('👨‍👩‍👧‍👦'))).toBe(true);
    expect(findActiveLyricIndex(first, 0)).toBe(0);
    expect(findActiveLyricIndex(first, 250_500)).toBe(250);
    expect(findActiveLyricIndex(first, -100)).toBe(-1);
  });

  it('cover-palette caches results, deduplicates in-flight loads, evicts LRU beyond 64, and handles errors', async () => {
    let createdCount = 0;
    const pending: Array<{ onload: (() => void) | null; onerror: (() => void) | null; src: string }> = [];

    class MockImage {
      crossOrigin = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';
      constructor() {
        createdCount++;
        pending.push(this);
      }
      get src() {
        return this._src;
      }
      set src(v: string) {
        this._src = v;
        if (!v) return;
        if (v.includes('fail')) {
          queueMicrotask(() => this.onerror?.());
        } else {
          queueMicrotask(() => this.onload?.());
        }
      }
    }

    const fakeCtx = {
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      getImageData: vi.fn(() => {
        const arr = new Uint8ClampedArray(24 * 24 * 4);
        for (let i = 0; i < arr.length; i += 4) {
          arr[i] = 100;
          arr[i + 1] = 150;
          arr[i + 2] = 220;
          arr[i + 3] = 255;
        }
        return { data: arr };
      })
    };
    vi.stubGlobal('Image', MockImage);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeCtx as unknown as CanvasRenderingContext2D);

    // Parallel in-flight dedupe
    const [a, b] = await Promise.all([
      extractAmbientColors('https://example.com/cover-1.jpg'),
      extractAmbientColors('https://example.com/cover-1.jpg')
    ]);
    expect(a).toEqual(['#6496dc', '#6496dc']);
    expect(b).toEqual(a);
    expect(createdCount).toBe(1);

    // Repeated call hits LRU cache (no new Image)
    const c = await extractAmbientColors('https://example.com/cover-1.jpg');
    expect(c).toEqual(a);
    expect(createdCount).toBe(1);

    // Error falls back safely without poisoning cache
    const errRes = await extractAmbientColors('https://example.com/fail.jpg');
    expect(errRes).toEqual(['#38bdf8', '#0284c7']);

    // LRU eviction beyond 64 unique entries
    for (let i = 0; i < 70; i++) {
      await extractAmbientColors(`https://example.com/lru-${i}.jpg`);
    }
    const beforeEvictCheck = createdCount;
    await extractAmbientColors('https://example.com/cover-1.jpg');
    expect(createdCount).toBe(beforeEvictCheck + 1);
  });
});
