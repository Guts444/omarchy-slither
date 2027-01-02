import {
  ARENA_RADIUS,
  BOT_NAMES,
  DIFFICULTIES,
  FOOD_PALETTE,
  INITIAL_PLAYER_MASS,
  SKINS,
  SPAWN_PROTECTION_SECONDS,
} from './config.mjs';
import { SpatialGrid } from './spatialGrid.mjs';
import { Snake } from './snake.mjs';
import {
  createAIState as defaultCreateAIState,
  computeAISteering as defaultComputeAISteering,
} from './ai.mjs';

const TWO_PI = Math.PI * 2;
const MAX_DT = 0.05;
const MAX_FOODS = 1200;
const LOOT_LIFETIME_SECONDS = 40;
const BOOST_ORB_LIFETIME_SECONDS = 25;
const MAX_PARTICLES = 280;
const MAX_KILL_FEED = 8;

/**
 * Deterministic, DOM-free core Slither simulation engine.
 */
export class GameEngine {
  /**
   * @param {object} [options]
   * @param {Function} [options.createAIState]
   * @param {Function} [options.computeAISteering]
   * @param {Function} [options.rng]
   */
  constructor({
    createAIState = defaultCreateAIState,
    computeAISteering = defaultComputeAISteering,
    rng = Math.random,
  } = {}) {
    this._createAIState = createAIState;
    this._computeAISteering = computeAISteering;
    this.rng = rng;

    this.arenaRadius = ARENA_RADIUS;
    this.mode = 'menu';
    this.time = 0;
    this.difficulty = DIFFICULTIES.medium;

    this.player = null;
    this.snakes = [];
    this.foods = [];
    this.particles = [];
    this.leaderboard = [];
    this.kingId = null;
    this.killFeed = [];
    this.events = [];
    this.summary = null;

    this.foodGrid = new SpatialGrid(160);
    this.segmentGrid = new SpatialGrid(160);

    this._playerInput = { targetAngle: 0, boosting: false };
    this._bestPlayerRank = Infinity;
    this._playerRunStartTime = 0;
    this._peakPlayerScore = 0;
    this._maxSnakeRadius = 20;
    this._nextSnakeId = 1;
    this._nextFoodId = 1;
    this._nextKillId = 1;

    this._foodQueryScratch = [];
    this._segQueryScratch = [];
    this._segmentEntries = [];
  }

  /**
   * Spawn the human player snake cleanly inside the arena.
   * @param {object} [options]
   */
  _spawnPlayer({ playerName = 'Player', skinId, safe = false } = {}) {
    const cleanName = String(playerName ?? '').trim().slice(0, 18) || 'Player';
    const skin = SKINS.find((s) => s.id === skinId) || SKINS[0];

    let x;
    let y;
    let startAngle;
    if (safe) {
      const pt = this._findSafeSpawnPoint();
      x = pt.x;
      y = pt.y;
      const distFromCenter = Math.hypot(x, y);
      startAngle =
        distFromCenter > this.arenaRadius * 0.45
          ? Math.atan2(-y, -x) + (this.rng() - 0.5) * 1.4
          : this.rng() * TWO_PI;
    } else {
      const spawnDist = this.rng() * 220;
      const spawnAngle = this.rng() * TWO_PI;
      x = Math.cos(spawnAngle) * spawnDist;
      y = Math.sin(spawnAngle) * spawnDist;
      startAngle = this.rng() * TWO_PI;
    }

    this.player = new Snake({
      id: `snake-${this._nextSnakeId++}`,
      name: cleanName,
      isPlayer: true,
      skin,
      x,
      y,
      angle: startAngle,
      mass: INITIAL_PLAYER_MASS,
      spawnProtection: SPAWN_PROTECTION_SECONDS,
      aiState: null,
    });

    this._playerInput = { targetAngle: startAngle, boosting: false };
    this._bestPlayerRank = Infinity;
    this._playerRunStartTime = this.time;
    this._peakPlayerScore = Math.floor(this.player.mass);
    this.summary = null;
    this.snakes.push(this.player);
  }

