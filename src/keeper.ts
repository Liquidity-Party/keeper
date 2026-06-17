import { getAddress, type Address } from "viem";
import { conciergeAbi, plannerAbi } from "./abi.js";
import type { Clients } from "./clients.js";
import type { Config } from "./config.js";
import { log } from "./log.js";

const RESCAN_DEBOUNCE_MS = 2_000;
const SLEEP_CHUNK_MS = 1_000; // wake periodically so shutdown stays responsive

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Keeper drives the PartyConcierge per-pool mint queues to completion.
 *
 * Idle = subscribed to MintQueued, doing nothing. A MintQueued event (or a
 * rescan triggered at startup / on a user cancel / on a WS error) marks the
 * referenced pool "active" and kicks a single-flight work loop that simulates
 * and submits executeMints until every active pool's queue is drained.
 */
export class Keeper {
  private readonly active = new Set<Address>();
  private readonly noProgress = new Map<Address, number>();
  private readonly nextEligible = new Map<Address, number>(); // pool -> earliest retry ms

  private looping = false;
  private stopped = false;
  private rescanTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly unwatch: Array<() => void> = [];

  constructor(
    private readonly config: Config,
    private readonly clients: Clients,
  ) {}

  async start(): Promise<void> {
    log.info("keeper starting", {
      chainId: this.config.chainId,
      concierge: this.config.conciergeAddress,
      planner: this.config.plannerAddress,
      keeper: this.clients.account.address,
      maxCount: this.config.maxCount,
    });
    this.subscribe();
    await this.safeRescan();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.rescanTimer) clearTimeout(this.rescanTimer);
    for (const fn of this.unwatch) {
      try {
        fn();
      } catch {
        // ignore unsubscribe errors during shutdown
      }
    }
    log.info("keeper stopped");
  }

  // ── Subscriptions ──────────────────────────────────────────────────────────

  private subscribe(): void {
    const { publicClient } = this.clients;
    const address = this.config.conciergeAddress;

    this.unwatch.push(
      publicClient.watchContractEvent({
        address,
        abi: conciergeAbi,
        eventName: "MintQueued",
        onLogs: (logs) => {
          for (const l of logs) {
            const pool = l.args.pool;
            if (!pool) continue;
            this.markActive(getAddress(pool));
          }
          this.kick();
        },
        onError: (err) => {
          log.warn("MintQueued subscription error; scheduling rescan", { err: String(err) });
          this.scheduleRescan();
        },
      }),
    );

    this.unwatch.push(
      publicClient.watchContractEvent({
        address,
        abi: conciergeAbi,
        eventName: "MintRequestCanceled",
        onLogs: (logs) => {
          // reason 0 == USER cancel: a tombstone now sits in some pool's queue and is
          // profitable to sweep. We can't tell which pool from the event, so rescan.
          if (logs.some((l) => l.args.reason === 0)) this.scheduleRescan();
        },
        onError: (err) => {
          log.warn("MintRequestCanceled subscription error; scheduling rescan", { err: String(err) });
          this.scheduleRescan();
        },
      }),
    );
  }

  private markActive(pool: Address): void {
    this.active.add(pool);
    this.noProgress.delete(pool);
    this.nextEligible.delete(pool);
  }

  private scheduleRescan(): void {
    if (this.stopped || this.rescanTimer) return;
    this.rescanTimer = setTimeout(() => {
      this.rescanTimer = null;
      void this.safeRescan();
    }, RESCAN_DEBOUNCE_MS);
  }

  private async safeRescan(): Promise<void> {
    if (this.stopped) return;
    try {
      await this.rescan();
    } catch (err) {
      log.warn("rescan failed; will retry", { err: String(err) });
      this.scheduleRescan();
    }
  }

  // ── Discovery ──────────────────────────────────────────────────────────────

  /** Enumerate all pools and add any with a non-empty queue to the active set. */
  private async rescan(): Promise<void> {
    const { publicClient } = this.clients;
    const count = await publicClient.readContract({
      address: this.config.plannerAddress,
      abi: plannerAbi,
      functionName: "poolCount",
    });

    if (count === 0n) {
      log.info("rescan: no pools registered");
      return;
    }

    const pools = await publicClient.readContract({
      address: this.config.plannerAddress,
      abi: plannerAbi,
      functionName: "getAllPools",
      args: [0n, count],
    });

    const lengths = await Promise.all(
      pools.map((pool) =>
        publicClient.readContract({
          address: this.config.conciergeAddress,
          abi: conciergeAbi,
          functionName: "queueLength",
          args: [pool],
        }),
      ),
    );

    let found = 0;
    pools.forEach((pool, i) => {
      if ((lengths[i] ?? 0n) > 0n) {
        this.markActive(getAddress(pool));
        found++;
      }
    });
    log.info("rescan complete", { pools: pools.length, withWork: found });
    this.kick();
  }

  // ── Work loop (single in-flight transaction) ─────────────────────────────────

  private kick(): void {
    if (!this.looping && !this.stopped && this.active.size > 0) {
      void this.runLoop();
    }
  }

  private async runLoop(): Promise<void> {
    if (this.looping) return;
    this.looping = true;
    try {
      while (!this.stopped && this.active.size > 0) {
        const now = Date.now();
        const eligible = [...this.active].filter((p) => (this.nextEligible.get(p) ?? 0) <= now);

        if (eligible.length === 0) {
          // every active pool is in backoff — sleep until the soonest is due
          const soonest = Math.min(...[...this.active].map((p) => this.nextEligible.get(p) ?? 0));
          await sleep(Math.min(Math.max(0, soonest - now), SLEEP_CHUNK_MS));
          continue;
        }

        for (const pool of eligible) {
          if (this.stopped) break;
          await this.processPool(pool);
        }
      }
    } catch (err) {
      log.error("work loop crashed", { err: String(err) });
    } finally {
      this.looping = false;
    }
    if (!this.stopped) log.info("idle: all queues drained");
  }

  private drop(pool: Address): void {
    this.active.delete(pool);
    this.noProgress.delete(pool);
    this.nextEligible.delete(pool);
  }

  /**
   * Process one pool: simulate executeMints; if it would not revert and would
   * execute work, submit it, then measure REAL progress. `executed > 0` is not
   * proof of progress (a recoverable revert rotates the head via _moveHeadToTail
   * with no fill), so progress = queue shrank OR the receipt carried fill/cancel
   * logs. A pure rotation produces no logs and an unchanged length.
   */
  private async processPool(pool: Address): Promise<void> {
    const { publicClient, walletClient, account, chain } = this.clients;
    const concierge = this.config.conciergeAddress;
    const maxCount = this.config.maxCount;

    let before: bigint;
    try {
      before = await publicClient.readContract({
        address: concierge,
        abi: conciergeAbi,
        functionName: "queueLength",
        args: [pool],
      });
    } catch (err) {
      log.warn("queueLength read failed; will retry pool", { pool, err: String(err) });
      this.nextEligible.set(pool, Date.now() + this.config.retryDelayMs);
      return;
    }

    if (before === 0n) {
      this.drop(pool);
      return;
    }

    // Simulate — reverts throw, and tells us nothing would execute (== 0).
    let request;
    try {
      const sim = await publicClient.simulateContract({
        account,
        address: concierge,
        abi: conciergeAbi,
        functionName: "executeMints",
        args: [pool, maxCount],
      });
      if (sim.result === 0n) {
        log.info("simulation: nothing executable; dropping pool", { pool });
        this.drop(pool);
        return;
      }
      request = sim.request;
    } catch (err) {
      log.info("simulation reverted; dropping pool until next event", { pool, err: shortErr(err) });
      this.drop(pool);
      return;
    }

    // Submit (single in-flight) and wait for the receipt.
    let after: bigint;
    let madeProgress: boolean;
    try {
      const hash = await walletClient.writeContract({ ...request, account, chain });
      log.info("executeMints submitted", { pool, hash, before });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      after = await publicClient.readContract({
        address: concierge,
        abi: conciergeAbi,
        functionName: "queueLength",
        args: [pool],
      });
      madeProgress = after < before || receipt.logs.length > 0;
      log.info("executeMints confirmed", {
        pool,
        hash,
        status: receipt.status,
        gasUsed: receipt.gasUsed,
        before,
        after,
        logs: receipt.logs.length,
        progress: madeProgress,
      });
    } catch (err) {
      log.warn("executeMints send/confirm failed; will retry pool", { pool, err: shortErr(err) });
      this.nextEligible.set(pool, Date.now() + this.config.retryDelayMs);
      return;
    }

    if (after === 0n) {
      this.drop(pool);
      return;
    }

    if (madeProgress) {
      this.noProgress.delete(pool);
      this.nextEligible.delete(pool); // keep flushing immediately
      return;
    }

    // No real progress (transient global gate rotated the head). Back off; give up
    // after N consecutive no-progress sends until the pool's next MintQueued/rescan.
    const n = (this.noProgress.get(pool) ?? 0) + 1;
    if (n >= this.config.noProgressRetries) {
      log.warn("pool made no progress repeatedly; parking until next event", { pool, attempts: n });
      this.drop(pool);
      return;
    }
    this.noProgress.set(pool, n);
    this.nextEligible.set(pool, Date.now() + this.config.retryDelayMs);
    log.info("no progress; backing off", { pool, attempt: n, retryInMs: this.config.retryDelayMs });
  }
}

function shortErr(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.length > 300 ? `${msg.slice(0, 300)}…` : msg;
}
