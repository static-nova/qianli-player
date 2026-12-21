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

  it('忽略非网易云音乐链接（如汽水音乐或其他网站）', () => {
    expect(detectShareTarget('看看这首歌 https://qishui.douyin.com/s/ik9x8aQ2/')).toBeNull();
    expect(detectShareTarget('https://music.douyin.com/qishui/share/track?track_id=7123456789')).toBeNull();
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

  it('支持路径式单曲/歌单链接、去除尾部标点、自动升级 http 短链并拒绝自定义端口', () => {
    expect(detectShareTarget('https://music.163.com/song/186016/')).toEqual({
      provider: 'netease',
      kind: 'track',
      id: '186016',
      url: 'https://music.163.com/song/186016/'
    });
    expect(detectShareTarget('https://y.music.163.com/m/song/186016/?userid=999')).toEqual({
      provider: 'netease',
      kind: 'track',
      id: '186016',
      url: 'https://y.music.163.com/m/song/186016/?userid=999'
    });
    expect(detectShareTarget('https://music.163.com/playlist/24381616')).toEqual({
      provider: 'netease',
      kind: 'playlist',
      id: '24381616',
      url: 'https://music.163.com/playlist/24381616'
    });
    expect(detectShareTarget('分享 (http://163cn.tv/abc123), 快听!')).toEqual({
      provider: 'netease',
      kind: 'shortlink',
      url: 'https://163cn.tv/abc123'
    });
    expect(detectShareTarget('https://163cn.tv/abc123@网易云音乐')).toEqual({
      provider: 'netease',
      kind: 'shortlink',
      url: 'https://163cn.tv/abc123'
    });
    expect(detectShareTarget('https://163cn.tv:8443/abc123')).toBeNull();
    expect(detectShareTarget('https://music.163.com:8080/#/song?id=186016')).toBeNull();
  });
});

it('QQ 音乐分享地址限定主机、路径与实体 ID', () => {
  expect(detectShareTarget('听 https://y.qq.com/n/ryqq/songDetail/00aBC01?from=share')).toMatchObject({provider:'qq',kind:'track',id:'00aBC01'});
  expect(detectShareTarget('https://y.qq.com/n/ryqq/playlist/7788')).toMatchObject({provider:'qq',kind:'playlist',id:'7788'});
  expect(detectShareTarget('https://i.y.qq.com/v8/playsong.html?songmid=ab01')).toMatchObject({provider:'qq',kind:'track',id:'ab01'});
  expect(detectShareTarget('http://c6.y.qq.com/base/fcgi-bin/u?x=42')).toMatchObject({provider:'qq',kind:'shortlink',url:'https://c6.y.qq.com/base/fcgi-bin/u?x=42'});
  for (const url of ['https://y.qq.com.evil.test/n/ryqq/playlist/42','https://y.qq.com/n/ryqq/playlist/42extra','https://u:p@c6.y.qq.com/u']) expect(detectShareTarget(url)).toBeNull();
});
