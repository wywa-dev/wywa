import { renderScore } from "wywo-score";

self.onmessage = (e: MessageEvent) => {
  const { recap, cues, sampleRate } = e.data;
  try {
    const out = renderScore(recap, cues, { sampleRate }) as unknown as { left: Float32Array; right: Float32Array };
    (self as unknown as Worker).postMessage({ left: out.left, right: out.right, sampleRate }, [out.left.buffer, out.right.buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ error: String((err as Error)?.message ?? err) });
  }
};
