import { describe, expect, it } from 'vitest';
import { findActiveLyricIndex, getInterludeState, parseLrc } from '@shared/lyrics';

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

  it('识别前奏与长间奏阶段用于三点呼吸律动', () => {
    const lines = [
      { timeMs: 6000, text: '首句' },
      { timeMs: 20000, text: '间奏后的下一句' },
      { timeMs: 25000, text: '紧邻句' }
    ];

    expect(getInterludeState(lines, -1, 2000)).toMatchObject({ active: true, position: 'intro' });
    expect(getInterludeState(lines, -1, 5800)).toMatchObject({ active: false, position: 'none' });
    expect(getInterludeState(lines, 0, 8000)).toMatchObject({ active: false, position: 'none' });
    expect(getInterludeState(lines, 0, 12500)).toMatchObject({ active: true, position: 'gap' });
    expect(getInterludeState(lines, 0, 19500)).toMatchObject({ active: false, position: 'none' });
    expect(getInterludeState(lines, 1, 22000)).toMatchObject({ active: false, position: 'none' });
    expect(getInterludeState([], -1, 1000)).toMatchObject({ active: false, position: 'none' });
  });

  it('支持 4 位以上小数时间戳、[offset] 偏移校正与最邻近无重复译文对齐', () => {
    const lrc = [
      '[offset:+500]',
      '[00:00.00]作词：方文山',
      '[00:00.00]作曲：周杰伦',
      '[00:05.0000]Line A',
      '[00:05.2000]Line B',
      '[00:12.3456]Four digit ms'
    ].join('\n');
    const tlyric = [
      '[offset:+500]',
      '[00:00.00]翻译头',
      '[00:05.18]行 B 翻译',
      '[00:12.35]四位毫秒翻译'
    ].join('\n');

    const lines = parseLrc(lrc, tlyric);
    expect(lines).toEqual([
      { timeMs: 0, text: '作词：方文山', translation: '翻译头' },
      { timeMs: 0, text: '作曲：周杰伦' },
      { timeMs: 4500, text: 'Line A' },
      { timeMs: 4700, text: 'Line B', translation: '行 B 翻译' },
      { timeMs: 11845, text: 'Four digit ms', translation: '四位毫秒翻译' }
    ]);
  });

  it('支持无时间戳纯文本歌词兜底并在并列时间戳时回溯至首行', () => {
    const plain = parseLrc('[ti:纯音乐]\n{"t":0,"c":[{"tx":"纯音乐"}]}\n纯音乐，请欣赏');
    expect(plain).toEqual([{ timeMs: 0, text: '纯音乐，请欣赏' }]);

    const duet = [
      { timeMs: 10_000, text: '男：第一句' },
      { timeMs: 10_000, text: '女：第一句' },
      { timeMs: 15_000, text: '合：第二句' }
    ];
    expect(findActiveLyricIndex(duet, 10_500)).toBe(0);
    expect(findActiveLyricIndex(duet, 15_000)).toBe(2);
  });

  it('同时对齐原文、翻译与 romalrc 罗马音歌词', () => {
    const lrc = '[00:02.00]夢灯籠\n[00:08.50]もう少しだけ';
    const tlyric = '[00:02.00]梦灯笼\n[00:08.52]只要再多一点点';
    const romalrc = '[00:02.01]yume tourou\n[00:08.48]mou sukoshi dake';
    const lines = parseLrc(lrc, tlyric, romalrc);
    expect(lines).toEqual([
      {
        timeMs: 2000,
        text: '夢灯籠',
        translation: '梦灯笼',
        romanization: 'yume tourou'
      },
      {
        timeMs: 8500,
        text: 'もう少しだけ',
        translation: '只要再多一点点',
        romanization: 'mou sukoshi dake'
      }
    ]);
  });
});
