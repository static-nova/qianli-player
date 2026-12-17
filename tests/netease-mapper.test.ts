import { describe, expect, it } from 'vitest';
import {
  mapNeteaseDiscoverPlaylist,
  mapNeteaseNewSong,
  mapNeteasePlaylist,
  mapNeteaseTrack
} from '@main/providers/netease/netease-mapper';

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

  it('正确映射网易云发现页推荐歌单与新歌兜底条目且不误标 isLiked', () => {
    const discoverPl = mapNeteaseDiscoverPlaylist({
      id: 778899,
      name: '落日微风小酌歌单',
      picUrl: 'http://p3.music.126.net/disc.jpg',
      playCount: 426000,
      trackCount: 38,
      copywriter: '编辑推荐'
    });
    expect(discoverPl).toMatchObject({
      uid: 'netease:778899',
      id: '778899',
      provider: 'netease',
      name: '落日微风小酌歌单',
      coverUrl: 'https://p3.music.126.net/disc.jpg?param=400y400',
      playCount: 426000,
      copywriter: '编辑推荐',
      isLiked: false,
      isMine: false
    });

    const newSong = mapNeteaseNewSong({
      id: 5566,
      name: 'Modern Loneliness',
      picUrl: 'http://p4.music.126.net/new.jpg',
      song: {
        id: 5566,
        name: 'Modern Loneliness',
        artists: [{ name: 'LAUV' }],
        album: { name: 'How I am Feeling' },
        duration: 252000
      }
    });
    expect(newSong).toMatchObject({
      uid: 'netease:5566',
      title: 'Modern Loneliness',
      artists: ['LAUV'],
      coverUrl: 'https://p4.music.126.net/new.jpg?param=400y400',
      durationMs: 252000
    });
  });

  it('防御 null/畸形字段并识别 VIP 试听权限提示', () => {
    const safeTrack = mapNeteaseTrack(null);
    expect(safeTrack).toMatchObject({
      uid: 'netease:',
      id: '',
      title: '未知歌曲',
      artists: [],
      coverUrl: '',
      durationMs: 0,
      playable: true
    });

    const badFields = mapNeteaseTrack({
      id: 777,
      name: '畸形字段',
      ar: [null, { name: '歌手' }],
      al: { name: '专辑', picUrl: 12345 },
      dt: 'not-a-number',
      fee: 1,
      privilege: { st: 0, fee: 1, payed: 0, pl: 0 }
    });
    expect(badFields.coverUrl).toBe('');
    expect(badFields.durationMs).toBe(0);
    expect(badFields.artists).toEqual(['歌手']);
    expect(badFields.isPreviewOnly).toBe(true);

    expect(mapNeteasePlaylist(undefined, 1)).toMatchObject({ id: '', name: '未命名歌单', trackCount: 0 });
    expect(mapNeteaseDiscoverPlaylist(null)).toMatchObject({ id: '', isLiked: false, isMine: false });
    expect(mapNeteaseNewSong(null)).toMatchObject({ id: '', title: '未知歌曲' });
  });
});