  /**
   * Start a new playable game session for the human player + AI bots (resets world).
   * @param {object} [options]
   * @param {string} [options.playerName='Player']
   * @param {string} [options.difficultyId='medium']
   * @param {string} [options.skinId]
   */
  startNewGame({ playerName = 'Player', difficultyId = 'medium', skinId } = {}) {
    this._resetWorld(difficultyId);
    this.mode = 'playing';

    this._spawnPlayer({ playerName, skinId, safe: false });

    this._spawnInitialFood();
    this._populateBots();
    this._rebuildFoodGrid();
    this._rebuildSegmentGrid();
    this._updateLeaderboard(false);

    return this.getState();
  }

  /**
   * Respawn or drop the player into the existing live arena without resetting AI bots
   * (unless the requested difficulty differs or no world exists yet).
   * @param {object} [options]
   * @param {string} [options.playerName='Player']
   * @param {string} [options.difficultyId]
   * @param {string} [options.skinId]
   */
  respawnPlayer({ playerName = 'Player', difficultyId, skinId } = {}) {
    const targetDiffId = difficultyId || this.difficulty?.id || 'medium';
    if (this.snakes.length === 0 || this.difficulty?.id !== targetDiffId) {
      return this.startNewGame({ playerName, difficultyId: targetDiffId, skinId });
    }

    // Remove any previous player snake reference before spawning a fresh one.
    if (this.player) {
      const prevId = this.player.id;
      this.snakes = this.snakes.filter((s) => s.id !== prevId);
      this.player = null;
    }

    this.mode = 'playing';
    this._spawnPlayer({ playerName, skinId, safe: true });
    this._populateBots();
    this._rebuildSegmentGrid();
    this._updateLeaderboard(false);

    return this.getState();
  }

  /**
   * Return to lobby menu. In persistent mode (reset=false), keeps existing AI bots running
   * as long as the difficulty matches; removes the human player cleanly.
   * @param {object} [options]
   * @param {boolean} [options.reset=false]
   * @param {string} [options.difficultyId]
   */
  returnToMenu({ reset = false, difficultyId } = {}) {
    const targetDiffId = difficultyId || this.difficulty?.id || 'medium';
    if (reset || this.snakes.length === 0 || this.difficulty?.id !== targetDiffId) {
      return this.startAttractMode({ difficultyId: targetDiffId });
    }

    if (this.player) {
      const prevId = this.player.id;
      this.snakes = this.snakes.filter((s) => s.id !== prevId);
      this.player = null;
    }

    this.summary = null;
    this.mode = 'menu';
    this._populateBots();
    this._rebuildSegmentGrid();
    this._updateLeaderboard(false);

    return this.getState();
  }

  /**
   * Start live AI-only attract mode for the lobby menu background.
   * @param {object} [options]
   * @param {string} [options.difficultyId='medium']
   */
  startAttractMode({ difficultyId = 'medium' } = {}) {
    this._resetWorld(difficultyId);
    this.mode = 'menu';
    this.player = null;

    this._spawnInitialFood();
    this._populateBots();
    this._rebuildFoodGrid();
    this._rebuildSegmentGrid();
    this._updateLeaderboard(false);

    return this.getState();
  }

  /**
   * Toggle between 'playing' and 'paused' modes.
   * @returns {boolean} Whether the game is now paused.
   */
  togglePause() {
    if (this.mode === 'playing') {
      this.mode = 'paused';
    } else if (this.mode === 'paused') {
      this.mode = 'playing';
    }
    return this.mode === 'paused';
  }

  /**
   * Explicitly set paused state while in an active game.
   * @param {boolean} paused
   */
  setPaused(paused) {
    if (paused && this.mode === 'playing') {
      this.mode = 'paused';
    } else if (!paused && this.mode === 'paused') {
      this.mode = 'playing';
    }
  }

  /**
   * Feed latest steering angle and boost state from human player input.
   * @param {object} [input]
   * @param {number} [input.targetAngle]
   * @param {boolean} [input.boosting]
   */
  setPlayerInput({ targetAngle, boosting } = {}) {
    if (Number.isFinite(targetAngle)) {
      this._playerInput.targetAngle = targetAngle;
    }
    if (typeof boosting === 'boolean') {
      this._playerInput.boosting = boosting;
    }

    if (this.player && this.player.alive && this.mode === 'playing') {
      this.player.targetAngle = this._playerInput.targetAngle;
      this.player.boosting = this._playerInput.boosting;
    }
  }

