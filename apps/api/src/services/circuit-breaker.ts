export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export class CircuitBreaker {
  private state: CircuitState = "CLOSED";
  private failureCount = 0;
  private openedAt = 0;

  constructor(
    private readonly failureThreshold = 5,
    private readonly cooldownMs = 30_000,
  ) {}

  getState(): CircuitState {
    if (
      this.state === "OPEN" &&
      Date.now() - this.openedAt >= this.cooldownMs
    ) {
      this.state = "HALF_OPEN";
    }
    return this.state;
  }

  canExecute(): boolean {
    const current = this.getState();
    return current === "CLOSED" || current === "HALF_OPEN";
  }

  recordSuccess(): void {
    this.failureCount = 0;
    this.state = "CLOSED";
  }

  recordFailure(): void {
    this.failureCount += 1;
    if (
      this.failureCount >= this.failureThreshold ||
      this.state === "HALF_OPEN"
    ) {
      this.state = "OPEN";
      this.openedAt = Date.now();
    }
  }
}

export const codexCircuitBreaker = new CircuitBreaker(5, 30_000);

const accountCircuits = new Map<string, CircuitBreaker>();
export function circuitForAccount(accountId: string): CircuitBreaker {
  let circuit = accountCircuits.get(accountId);
  if (!circuit) {
    circuit = new CircuitBreaker();
    accountCircuits.set(accountId, circuit);
    if (accountCircuits.size > 1024)
      accountCircuits.delete(accountCircuits.keys().next().value!);
  }
  return circuit;
}
