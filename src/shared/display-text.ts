/** 托盘与桌面歌词展示副本的共享长度限制（不影响源曲目与歌词数据）。 */
export const DISPLAY_TEXT_LIMITS = {
  trayTitle: 200,
  trayArtist: 200,
  desktopLyricsTitle: 300,
  desktopLyricsArtist: 300,
  desktopLyricsLine: 500,
  desktopLyricsWordText: 64,
  desktopLyricsMaxWords: 200
} as const;

const ELLIPSIS = '…';
const segmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

/**
 * 按字素簇边界截断文本，保证返回结果的 UTF-16 代码单元长度不超过 maxLength，
 * 避免拆断代理对或 ZWJ 组合表情。
 */
export function truncateDisplayText(input: string, maxLength: number): string {
  if (maxLength <= 0) return '';
  if (input.length <= maxLength) return input;
  if (maxLength === 1) return ELLIPSIS;

  const budget = maxLength - ELLIPSIS.length;
  let result = '';
  if (segmenter) {
    for (const part of segmenter.segment(input)) {
      const seg = part.segment;
      if (result.length + seg.length > budget) break;
      result += seg;
    }
  } else {
    for (const ch of Array.from(input)) {
      if (result.length + ch.length > budget) break;
      result += ch;
    }
  }

  return `${result}${ELLIPSIS}`;
}
