import type { SealService } from './seal.service';

// Runs sealing in the background on a timer. A run never overlaps the one
// before it, and the timer does not keep the process alive. Errors are
// logged by the seal service and recorded per tenant, never thrown here.
export class SealScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private readonly sealing: SealService,
    private readonly intervalSeconds: number,
  ) {}

  start(): void {
    if (this.intervalSeconds <= 0 || this.timer) return;
    this.timer = setInterval(() => void this.runOnce(), this.intervalSeconds * 1000);
    this.timer.unref();
  }

  async runOnce(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.sealing
      .sealDue()
      .then((r) => {
        if (r.failed > 0) {
          console.error(`evidence sealing: ${r.failed} of ${r.tenants} tenants failed`);
        }
      })
      .catch((err: unknown) => console.error('evidence sealing run failed', err))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }
}
