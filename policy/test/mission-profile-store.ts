import type { MissionProfileRecord, MissionProfileStore } from '../src/mission-profile/registry.ts';

// Stands for PostgreSQL: keeps every version added, refuses one it holds. A
// test can hold the additions back, as a slow database would, to see what
// the service does meanwhile.
export class MemoryMissionProfileStore implements MissionProfileStore {
  #records: MissionProfileRecord[] = [];
  #held: Promise<void> | null = null;
  #waiting = 0;

  get records(): MissionProfileRecord[] {
    return [...this.#records];
  }

  // How many additions wait for the store to let them through.
  get waiting(): number {
    return this.#waiting;
  }

  // Holds every addition back until the function returned is called.
  holdAdditions(): () => void {
    let release: () => void = () => {};
    this.#held = new Promise((resolve) => {
      release = resolve;
    });
    return () => {
      this.#held = null;
      release();
    };
  }

  async prepare(): Promise<void> {}

  async add(record: MissionProfileRecord): Promise<boolean> {
    if (this.#held !== null) {
      this.#waiting += 1;
      await this.#held;
      this.#waiting -= 1;
    }
    if (this.#records.some(({ mission, version }) => mission === record.mission && version === record.version)) {
      return false;
    }
    this.#records.push(record);
    return true;
  }

  async list(): Promise<MissionProfileRecord[]> {
    return [...this.#records];
  }

  async close(): Promise<void> {}
}
