import {
  BASE_SNAKE_SPEED,
  BOOST_MASS_DRAIN_PER_SEC,
  BOOST_ORB_VALUE,
  BOOST_SPEED_MULTIPLIER,
  INITIAL_PLAYER_MASS,
  MIN_BOOST_MASS,
  SEGMENT_SPACING,
  SKINS,
} from './config.mjs';

const TWO_PI = Math.PI * 2;

/**
 * Normalize an angle in radians into [-PI, PI].
 * @param {number} angle
 * @returns {number}
 */
export function normalizeAngle(angle) {
  let a = angle % TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  if (a < -Math.PI) a += TWO_PI;
  return a;
}

/**
 * Convert snake mass into target segment count.
 * @param {number} mass
 * @returns {number}
 */
export function massToLength(mass) {
  const safeMass = Math.max(0, mass);
  return Math.min(2800, Math.max(8, Math.floor(8 + Math.pow(safeMass, 0.72) * 1.35)));
}

/**
 * Convert snake mass into segment/head collision radius.
 * @param {number} mass
 * @returns {number}
 */
export function massToRadius(mass) {
  const safeMass = Math.max(10, mass);
  return 9 + Math.pow(safeMass, 0.34) * 1.45;
}

/**
 * Convert snake mass into maximum angular turn rate (rad/s).
 * Smaller snakes turn sharply; larger snakes turn more widely.
 * @param {number} mass
 * @returns {number}
 */
export function massToTurnRate(mass) {
  const safeMass = Math.max(0, mass);
  return 1.5 + 4.8 / (1 + Math.pow(safeMass / 65, 0.55));
}

/**
 * Core Snake entity with fixed-spacing polyline path following and boost mechanics.
 */
export class Snake {
  /**
   * @param {object} options
   */
  constructor({
    id,
    name = 'Slither',
    isPlayer = false,
    skin = SKINS[0],
    x = 0,
    y = 0,
    angle = 0,
    mass = INITIAL_PLAYER_MASS,
    spawnProtection = 0,
    aiState = null,
  } = {}) {
    this.id = id;
    this.name = name;
    this.isPlayer = Boolean(isPlayer);
    this.alive = true;
    this.skin = skin || SKINS[0];

    this.x = x;
    this.y = y;
    this.angle = normalizeAngle(angle);
    this.targetAngle = this.angle;
    this.speed = BASE_SNAKE_SPEED;
    this.boosting = false;

    this.mass = Math.max(10, mass);
    this.radius = massToRadius(this.mass);
    this.kills = 0;
    this.spawnProtection = Math.max(0, spawnProtection);
    this.aiState = aiState;

    this._boostDrainAccumulator = 0;
    this.segments = [];
    // Spine history stored oldest-to-newest (head at the end) for O(1) push.
    this._path = [];
    this._initSegments();
  }

  /**
   * Displayed integer score derived from current mass.
   * @returns {number}
   */
  get score() {
    return Math.floor(this.mass);
  }

  /**
   * Initialize spine history and segment coordinates cleanly behind the head.
   */
  _initSegments() {
    const count = massToLength(this.mass);
    const backX = -Math.cos(this.angle);
    const backY = -Math.sin(this.angle);

    this.segments = new Array(count);
    this._path = new Array(count + 2);

    // Populate oldest tail point first, ending at head.
    for (let i = count + 1; i >= 0; i--) {
      const x = this.x + backX * i * SEGMENT_SPACING;
      const y = this.y + backY * i * SEGMENT_SPACING;
      const index = count + 1 - i;
      const prev = this._path[index - 1];
      this._path[index] = { x, y, distance: prev ? Math.hypot(x - prev.x, y - prev.y) : 0 };
    }

    for (let i = 0; i < count; i++) {
      this.segments[i] = {
        x: this.x + backX * i * SEGMENT_SPACING,
        y: this.y + backY * i * SEGMENT_SPACING,
      };
    }
  }

  /**
   * Add mass to the snake (from eating pellets or loot) and update radius/segments.
   * @param {number} amount
   */
  addMass(amount) {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.mass += amount;
    this.radius = massToRadius(this.mass);
    this._syncSegmentsFromPath();
  }

