import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { PersistedPlayerState } from '@shared/types';

/** 播放器队列与偏好设置的本地 JSON 持久化存储。 */
export class StateStore {
  private readonly filePath: string;

  constructor(baseDir?: string) {
    const dir = baseDir ?? app.getPath('userData');
    this.filePath = path.join(dir, 'player-state.json');
  }

  load(): PersistedPlayerState | null {
    if (!fs.existsSync(this.filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as PersistedPlayerState;
    } catch {
      return null;
    }
  }

  save(state: PersistedPlayerState): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(state, null, 2), 'utf-8');
  }
}
