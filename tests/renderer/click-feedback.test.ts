import { afterEach, describe, expect, it, vi } from 'vitest';
import { triggerGlassPulse } from '@renderer/utils/click-feedback';

describe('triggerGlassPulse (non-blocking click feedback)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function createFakeElement(opts?: {
    disabled?: boolean;
    ariaDisabled?: string | null;
    width?: number;
    height?: number;
    left?: number;
    top?: number;
  }) {
    const cssProps = new Map<string, string>();
    const dataset: Record<string, string | undefined> = {};
    const el = {
      dataset,
      style: {
        setProperty: vi.fn((name: string, val: string) => {
          cssProps.set(name, val);
        })
      },
      matches: vi.fn((selector: string) => selector === ':disabled' && Boolean(opts?.disabled)),
      getAttribute: vi.fn((attr: string) =>
        attr === 'aria-disabled' ? (opts?.ariaDisabled ?? null) : null
      ),
      getBoundingClientRect: () => ({
        left: opts?.left ?? 100,
        top: opts?.top ?? 50,
        width: opts?.width ?? 120,
        height: opts?.height ?? 40
      })
    };
    return { el: el as unknown as HTMLElement, cssProps, dataset };
  }

  it('sets clamped pointer-origin CSS variables and alternates data-pulse a/b without DOM mutations', () => {
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false })
    });
    const { el, cssProps, dataset } = createFakeElement({
      left: 100,
      top: 50,
      width: 120,
      height: 40
    });

    expect(triggerGlassPulse(el, 130, 68)).toBe(true);
    expect(cssProps.get('--rx')).toBe('30px');
    expect(cssProps.get('--ry')).toBe('18px');
    expect(cssProps.get('--rsize')).toBe('138px');
    expect(dataset.pulse).toBe('a');

    // 连续第二次点击立即交替至 b，无需强制回流
    expect(triggerGlassPulse(el, 500, -10)).toBe(true);
    expect(cssProps.get('--rx')).toBe('120px');
    expect(cssProps.get('--ry')).toBe('0px');
    expect(dataset.pulse).toBe('b');

    // 键盘触发（无坐标）居中释放
    expect(triggerGlassPulse(el)).toBe(true);
    expect(cssProps.get('--rx')).toBe('60px');
    expect(cssProps.get('--ry')).toBe('20px');
    expect(dataset.pulse).toBe('a');
  });

  it('skips disabled targets and respects prefers-reduced-motion', () => {
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false })
    });
    const disabled = createFakeElement({ disabled: true });
    expect(triggerGlassPulse(disabled.el, 110, 60)).toBe(false);
    expect(disabled.dataset.pulse).toBeUndefined();

    const ariaDisabled = createFakeElement({ ariaDisabled: 'true' });
    expect(triggerGlassPulse(ariaDisabled.el, 110, 60)).toBe(false);

    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: true })
    });
    const reduced = createFakeElement();
    expect(triggerGlassPulse(reduced.el, 110, 60)).toBe(false);
    expect(reduced.dataset.pulse).toBeUndefined();
  });
});
