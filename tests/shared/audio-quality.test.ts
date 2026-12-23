import { expect, it } from 'vitest';
import { getAudioQualityMeta, QQ_QUALITIES, resolveQualityPreferences } from '@shared/audio-quality';

it('uses QQ labels without changing default labels', () => {
  expect(QQ_QUALITIES.map(q => getAudioQualityMeta(q, 'qq').label)).toEqual([
    'Hi-Res 品质', 'SQ 无损', 'HQ 高品质', '标准 MP3 (128k)', '流畅 M4A (96k)'
  ]);
  expect(getAudioQualityMeta('higher').label).toBe('较高音质');
  expect(getAudioQualityMeta('higher', 'netease')).toEqual(getAudioQualityMeta('higher'));
});

it('fills missing platforms from legacy quality or the default', () => {
  expect(resolveQualityPreferences(undefined)).toEqual({ netease: 'exhigh', qq: 'exhigh' });
  expect(resolveQualityPreferences({ qq: 'higher' }, 'jymaster')).toEqual({ netease: 'jymaster', qq: 'higher' });
});
