import { describe, expect, it } from 'vitest';
import {
  extractQishuiSeoStreamAndLyrics,
  mapQishuiPlaylist,
  mapQishuiTrack
} from '@main/providers/qishui/qishui-mapper';

describe('qishui-mapper', () => {
  it('将汽水 Luna 曲目结构映射为 UnifiedTrack', () => {
    const track = mapQishuiTrack({
      id: '7291827361',
      name: '午夜便利店的微光',
      artists: [{ name: '橘子海' }],
      album: {
        name: '浪潮上岸',
        url_cover: { urls: ['https://p3.douyinpic.com/cover~tplv.jpeg'] }
      },
      duration: 234000,
      only_vip_playable: false
    });
    expect(track).toEqual({
      uid: 'qishui:7291827361',
      id: '7291827361',
      provider: 'qishui',
      title: '午夜便利店的微光',
      artists: ['橘子海'],
      album: '浪潮上岸',
      coverUrl: 'https://p3.douyinpic.com/cover~tplv.jpeg',
      durationMs: 234000,
      isPreviewOnly: false,
      playable: true
    });
  });

  it('从汽水 H5 seo_track 响应中提取音频地址与歌词', () => {
    const parsed = extractQishuiSeoStreamAndLyrics({
      track: {
        id: '7291827361',
        name: '海风与合成器',
        duration: 218000,
        preview: { duration: 30000 }
      },
      track_player: {
        url_player_info: 'https://v1.douyinvod.com/audio.m4a',
        expire_time: 1999999999
      },
      lyric: {
        content: '[00:05.00]晚风吹过海岸线'
      }
    });
    expect(parsed.streamUrl).toBe('https://v1.douyinvod.com/audio.m4a');
    expect(parsed.lyrics).toEqual([{ timeMs: 5000, text: '晚风吹过海岸线' }]);
  });

  it('映射汽水歌单并识别我喜欢标识', () => {
    const pl = mapQishuiPlaylist(
      {
        id: 'pl-01',
        title: '我喜欢的音乐',
        desc: '自动同步',
        count_tracks: 112,
        is_default: true,
        url_cover: { urls: ['https://p3.douyinpic.com/pl.jpeg'] }
      },
      0
    );
    expect(pl.uid).toBe('qishui:pl-01');
    expect(pl.isLiked).toBe(true);
    expect(pl.trackCount).toBe(112);
  });
});
