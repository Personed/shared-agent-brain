import { describe, expect, test } from "bun:test";
import { BoundedQueue } from "../../src/sync/queue";

describe("BoundedQueue", () => {
  test("serializes work, applies capacity, and drains", async () => {
    const events: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const queue = new BoundedQueue<string>({
      concurrency: 1,
      capacity: 2,
      worker: async (item) => {
        events.push(`${item}:start`);
        if (item === "a") {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        events.push(`${item}:end`);
      },
    });

    expect(queue.enqueue("a")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queue.enqueue("b")).toBe(true);
    expect(queue.enqueue("c")).toBe(false);
    expect(queue.stats()).toMatchObject({ depth: 1, active: 1, size: 2, capacity: 2 });

    const drained = queue.drain();
    releaseFirst?.();
    await drained;
    expect(events).toEqual(["a:start", "a:end", "b:start", "b:end"]);
    expect(queue.stats().size).toBe(0);
  });
});