  /**
   * Advance the simulation by `dt` seconds.
   * @param {number} dt
   * @returns {object} Current engine state snapshot.
   */
  step(dt) {
    this.events = [];

    if (this.mode === 'paused') {
      return this.getState();
    }
    if (!Number.isFinite(dt) || dt <= 0) {
      return this.getState();
    }

    const clampedDt = Math.min(dt, MAX_DT);
    this.time += clampedDt;

    // 1. Update steering & movement for all alive snakes.
    const newlyEmittedBoostOrbs = [];
    for (let i = 0; i < this.snakes.length; i++) {
      const snake = this.snakes[i];
      if (!snake.alive) continue;

      let speedMultiplier = 1;
      let turnMultiplier = 1;

      if (snake.isPlayer) {
        if (this.mode === 'playing') {
          snake.targetAngle = this._playerInput.targetAngle;
          snake.boosting = this._playerInput.boosting;
        } else {
          snake.boosting = false;
        }
      } else {
        const steering = this._computeAISteering(snake, {
          dt: clampedDt,
          time: this.time,
          arenaRadius: this.arenaRadius,
          difficulty: this.difficulty,
          snakes: this.snakes,
          foodGrid: this.foodGrid,
          segmentGrid: this.segmentGrid,
        });
        if (steering) {
          if (Number.isFinite(steering.targetAngle)) {
            snake.targetAngle = steering.targetAngle;
          }
          snake.boosting = Boolean(steering.boosting);
        }
        speedMultiplier = this.difficulty.botSpeedMultiplier ?? 1;
        turnMultiplier = this.difficulty.botTurnMultiplier ?? 1;
      }

      const { boostOrbs } = snake.update(clampedDt, { speedMultiplier, turnMultiplier });
      if (boostOrbs.length > 0) {
        for (let b = 0; b < boostOrbs.length; b++) {
          const orb = boostOrbs[b];
          const food = this._createFood({
            x: orb.x,
            y: orb.y,
            value: orb.value,
            radius: 4.8,
            isLoot: false,
            color: orb.color,
            expiresAt: this.time + BOOST_ORB_LIFETIME_SECONDS,
          });
          newlyEmittedBoostOrbs.push(food);
        }
      }
    }

    if (newlyEmittedBoostOrbs.length > 0) {
      for (let i = 0; i < newlyEmittedBoostOrbs.length; i++) {
        const orb = newlyEmittedBoostOrbs[i];
        this.foods.push(orb);
        this.foodGrid.insert(orb, orb.x, orb.y);
      }
    }

    // 2. Food expiry, magnet pull & orb consumption.
    let foodDirty = newlyEmittedBoostOrbs.length > 0;
    if (this._expireFood()) {
      foodDirty = true;
    }
    for (let i = 0; i < this.snakes.length; i++) {
      const snake = this.snakes[i];
      if (!snake.alive) continue;

      const magnetRadius = snake.radius * 2.6 + 24;
      const nearbyFoods = this.foodGrid.queryRadius(
        snake.x,
        snake.y,
        magnetRadius,
        this._foodQueryScratch
      );

      for (let f = 0; f < nearbyFoods.length; f++) {
        const food = nearbyFoods[f];
        if (food._eaten) continue;

        const dx = snake.x - food.x;
        const dy = snake.y - food.y;
        const dist = Math.hypot(dx, dy);
        const eatRadius = snake.radius + food.radius + 5;

        if (dist <= eatRadius) {
          food._eaten = true;
          foodDirty = true;
          snake.addMass(food.value);
          this._emitEatParticles(food, snake);
          this.events.push({
            type: food.isLoot ? 'eatLoot' : 'eat',
            snakeId: snake.id,
            isPlayer: snake.isPlayer,
            value: food.value,
            x: food.x,
            y: food.y,
          });
        } else if (dist > 1e-4) {
          const pullFactor = 1 - (dist - eatRadius) / Math.max(1, magnetRadius - eatRadius);
          const pullSpeed = (220 + snake.speed * 0.6) * Math.max(0.25, pullFactor);
          const stepDist = Math.min(dist - eatRadius * 0.5, pullSpeed * clampedDt);
          food.x += (dx / dist) * stepDist;
          food.y += (dy / dist) * stepDist;
          foodDirty = true;
        }
      }
    }

    if (foodDirty) {
      this._pruneEatenFood();
    }
    if (this._replenishAmbientFood()) {
      foodDirty = true;
    }

    // 3. Rebuild segment spatial grid with post-movement coordinates and check collisions.
    this._rebuildSegmentGrid();
    const deaths = this._detectCollisions();

    if (deaths.size > 0) {
      this._resolveDeaths(deaths);
      foodDirty = true;
    }

    // 4. Update particles & prune dead snakes (keep player ref for gameover state).
    this._updateParticles(clampedDt);
    this._removeDeadSnakes();

    // 5. Respawn bots safely to maintain difficulty.botCount.
    const spawnedBots = this._populateBots();
    if (deaths.size > 0 || spawnedBots) {
      this._rebuildSegmentGrid();
    }
    if (this._enforceFoodCap()) {
      foodDirty = true;
    }
    if (foodDirty) {
      this._rebuildFoodGrid();
    }

    // 6. Update leaderboard, kingId, and newLeader events.
    if (this.player && this.player.alive && this.player.score > this._peakPlayerScore) {
      this._peakPlayerScore = this.player.score;
    }
    this._updateLeaderboard(this.mode === 'playing');

    return this.getState();
  }

