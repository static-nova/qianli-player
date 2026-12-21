import { expect, it } from 'vitest';
import * as providers from '../../src/shared/providers';
import * as quality from '../../src/shared/audio-quality';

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
