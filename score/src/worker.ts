import type { Recap } from "../../schema/recap.ts";
import { type Cue, renderScore } from "./index.ts";

/**
 * A worker entry for pages: post { recap, cues, sampleRate }, receive { left, right, report }
 * with both buffers transferred. Built to one inline script, so the page can start it from a Blob.
 */
interface Request {
  recap: Recap;
  cues: Cue[];
  sampleRate: number;
}

const scope = globalThis as unknown as {
  onmessage: ((e: { data: Request }) => void) | null;
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
};

scope.onmessage = (e) => {
  try {
    const { recap, cues, sampleRate } = e.data;
    const s = renderScore(recap, cues, { sampleRate });
    scope.postMessage({ left: s.left, right: s.right, report: s.report }, [s.left.buffer as ArrayBuffer, s.right.buffer as ArrayBuffer]);
  } catch (err) {
    scope.postMessage({ error: String(err) }, []);
  }
};
