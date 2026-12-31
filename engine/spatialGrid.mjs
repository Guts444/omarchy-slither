/**
 * Uniform 2D spatial hash grid for fast broadphase radius and rectangle queries.
 */

const CELL_OFFSET = 1048576; // 2^20
const CELL_STRIDE = 2097152; // 2^21 (max safe key < 2^43)

export class SpatialGrid {
  /**
   * @param {number} [cellSize=160]
   */
  constructor(cellSize = 160) {
    if (!Number.isFinite(cellSize) || cellSize <= 0) {
      throw new RangeError('SpatialGrid cellSize must be a positive finite number');
    }
    this.cellSize = cellSize;
    this.invCellSize = 1 / cellSize;
    this.cells = new Map();
    this.activeCells = [];
    this.entries = [];
  }

  /**
   * Remove all items from the grid while reusing allocated cell buckets.
   */
  clear() {
    for (let i = 0; i < this.activeCells.length; i++) {
      this.activeCells[i].length = 0;
    }
    this.activeCells.length = 0;
    this.cells.clear();
    this.entries.length = 0;
  }

  /**
   * Compute a collision-free key for integer cell coordinates.
   * @param {number} cx
   * @param {number} cy
   * @returns {number|string}
   */
  _key(cx, cy) {
    if (
      cx >= -CELL_OFFSET &&
      cx < CELL_OFFSET &&
      cy >= -CELL_OFFSET &&
      cy < CELL_OFFSET
    ) {
      return (cx + CELL_OFFSET) * CELL_STRIDE + (cy + CELL_OFFSET);
    }
    return `${cx},${cy}`;
  }

  /**
   * Insert an item at world coordinates (x, y).
   * @param {*} item
   * @param {number} x
   * @param {number} y
   */
  insert(item, x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;

    const cx = Math.floor(x * this.invCellSize);
    const cy = Math.floor(y * this.invCellSize);
    const key = this._key(cx, cy);

    let bucket = this.cells.get(key);
    if (!bucket) {
      bucket = [];
      this.cells.set(key, bucket);
      this.activeCells.push(bucket);
    }

    const entry = { item, x, y };
    bucket.push(entry);
    this.entries.push(entry);
  }

  /**
   * Find all items whose coordinates lie within `radius` of (x, y).
   * @param {number} x
   * @param {number} y
   * @param {number} radius
   * @param {Array} [out=[]]
   * @returns {Array}
   */
  queryRadius(x, y, radius, out = []) {
    out.length = 0;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius < 0) {
      return out;
    }

    const rSq = radius * radius;
    const minCx = Math.floor((x - radius) * this.invCellSize);
    const maxCx = Math.floor((x + radius) * this.invCellSize);
    const minCy = Math.floor((y - radius) * this.invCellSize);
    const maxCy = Math.floor((y + radius) * this.invCellSize);

    const cellSpan = (maxCx - minCx + 1) * (maxCy - minCy + 1);

    // Avoid scanning vast empty cell grids when radius covers more cells than total items.
    if (cellSpan > this.entries.length * 2 + 16) {
      for (let i = 0; i < this.entries.length; i++) {
        const entry = this.entries[i];
        const dx = entry.x - x;
        const dy = entry.y - y;
        if (dx * dx + dy * dy <= rSq) {
          out.push(entry.item);
        }
      }
      return out;
    }

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        const bucket = this.cells.get(this._key(cx, cy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const entry = bucket[i];
          const dx = entry.x - x;
          const dy = entry.y - y;
          if (dx * dx + dy * dy <= rSq) {
            out.push(entry.item);
          }
        }
      }
    }

    return out;
  }

  /**
   * Find all items contained in cells overlapping [minX, maxX] x [minY, maxY].
   * @param {number} minX
   * @param {number} minY
   * @param {number} maxX
   * @param {number} maxY
   * @param {Array} [out=[]]
   * @returns {Array}
   */
  queryRect(minX, minY, maxX, maxY, out = []) {
    out.length = 0;
    if (
      !Number.isFinite(minX) ||
      !Number.isFinite(minY) ||
      !Number.isFinite(maxX) ||
      !Number.isFinite(maxY) ||
      maxX < minX ||
      maxY < minY
    ) {
      return out;
    }

    const minCx = Math.floor(minX * this.invCellSize);
    const maxCx = Math.floor(maxX * this.invCellSize);
    const minCy = Math.floor(minY * this.invCellSize);
    const maxCy = Math.floor(maxY * this.invCellSize);

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        const bucket = this.cells.get(this._key(cx, cy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          out.push(bucket[i].item);
        }
      }
    }

    return out;
  }
}
