export type BudgetState = "ok" | "degraded" | "exhausted";

export interface BudgetConfig {
  softUsd: number;
  hardUsd: number;
  spentUsd?: number;
  onChange?: (spentUsd: number, state: BudgetState) => void;
}

/** Spend meter for one period. In memory; `syncTo` loads the period's spend from a durable record (spec v6 D9). */
export class Budget {
  readonly softUsd: number;
  readonly hardUsd: number;
  private spent: number;
  private readonly onChange: BudgetConfig["onChange"];

  constructor(config: BudgetConfig) {
    if (config.softUsd > config.hardUsd) throw new Error("soft cap must not exceed hard cap");
    this.softUsd = config.softUsd;
    this.hardUsd = config.hardUsd;
    this.spent = config.spentUsd ?? 0;
    this.onChange = config.onChange;
  }

  get spentUsd(): number {
    return this.spent;
  }

  state(): BudgetState {
    if (this.spent >= this.hardUsd) return "exhausted";
    if (this.spent >= this.softUsd) return "degraded";
    return "ok";
  }

  record(costUsd: number): BudgetState {
    if (costUsd < 0 || !Number.isFinite(costUsd)) throw new Error(`invalid cost ${costUsd}`);
    this.spent += costUsd;
    const state = this.state();
    this.onChange?.(this.spent, state);
    return state;
  }

  /** Sets the period's spend from the outside record (the DB's call_log), e.g. after a restart or a new month. */
  syncTo(spentUsd: number): BudgetState {
    if (spentUsd < 0 || !Number.isFinite(spentUsd)) throw new Error(`invalid spend ${spentUsd}`);
    if (spentUsd !== this.spent) {
      this.spent = spentUsd;
      this.onChange?.(this.spent, this.state());
    }
    return this.state();
  }
}
