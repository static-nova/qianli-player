import type { QianliAPI } from '@shared/ipc-channels';

declare global {
  interface Window {
    qianliAPI: QianliAPI;
  }
}
