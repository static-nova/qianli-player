import { expect, it } from 'vitest';
import {
  mapQQTrack, mapQQArtist, mapQQAlbum, mapQQPlaylist, mapQQSuggestions, decodeQQLyric
} from '@main/providers/qq/qq-mapper';

it('maps QQ identity, artwork, artists and preview hints without substituting song IDs', () => {
  const track = mapQQTrack({
    id: 35, mid: 'mid01', title: '晴', interval: 123, album: { mid: 'Ab12', name: '风' },
    singer: [{ mid: 'A', name: '甲' }, { mid: 'B', name: '乙' }],
    pay: { pay_play: 1 }, action: { try: 1 }
  });
  expect(track).toMatchObject({
    uid: 'qq:mid01', provider: 'qq', id: 'mid01', title: '晴', album: '风', albumId: 'Ab12',
    artists: ['甲', '乙'], artistIds: ['A', 'B'], durationMs: 123000, isPreviewOnly: true,
    playable: true, coverUrl: 'https://y.gtimg.cn/music/photo_new/T002R300x300M000Ab12.jpg'
  });
  expect(mapQQTrack({ songmid: 'old', pay: { pay_play: 1 }, action: { play: 1 } }))
    .toMatchObject({ id: 'old', isPreviewOnly: false });
  expect(mapQQTrack({ mid: 'off', action: { play: 0, try: 0 } }).playable).toBe(false);
});

it('rejects invalid IDs and malformed, non-HTTP or credentialed covers', () => {
  for (const mid of [null, {}, '../other', 'x'.repeat(200)]) {
    expect(mapQQTrack({ id: 42, mid, interval: -1, singer: [null, 1], album: { mid } }))
      .toMatchObject({ id: '', durationMs: 0, playable: false, artists: [], coverUrl: '' });
  }
  for (const logo of ['file:///test', 'javascript:alert(1)', 'https://user:pass@host/path']) {
    expect(mapQQPlaylist({ logo }).coverUrl).toBe('');
  }
});

it('maps different QQ search and user list shapes and recognizes only directory 201 as liked', () => {
  expect(mapQQPlaylist({ tid: 19, dirId: 1, dirName: '自建', logo: 'http://y.gtimg.cn/a' }, true))
    .toMatchObject({ id: '19', isLiked: false, isMine: true, name: '自建', coverUrl: 'https://y.gtimg.cn/a' });
  expect(mapQQPlaylist({ tid: '180', dirId: 201 }, true)).toMatchObject({ isLiked: true });
  expect(mapQQPlaylist({ dissid: '98', dissname: '推荐', song_count: 8 }))
    .toMatchObject({ id: '98', name: '推荐', trackCount: 8, isMine: false });
  expect(mapQQArtist({ singerMID: 'a14', singerName: '甲', pic: '//y.gtimg.cn/b' }))
    .toMatchObject({ uid: 'qq:a14', name: '甲', avatarUrl: 'https://y.gtimg.cn/b' });
  expect(mapQQAlbum({ albumMID: 'A12', albumName: '夜', singer_list: [{ mid: 'a14', name: '甲' }] }))
    .toMatchObject({ uid: 'qq:A12', name: '夜', artist: '甲', artistId: 'a14' });
});

it('normalizes suggestions and decodes only valid Base64 lyrics', () => {
  expect(mapQQSuggestions({ song: { itemlist: [{ mid: 'A', name: '夜', singer: '甲' }] } }))
    .toMatchObject({ keywords: ['夜'], songs: [{ id: 'A', name: '夜', artist: '甲' }] });
  expect(decodeQQLyric(Buffer.from('[00:01]夜').toString('base64'))).toBe('[00:01]夜');
  expect(decodeQQLyric('[00:01]夜')).toBe('[00:01]夜');
  expect(decodeQQLyric({})).toBe('');
});