  /**
   * Return the current simulation snapshot consumed by renderer, audio, and UI.
   * @returns {object}
   */
  getState() {
    return {
      mode: this.mode,
      time: this.time,
      arenaRadius: this.arenaRadius,
      difficulty: this.difficulty,
      player: this.player,
      snakes: this.snakes,
      foods: this.foods,
      particles: this.particles,
      leaderboard: this.leaderboard,
      kingId: this.kingId,
      killFeed: this.killFeed,
      events: this.events,
      summary: this.summary,
    };
  }

  _resetWorld(difficultyId) {
    this.difficulty = DIFFICULTIES[difficultyId] || DIFFICULTIES.medium;
    this.time = 0;
    this.player = null;
    this.snakes = [];
    this.foods = [];
    this.particles = [];
    this.leaderboard = [];
    this.kingId = null;
    this.killFeed = [];
    this.events = [];
    this.summary = null;
    this._bestPlayerRank = Infinity;
    this._playerRunStartTime = 0;
    this._peakPlayerScore = 0;
    this._maxSnakeRadius = 20;
    this._nextSnakeId = 1;
    this._nextFoodId = 1;
    this._nextKillId = 1;
    this.foodGrid.clear();
    this.segmentGrid.clear();
  }

  _createFood({ x, y, value, radius, isLoot, color, expiresAt = null }) {
    // Keep orbs safely inside the circular boundary.
    const maxR = this.arenaRadius - 24;
    const dist = Math.hypot(x, y);
    let fx = x;
    let fy = y;
    if (dist > maxR && dist > 1e-6) {
      const scale = maxR / dist;
      fx *= scale;
      fy *= scale;
    }

    return {
      id: this._nextFoodId++,
      x: fx,
      y: fy,
      value,
      radius,
      isLoot: Boolean(isLoot),
      color: color || FOOD_PALETTE[Math.floor(this.rng() * FOOD_PALETTE.length)],
      pulsePhase: this.rng() * TWO_PI,
      expiresAt: Number.isFinite(expiresAt) ? expiresAt : null,
      _eaten: false,
    };
  }

  _spawnAmbientPellet() {
    const angle = this.rng() * TWO_PI;
    const r = Math.sqrt(this.rng()) * (this.arenaRadius - 70);
    const isRich = this.rng() < 0.18;
    const food = this._createFood({
      x: Math.cos(angle) * r,
      y: Math.sin(angle) * r,
      value: isRich ? 2.8 : 1.0,
      radius: isRich ? 6.6 : 4.5,
      isLoot: false,
      color: FOOD_PALETTE[Math.floor(this.rng() * FOOD_PALETTE.length)],
    });
    this.foods.push(food);
  }

