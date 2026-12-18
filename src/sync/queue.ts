export interface QueueStats {
  depth: number;
  active: number;
  size: number;
  capacity: number;
}

interface BoundedQueueOptions<T> {
  concurrency?: number;
  capacity?: number;
  worker: (item: T) => Promise<void>;
  onError?: (error: unknown, item: T) => void;
}

export class BoundedQueue<T> {
  private readonly items: T[] = [];
  private readonly concurrency: number;
  private readonly capacity: number;
  private readonly worker: (item: T) => Promise<void>;
  private readonly onError?: ((error: unknown, item: T) => void) | undefined;
  private active = 0;
  private closed = false;
  private drainWaiters: Array<() => void> = [];

  constructor(options: BoundedQueueOptions<T>) {
    this.concurrency = Math.max(1, Math.trunc(options.concurrency ?? 1));
    this.capacity = Math.max(1, Math.trunc(options.capacity ?? 100));
    this.worker = options.worker;
    this.onError = options.onError;
  }

  enqueue(item: T): boolean {
    if (this.closed || this.size >= this.capacity) {
      return false;
    }
    this.items.push(item);
    queueMicrotask(() => this.pump());
    return true;
  }

  get size(): number {
    return this.items.length + this.active;
  }

  stats(): QueueStats {
    return {
      depth: this.items.length,
      active: this.active,
      size: this.size,
      capacity: this.capacity,
    };
  }

  async drain(): Promise<void> {
    if (this.size === 0) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.drainWaiters.push(resolve);
    });
  }

  close(): void {
    this.closed = true;
  }

  private pump(): void {
    if (this.closed) {
      return;
    }
    while (this.active < this.concurrency && this.items.length > 0) {
      const item = this.items.shift();
      if (item === undefined) {
        break;
      }
      this.active += 1;
      void this.worker(item)
        .catch((error) => {
          this.onError?.(error, item);
        })
        .finally(() => {
          this.active -= 1;
          if (this.size === 0) {
            const waiters = this.drainWaiters;
            this.drainWaiters = [];
            for (const resolve of waiters) {
              resolve();
            }
          }
          this.pump();
        });
    }
  }
}
