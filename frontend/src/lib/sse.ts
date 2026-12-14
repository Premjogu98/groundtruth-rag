import { errorMessage, type StepEvent } from "./api";

/**
 * Read a Server-Sent Events stream from a POST request.
 *
 * The browser's built-in EventSource only supports GET, so we use fetch() and
 * parse the stream ourselves. The SSE wire format is simple:
 *
 *   event: retrieve
 *   data: {"step": "retrieve", "ms": 2.1, "data": {...}}
 *   <blank line>            <- marks the end of one event
 *
 * Network chunks don't line up with events, so we buffer until we see "\n\n".
 * Aborting the signal closes the connection; the backend then stops the LLM.
 */
export async function* streamEvents(url: string, init: RequestInit): AsyncGenerator<StepEvent> {
  const res = await fetch(url, init);
  if (!res.ok || !res.body) throw new Error(await errorMessage(res));

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let end: number;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = block
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6))
          .join("\n");
        if (data) yield JSON.parse(data) as StepEvent;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