  _spawnInitialFood() {
    const target = Math.min(this.difficulty.foodCount, MAX_FOODS);
    for (let i = 0; i < target; i++) {
      this._spawnAmbientPellet();
    }
  }

  _replenishAmbientFood() {
    let ambientCount = 0;
    for (let i = 0; i < this.foods.length; i++) {
      if (!this.foods[i].isLoot) ambientCount++;
    }
    const target = Math.min(this.difficulty.foodCount, MAX_FOODS);
    let added = false;
    while (ambientCount < target && this.foods.length < MAX_FOODS) {
      this._spawnAmbientPellet();
      ambientCount++;
      added = true;
    }
    return added;
  }

  _expireFood() {
    let expired = false;
    for (let i = 0; i < this.foods.length; i++) {
      const f = this.foods[i];
      if (!f._eaten && f.expiresAt !== null && this.time >= f.expiresAt) {
        f._eaten = true;
        expired = true;
      }
    }
    return expired;
  }

  _enforceFoodCap() {
    if (this.foods.length <= MAX_FOODS) return false;

    let excess = this.foods.length - MAX_FOODS;
    for (let i = 0; i < this.foods.length && excess > 0; i++) {
      const f = this.foods[i];
      if (!f._eaten && (f.isLoot || f.expiresAt !== null)) {
        f._eaten = true;
        excess--;
      }
    }
    for (let i = 0; i < this.foods.length && excess > 0; i++) {
      const f = this.foods[i];
      if (!f._eaten) {
        f._eaten = true;
        excess--;
      }
    }
    this._pruneEatenFood();
    return true;
  }

  _pruneEatenFood() {
    let write = 0;
    for (let i = 0; i < this.foods.length; i++) {
      if (!this.foods[i]._eaten) {
        this.foods[write++] = this.foods[i];
      }
    }
    this.foods.length = write;
  }

  _populateBots() {
    let currentBots = 0;
    for (let i = 0; i < this.snakes.length; i++) {
      if (!this.snakes[i].isPlayer && this.snakes[i].alive) {
        currentBots++;
      }
    }

    let added = false;
    while (currentBots < this.difficulty.botCount) {
      this._spawnBot();
      currentBots++;
      added = true;
    }
    return added;
  }

  _pickBotName() {
    const activeNames = new Set();
    for (let i = 0; i < this.snakes.length; i++) {
      activeNames.add(this.snakes[i].name);
    }

    const startIdx = Math.floor(this.rng() * BOT_NAMES.length);
    for (let offset = 0; offset < BOT_NAMES.length; offset++) {
      const candidate = BOT_NAMES[(startIdx + offset) % BOT_NAMES.length];
      if (!activeNames.has(candidate)) {
        return candidate;
      }
    }
    return `${BOT_NAMES[startIdx]}-${this._nextSnakeId}`;
  }

  _findSafeSpawnPoint() {
    const maxSpawnR = this.arenaRadius * 0.78;
    let bestX = 0;
    let bestY = 0;
    let bestMinDistSq = -1;

    for (let attempt = 0; attempt < 24; attempt++) {
      const angle = this.rng() * TWO_PI;
      const dist = Math.sqrt(this.rng()) * maxSpawnR;
      const cx = Math.cos(angle) * dist;
      const cy = Math.sin(angle) * dist;

      let minDistSq = Infinity;
      for (let s = 0; s < this.snakes.length; s++) {
        const snake = this.snakes[s];
        if (!snake.alive) continue;
        const segs = snake.segments;
        for (let k = 0; k < segs.length; k += 3) {
          const dx = cx - segs[k].x;
          const dy = cy - segs[k].y;
          const dSq = dx * dx + dy * dy;
          if (dSq < minDistSq) minDistSq = dSq;
        }
        const tail = segs[segs.length - 1];
        if (tail) {
          const dx = cx - tail.x;
          const dy = cy - tail.y;
          const dSq = dx * dx + dy * dy;
          if (dSq < minDistSq) minDistSq = dSq;
        }
      }

      if (minDistSq > bestMinDistSq) {
        bestMinDistSq = minDistSq;
        bestX = cx;
        bestY = cy;
      }

      if (minDistSq >= 420 * 420) {
        break;
      }
    }

    return { x: bestX, y: bestY };
  }

