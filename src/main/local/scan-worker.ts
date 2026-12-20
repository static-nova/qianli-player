import { parentPort, workerData } from 'node:worker_threads';
import { scanFolders } from './local-library';

const { folders, coverBaseUrl } = workerData as { folders: string[]; coverBaseUrl?: string };
const result = scanFolders(folders, undefined, workerData.previous);
if (coverBaseUrl) {
  for (const track of result.tracks) {
    const cover = result.files.get(track.id)?.cover;
    if (cover) track.coverUrl = coverBaseUrl + track.id + cover.digest;
  }
}
parentPort!.postMessage(result);