  /**
   * Advance snake steering, movement, boost drain, and segment spine following.
   * @param {number} dt - Clamped time step in seconds.
   * @param {object} [options]
   * @param {number} [options.speedMultiplier=1]
   * @param {number} [options.turnMultiplier=1]
   * @returns {{ boostOrbs: Array<{ x: number, y: number, value: number, color: string }> }}
   */
  update(dt, { speedMultiplier = 1, turnMultiplier = 1 } = {}) {
    const boostOrbs = [];
    if (!this.alive || !Number.isFinite(dt) || dt <= 0) {
      return { boostOrbs };
    }

    if (this.spawnProtection > 0) {
      this.spawnProtection = Math.max(0, this.spawnProtection - dt);
    }

    // Boosting strictly requires mass > MIN_BOOST_MASS.
    this.boosting = Boolean(this.boosting && this.mass > MIN_BOOST_MASS);

    // Turn smoothly toward targetAngle bounded by mass-dependent turn rate.
    const angleDiff = normalizeAngle(this.targetAngle - this.angle);
    const maxTurn = massToTurnRate(this.mass) * turnMultiplier * dt;
    if (Math.abs(angleDiff) <= maxTurn) {
      this.angle = normalizeAngle(this.targetAngle);
    } else {
      this.angle = normalizeAngle(this.angle + Math.sign(angleDiff) * maxTurn);
    }

    const activeBoostMult = this.boosting ? BOOST_SPEED_MULTIPLIER : 1;
    this.speed = BASE_SNAKE_SPEED * speedMultiplier * activeBoostMult;

    this.x += Math.cos(this.angle) * this.speed * dt;
    this.y += Math.sin(this.angle) * this.speed * dt;

    // Cache the incoming edge length once. High refresh rates produce many
    // small edges, all of which would otherwise be measured again every frame.
    const last = this._path[this._path.length - 1];
    const distance = Math.hypot(this.x - last.x, this.y - last.y);
    if (distance > 0.01) {
      this._path.push({ x: this.x, y: this.y, distance });
    } else {
      const prev = this._path[this._path.length - 2];
      last.x = this.x;
      last.y = this.y;
      last.distance = Math.hypot(this.x - prev.x, this.y - prev.y);
    }

    // Drain mass while boosting and emit boost trail orbs behind the tail.
    if (this.boosting) {
      const prevMass = this.mass;
      const nextMass = Math.max(MIN_BOOST_MASS, prevMass - BOOST_MASS_DRAIN_PER_SEC * dt);
      const drained = prevMass - nextMass;
      this.mass = nextMass;
      this._boostDrainAccumulator += drained;

      while (this._boostDrainAccumulator >= BOOST_ORB_VALUE) {
        this._boostDrainAccumulator -= BOOST_ORB_VALUE;
        const tail = this.segments[this.segments.length - 1] || { x: this.x, y: this.y };
        const preTail = this.segments[this.segments.length - 2] || tail;
        let tx = tail.x - preTail.x;
        let ty = tail.y - preTail.y;
        const len = Math.hypot(tx, ty);
        if (len > 1e-4) {
          tx /= len;
          ty /= len;
        } else {
          tx = -Math.cos(this.angle);
          ty = -Math.sin(this.angle);
        }
        const colors = this.skin?.colors || ['#00f5d4'];
        boostOrbs.push({
          x: tail.x + tx * (this.radius * 0.45),
          y: tail.y + ty * (this.radius * 0.45),
          value: BOOST_ORB_VALUE,
          color: colors[this.segments.length % colors.length],
        });
      }

      if (this.mass <= MIN_BOOST_MASS) {
        this.boosting = false;
      }
    }

    this.radius = massToRadius(this.mass);
    this._syncSegmentsFromPath();

    return { boostOrbs };
  }

  /**
   * Place all body segments at exact fixed SEGMENT_SPACING arc-length intervals
   * along the recorded head path.
   */
  _syncSegmentsFromPath() {
    const targetCount = massToLength(this.mass);

    if (!this.segments[0]) {
      this.segments[0] = { x: this.x, y: this.y };
    } else {
      this.segments[0].x = this.x;
      this.segments[0].y = this.y;
    }

    let pIdx = this._path.length - 1;
    let segIdx = 1;
    let nextTargetDist = SEGMENT_SPACING;
    let accumDist = 0;

    let lastDirX = -Math.cos(this.angle);
    let lastDirY = -Math.sin(this.angle);

    while (segIdx < targetCount && pIdx > 0) {
      const cur = this._path[pIdx];
      const prev = this._path[pIdx - 1];
      const dx = prev.x - cur.x;
      const dy = prev.y - cur.y;
      const segLen = cur.distance;

      if (segLen > 1e-6) {
        lastDirX = dx / segLen;
        lastDirY = dy / segLen;

        while (segIdx < targetCount && accumDist + segLen >= nextTargetDist) {
          const t = (nextTargetDist - accumDist) / segLen;
          const sx = cur.x + dx * t;
          const sy = cur.y + dy * t;
          if (this.segments[segIdx]) {
            this.segments[segIdx].x = sx;
            this.segments[segIdx].y = sy;
          } else {
            this.segments[segIdx] = { x: sx, y: sy };
          }
          segIdx++;
          nextTargetDist += SEGMENT_SPACING;
        }
        accumDist += segLen;
      }

      pIdx--;
    }

    // Extrapolate remaining segments along the tail direction if the snake grew
    // faster than the recorded path length.
    let anchor = this.segments[segIdx - 1] || { x: this.x, y: this.y };
    while (segIdx < targetCount) {
      const sx = anchor.x + lastDirX * SEGMENT_SPACING;
      const sy = anchor.y + lastDirY * SEGMENT_SPACING;
      if (this.segments[segIdx]) {
        this.segments[segIdx].x = sx;
        this.segments[segIdx].y = sy;
      } else {
        this.segments[segIdx] = { x: sx, y: sy };
      }
      anchor = this.segments[segIdx];
      segIdx++;
    }

    this.segments.length = targetCount;

    // Trim unused older spine points periodically to keep memory bounded.
    const pruneBefore = Math.max(0, pIdx - 4);
    if (pruneBefore > 32) {
      this._path.splice(0, pruneBefore);
    }
  }
}
