import { expect, it } from 'vitest';
import * as providers from '../../src/shared/providers';
import * as quality from '../../src/shared/audio-quality';
import * as settings from '../../src/shared/settings';

it('平台守卫排除原型键、本地曲目不支持在线写入', () => {
  expect(providers.isOnlineProviderId('constructor')).toBe(false);
  expect(providers.isProviderId('local')).toBe(true);
  expect(providers.hasProviderCapability('local', 'library.toggleLike')).toBe(false);
  expect(providers.getProvidersWithCapability('library.toggleLike')).toEqual(['netease']);
  expect(quality.getQualityFallbackOrder('netease','vivid')).toEqual(['jyeffect','lossless','exhigh','standard']);
});

it('QQ 支持读取红心，写操作禁用，特殊音质回退至最高兼容档位', () => {
  expect(providers.hasProviderCapability('qq', 'library.likedList')).toBe(true);
  expect(providers.hasProviderCapability('qq', 'library.toggleLike')).toBe(false);
  expect(quality.getQualityFallbackOrder('qq','jymaster')).toEqual(['hires','lossless','exhigh','higher','standard']);
  expect(quality.getNextCompatibleFallbackQuality('qq','exhigh')).toBe('higher');
  expect(quality.getNextCompatibleFallbackQuality('qq','standard')).toBeNull();
});

it('QQ 发现页/日推/私人雷达能力启用，独立音质工具与 activeProvider 清洗准确', () => {
  expect(providers.PROVIDER_DESCRIPTORS.qq.capabilities.discover).toMatchObject({
    home: true,
    daily: true,
    personalFm: true,
    toplist: true,
    cloudDisk: false,
    recentPlayed: false
  });
  expect(quality.getProviderQualityOptions('qq')).toHaveLength(5);
  expect(quality.getProviderQualityOptions('netease')).toHaveLength(9);
  expect(quality.clampQualityForProvider('qq', 'jymaster')).toBe('hires');
  expect(quality.clampQualityForProvider('netease', 'jymaster')).toBe('jymaster');
  expect(quality.getProviderQualityMeta('qq', 'exhigh').label).toBe('HQ 高品质');
  expect(
    quality.sanitizeProviderQualities({
      netease: 'jymaster',
      qq: 'jymaster',
      constructor: 'standard',
      other: 'exhigh'
    })
  ).toEqual({ netease: 'jymaster', qq: 'hires' });
  expect(settings.sanitizeActiveProvider('qq')).toBe('qq');
  expect(settings.sanitizeActiveProvider('invalid')).toBe('netease');
  expect(settings.sanitizeAppSettings({ activeProvider: 'qq' }).activeProvider).toBe('qq');
  expect(settings.sanitizeAppSettings({ activeProvider: 'bogus' }).activeProvider).toBe('netease');
});
