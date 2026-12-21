import { describe, expect, it } from 'vitest';
import {
  isEditableEventTarget,
  resolveAppShortcutAction,
  type ShortcutKeyboardEventLike
} from '@renderer/utils/keyboard-shortcuts';

function makeEvent(
  overrides: Partial<ShortcutKeyboardEventLike> = {}
): ShortcutKeyboardEventLike {
  return {
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    ...overrides
  };
}

function makeFakeTarget(opts: {
  tagName?: string;
  isContentEditable?: boolean;
  role?: string | null;
  closestMatch?: string[];
} = {}): EventTarget {
  const closestSet = new Set(opts.closestMatch ?? []);
  return {
    tagName: opts.tagName ?? 'DIV',
    isContentEditable: opts.isContentEditable ?? false,
    getAttribute: (name: string) => (name === 'role' ? (opts.role ?? null) : null),
    closest: (selector: string) => {
      for (const token of closestSet) {
        if (selector.includes(token)) {
          return {};
        }
      }
      return null;
    }
  } as unknown as EventTarget;
}

describe('isEditableEventTarget', () => {
  it('detects INPUT, TEXTAREA, SELECT, and contentEditable targets', () => {
    expect(isEditableEventTarget(null)).toBe(false);
    expect(isEditableEventTarget(makeFakeTarget({ tagName: 'DIV' }))).toBe(false);
    expect(isEditableEventTarget(makeFakeTarget({ tagName: 'BODY' }))).toBe(false);
    expect(isEditableEventTarget(makeFakeTarget({ tagName: 'BUTTON' }))).toBe(false);
    expect(isEditableEventTarget(makeFakeTarget({ tagName: 'A' }))).toBe(false);

    expect(isEditableEventTarget(makeFakeTarget({ tagName: 'INPUT' }))).toBe(true);
    expect(isEditableEventTarget(makeFakeTarget({ tagName: 'input' }))).toBe(true);
    expect(isEditableEventTarget(makeFakeTarget({ tagName: 'TEXTAREA' }))).toBe(true);
    expect(isEditableEventTarget(makeFakeTarget({ tagName: 'SELECT' }))).toBe(true);
    expect(isEditableEventTarget(makeFakeTarget({ tagName: 'DIV', isContentEditable: true }))).toBe(true);
    expect(
      isEditableEventTarget(makeFakeTarget({ tagName: 'SPAN', closestMatch: ['contenteditable'] }))
    ).toBe(true);
  });
});

