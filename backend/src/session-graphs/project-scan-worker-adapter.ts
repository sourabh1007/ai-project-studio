import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import type { BackgroundWorker } from '../kernel/background-work-runner.js';
import { parseProjectReferences, type ScannedProject } from './project-graph.js';

export interface ProjectScanWorkInput {
  root: string;
  paths: string[];
}

/** Reads and parses a repository's project files in a worker so large repos never block the API. */
export function spawnProjectScanWorker(
  input: ProjectScanWorkInput,
  onProgress: (message: string) => void,
  memoryMb: number,
): BackgroundWorker<ScannedProject[]> {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { kind: 'project-scan', input },
    resourceLimits: { maxOldGenerationSizeMb: memoryMb },
  });
  const result = new Promise<ScannedProject[]>((resolve, reject) => {
    let settled = false;
    worker.on('message', (message) => {
      if (message.type === 'progress') onProgress(message.message);
      if (message.type === 'result') {
        settled = true;
        resolve(message.projects);
      }
    });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (!settled) reject(new Error(`Project scan exited before completion (code ${code}). Retry the Code graph.`));
    });
  });
  return { result, terminate: async () => { await worker.terminate(); } };
}

if (parentPort && workerData?.kind === 'project-scan') {
  const port = parentPort;
  const { root, paths } = workerData.input as ProjectScanWorkInput;
  void (async () => {
    const projects: ScannedProject[] = [];
    for (const [index, path] of paths.entries()) {
      if (index % 500 === 0) port.postMessage({ type: 'progress', message: `Reading projects ${index}/${paths.length}` });
      const xml = await readFile(join(root, path), 'utf8').catch(() => '');
      projects.push({ path, references: parseProjectReferences(xml, path) });
    }
    port.postMessage({ type: 'result', projects });
  })();
}