  _spawnBot() {
    const { x, y } = this._findSafeSpawnPoint();
    const distFromCenter = Math.hypot(x, y);
    const angle =
      distFromCenter > this.arenaRadius * 0.45
        ? Math.atan2(-y, -x) + (this.rng() - 0.5) * 1.4
        : this.rng() * TWO_PI;

    const [minMass, maxMass] = this.difficulty.botInitialMassRange;
    const mass = minMass + this.rng() * (maxMass - minMass);
    const botSkins = SKINS.length > 1 ? SKINS.slice(1) : SKINS;
    const skin = botSkins[Math.floor(this.rng() * botSkins.length)];

    const bot = new Snake({
      id: `snake-${this._nextSnakeId++}`,
      name: this._pickBotName(),
      isPlayer: false,
      skin,
      x,
      y,
      angle,
      mass,
      spawnProtection: SPAWN_PROTECTION_SECONDS,
      aiState: null,
    });

    bot.aiState = this._createAIState(bot, this.difficulty, this.rng);
    this.snakes.push(bot);
    return bot;
  }

  _rebuildFoodGrid() {
    this.foodGrid.clear();
    for (let i = 0; i < this.foods.length; i++) {
      const f = this.foods[i];
      if (!f._eaten) {
        this.foodGrid.insert(f, f.x, f.y);
      }
    }
  }

  _rebuildSegmentGrid() {
    this.segmentGrid.clear();
    let maxRadius = 16;
    let count = 0;

    for (let s = 0; s < this.snakes.length; s++) {
      const snake = this.snakes[s];
      if (!snake.alive) continue;
      if (snake.radius > maxRadius) {
        maxRadius = snake.radius;
      }

      const segs = snake.segments;
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        // AI queries the previous tick while snakes move in turn. Reuse the
        // snapshots only here, after movement, rather than indexing live segments.
        let entry = this._segmentEntries[count];
        if (!entry) {
          entry = {};
          this._segmentEntries.push(entry);
        }
        count++;
        entry.snakeId = snake.id;
        entry.snake = snake;
        entry.x = seg.x;
        entry.y = seg.y;
        entry.radius = snake.radius;
        entry.index = i;
        entry.isHead = i === 0;
        this.segmentGrid.insert(entry, seg.x, seg.y);
      }
    }

