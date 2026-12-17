export type AppShortcutAction =
  | 'open-search'
  | 'close-overlay'
  | 'toggle-play'
  | 'seek-forward'
  | 'seek-backward'
  | 'volume-up'
  | 'volume-down'
  | 'toggle-mute'
  | 'toggle-lyrics';

export type ShortcutKeyboardEventLike = Pick<
  KeyboardEvent,
  'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'target'
> & {
  repeat?: boolean;
};

interface ElementTargetLike {
  tagName?: unknown;
  isContentEditable?: unknown;
  contentEditable?: unknown;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const INTERACTIVE_SPACE_TAGS = new Set(['BUTTON', 'A']);
const INTERACTIVE_SPACE_ROLES = new Set([
  'button',
  'link',
  'switch',
  'menuitem',
  'checkbox',
  'radio',
  'tab'
]);

/** 判断键盘事件目标是否为文本输入或可编辑区域，防止输入时误触发单键播控快捷键。 */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as ElementTargetLike;

  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (EDITABLE_TAGS.has(tag)) return true;

  if (el.isContentEditable === true) return true;
  if (
    typeof el.contentEditable === 'string' &&
    (el.contentEditable === 'true' ||
      el.contentEditable === '' ||
      el.contentEditable === 'plaintext-only')
  ) {
    return true;
  }

  if (typeof el.closest === 'function') {
    if (
      el.closest(
        'input, textarea, select, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'
      )
    ) {
      return true;
    }
  }

  return false;
}

function isInteractiveSpaceTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as ElementTargetLike;

  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (INTERACTIVE_SPACE_TAGS.has(tag)) return true;

  if (typeof el.getAttribute === 'function') {
    const role = el.getAttribute('role')?.toLowerCase();
    if (role && INTERACTIVE_SPACE_ROLES.has(role)) return true;
  }

  if (typeof el.closest === 'function') {
    if (el.closest('button, a, [role="button"], [role="switch"], [role="menuitem"]')) {
      return true;
    }
  }

  return false;
}

/** 将全局 keydown 事件解析为应用内快捷键意图；未命中或应交由原生控件处理时返回 null。 */
export function resolveAppShortcutAction(e: ShortcutKeyboardEventLike): AppShortcutAction | null {
  const keyLower = typeof e.key === 'string' ? e.key.toLowerCase() : '';
  const code = typeof e.code === 'string' ? e.code : '';
  const isRepeat = Boolean(e.repeat);

  // Ctrl/Meta + K 在输入框内也放行，用于快速跳转并聚焦搜索（长按重复忽略）
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (keyLower === 'k' || code === 'KeyK')) {
    return isRepeat ? null : 'open-search';
  }

  // Escape 在输入框内也放行（长按重复忽略，防止瞬间级联关闭多层浮层）
  if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'Escape' || code === 'Escape')) {
    return isRepeat ? null : 'close-overlay';
  }

  // 输入框/编辑区内禁止触发任何单键播控或歌词快捷键
  if (isEditableEventTarget(e.target)) {
    return null;
  }

  // 含修饰键时不误触发单键快捷键
  if (e.ctrlKey || e.metaKey || e.altKey) {
    return null;
  }

  if (code === 'Space' || e.key === ' ' || e.key === 'Spacebar') {
    if (isRepeat || isInteractiveSpaceTarget(e.target)) {
      return null;
    }
    return 'toggle-play';
  }

  if (e.key === 'ArrowRight' || code === 'ArrowRight') return 'seek-forward';
  if (e.key === 'ArrowLeft' || code === 'ArrowLeft') return 'seek-backward';
  if (e.key === 'ArrowUp' || code === 'ArrowUp') return 'volume-up';
  if (e.key === 'ArrowDown' || code === 'ArrowDown') return 'volume-down';
  if (code === 'KeyM' || keyLower === 'm') return isRepeat ? null : 'toggle-mute';
  if (code === 'KeyL' || keyLower === 'l') return isRepeat ? null : 'toggle-lyrics';

  return null;
}
