import { describe, expect, it } from 'vitest';
import {
  preparePlaybackLyrics,
  findActiveLyricIndex,
  getInterludeState,
  parseLrc,
  parseLyricsBundle,
  parseYrc
} from '@shared/lyrics';

describe('preparePlaybackLyrics', () => {
  it('逐行歌词依次扫过中英文与组合字符，保留原文和翻译', () => {
    const raw = [{ timeMs: 1000, text: "你 don't 👩‍🚀", translation: '译文' }, { timeMs: 4500, text: '尾声' }];
    const [first, last] = preparePlaybackLyrics(raw, 5500);
    expect(first.translation).toBe('译文');
    expect(first.words?.map(w => w.text).join('')).toBe(raw[0].text);
    expect(first.words?.map(w => w.text)).toEqual(['你 ', "don't ", '👩‍🚀']);
    let time = 1000;
    for (const word of first.words!) {
      expect(word.startMs).toBe(time);
      time += word.durationMs;
    }
    expect(time).toBe(4500);
    expect(last.endMs).toBe(5500);
    expect(raw[0]).not.toHaveProperty('words');
  });

  it('保留精确时间，跳过同时间戳并在间奏前完成', () => {
    const exact = parseYrc('[16000,800](16000,800,0)唱')[0];
    const lines = preparePlaybackLyrics([...parseLrc('[00:01]甲\n[00:01]乙'), exact], 20000);
    expect(lines[0].endMs).toBe(5500);
    expect(lines[2]).toBe(exact);
  });

  it('纯文本按曲长分配，避免停在首句', () => {
    const lines = preparePlaybackLyrics(parseLrc('你好\n世界'), 8000);
    expect(lines.map(line => line.timeMs)).toEqual([0, 4000]);
    expect(lines[1].endMs).toBe(8000);
  });
});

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

describe('parseYrc', () => {
  it('解析标准网易云 YRC 逐字行，计算 endMs/words/text，忽略 JSON 元数据与空行并按 timeMs 排序', () => {
    const raw = [
      '{"t":0,"c":[{"tx":"作词: "},{"tx":"方文山"}]}',
      '',
      '[12000,2500](12000,500,0)晴(12500,800,0)天(13300,1200,0)好',
      '[5000,3000](5000,600,0)Hello (5600,700,0)(oh) (6300,1700,0)world'
    ].join('\n');

    const lines = parseYrc(raw);
    expect(lines).toEqual([
      {
        timeMs: 5000,
        endMs: 8000,
        text: 'Hello (oh) world',
        words: [
          { startMs: 5000, durationMs: 600, text: 'Hello ' },
          { startMs: 5600, durationMs: 700, text: '(oh) ' },
          { startMs: 6300, durationMs: 1700, text: 'world' }
        ]
      },
      {
        timeMs: 12000,
        endMs: 14500,
        text: '晴天好',
        words: [
          { startMs: 12000, durationMs: 500, text: '晴' },
          { startMs: 12500, durationMs: 800, text: '天' },
          { startMs: 13300, durationMs: 1200, text: '好' }
        ]
      }
    ]);
  });

  it('兼容相对词偏移与绝对词时间戳（含首词略早于行首时的绝对判定）', () => {
    const raw = [
      // 相对偏移：lineStartMs > 0 且整行所有词首参均 < lineStartMs
      '[10000,2000](0,400,0)微(400,600,0)风(1000,1000,0)吹',
      // 绝对时间戳：首词略早于 lineStartMs，但后续词 >= lineStartMs，不应误判为相对偏移
      '[20000,2000](19980,500,0)夜(20480,700,0)空'
    ].join('\n');

    const lines = parseYrc(raw);
    expect(lines).toEqual([
      {
        timeMs: 10000,
        endMs: 12000,
        text: '微风吹',
        words: [
          { startMs: 10000, durationMs: 400, text: '微' },
          { startMs: 10400, durationMs: 600, text: '风' },
          { startMs: 11000, durationMs: 1000, text: '吹' }
        ]
      },
      {
        timeMs: 20000,
        endMs: 22000,
        text: '夜空',
        words: [
          { startMs: 19980, durationMs: 500, text: '夜' },
          { startMs: 20480, durationMs: 700, text: '空' }
        ]
      }
    ]);
  });

  it('无有效逐字行或输入标准 LRC 时返回空数组', () => {
    expect(parseYrc('')).toEqual([]);
    expect(parseYrc('{"t":0,"c":[{"tx":"纯音乐"}]}')).toEqual([]);
    expect(parseYrc('[00:05.00]普通歌词')).toEqual([]);
  });
});

