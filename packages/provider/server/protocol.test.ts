import { describe, expect, test } from "bun:test";
import { createLineDecoder, encodeMessage, type HarnessMessage } from "./protocol.js";

describe("createLineDecoder", () => {
  test("splits messages across chunk boundaries", () => {
    const received: HarnessMessage[] = [];
    const decoder = createLineDecoder<HarnessMessage>({ onMessage: (m) => received.push(m) });
    const encoded =
      encodeMessage({ type: "log", level: "info", message: "a" }) +
      encodeMessage({ type: "ready", protocol: 1, bundleVersion: "0.1.0" });
    decoder.push(encoded.slice(0, 10));
    decoder.push(new TextEncoder().encode(encoded.slice(10)));
    expect(received).toEqual([
      { type: "log", level: "info", message: "a" },
      { type: "ready", protocol: 1, bundleVersion: "0.1.0" },
    ]);
  });

  test("reports lines that are not JSON objects", () => {
    const invalid: string[] = [];
    const decoder = createLineDecoder({ onMessage: () => {}, onInvalid: (line) => invalid.push(line) });
    decoder.push("not json\n[1]\n\n");
    expect(invalid).toEqual(["not json", "[1]"]);
  });

  test("flushes a final line without a newline on end", () => {
    const received: unknown[] = [];
    const decoder = createLineDecoder({ onMessage: (m) => received.push(m) });
    decoder.push('{"type":"log","level":"warn","message":"x"}');
    expect(received).toHaveLength(0);
    decoder.end();
    expect(received).toHaveLength(1);
  });
});
