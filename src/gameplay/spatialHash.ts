import type { Vec2 } from '../types/contracts.js';

interface CellCount {
  count: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

const initialCapacity = 256; // The wave director caps a normal swarm at 210 enemies.
const makeCount = (): CellCount => ({ count: 0, minX: 0, maxX: 0, minZ: 0, maxZ: 0 });

/** Each cell heads a linked list of indices into the last rebuild's items. */
export class SpatialHash<T extends Vec2> {
  private readonly items = new Array<T>(initialCapacity);
  private next = new Int32Array(initialCapacity);
  private eligible = new Uint8Array(initialCapacity);
  private heads = new Int32Array(initialCapacity * 2);
  private keys = new Float64Array(initialCapacity * 2);
  private readonly counts = Array.from({ length: initialCapacity * 2 }, makeCount);
  private readonly size: number;

  constructor(cellSize = 4) {
    this.size = cellSize;
  }

  private key(cx: number, cz: number) {
    return (cx + 512) * 1024 + cz + 512;
  }

  // Open addressing, at most half full. Zero is the empty link (indices are one-based).
  private slot(key: number) {
    const mask = this.heads.length - 1;
    let slot = (Math.imul(key, 31) ^ (key >> 10)) & mask;
    while (this.heads[slot] && this.keys[slot] !== key) slot = (slot + 1) & mask;
    return slot;
  }

  rebuild(items: readonly T[]) {
    if (items.length > this.next.length) {
      let capacity = this.next.length;
      while (capacity < items.length) capacity *= 2;
      this.next = new Int32Array(capacity);
      this.eligible = new Uint8Array(capacity);
      this.heads = new Int32Array(capacity * 2);
      this.keys = new Float64Array(capacity * 2);
      while (this.counts.length < this.heads.length) this.counts.push(makeCount());
    } else {
      this.heads.fill(0);
    }
    // Prepending in reverse preserves original insertion order within each cell.
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      this.items[i] = item;
      const cx = Math.floor(item.x / this.size);
      const cz = Math.floor(item.z / this.size);
      const key = this.key(cx, cz);
      const slot = this.slot(key);
      this.keys[slot] = key;
      this.next[i] = this.heads[slot];
      this.heads[slot] = i + 1;
    }
  }

  /** Fill out[0..count) in traversal order. Retain its high-water capacity between queries. */
  queryInto(x: number, z: number, radius: number, out: T[]): number {
    const maxX = Math.floor((x + radius) / this.size);
    const minZ = Math.floor((z - radius) / this.size);
    const maxZ = Math.floor((z + radius) / this.size);
    let count = 0;
    for (let cx = Math.floor((x - radius) / this.size); cx <= maxX; cx++) {
      for (let cz = minZ; cz <= maxZ; cz++) {
        for (let link = this.heads[this.slot(this.key(cx, cz))]; link; link = this.next[link - 1]) {
          out[count++] = this.items[link - 1];
        }
      }
    }
    return count;
  }

  /** Prepare a batch of radius counts; positions and eligibility must stay fixed during the batch. */
  prepareCounts(accept: (item: T) => boolean) {
    for (let slot = 0; slot < this.heads.length; slot++) {
      if (!this.heads[slot]) continue;
      const cell = this.counts[slot];
      cell.count = 0;
      cell.minX = cell.minZ = Infinity;
      cell.maxX = cell.maxZ = -Infinity;
      for (let link = this.heads[slot]; link; link = this.next[link - 1]) {
        const item = this.items[link - 1];
        this.eligible[link - 1] = accept(item) ? 1 : 0;
        if (!this.eligible[link - 1]) continue;
        cell.count++;
        cell.minX = Math.min(cell.minX, item.x);
        cell.maxX = Math.max(cell.maxX, item.x);
        cell.minZ = Math.min(cell.minZ, item.z);
        cell.maxZ = Math.max(cell.maxZ, item.z);
      }
    }
    return this.countWithin;
  }

  private readonly countWithin = (x: number, z: number, radius: number) => {
    const maxX = Math.floor((x + radius) / this.size);
    const minZ = Math.floor((z - radius) / this.size);
    const maxZ = Math.floor((z + radius) / this.size);
    let count = 0;
    for (let cx = Math.floor((x - radius) / this.size); cx <= maxX; cx++) {
      for (let cz = minZ; cz <= maxZ; cz++) {
        const slot = this.slot(this.key(cx, cz));
        if (!this.heads[slot]) continue;
        const cell = this.counts[slot];
        if (!cell.count) continue;
        const dx = Math.max(Math.abs(x - cell.minX), Math.abs(x - cell.maxX));
        const dz = Math.max(Math.abs(z - cell.minZ), Math.abs(z - cell.maxZ));
        // Whole cells in the interior count in constant time. Resolve the perimeter
        // per item with the original inclusive hypot test, including near-roundoff ties.
        if (Math.hypot(dx, dz) < radius - 1e-10) {
          count += cell.count;
          continue;
        }
        for (let link = this.heads[slot]; link; link = this.next[link - 1]) {
          const item = this.items[link - 1];
          if (this.eligible[link - 1] && Math.hypot(x - item.x, z - item.z) <= radius) count++;
        }
      }
    }
    return count;
  };

  nearby(x: number, z: number, radius: number): T[] {
    const found: T[] = [];
    this.queryInto(x, z, radius, found);
    return found;
  }
}
