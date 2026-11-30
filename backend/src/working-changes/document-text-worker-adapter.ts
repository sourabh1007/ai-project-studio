import { Worker, parentPort, workerData } from 'node:worker_threads';
import type { BackgroundWorker } from '../kernel/background-work-runner.js';

export interface DocumentTextWorkInput {
  format: 'docx';
  data: Uint8Array;
}

/** Extracts document text in a worker thread so large files never block the API. */
export function spawnDocumentTextWorker(
  input: DocumentTextWorkInput,
  _onProgress: (message: string) => void,
  memoryMb: number,
): BackgroundWorker<string> {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { kind: 'document-text', input },
    resourceLimits: { maxOldGenerationSizeMb: memoryMb },
  });
  const result = new Promise<string>((resolve, reject) => {
    let settled = false;
    worker.on('message', (message) => {
      settled = true;
      if (message.type === 'result') resolve(message.text);
      else reject(new Error(`Could not read the document: ${message.error}`));
    });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (!settled) reject(new Error(`Document reader exited before completion (code ${code}).`));
    });
  });
  return { result, terminate: async () => { await worker.terminate(); } };
}

if (parentPort && workerData?.kind === 'document-text') {
  const port = parentPort;
  const { data } = workerData.input as DocumentTextWorkInput;
  void (async () => {
    try {
      const mammoth = await import('mammoth');
      const { value } = await mammoth.extractRawText({ buffer: Buffer.from(data) });
      port.postMessage({ type: 'result', text: value });
    } catch (error) {
      port.postMessage({ type: 'error', error: error instanceof Error ? error.message : String(error) });
    }
    port.close();
  })();
}
