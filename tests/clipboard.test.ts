import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyTextToClipboard } from '@renderer/utils/clipboard';

describe('copyTextToClipboard', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubDom(execCommandImpl: (cmd: string) => boolean) {
    const created: Array<{
      value: string;
      style: Record<string, string>;
      parentNode: { removeChild: ReturnType<typeof vi.fn> } | null;
      setAttribute: ReturnType<typeof vi.fn>;
      focus: ReturnType<typeof vi.fn>;
      select: ReturnType<typeof vi.fn>;
    }> = [];
    const appended: unknown[] = [];
    const removeChild = vi.fn((node: unknown) => {
      const idx = appended.indexOf(node);
      if (idx >= 0) appended.splice(idx, 1);
      if (node && typeof node === 'object' && 'parentNode' in node) {
        (node as { parentNode: unknown }).parentNode = null;
      }
      return node;
    });
    const body = {
      appendChild: vi.fn((node: unknown) => {
        appended.push(node);
        if (node && typeof node === 'object' && 'parentNode' in node) {
          (node as { parentNode: unknown }).parentNode = body;
        }
        return node;
      }),
      removeChild
    };
    const createElement = vi.fn(() => {
      const node = {
        value: '',
        style: {} as Record<string, string>,
        parentNode: null as { removeChild: ReturnType<typeof vi.fn> } | null,
        setAttribute: vi.fn(),
        focus: vi.fn(),
        select: vi.fn()
      };
      created.push(node);
      return node;
    });
    const execCommand = vi.fn(execCommandImpl);
    vi.stubGlobal('document', { body, createElement, execCommand });
    return { created, appended, body, createElement, execCommand, removeChild };
  }

  it('优先使用 navigator.clipboard.writeText，成功时不操作 DOM', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const dom = stubDom(() => true);

    await expect(copyTextToClipboard('晴天歌词')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('晴天歌词');
    expect(dom.createElement).not.toHaveBeenCalled();
  });

  it('navigator.clipboard.writeText 被权限拦截（NotAllowedError）时降级至离屏 textarea + execCommand(copy) 并清理节点', async () => {
    const writeText = vi.fn(async () => {
      throw new DOMException('Write permission denied.', 'NotAllowedError');
    });
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const dom = stubDom(() => true);

    await expect(copyTextToClipboard('第一句\n第二句')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('第一句\n第二句');
    expect(dom.createElement).toHaveBeenCalledWith('textarea');
    expect(dom.created[0].value).toBe('第一句\n第二句');
    expect(dom.created[0].select).toHaveBeenCalledTimes(1);
    expect(dom.execCommand).toHaveBeenCalledWith('copy');
    expect(dom.removeChild).toHaveBeenCalledWith(dom.created[0]);
    expect(dom.appended).toHaveLength(0);
  });

  it('降级 execCommand 抛出异常或返回 false 时仍通过 finally 安全移除临时 textarea', async () => {
    vi.stubGlobal('navigator', {});

    const domThrow = stubDom(() => {
      throw new Error('execCommand crashed');
    });
    await expect(copyTextToClipboard('crash')).resolves.toBe(false);
    expect(domThrow.removeChild).toHaveBeenCalledWith(domThrow.created[0]);
    expect(domThrow.appended).toHaveLength(0);

    const domFalse = stubDom(() => false);
    await expect(copyTextToClipboard('false')).resolves.toBe(false);
    expect(domFalse.removeChild).toHaveBeenCalledWith(domFalse.created[0]);
    expect(domFalse.appended).toHaveLength(0);
  });
});
