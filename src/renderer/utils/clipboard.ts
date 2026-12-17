/**
 * 将文本写入系统剪贴板：
 * 优先使用 Async Clipboard API；若在 Electron 严格权限策略下被拒（NotAllowedError）或不可用，
 * 自动降级至离屏 <textarea> + document.execCommand('copy')，并在 finally 中安全清理临时节点。
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Electron 严格权限基线下 writeText 可能抛 NotAllowedError，降级至 execCommand 复制
  }

  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  let textarea: HTMLTextAreaElement | null = null;
  let appended = false;
  try {
    textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute?.('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    appended = true;
    textarea.focus?.({ preventScroll: true });
    textarea.select();
    return Boolean(document.execCommand('copy'));
  } catch {
    return false;
  } finally {
    if (textarea && appended) {
      try {
        if (textarea.parentNode) {
          textarea.parentNode.removeChild(textarea);
        } else {
          document.body.removeChild(textarea);
        }
      } catch {
        // 节点已被移除时忽略
      }
    }
  }
}
