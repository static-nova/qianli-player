import { describe, expect, it } from 'vitest';
import { mapNeteasePlaylist, mapNeteaseTrack } from '@main/providers/netease/netease-mapper';

describe('netease-mapper', () => {
  it('将网易云原始歌曲映射为 UnifiedTrack 并识别 VIP/无版权状态', () => {
    const track = mapNeteaseTrack({
      id: 186016,
      name: '晴天',
      ar: [{ name: '周杰伦' }],
      al: { name: '叶惠美', picUrl: 'http://p1.music.126.net/cover.jpg' },
      dt: 269000,
      fee: 1,
      privilege: { st: 0, fee: 1 }
    });
    expect(track).toEqual({
      uid: 'netease:186016',
      id: '186016',
      provider: 'netease',
      title: '晴天',
      artists: ['周杰伦'],
      album: '叶惠美',
      coverUrl: 'https://p1.music.126.net/cover.jpg?param=400y400',
      durationMs: 269000,
      isPreviewOnly: false,
      playable: true
    });

    const greyTrack = mapNeteaseTrack({
      id: 999,
      name: '下架曲目',
      ar: [{ name: '未知' }],
      al: { name: '' },
      dt: 180000,
      privilege: { st: -200 }
    });
    expect(greyTrack.playable).toBe(false);
  });

  it('将首项“我喜欢的音乐”歌单正确标注 isLiked', () => {
    const pl = mapNeteasePlaylist(
      {
        id: 12345,
        name: '林深见鹿喜欢的音乐',
        description: null,
        coverImgUrl: 'http://p2.music.126.net/pl.jpg',
        trackCount: 248,
        specialType: 5
      },
      0
    );
    expect(pl.uid).toBe('netease:12345');
    expect(pl.isLiked).toBe(true);
    expect(pl.coverUrl).toBe('https://p2.music.126.net/pl.jpg?param=400y400');
  });
});
