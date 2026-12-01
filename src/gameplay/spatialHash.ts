import type { Vec2 } from '../types/contracts.js';

/** Rebuilt in insertion order after actors move. Items occupy one cell each. */
export class SpatialHash<T extends Vec2> {
  private buckets = new Map<number, T[]>();
  private size: number;

  constructor(cellSize = 4) {
    this.size = cellSize;
  }

  private key(x: number, z: number) {
    return (x + 512) * 1024 + z + 512;
  }

  rebuild(items: readonly T[]) {
    this.buckets.clear();
    for (const item of items) {
      const key = this.key(Math.floor(item.x / this.size), Math.floor(item.z / this.size));
      const bucket = this.buckets.get(key);
      if (bucket) bucket.push(item);
      else this.buckets.set(key, [item]);
    }
  }

  nearby(x: number, z: number, radius: number): T[] {
    const found: T[] = [];
    for (
      let cx = Math.floor((x - radius) / this.size);
      cx <= Math.floor((x + radius) / this.size);
      cx++
    ) {
      for (
        let cz = Math.floor((z - radius) / this.size);
        cz <= Math.floor((z + radius) / this.size);
        cz++
      ) {
        const bucket = this.buckets.get(this.key(cx, cz));
        if (bucket) found.push(...bucket);
      }
    }
    return found;
  }
}
