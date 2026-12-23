import { describe, expect, it } from 'vitest';
import {
  mapNeteaseAlbum,
  mapNeteaseArtist,
  mapNeteaseDiscoverPlaylist,
  mapNeteaseNewSong,
  mapNeteasePlaylist,
  mapNeteaseTrack
} from '@main/providers/netease/netease-mapper';

describe('netease-mapper', () => {
  it('云盘 pc 优先还原真实标签，空字段沿用原曲信息', () => {
    const song = { id: 12, name: '原曲', ar: [{ name: '甲' }], al: { name: '原专辑' } };
    expect(mapNeteaseTrack({ ...song, pc: { sn: '录音', ar: '乙', alb: '自制' } })).toMatchObject({
      id: '12', cloudSongId: '12', title: '录音', artists: ['乙'], album: '自制'
    });
    expect(mapNeteaseTrack({ ...song, pc: { sn: ' ', ar: '', alb: null } })).toMatchObject({
      title: '原曲', artists: ['甲'], album: '原专辑'
    });
  });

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

  it('从 ar/artists 与 al/album 提取 artistIds 与 albumId 并过滤无效 0 ID', () => {
    const trackFromAr = mapNeteaseTrack({
      id: 186016,
      name: '晴天',
      ar: [
        { id: 6452, name: '周杰伦' },
        { id: 0, name: '伴唱' },
        { id: 2116, name: '合唱' }
      ],
      al: { id: 18907, name: '叶惠美', picUrl: 'http://p1.music.126.net/cover.jpg' },
      dt: 269000
    });
    expect(trackFromAr.artistIds).toEqual(['6452', '2116']);
    expect(trackFromAr.albumId).toBe('18907');

    const trackFromArtists = mapNeteaseTrack({
      id: 5566,
      name: 'Modern Loneliness',
      artists: [{ id: 12002248, name: 'LAUV' }],
      album: { id: 86209123, name: 'How I am Feeling' },
      duration: 252000
    });
    expect(trackFromArtists.artistIds).toEqual(['12002248']);
    expect(trackFromArtists.albumId).toBe('86209123');

    const zeroAlbum = mapNeteaseTrack({
      id: 99,
      name: '无专辑ID',
      ar: [{ id: 0, name: '未知' }],
      al: { id: 0, name: '未知' }
    });
    expect(zeroAlbum.artistIds).toBeUndefined();
    expect(zeroAlbum.albumId).toBeUndefined();
  });

  it('mapNeteaseArtist 与 mapNeteaseAlbum 正确映射字段、升级 https 封面并防御畸形输入', () => {
    const artist = mapNeteaseArtist({
      id: 6452,
      name: '周杰伦',
      picUrl: 'http://p1.music.126.net/jay.jpg',
      alias: ['Jay Chou'],
      albumSize: 38,
      musicSize: 520
    });
    expect(artist).toEqual({
      uid: 'netease:6452',
      id: '6452',
      provider: 'netease',
      name: '周杰伦',
      avatarUrl: 'https://p1.music.126.net/jay.jpg?param=400y400',
      alias: 'Jay Chou',
      albumCount: 38,
      musicCount: 520
    });

    const fallbackArtist = mapNeteaseArtist({
      id: 2116,
      name: '陈奕迅',
      picUrl: '',
      img1v1Url: 'http://p2.music.126.net/eason.jpg'
    });
    expect(fallbackArtist.avatarUrl).toBe('https://p2.music.126.net/eason.jpg?param=400y400');
    expect(mapNeteaseArtist(null)).toEqual({
      uid: 'netease:',
      id: '',
      provider: 'netease',
      name: '未知歌手',
      avatarUrl: ''
    });

    const album = mapNeteaseAlbum({
      id: 18907,
      name: '叶惠美',
      artist: { id: 6452, name: '周杰伦' },
      picUrl: 'http://p3.music.126.net/yhm.jpg',
      publishTime: 1059580800000,
      size: 11
    });
    expect(album).toEqual({
      uid: 'netease:18907',
      id: '18907',
      provider: 'netease',
      name: '叶惠美',
      artist: '周杰伦',
      artistId: '6452',
      coverUrl: 'https://p3.music.126.net/yhm.jpg?param=400y400',
      publishTime: 1059580800000,
      size: 11
    });

    expect(mapNeteaseAlbum(undefined)).toEqual({
      uid: 'netease:',
      id: '',
      provider: 'netease',
      name: '未知专辑',
      artist: '',
      coverUrl: ''
    });
  });
});
