import { useEffect, useState } from 'react';

/**
 * 统一管理浮层/抽屉/面板的挂载与双帧触发进退场状态，
 * 确保打开时必有首帧过渡、关闭时完整播完退场动画后再卸载。
 */
export function usePresence(open: boolean, closeDurationMs: number): {
  rendered: boolean;
  visible: boolean;
  stateAttr: 'open' | 'closed';
} {
  const [rendered, setRendered] = useState(open);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) {
      setRendered(true);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setVisible(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
      };
    }

    setVisible(false);
    const timer = window.setTimeout(() => {
      setRendered(false);
    }, closeDurationMs);
    return () => window.clearTimeout(timer);
  }, [open, closeDurationMs]);

  return {
    rendered,
    visible,
    stateAttr: visible ? 'open' : 'closed'
  };
}
