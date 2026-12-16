import { describe, expect, it } from 'vitest';
import { findActiveLyricIndex, parseLrc } from '@shared/lyrics';

describe('parseLrc', () => {
  it('解析标准 LRC、多时间戳合并行与 2/3 位毫秒', () => {
    const raw = `
[ti:测试曲目]
[00:01.50]第一句
[00:10.250][00:25.00]副歌重复句
[00:15.00]
`;
    const lines = parseLrc(raw);
    expect(lines).toEqual([
      { timeMs: 1500, text: '第一句' },
      { timeMs: 10250, text: '副歌重复句' },
      { timeMs: 25000, text: '副歌重复句' }
    ]);
  });

  it('按时间戳对齐并合并翻译歌词', () => {
    const lrc = '[00:05.00]Hello world\n[00:12.30]Under acrylic sky';
    const tlyric = '[00:05.00]你好世界\n[00:12.32]在亚克力天空下';
    const lines = parseLrc(lrc, tlyric);
    expect(lines).toEqual([
      { timeMs: 5000, text: 'Hello world', translation: '你好世界' },
      { timeMs: 12300, text: 'Under acrylic sky', translation: '在亚克力天空下' }
    ]);
  });

  it('空歌词输入返回空数组', () => {
    expect(parseLrc('')).toEqual([]);
    expect(parseLrc('   \n  ')).toEqual([]);
  });

  it('二分定位当前时间对应的歌词索引', () => {
    const lines = [
      { timeMs: 2000, text: 'A' },
      { timeMs: 6000, text: 'B' },
      { timeMs: 12000, text: 'C' }
    ];
    expect(findActiveLyricIndex(lines, 1000)).toBe(-1);
    expect(findActiveLyricIndex(lines, 2000)).toBe(0);
    expect(findActiveLyricIndex(lines, 11999)).toBe(1);
    expect(findActiveLyricIndex(lines, 15000)).toBe(2);
    expect(findActiveLyricIndex([], 5000)).toBe(-1);
  });
});
