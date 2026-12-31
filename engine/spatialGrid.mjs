/**
 * Uniform 2D spatial hash grid for fast broadphase radius and rectangle queries.
 */

// Direct array lookups cover the arena plus lookahead at 160 units per cell.
// Keep distinct string keys for outliers and grids with smaller cell sizes.
const CELL_OFFSET = 32;
const CELL_STRIDE = CELL_OFFSET * 2;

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
    this.cells = new Array(CELL_STRIDE * CELL_STRIDE);
    this.activeCells = [];
    this.entries = [];
    this.count = 0;
  }

  /**
   * Remove all items from the grid while reusing allocated cell buckets.
   */
  clear() {
    for (let i = 0; i < this.activeCells.length; i++) {
      const key = this.activeCells[i];
      if (typeof key === 'number') this.cells[key].length = 0;
      else delete this.cells[key];
    }
    this.activeCells.length = 0;

    // Release entity references but keep the coordinate records for next tick.
    for (let i = 0; i < this.count; i++) this.entries[i].item = null;
    this.count = 0;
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

    let bucket = this.cells[key];
    if (!bucket) {
      bucket = [];
      this.cells[key] = bucket;
    }
    if (!bucket.length) this.activeCells.push(key);

    let entry = this.entries[this.count];
    if (!entry) {
      entry = { item, x, y };
      this.entries.push(entry);
    } else {
      entry.item = item;
      entry.x = x;
      entry.y = y;
    }
    this.count++;
    bucket.push(entry);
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
    if (cellSpan > this.count * 2 + 16) {
      for (let i = 0; i < this.count; i++) {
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
        const bucket = this.cells[this._key(cx, cy)];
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
        const bucket = this.cells[this._key(cx, cy)];
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          out.push(bucket[i].item);
        }
      }
    }

    return out;
  }
}