describe('parseLyricsBundle', () => {
  it('优先使用 yrc 并对齐 ytlrc/yromalrc（缺失时回退 tlyric/romalrc），保留 words 与 endMs', () => {
    const yrc = '[2000,1800](2000,900,0)夢(2900,900,0)灯籠\n[8500,2000](8500,1000,0)少し(9500,1000,0)だけ';
    const ytlrc = '[00:02.00]梦灯笼（逐字译）\n[00:08.50]只要再一点（逐字译）';
    const tlyric = '[00:02.00]梦灯笼（普通译）\n[00:08.50]只要再一点（普通译）';
    const romalrc = '[00:02.02]yume tourou\n[00:08.48]sukoshi dake';

    const withYtlrc = parseLyricsBundle({ yrc, lrc: '[00:02.00]fallback', ytlrc, tlyric, romalrc });
    expect(withYtlrc).toEqual([
      {
        timeMs: 2000,
        endMs: 3800,
        text: '夢灯籠',
        words: [
          { startMs: 2000, durationMs: 900, text: '夢' },
          { startMs: 2900, durationMs: 900, text: '灯籠' }
        ],
        translation: '梦灯笼（逐字译）',
        romanization: 'yume tourou'
      },
      {
        timeMs: 8500,
        endMs: 10500,
        text: '少しだけ',
        words: [
          { startMs: 8500, durationMs: 1000, text: '少し' },
          { startMs: 9500, durationMs: 1000, text: 'だけ' }
        ],
        translation: '只要再一点（逐字译）',
        romanization: 'sukoshi dake'
      }
    ]);

    const fallbackAux = parseLyricsBundle({ yrc, tlyric, romalrc });
    expect(fallbackAux[0].translation).toBe('梦灯笼（普通译）');
    expect(fallbackAux[0].romanization).toBe('yume tourou');
    expect(fallbackAux[0].words).toHaveLength(2);
  });

  it('yrc 为空或无有效逐字行时无缝回退到 lrc/tlyric/romalrc', () => {
    const lines = parseLyricsBundle({
      yrc: '{"t":0,"c":[{"tx":"仅元数据"}]}',
      lrc: '[00:05.00]Hello\n[00:10.00]World',
      tlyric: '[00:05.00]你好\n[00:10.00]世界',
      romalrc: '[00:05.00]he lo'
    });
    expect(lines).toEqual([
      { timeMs: 5000, text: 'Hello', translation: '你好', romanization: 'he lo' },
      { timeMs: 10000, text: 'World', translation: '世界' }
    ]);
  });
});

it('QRC 绝对和相对时间、实体、译文及回退', () => {
  const lines = parseLyricsBundle({
    qrc: '[1000,2000]我(0,1200)&amp;你(1200,800)\n[3200,700]好(3200,700)',
    tlyric: '[00:01.00]We'
  });
  expect(lines[0]).toEqual({timeMs:1000,endMs:3000,text:'我&你',translation:'We',words:[
    {startMs:1000,durationMs:1200,text:'我'}, {startMs:2200,durationMs:800,text:'&你'}
  ]});
  expect(lines[1].words?.[0].startMs).toBe(3200);
  expect(parseLyricsBundle({qrc:'invalid', lrc:'[00:03]正常'})).toEqual([{timeMs:3000,text:'正常'}]);
});

it('解包 XML 格式 QRC 并解码 LRC 实体，忽略 QQ 空译文占位 //', () => {
  const qrcLines = parseLyricsBundle({
    qrc: '<Lyric_1 LyricType="1" LyricContent="[1000,500]I&apos;m(1000,500)&#10;[2000,500]A&amp;B(2000,500)"/>',
    tlyric: '[00:01.00]我是&quot;你&quot;\n[00:02.00]//'
  });
  expect(qrcLines).toEqual([
    { timeMs: 1000, endMs: 1500, text: "I'm", translation: '我是"你"', words: [{ startMs: 1000, durationMs: 500, text: "I'm" }] },
    { timeMs: 2000, endMs: 2500, text: 'A&B', words: [{ startMs: 2000, durationMs: 500, text: 'A&B' }] }
  ]);

  const lrcLines = parseLrc('[00:01.00]It&#39;s &amp; me\n[00:02.00]Next', '[00:01.00]&quot;它&quot;与我\n[00:02.00]//');
  expect(lrcLines).toEqual([
    { timeMs: 1000, text: "It's & me", translation: '"它"与我' },
    { timeMs: 2000, text: 'Next' }
  ]);
});
