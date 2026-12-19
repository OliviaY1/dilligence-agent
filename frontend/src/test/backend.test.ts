import { describe, expect, it } from "vitest";
import { readEvents } from "@/lib/backend";

describe("readEvents (watching a call with fetch, so it can send Authorization)", () => {
  it("yields each data line, even when a message arrives split across chunks", async () => {
    const enc = new TextEncoder();
    const chunks = ['data: {"a":1}\n\n: ping\n\nda', 'ta: {"a":2}\n', "\n"];
    const body = new ReadableStream({
      start(c) {
        for (const ch of chunks) c.enqueue(enc.encode(ch));
        c.close();
      },
    });
    const got: string[] = [];
    await readEvents(new Response(body), (d) => got.push(d));
    expect(got).toEqual(['{"a":1}', '{"a":2}']);
  });
});
