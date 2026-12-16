import zlib from 'node:zlib';
import { app, BrowserWindow, globalShortcut, Menu, nativeImage, Tray } from 'electron';
import { IPC_CHANNELS, type MediaAction } from '@shared/ipc-channels';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * 以纯 RGBA 像素生成跨平台托盘 PNG（避免 Windows 下 SVG DataURL 渲染为空白）。
 * 图形：深色圆角底块 (#182032) + 浅青圆环 (#38bdf8) + 中心高光点 (#f8fafc)。
 */
export function createTrayPngBuffer(size = 32): Buffer {
  const half = size / 2;
  const cornerRadius = size * 0.25;
  const ringRadius = size * (9 / 32);
  const ringHalfStroke = size * (1.25 / 32);
  const dotRadius = size * (3 / 32);

  const stride = 1 + size * 4;
  const raw = Buffer.alloc(stride * size);

  for (let y = 0; y < size; y += 1) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0; // PNG Filter type: None
    const py = y + 0.5;

    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;

      // 圆角矩形有向距离场（抗锯齿）
      const qx = Math.abs(px - half) - (half - cornerRadius);
      const qy = Math.abs(py - half) - (half - cornerRadius);
      const rectDist =
        Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - cornerRadius;
      const bgAlpha = clamp01(0.5 - rectDist);

      const dist = Math.hypot(px - half, py - half);
      const ringAlpha = clamp01(0.5 - (Math.abs(dist - ringRadius) - ringHalfStroke));
      const dotAlpha = clamp01(0.5 - (dist - dotRadius));

      // 底色 #182032 (24, 32, 50)
      let r = 24;
      let g = 32;
      let b = 50;

      // 叠加浅青圆环 #38bdf8 (56, 189, 248)
      r = r * (1 - ringAlpha) + 56 * ringAlpha;
      g = g * (1 - ringAlpha) + 189 * ringAlpha;
      b = b * (1 - ringAlpha) + 248 * ringAlpha;

      // 叠加中心点 #f8fafc (248, 250, 252)
      r = r * (1 - dotAlpha) + 248 * dotAlpha;
      g = g * (1 - dotAlpha) + 250 * dotAlpha;
      b = b * (1 - dotAlpha) + 252 * dotAlpha;

      const idx = rowOffset + 1 + x * 4;
      raw[idx] = Math.round(r);
      raw[idx + 1] = Math.round(g);
      raw[idx + 2] = Math.round(b);
      raw[idx + 3] = Math.round(bgAlpha * 255);
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0))
  ]);
}

export function setupTrayAndShortcuts(
  getWindow: () => BrowserWindow | null,
  onQuit: () => void
): Tray {
  const sendAction = (action: MediaAction) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.EVENT_MEDIA_ACTION, action);
    }
  };

  const icon = nativeImage.createFromBuffer(createTrayPngBuffer(32));
  if (icon.isEmpty()) {
    throw new Error('Failed to create tray icon image');
  }
  const tray = new Tray(icon);
  tray.setToolTip('浅璃 · Glaze');

  const showWindow = () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  const menu = Menu.buildFromTemplate([
    { label: '显示浅璃', click: showWindow },
    { type: 'separator' },
    { label: '播放 / 暂停', click: () => sendAction('play-pause') },
    { label: '上一首', click: () => sendAction('prev') },
    { label: '下一首', click: () => sendAction('next') },
    { type: 'separator' },
    {
      label: '退出浅璃',
      click: () => {
        onQuit();
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(menu);
  tray.on('double-click', showWindow);

  globalShortcut.register('MediaPlayPause', () => sendAction('play-pause'));
  globalShortcut.register('MediaNextTrack', () => sendAction('next'));
  globalShortcut.register('MediaPreviousTrack', () => sendAction('prev'));

  return tray;
}