    this._segmentEntries.length = count;
    this._maxSnakeRadius = maxRadius;
  }

  _detectCollisions() {
    const deaths = new Map();

    // 1. Arena boundary check (applies even during spawnProtection).
    for (let i = 0; i < this.snakes.length; i++) {
      const snake = this.snakes[i];
      if (!snake.alive) continue;
      if (Math.hypot(snake.x, snake.y) + snake.radius >= this.arenaRadius) {
        deaths.set(snake.id, { victim: snake, killer: null, reason: 'boundary' });
      }
    }

    // 2. Snake-vs-snake collisions (NO self-collision; respect spawnProtection).
    for (let i = 0; i < this.snakes.length; i++) {
      const snake = this.snakes[i];
      if (!snake.alive || snake.spawnProtection > 0) continue;

      const searchRadius = snake.radius + this._maxSnakeRadius + 4;
      const nearbySegs = this.segmentGrid.queryRadius(
        snake.x,
        snake.y,
        searchRadius,
        this._segQueryScratch
      );

      // Track other snakes with which head-to-head contact occurred this tick
      // so a larger winner isn't also killed by the loser's neck segment #1.
      const headCollisionWith = new Set();
      for (let j = 0; j < nearbySegs.length; j++) {
        const entry = nearbySegs[j];
        if (!entry.isHead || entry.snakeId === snake.id) continue;
        const other = entry.snake;
        if (!other.alive || other.spawnProtection > 0) continue;

        const dx = snake.x - other.x;
        const dy = snake.y - other.y;
        const hitDist = snake.radius + other.radius;
        if (dx * dx + dy * dy <= hitDist * hitDist) {
          headCollisionWith.add(other.id);
          if (snake.mass < other.mass * 0.85) {
            if (!deaths.has(snake.id)) {
              deaths.set(snake.id, { victim: snake, killer: other, reason: 'head-to-head' });
            }
          } else if (other.mass < snake.mass * 0.85) {
            if (!deaths.has(other.id)) {
              deaths.set(other.id, { victim: other, killer: snake, reason: 'head-to-head' });
            }
          } else {
            if (!deaths.has(snake.id)) {
              deaths.set(snake.id, { victim: snake, killer: other, reason: 'head-to-head' });
            }
            if (!deaths.has(other.id)) {
              deaths.set(other.id, { victim: other, killer: snake, reason: 'head-to-head' });
            }
          }
        }
      }

      if (deaths.has(snake.id)) continue;

      for (let j = 0; j < nearbySegs.length; j++) {
        const entry = nearbySegs[j];
        if (entry.isHead || entry.snakeId === snake.id) continue;
        const other = entry.snake;
        if (!other.alive || other.spawnProtection > 0) continue;
        if (headCollisionWith.has(other.id)) continue;

        const dx = snake.x - entry.x;
        const dy = snake.y - entry.y;
        const hitDist = snake.radius + entry.radius;
        if (dx * dx + dy * dy <= hitDist * hitDist) {
          deaths.set(snake.id, { victim: snake, killer: other, reason: 'head-to-body' });
          break;
        }
      }
    }

    return deaths;
  }

  _resolveDeaths(deaths) {
    for (const { victim, killer, reason } of deaths.values()) {
      victim.alive = false;
      victim.boosting = false;

      if (killer && killer.id !== victim.id) {
        killer.kills += 1;
        this.events.push({
          type: 'kill',
          killerId: killer.id,
          killerName: killer.name,
          victimId: victim.id,
          victimName: victim.name,
          victimMass: Math.floor(victim.mass),
          isPlayer: Boolean(killer.isPlayer),
          killerIsPlayer: Boolean(killer.isPlayer),
        });
      }

      this.killFeed.unshift({
        id: this._nextKillId++,
        time: this.time,
        killerId: killer ? killer.id : null,
        killerName: killer ? killer.name : null,
        victimId: victim.id,
        victimName: victim.name,
        killerIsPlayer: Boolean(killer?.isPlayer),
        victimIsPlayer: Boolean(victim.isPlayer),
        reason,
      });
      if (this.killFeed.length > MAX_KILL_FEED) {
        this.killFeed.length = MAX_KILL_FEED;
      }

      this._dissolveSnakeIntoLoot(victim);
      this._emitDeathParticles(victim);

      if (victim.isPlayer) {
        this.mode = 'gameover';
        const finalScore = Math.floor(victim.mass);
        this.summary = {
          playerName: victim.name,
          score: finalScore,
          finalLength: finalScore,
          finalMass: finalScore,
          peakScore: Math.max(finalScore, this._peakPlayerScore),
          kills: victim.kills,
          survivalTime: Math.max(0, this.time - this._playerRunStartTime),
          bestRank: Number.isFinite(this._bestPlayerRank) ? this._bestPlayerRank : 1,
          eliminatedBy: reason === 'boundary' ? 'Arena Boundary' : (killer ? killer.name : 'Unknown'),
          reason,
          difficultyId: this.difficulty.id,
          difficultyLabel: this.difficulty.label,
        };
        this.events.push({
          type: 'playerDied',
          summary: this.summary,
        });
      }
    }
  }

  _dissolveSnakeIntoLoot(victim) {
    const segs = victim.segments;
    if (!segs || segs.length === 0) return;

    const totalLootMass = Math.max(14, victim.mass * 0.72);
    const orbCount = Math.min(110, Math.max(6, Math.round(segs.length * 0.55)));
    const valuePerOrb = totalLootMass / orbCount;
    const orbRadius = Math.min(16, 6.5 + Math.sqrt(valuePerOrb) * 1.15);
    const colors = victim.skin?.colors?.length ? victim.skin.colors : FOOD_PALETTE;
    const scatter = victim.radius * 0.65;

    for (let i = 0; i < orbCount; i++) {
      const segIndex = Math.min(segs.length - 1, Math.floor((i / orbCount) * segs.length));
      const seg = segs[segIndex];
      const jitterAngle = this.rng() * TWO_PI;
      const jitterDist = this.rng() * scatter;
      this.foods.push(
        this._createFood({
          x: seg.x + Math.cos(jitterAngle) * jitterDist,
          y: seg.y + Math.sin(jitterAngle) * jitterDist,
          value: valuePerOrb,
          radius: orbRadius,
          isLoot: true,
          color: colors[i % colors.length],
          expiresAt: this.time + LOOT_LIFETIME_SECONDS,
        })
      );
    }
  }

  _emitEatParticles(food, snake) {
    if (!snake.isPlayer && !food.isLoot) return;
    if (this.particles.length >= MAX_PARTICLES) return;

    const count = food.isLoot ? 4 : 2;
    for (let i = 0; i < count; i++) {
      if (this.particles.length >= MAX_PARTICLES) break;
      const angle = this.rng() * TWO_PI;
      const speed = 45 + this.rng() * 90;
      const maxLife = 0.25 + this.rng() * 0.2;
      this.particles.push({
        x: food.x,
        y: food.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        radius: food.isLoot ? 3.8 : 2.5,
        color: food.color,
        life: maxLife,
        maxLife,
        alpha: 1,
      });
    }
  }

  _emitDeathParticles(victim) {
    const segs = victim.segments;
    if (!segs || segs.length === 0) return;

    const colors = victim.skin?.colors?.length ? victim.skin.colors : FOOD_PALETTE;
    const count = Math.min(30, Math.max(14, Math.floor(segs.length * 0.5)));

    for (let i = 0; i < count; i++) {
      if (this.particles.length >= MAX_PARTICLES) break;
      const seg = segs[Math.floor((i / count) * segs.length)];
      const angle = this.rng() * TWO_PI;
      const speed = 70 + this.rng() * 190;
      const maxLife = 0.45 + this.rng() * 0.4;
      this.particles.push({
        x: seg.x,
        y: seg.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        radius: 3 + this.rng() * 4.5,
        color: colors[i % colors.length],
        life: maxLife,
        maxLife,
        alpha: 1,
      });
    }
  }

  _updateParticles(dt) {
    const damping = Math.pow(0.08, dt);
    let write = 0;
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) continue;

      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= damping;
      p.vy *= damping;
      p.alpha = Math.max(0, p.life / p.maxLife);
      this.particles[write++] = p;
    }
    this.particles.length = write;
  }

  _removeDeadSnakes() {
    let write = 0;
    for (let i = 0; i < this.snakes.length; i++) {
      if (this.snakes[i].alive) {
        this.snakes[write++] = this.snakes[i];
      }
    }
    this.snakes.length = write;
  }

  _updateLeaderboard(emitLeaderEvent) {
    const sorted = [...this.snakes].sort((a, b) => {
      if (b.mass !== a.mass) return b.mass - a.mass;
      if (b.kills !== a.kills) return b.kills - a.kills;
      return a.id.localeCompare(b.id);
    });

    const prevKingId = this.kingId;
    this.leaderboard = sorted.map((s, idx) => {
      const rank = idx + 1;
      if (s.isPlayer && rank < this._bestPlayerRank) {
        this._bestPlayerRank = rank;
      }
      return {
        id: s.id,
        name: s.name,
        score: s.score,
        mass: Math.floor(s.mass),
        kills: s.kills,
        isPlayer: s.isPlayer,
        skin: s.skin,
        rank,
      };
    });

    this.kingId = this.leaderboard.length > 0 ? this.leaderboard[0].id : null;

    if (emitLeaderEvent && prevKingId && this.kingId && this.kingId !== prevKingId) {
      this.events.push({
        type: 'newLeader',
        kingId: this.kingId,
        kingName: this.leaderboard[0].name,
        isPlayer: Boolean(this.leaderboard[0].isPlayer),
      });
    }
  }
}