describe('resolveAppShortcutAction', () => {
  it('maps all 9 app-level shortcuts on non-editable targets', () => {
    const bodyTarget = makeFakeTarget({ tagName: 'BODY' });

    expect(
      resolveAppShortcutAction(makeEvent({ key: 'k', code: 'KeyK', ctrlKey: true, target: bodyTarget }))
    ).toBe('open-search');
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'K', code: 'KeyK', metaKey: true, target: bodyTarget }))
    ).toBe('open-search');
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'Escape', code: 'Escape', target: bodyTarget }))
    ).toBe('close-overlay');
    expect(
      resolveAppShortcutAction(makeEvent({ key: ' ', code: 'Space', target: bodyTarget }))
    ).toBe('toggle-play');
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'ArrowRight', code: 'ArrowRight', target: bodyTarget }))
    ).toBe('seek-forward');
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'ArrowLeft', code: 'ArrowLeft', target: bodyTarget }))
    ).toBe('seek-backward');
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'ArrowUp', code: 'ArrowUp', target: bodyTarget }))
    ).toBe('volume-up');
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'ArrowDown', code: 'ArrowDown', target: bodyTarget }))
    ).toBe('volume-down');
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'm', code: 'KeyM', target: bodyTarget }))
    ).toBe('toggle-mute');
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'M', code: 'KeyM', target: bodyTarget }))
    ).toBe('toggle-mute');
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'l', code: 'KeyL', target: bodyTarget }))
    ).toBe('toggle-lyrics');
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'L', code: 'KeyL', target: bodyTarget }))
    ).toBe('toggle-lyrics');
  });

  it('blocks playback/lyric single-key shortcuts inside INPUT/TEXTAREA/SELECT/contentEditable while allowing Ctrl+K and Escape', () => {
    const editableTargets = [
      makeFakeTarget({ tagName: 'INPUT' }),
      makeFakeTarget({ tagName: 'TEXTAREA' }),
      makeFakeTarget({ tagName: 'SELECT' }),
      makeFakeTarget({ tagName: 'DIV', isContentEditable: true })
    ];

    const blockedEvents: Array<Partial<ShortcutKeyboardEventLike>> = [
      { key: ' ', code: 'Space' },
      { key: 'ArrowRight', code: 'ArrowRight' },
      { key: 'ArrowLeft', code: 'ArrowLeft' },
      { key: 'ArrowUp', code: 'ArrowUp' },
      { key: 'ArrowDown', code: 'ArrowDown' },
      { key: 'm', code: 'KeyM' },
      { key: 'l', code: 'KeyL' }
    ];

    for (const target of editableTargets) {
      for (const evt of blockedEvents) {
        expect(resolveAppShortcutAction(makeEvent({ ...evt, target }))).toBeNull();
      }
      expect(
        resolveAppShortcutAction(makeEvent({ key: 'k', code: 'KeyK', ctrlKey: true, target }))
      ).toBe('open-search');
      expect(
        resolveAppShortcutAction(makeEvent({ key: 'k', code: 'KeyK', metaKey: true, target }))
      ).toBe('open-search');
      expect(
        resolveAppShortcutAction(makeEvent({ key: 'Escape', code: 'Escape', target }))
      ).toBe('close-overlay');
    }
  });

  it('does not hijack Space when focus is on BUTTON, A, or role="button"', () => {
    const buttonTarget = makeFakeTarget({ tagName: 'BUTTON' });
    const linkTarget = makeFakeTarget({ tagName: 'A' });
    const roleButtonTarget = makeFakeTarget({ tagName: 'DIV', role: 'button' });
    const childInsideButton = makeFakeTarget({ tagName: 'SPAN', closestMatch: ['button'] });

    expect(resolveAppShortcutAction(makeEvent({ key: ' ', code: 'Space', target: buttonTarget }))).toBeNull();
    expect(resolveAppShortcutAction(makeEvent({ key: ' ', code: 'Space', target: linkTarget }))).toBeNull();
    expect(resolveAppShortcutAction(makeEvent({ key: ' ', code: 'Space', target: roleButtonTarget }))).toBeNull();
    expect(resolveAppShortcutAction(makeEvent({ key: ' ', code: 'Space', target: childInsideButton }))).toBeNull();

    // 焦点在按钮上时，非 Space 快捷键依然可用
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'm', code: 'KeyM', target: buttonTarget }))
    ).toBe('toggle-mute');
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'l', code: 'KeyL', target: buttonTarget }))
    ).toBe('toggle-lyrics');
  });

  it('ignores single-key shortcuts when Ctrl, Meta, or Alt modifiers are pressed', () => {
    const bodyTarget = makeFakeTarget({ tagName: 'BODY' });

    expect(
      resolveAppShortcutAction(makeEvent({ key: ' ', code: 'Space', ctrlKey: true, target: bodyTarget }))
    ).toBeNull();
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'ArrowRight', code: 'ArrowRight', altKey: true, target: bodyTarget }))
    ).toBeNull();
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'ArrowLeft', code: 'ArrowLeft', ctrlKey: true, target: bodyTarget }))
    ).toBeNull();
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'ArrowUp', code: 'ArrowUp', metaKey: true, target: bodyTarget }))
    ).toBeNull();
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'm', code: 'KeyM', ctrlKey: true, target: bodyTarget }))
    ).toBeNull();
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'l', code: 'KeyL', altKey: true, target: bodyTarget }))
    ).toBeNull();
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'l', code: 'KeyL', metaKey: true, target: bodyTarget }))
    ).toBeNull();
    expect(
      resolveAppShortcutAction(
        makeEvent({ key: 'k', code: 'KeyK', ctrlKey: true, altKey: true, target: bodyTarget })
      )
    ).toBeNull();
  });

  it('ignores repeated keydown for discrete actions while allowing continuous seek/volume actions', () => {
    const bodyTarget = makeFakeTarget({ tagName: 'BODY' });

    // 非连续动作长按重复（repeat: true）必须被忽略，防止播控抖动、闪烁或 Escape 级联关闭多层浮层
    expect(
      resolveAppShortcutAction(makeEvent({ key: ' ', code: 'Space', repeat: true, target: bodyTarget }))
    ).toBeNull();
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'm', code: 'KeyM', repeat: true, target: bodyTarget }))
    ).toBeNull();
    expect(
      resolveAppShortcutAction(makeEvent({ key: 'l', code: 'KeyL', repeat: true, target: bodyTarget }))
    ).toBeNull();
    expect(
      resolveAppShortcutAction(
        makeEvent({ key: 'k', code: 'KeyK', ctrlKey: true, repeat: true, target: bodyTarget })
      )
    ).toBeNull();
    expect(
      resolveAppShortcutAction(
        makeEvent({ key: 'Escape', code: 'Escape', repeat: true, target: bodyTarget })
      )
    ).toBeNull();

    // 连续调节动作长按重复（repeat: true）保留生效
    expect(
      resolveAppShortcutAction(
        makeEvent({ key: 'ArrowRight', code: 'ArrowRight', repeat: true, target: bodyTarget })
      )
    ).toBe('seek-forward');
    expect(
      resolveAppShortcutAction(
        makeEvent({ key: 'ArrowLeft', code: 'ArrowLeft', repeat: true, target: bodyTarget })
      )
    ).toBe('seek-backward');
    expect(
      resolveAppShortcutAction(
        makeEvent({ key: 'ArrowUp', code: 'ArrowUp', repeat: true, target: bodyTarget })
      )
    ).toBe('volume-up');
    expect(
      resolveAppShortcutAction(
        makeEvent({ key: 'ArrowDown', code: 'ArrowDown', repeat: true, target: bodyTarget })
      )
    ).toBe('volume-down');
  });
});
