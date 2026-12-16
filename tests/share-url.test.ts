import { describe, expect, it } from 'vitest';
import { detectShareTarget } from '@shared/share-url';

describe('detectShareTarget', () => {
  it('识别网易云单曲与歌单链接', () => {
    expect(detectShareTarget('https://music.163.com/#/song?id=186016')).toEqual({
      provider: 'netease',
      kind: 'track',
      id: '186016',
      url: 'https://music.163.com/#/song?id=186016'
    });
    expect(detectShareTarget('分享歌单 https://y.music.163.com/m/playlist?id=24381616 快听')).toEqual({
      provider: 'netease',
      kind: 'playlist',
      id: '24381616',
      url: 'https://y.music.163.com/m/playlist?id=24381616'
    });
  });

  it('识别网易云短链', () => {
    expect(detectShareTarget('分享给你 https://163cn.tv/abc123')).toEqual({
      provider: 'netease',
      kind: 'shortlink',
      url: 'https://163cn.tv/abc123'
    });
  });

  it('识别汽水短链与标准分享页链接', () => {
    expect(detectShareTarget('看看这首歌 https://qishui.douyin.com/s/ik9x8aQ2/')).toEqual({
      provider: 'qishui',
      kind: 'shortlink',
      url: 'https://qishui.douyin.com/s/ik9x8aQ2/'
    });
    expect(detectShareTarget('https://music.douyin.com/qishui/share/track?track_id=7123456789')).toEqual({
      provider: 'qishui',
      kind: 'track',
      id: '7123456789',
      url: 'https://music.douyin.com/qishui/share/track?track_id=7123456789'
    });
    expect(detectShareTarget('https://music.douyin.com/qishui/share/playlist?playlist_id=987654321')).toEqual({
      provider: 'qishui',
      kind: 'playlist',
      id: '987654321',
      url: 'https://music.douyin.com/qishui/share/playlist?playlist_id=987654321'
    });
  });

  it('普通搜索关键词与非音乐链接返回 null', () => {
    expect(detectShareTarget('晴天 周杰伦')).toBeNull();
    expect(detectShareTarget('https://example.com/song?id=123')).toBeNull();
  });

  it('锚定 id= 参数且在紧邻中文字符边界处正确截断 URL', () => {
    expect(detectShareTarget('https://music.163.com/#/song?userid=999&id=186016')).toEqual({
      provider: 'netease',
      kind: 'track',
      id: '186016',
      url: 'https://music.163.com/#/song?userid=999&id=186016'
    });
    expect(detectShareTarget('https://music.163.com/#/playlist?userid=999&id=24381616')).toEqual({
      provider: 'netease',
      kind: 'playlist',
      id: '24381616',
      url: 'https://music.163.com/#/playlist?userid=999&id=24381616'
    });
    expect(detectShareTarget('听歌https://163cn.tv/abc123快听')).toEqual({
      provider: 'netease',
      kind: 'shortlink',
      url: 'https://163cn.tv/abc123'
    });
  });
});
