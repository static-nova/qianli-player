import fs from 'node:fs';
import path from 'node:path';
import { app, nativeImage, type NativeImage } from 'electron';

function resolveResourceFile(filename: string): string | null {
  const candidates = [
    path.join(app.getAppPath(), 'resources', filename),
    path.join(__dirname, '../../resources', filename),
    path.join(process.resourcesPath, 'resources', filename),
    path.join(process.resourcesPath, filename)
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function loadIconCandidates(filenames: string[]): NativeImage {
  for (const name of filenames) {
    const filePath = resolveResourceFile(name);
    if (!filePath) continue;
    const img = nativeImage.createFromPath(filePath);
    if (!img.isEmpty()) return img;
  }
  return nativeImage.createEmpty();
}

/** 获取主窗口与应用任务栏图标（优先多尺寸 .ico，回退高清 .png）。 */
export function getAppWindowIcon(): NativeImage {
  return loadIconCandidates(['icon.ico', 'icon.png']);
}

/** 获取 Windows 系统托盘图标（优先 32px 光学加粗托盘 PNG）。 */
export function getTrayIcon(): NativeImage {
  return loadIconCandidates(['tray-icon.png', 'icon.ico', 'icon.png']);
}
