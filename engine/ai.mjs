import {
  BASE_SNAKE_SPEED,
  BOOST_SPEED_MULTIPLIER,
  MIN_BOOST_MASS,
} from './config.mjs';
import { massToTurnRate } from './snake.mjs';

const TWO_PI = Math.PI * 2;

const PROFILES = {
  easy: {
    difficultyId: 'easy',
    personalities: ['grazer', 'drifter'],
    defaultReactionMs: 260,
    minReactionMs: 200,
    defaultLookahead: 150,
    foodSearchRadius: 290,
    lootBias: 1.05,
    clusterBonusFactor: 0.0,
    wallMargin: 210,
    safetyBuffer: 10,
    headThreatBuffer: 8,
    rayCount: 5,
    rayHalfSpan: 0.88,
    emergencyRayHalfSpan: 1.4,
    predictiveHeadAvoid: false,
    avoidLargerHeadBias: 0.15,
    canCutOff: false,
    canCoil: false,
    canGuardLoot: false,
    boostReserveMass: MIN_BOOST_MASS + 14,
    offensiveReserveMass: MIN_BOOST_MASS + 18,
    defaultBoostChance: 0.08,
    steerRate: 4.0,
  },
  medium: {
    difficultyId: 'medium',
    personalities: ['scavenger', 'cautious', 'opportunist'],
    defaultReactionMs: 120,
    minReactionMs: 80,
    defaultLookahead: 250,
    foodSearchRadius: 560,
    lootBias: 3.1,
    clusterBonusFactor: 0.35,
    wallMargin: 360,
    safetyBuffer: 18,
    headThreatBuffer: 15,
    rayCount: 13,
    rayHalfSpan: 2.25,
    emergencyRayHalfSpan: 2.75,
    predictiveHeadAvoid: false,
    avoidLargerHeadBias: 1.0,
    canCutOff: true,
    canCoil: false,
    canGuardLoot: false,
    boostReserveMass: MIN_BOOST_MASS + 6,
    offensiveReserveMass: MIN_BOOST_MASS + 10,
    defaultBoostChance: 0.35,
    steerRate: 14.0,
  },
  hard: {
    difficultyId: 'hard',
    personalities: ['interceptor', 'coiler', 'apex'],
    defaultReactionMs: 45,
    minReactionMs: 25,
    defaultLookahead: 360,
    foodSearchRadius: 840,
    lootBias: 4.8,
    clusterBonusFactor: 0.6,
    wallMargin: 440,
    safetyBuffer: 18,
    headThreatBuffer: 16,
    rayCount: 21,
    rayHalfSpan: 2.85,
    emergencyRayHalfSpan: Math.PI,
    predictiveHeadAvoid: true,
    avoidLargerHeadBias: 1.35,
    canCutOff: true,
    canCoil: true,
    canGuardLoot: true,
    boostReserveMass: MIN_BOOST_MASS + 4,
    offensiveReserveMass: MIN_BOOST_MASS + 9,
    defaultBoostChance: 0.72,
    steerRate: 100.0,
  },
};

// Reusable per-frame scratch buffers to avoid allocations inside 60fps AI ticks.
const _foodScratch = [];
const _lootScratch = [];
const _segScratch = [];
const _obstacles = [];
let obstacleCount = 0;
let bodyCount = 0;
const predictionTimes = [0.22, 0.44];
const _rayAngles = [];
const _rayClearances = [];
const _raySmoothed = [];

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function normalizeAngle(angle) {
  let a = angle % TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  else if (a < -Math.PI) a += TWO_PI;
  return a;
}

function angleDiff(from, to) {
  return normalizeAngle(to - from);
}

function lerpAngle(from, to, maxStep) {
  const diff = angleDiff(from, to);
  if (Math.abs(diff) <= maxStep) return normalizeAngle(to);
  return normalizeAngle(from + Math.sign(diff) * maxStep);
}

function nextRand(aiState) {
  let t = (aiState.seed += 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function resolveDifficultyId(difficultyConfig) {
  const raw = String(difficultyConfig?.id || 'medium').toLowerCase();
  if (raw === 'easy' || raw === 'medium' || raw === 'hard') return raw;
  return 'medium';
}

function getSnakeTurnDynamics(difficultyConfig, snake) {
  const speedMult = difficultyConfig?.botSpeedMultiplier ?? 1;
  const turnMult = difficultyConfig?.botTurnMultiplier ?? 1;
  const effectiveSpeed =
    snake.speed ||
    BASE_SNAKE_SPEED * speedMult * (snake.boosting ? BOOST_SPEED_MULTIPLIER : 1);
  const turnRate = Math.max(0.8, massToTurnRate(snake.mass || 30) * turnMult);
  const turnRadius = effectiveSpeed / turnRate;
  return { effectiveSpeed, turnRate, turnRadius };
}

function getEffectiveLookahead(profile, difficultyConfig, snake, turnRadius) {
  const configured = Number.isFinite(difficultyConfig?.hazardLookahead)
    ? difficultyConfig.hazardLookahead
    : profile.defaultLookahead;
  const speedScale = snake.boosting ? 1.28 : 1.0;
  const radiusScale = Math.max(0, (snake.radius || 12) - 12) * 1.4;
  if (profile.difficultyId === 'easy') {
    return Math.max(95, configured * speedScale + radiusScale);
  }
  const extraTurnRadius = Math.max(0, turnRadius - 55);
  const turnScale = profile.difficultyId === 'hard' ? 1.4 : 0.9;
  return Math.max(95, configured * speedScale + radiusScale + extraTurnRadius * turnScale);
}

function getReactionSeconds(profile, difficultyConfig) {
  const ms = Number.isFinite(difficultyConfig?.reactionIntervalMs)
    ? Math.max(profile.minReactionMs, difficultyConfig.reactionIntervalMs)
    : profile.defaultReactionMs;
  return ms / 1000;
}

/**
 * Initialize per-bot AI state stored on `snake.aiState`.
 */
export function createAIState(snake, difficultyConfig, rng = Math.random) {
  const difficultyId = resolveDifficultyId(difficultyConfig);
  const profile = PROFILES[difficultyId];
  const personalities = profile.personalities;
  const pIndex = Math.min(
    personalities.length - 1,
    Math.floor(clamp(rng(), 0, 0.999999) * personalities.length)
  );
  const initialAngle = Number.isFinite(snake?.angle)
    ? normalizeAngle(snake.angle)
    : rng() * TWO_PI - Math.PI;
  const seed = ((rng() * 0xffffffff) >>> 0) || 1;

  return {
    difficultyId,
    personality: personalities[pIndex],
    decisionTimer: 0,
    wanderAngle: initialAngle,
    wanderTimer: 0.6 + rng() * 1.4,
    targetCoords: null,
    targetMode: 'wander',
    targetSnakeId: null,
    evadeTimer: 0,
    evadeAngle: initialAngle,
    evadeSide: rng() < 0.5 ? 1 : -1,
    boostTimer: 0,
    boostCooldown: 0,
    coilDirection: rng() < 0.5 ? 1 : -1,
    coilTimer: 0,
    guardCenter: null,
    guardTimer: 0,
    lastTargetAngle: initialAngle,
    seed,
  };
}

/**
 * Closed-form distance from (x, y) along unit ray (ux, uy) to inside boundary circle R.
 */
function rayDistanceToWall(x, y, ux, uy, effectiveRadius) {
  const rSq = effectiveRadius * effectiveRadius;
  const distSq = x * x + y * y;
  const b = x * ux + y * uy;
  const c = distSq - rSq;

  if (c >= 0) {
    // Already outside safe margin: outward rays get 0 clearance; inward rays recover distance.
    if (b >= 0) return 0;
    const disc = b * b - c;
    return disc > 0 ? Math.max(0, -b - Math.sqrt(disc)) : 0;
  }

  const disc = b * b - c;
  if (disc <= 0) return 0;
  return Math.max(0, -b + Math.sqrt(disc));
}

// Each bot consumes the scratch list synchronously before the next one starts.
function addObstacle(dx, dy, distSq, rSum, minArrivalTime) {
  let obs = _obstacles[obstacleCount];
  if (!obs) {
    obs = {};
    _obstacles.push(obs);
  }
  obstacleCount++;
  obs.dx = dx;
  obs.dy = dy;
  obs.distSq = distSq;
  obs.rSum = rSum;
  obs.minArrivalTime = minArrivalTime;
}

/**
 * Populate `_obstacles` with nearby enemy segment disks and (for Hard) predicted enemy head disks.
 */
function collectObstacles(snake, context, profile, lookahead) {
  obstacleCount = 0;
  const myRadius = snake.radius || 12;
  const mySpeed =
    snake.speed || (snake.boosting ? BASE_SNAKE_SPEED * BOOST_SPEED_MULTIPLIER : BASE_SNAKE_SPEED);
  const queryRadius = lookahead + myRadius + 130;
  const segmentGrid = context.segmentGrid;

  if (segmentGrid && typeof segmentGrid.queryRadius === 'function') {
    _segScratch.length = 0;
    segmentGrid.queryRadius(snake.x, snake.y, queryRadius, _segScratch);

    for (let i = 0; i < _segScratch.length; i++) {
      const entry = _segScratch[i];
      if (!entry || entry.snakeId === snake.id) continue;
      const other = entry.snake;
      if (other && other.alive === false) continue;

      const dx = entry.x - snake.x;
      const dy = entry.y - snake.y;
      const distSq = dx * dx + dy * dy;
      if (distSq > queryRadius * queryRadius) continue;

      let buffer = profile.safetyBuffer;
      if (profile.difficultyId === 'medium' && snake.aiState?.personality === 'cautious') {
        buffer += 10;
      }
      if (entry.isHead && other) {
        const isDangerHead = (other.mass || 30) >= (snake.mass || 30) * 0.85;
        buffer += profile.headThreatBuffer * (isDangerHead ? profile.avoidLargerHeadBias : 0.45);
      }

      const rSum = myRadius + (entry.radius || 12) + buffer;
      addObstacle(dx, dy, distSq, rSum, 0);
    }
  }

  bodyCount = obstacleCount;

  // Hard bots project nearby enemy heads forward to anticipate cut-offs and head-on traps.
  if (profile.predictiveHeadAvoid && Array.isArray(context.snakes)) {
    for (let s = 0; s < context.snakes.length; s++) {
      const other = context.snakes[s];
      if (!other || other.id === snake.id || other.alive === false) continue;

      const baseDx = other.x - snake.x;
      const baseDy = other.y - snake.y;
      const baseDistSq = baseDx * baseDx + baseDy * baseDy;
      const maxCheck = queryRadius + 240;
      if (baseDistSq > maxCheck * maxCheck) continue;

      const otherSpeed =
        other.speed || (other.boosting ? BASE_SNAKE_SPEED * BOOST_SPEED_MULTIPLIER : BASE_SNAKE_SPEED);
      const vx = Math.cos(other.angle || 0) * otherSpeed;
      const vy = Math.sin(other.angle || 0) * otherSpeed;
      const otherRadius = other.radius || 12;
      const isDangerousOrBoosting =
        (other.mass || 30) >= (snake.mass || 30) * 0.85;
      const largerBonus = isDangerousOrBoosting ? 14 : 4;

      for (let p = 0; p < predictionTimes.length; p++) {
        const t = predictionTimes[p];
        const px = baseDx + vx * t;
        const py = baseDy + vy * t;
        const distSq = px * px + py * py;
        if (distSq > queryRadius * queryRadius) continue;

        const uncertaintyScale = (snake.mass || 30) > 250 ? 0.24 : 0.16;
        const uncertainty = otherSpeed * t * uncertaintyScale;
        const rSum = myRadius + otherRadius + profile.safetyBuffer + largerBonus + uncertainty;
        // Crossing ahead of the predicted spot well before the enemy arrives is a valid cut-off,
        // whereas arriving near or after `t` means head-on impact or hitting their trailing body.
        const minHitDist = Math.max(0, mySpeed * (t - 0.14));
        addObstacle(px, py, distSq, rSum, minHitDist);
      }
    }
  }
}

/**
 * Compute exact ray clearance along unit vector (ux, uy) up to `maxDist`.
 */
function measureRayClearance(snake, ux, uy, maxDist, effectiveWallRadius) {
  let minClearance = Math.min(
    maxDist,
    rayDistanceToWall(snake.x, snake.y, ux, uy, effectiveWallRadius)
  );

  for (let i = 0; i < obstacleCount; i++) {
    const obs = _obstacles[i];
    const proj = obs.dx * ux + obs.dy * uy;
    if (proj <= -obs.rSum || proj - obs.rSum >= minClearance) continue;

    const perpSq = obs.distSq - proj * proj;
    const rSq = obs.rSum * obs.rSum;
    if (perpSq >= rSq) continue;

    const hitDist = Math.max(0, proj - Math.sqrt(rSq - perpSq));
    if (hitDist < obs.minArrivalTime) {
      continue;
    }
    if (hitDist < minClearance) {
      minClearance = hitDist;
      if (minClearance <= 0) return 0;
    }
  }

  return minClearance;
}

/**
 * Measure clearance along a specific target direction using current `_obstacles`.
 */
function measureDirectionClearance(snake, angle, maxDist, effectiveWallRadius) {
  return measureRayClearance(snake, Math.cos(angle), Math.sin(angle), maxDist, effectiveWallRadius);
}

/**
 * Evaluate multi-ray fan around `snake.angle` and select safest direction toward `desiredAngle`.
 */
function steerWithRays(snake, aiState, context, profile, lookahead, desiredAngle, emergencyOnly, dynamics) {
  const arenaRadius = context.arenaRadius || 3600;
  const myRadius = snake.radius || 12;
  const turnRadius = dynamics ? dynamics.turnRadius : 50;
  const turnRate = dynamics ? dynamics.turnRate : 3.5;

  const effectiveWallMargin =
    profile.difficultyId === 'easy'
      ? profile.wallMargin
      : Math.max(profile.wallMargin, turnRadius * 2.1 + 140);
  const wallHardRadius = Math.max(100, arenaRadius - myRadius - Math.max(28, effectiveWallMargin * 0.25));

  const forwardClearance = measureDirectionClearance(snake, snake.angle, lookahead, wallHardRadius);
  const leftTunnel = measureDirectionClearance(snake, snake.angle - 0.24, lookahead, wallHardRadius);
  const rightTunnel = measureDirectionClearance(snake, snake.angle + 0.24, lookahead, wallHardRadius);
  const tunnelClearance = Math.min(forwardClearance, leftTunnel * 1.08, rightTunnel * 1.08);

  const distFromCenter = Math.hypot(snake.x, snake.y);
  const nearWall = distFromCenter > arenaRadius - effectiveWallMargin;
  const criticalWall = distFromCenter > arenaRadius - effectiveWallMargin * 0.55;
  const boostFactor = snake.boosting ? 1.2 : 1.0;

  let dangerThreshold;
  if (profile.difficultyId === 'easy') {
    dangerThreshold = Math.min(lookahead * 0.72, 110 * boostFactor);
  } else {
    const baseDanger = (profile.difficultyId === 'medium' ? 165 : 210) * boostFactor;
    const largeSnakeTurnDanger =
      (snake.mass || 30) > 220
        ? turnRadius * (profile.difficultyId === 'hard' ? 1.65 : 1.35) + myRadius * 2.0
        : 0;
    dangerThreshold = Math.min(lookahead * 0.76, Math.max(baseDanger, largeSnakeTurnDanger));
  }
  const inDanger = tunnelClearance < dangerThreshold || criticalWall;

  if (!inDanger && !nearWall && !emergencyOnly) {
    const desiredClearance = measureDirectionClearance(
      snake,
      desiredAngle,
      lookahead * 0.85,
      wallHardRadius
    );
    if (desiredClearance >= dangerThreshold * 0.85) {
      return {
        angle: desiredAngle,
        inDanger: false,
        criticalThreat: false,
        forwardClearance: tunnelClearance,
        bestClearance: desiredClearance,
      };
    }
  }

  const desiredClearance = measureDirectionClearance(
    snake,
    desiredAngle,
    lookahead * 0.85,
    wallHardRadius
  );
  // If the chosen strategic angle itself is unobstructed beyond safe margin (e.g. turning into an open intercept),
  // avoid false-alarm evasion when `snake.angle` simply hasn't finished rotating toward `desiredAngle`,
  // UNLESS the direct forward path (`forwardClearance`) is actually blocked by an approaching hazard.
  if (
    !criticalWall &&
    !nearWall &&
    !emergencyOnly &&
    desiredClearance >= dangerThreshold * 1.15 &&
    forwardClearance >= dangerThreshold * 0.82 &&
    tunnelClearance > Math.max(myRadius * 3.5, turnRadius * 1.15)
  ) {
    return {
      angle: desiredAngle,
      inDanger: false,
      criticalThreat: false,
      forwardClearance: desiredClearance,
      bestClearance: desiredClearance,
    };
  }

  const criticalThreat =
    tunnelClearance < Math.max(dangerThreshold * 0.58, turnRadius * 1.15) ||
    distFromCenter > arenaRadius - myRadius - Math.max(80, turnRadius * 1.1);

  const span = criticalThreat || profile.difficultyId !== 'easy'
    ? profile.emergencyRayHalfSpan
    : profile.rayHalfSpan;
  const rayCount = profile.rayCount;

  _rayAngles.length = 0;
  _rayClearances.length = 0;
  _raySmoothed.length = 0;

  for (let i = 0; i < rayCount; i++) {
    const frac = rayCount === 1 ? 0 : (i / (rayCount - 1)) * 2 - 1;
    const offset = frac * span;
    const theta = normalizeAngle(snake.angle + offset);
    _rayAngles.push(theta);
    _rayClearances.push(measureDirectionClearance(snake, theta, lookahead, wallHardRadius));
  }

  // Smooth neighbor clearances on Medium/Hard so bots prefer wide escape exits over closing gaps.
  for (let i = 0; i < rayCount; i++) {
    const c = _rayClearances[i];
    if (profile.difficultyId === 'easy') {
      _raySmoothed.push(c);
    } else {
      const cPrev = i > 0 ? _rayClearances[i - 1] : c * 0.85;
      const cNext = i < rayCount - 1 ? _rayClearances[i + 1] : c * 0.85;
      _raySmoothed.push(0.54 * c + 0.23 * Math.min(c, cPrev) + 0.23 * Math.min(c, cNext));
    }
  }

  const inwardAngle = Math.atan2(-snake.y, -snake.x);
  const wallUrgency = nearWall
    ? clamp((distFromCenter - (arenaRadius - effectiveWallMargin)) / effectiveWallMargin, 0, 1)
    : 0;

  let bestIndex = Math.floor(rayCount / 2);
  let bestScore = -Infinity;

  for (let i = 0; i < rayCount; i++) {
    const theta = _rayAngles[i];
    const clear = _raySmoothed[i];
    const rawClear = _rayClearances[i];
    const normClear = clear / lookahead;

    const goalAlign = Math.cos(angleDiff(theta, desiredAngle));
    const turnOffset = Math.abs(angleDiff(snake.angle, theta));
    const wallAlign = nearWall ? Math.cos(angleDiff(theta, inwardAngle)) : 0;

    // Maintain turn-side commitment during active evasion to avoid head-on oscillation.
    const side = angleDiff(snake.angle, theta) >= 0 ? 1 : -1;
    const sideBonus = aiState.evadeTimer > 0 && side === aiState.evadeSide ? ((snake.mass || 30) > 250 ? 0.45 : 0.18) : 0;

    let score;
    if (inDanger || nearWall) {
      // Safety first when obstructed or close to arena wall, with mild preference toward goal/inward.
      const minSafeClear = Math.max(
        myRadius * 2.5,
        profile.difficultyId !== 'easy' && (snake.mass || 30) > 250 ? turnRadius * 1.1 : 0
      );
      const penaltyTooTight = rawClear < minSafeClear ? -1.6 : 0;
      const uTurnPenalty =
        (snake.mass || 30) > 220 && turnOffset > 2.0 ? (turnOffset - 2.0) * 0.5 : 0;
      score =
        normClear * 2.45 +
        goalAlign * (criticalThreat ? 0.2 : 0.5) +
        wallAlign * wallUrgency * 1.4 -
        turnOffset * 0.22 -
        uTurnPenalty +
        sideBonus +
        penaltyTooTight;
    } else {
      score =
        normClear * 1.45 +
        goalAlign * 1.15 -
        turnOffset * 0.12 +
        sideBonus;
    }

    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }

  const chosenAngle = _rayAngles[bestIndex];
  if (inDanger || criticalThreat) {
    const chosenTurn = angleDiff(snake.angle, chosenAngle);
    const chosenClear = _rayClearances[bestIndex];
    if (Math.abs(chosenTurn) > 0.12) {
      if ((snake.mass || 30) > 250) {
        if (aiState.evadeTimer <= 0 || chosenClear > lookahead * 0.7) {
          if (aiState.evadeTimer <= 0) {
            aiState.evadeSide = chosenTurn >= 0 ? 1 : -1;
          }
          const baseHold = profile.difficultyId === 'hard' ? 0.36 : 0.4;
          aiState.evadeTimer = clamp(baseHold * (3.0 / Math.max(1.2, turnRate)), 0.28, 0.7);
        }
      } else if (aiState.evadeTimer <= 0) {
        aiState.evadeSide = chosenTurn >= 0 ? 1 : -1;
        aiState.evadeTimer = profile.difficultyId === 'hard' ? 0.22 : 0.3;
      }
    }
    aiState.evadeAngle = chosenAngle;
  }

  return {
    angle: chosenAngle,
    inDanger,
    criticalThreat,
    forwardClearance: tunnelClearance,
    bestClearance: _rayClearances[bestIndex],
  };
}

/**
 * Evaluate nearby food and death-loot clusters. Returns best target & estimated cluster value.
 */
function findBestFoodTarget(snake, aiState, context, profile) {
  const foodGrid = context.foodGrid;
  if (!foodGrid || typeof foodGrid.queryRadius !== 'function') return null;

  _foodScratch.length = 0;
  foodGrid.queryRadius(snake.x, snake.y, profile.foodSearchRadius, _foodScratch);
  if (_foodScratch.length === 0) return null;

  const arenaRadius = context.arenaRadius || 2800;
  const safeEdge = arenaRadius - Math.max(150, profile.wallMargin * 0.72);
  const isEasy = profile.difficultyId === 'easy';
  const isScavenger = aiState.personality === 'scavenger';
  const isCautious = aiState.personality === 'cautious';
  const lootMultiplier = isScavenger ? profile.lootBias * 1.35 : profile.lootBias;

  // Precompute local cluster value for loot orbs (bounded scan over loot orbs in search radius).
  const lootItems = _lootScratch;
  lootItems.length = 0;
  if (!isEasy) {
    for (let i = 0; i < _foodScratch.length; i++) {
      const f = _foodScratch[i];
      if (f && (f.isLoot || f.value >= 3)) lootItems.push(f);
    }
  }

  let bestFood = null;
  let bestScore = -Infinity;
  let bestDist = 0;
  let bestClusterValue = 0;

  for (let i = 0; i < _foodScratch.length; i++) {
    const food = _foodScratch[i];
    if (!food) continue;

    const dx = food.x - snake.x;
    const dy = food.y - snake.y;
    const dist = Math.hypot(dx, dy);
    if (dist > profile.foodSearchRadius) continue;

    // Ignore pellets dangerously tucked into the boundary edge.
    const foodCenterDist = Math.hypot(food.x, food.y);
    if (foodCenterDist > safeEdge) continue;

    const targetAngle = Math.atan2(dy, dx);
    const turnCost = Math.abs(angleDiff(snake.angle, targetAngle));

    let effectiveValue = food.value || 1;
    let clusterValue = effectiveValue;

    if (isEasy) {
      // Easy bots seek nearby pellets without chasing distant loot piles.
      effectiveValue = 1 + Math.min(2, (food.value || 1) * 0.25);
      const score = effectiveValue / (dist + 65 + turnCost * 90);
      if (score > bestScore) {
        bestScore = score;
        bestFood = food;
        bestDist = dist;
        bestClusterValue = effectiveValue;
      }
      continue;
    }

    if (food.isLoot || (food.value || 1) >= 3) {
      const clusterRadiusSq = 135 * 135;
      let sum = food.value || 1;
      for (let j = 0; j < lootItems.length; j++) {
        const otherFood = lootItems[j];
        if (otherFood === food) continue;
        const ldx = otherFood.x - food.x;
        const ldy = otherFood.y - food.y;
        if (ldx * ldx + ldy * ldy <= clusterRadiusSq) {
          sum += otherFood.value || 1;
        }
      }
      clusterValue = sum;
      effectiveValue = (food.value || 1) * lootMultiplier + sum * profile.clusterBonusFactor * lootMultiplier;
    }

    // Proximity penalties only lower a score. Most pellets cannot win even
    // without a penalty, so avoid testing them against every nearby segment.
    const cost = dist + 95 + turnCost * 105;
    if (effectiveValue / cost <= bestScore) continue;
    const dangerR = isCautious ? 135 : 90;
    let threatPenalty = 1.0;
    for (let o = 0; o < bodyCount; o++) {
      const obs = _obstacles[o];
      const odx = obs.dx - dx;
      const ody = obs.dy - dy;
      const sepSq = odx * odx + ody * ody;
      if (sepSq < dangerR * dangerR) {
        threatPenalty *= isCautious ? 0.2 : 0.48;
        if ((effectiveValue * threatPenalty) / cost <= bestScore) break;
      }
    }

    const score = (effectiveValue * threatPenalty) / cost;
    if (score > bestScore) {
      bestScore = score;
      bestFood = food;
      bestDist = dist;
      bestClusterValue = clusterValue;
    }
  }

  if (!bestFood) return null;
  return {
    x: bestFood.x,
    y: bestFood.y,
    isLoot: Boolean(bestFood.isLoot),
    dist: bestDist,
    clusterValue: bestClusterValue,
  };
}

/**
 * Evaluate opportunistic cut-offs (Medium) or predictive head-velocity interceptions (Hard).
 */
function findInterceptTarget(snake, aiState, context, profile) {
  if (!profile.canCutOff || !Array.isArray(context.snakes)) return null;
  if (profile.difficultyId === 'medium' && aiState.personality === 'cautious') return null;

  const isHard = profile.difficultyId === 'hard';
  const maxRange = isHard ? 580 : 330;
  const arenaRadius = context.arenaRadius || 2800;
  const safeRadius = arenaRadius - (isHard ? 240 : 320);
  const mySpeed = snake.speed || BASE_SNAKE_SPEED;
  const boostSpeed = snake.boosting ? mySpeed : mySpeed * BOOST_SPEED_MULTIPLIER;

  let best = null;
  let bestScore = -Infinity;

  for (let i = 0; i < context.snakes.length; i++) {
    const other = context.snakes[i];
    if (!other || other.id === snake.id || other.alive === false) continue;
    if ((other.spawnProtection || 0) > 0) continue;

    const dx = other.x - snake.x;
    const dy = other.y - snake.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 75 || dist > maxRange) continue;

    const otherAngle = other.angle || 0;
    const otherSpeed =
      other.speed || (other.boosting ? BASE_SNAKE_SPEED * BOOST_SPEED_MULTIPLIER : BASE_SNAKE_SPEED);
    const vx = Math.cos(otherAngle) * otherSpeed;
    const vy = Math.sin(otherAngle) * otherSpeed;

    if (!isHard) {
      // Medium: simple opportunistic cut-off on nearby roughly parallel snakes.
      const headingAlign = Math.cos(angleDiff(snake.angle, otherAngle));
      const bearingToOther = Math.atan2(dy, dx);
      const bearingAlign = Math.abs(angleDiff(snake.angle, bearingToOther));
      if (headingAlign < 0.25 || bearingAlign > 1.05) continue;
      if ((other.mass || 30) > (snake.mass || 30) * 1.7 && aiState.personality !== 'opportunist') {
        continue;
      }

      const leadDist = 140;
      const ix = other.x + Math.cos(otherAngle) * leadDist;
      const iy = other.y + Math.sin(otherAngle) * leadDist;
      if (Math.hypot(ix, iy) > safeRadius) continue;

      const angleToCut = Math.atan2(iy - snake.y, ix - snake.x);
      const turn = Math.abs(angleDiff(snake.angle, angleToCut));
      if (turn > 0.95) continue;

      const oppBonus = aiState.personality === 'opportunist' ? 1.35 : 0.75;
      const score = (oppBonus * 220) / (dist + 60 + turn * 140);
      if (score > bestScore) {
        bestScore = score;
        best = {
          snakeId: other.id,
          x: ix,
          y: iy,
          distToTarget: Math.hypot(ix - snake.x, iy - snake.y),
          shouldBoost: true,
        };
      }
      continue;
    }

    // Hard: full predictive velocity interception across target's predicted path.
    // Skip targets that are larger and boosting straight toward our immediate path (evade threat instead).
    const toMeAngle = Math.atan2(-dy, -dx);
    const chargingAtMe =
      other.boosting &&
      (other.mass || 30) >= (snake.mass || 30) * 0.85 &&
      dist < 300 &&
      Math.abs(angleDiff(otherAngle, toMeAngle)) < 0.78;
    if (chargingAtMe) continue;

    // Very large snakes shouldn't chase tiny agile prey from far behind.
    const myMass = snake.mass || 30;
    const otherMass = other.mass || 30;
    if (myMass > 700 && otherMass < myMass * 0.3 && dist > 280) {
      continue;
    }

    const leadTime = clamp(dist / Math.max(220, boostSpeed * 1.1), 0.24, 0.82);
    const predX = other.x + vx * leadTime;
    const predY = other.y + vy * leadTime;

    // Determine whether we are ahead of or trailing the target along its travel axis.
    const otherFwdX = Math.cos(otherAngle);
    const otherFwdY = Math.sin(otherAngle);
    const relAlong = (snake.x - other.x) * otherFwdX + (snake.y - other.y) * otherFwdY;
    const relCross = -(snake.x - other.x) * otherFwdY + (snake.y - other.y) * otherFwdX;
    const ourSide = relCross >= 0 ? 1 : -1;
    const perpX = -otherFwdY * ourSide;
    const perpY = otherFwdX * ourSide;

    let ix;
    let iy;
    if (relAlong > 45) {
      // Already ahead of target: cut straight across their predicted bow.
      ix = predX + otherFwdX * 55 - perpX * 60;
      iy = predY + otherFwdY * 55 - perpY * 60;
    } else {
      // Alongside or trailing: sprint cleanly in a parallel overtaking lane on our side until ahead.
      const laneOffset = Math.max(78, (snake.radius || 14) + (other.radius || 14) + 52);
      ix = predX + otherFwdX * 150 + perpX * laneOffset;
      iy = predY + otherFwdY * 150 + perpY * laneOffset;
    }
    if (Math.hypot(ix, iy) > safeRadius) continue;

    const interceptDist = Math.hypot(ix - snake.x, iy - snake.y);
    const interceptAngle = Math.atan2(iy - snake.y, ix - snake.x);
    const turn = Math.abs(angleDiff(snake.angle, interceptAngle));
    if (turn > 1.45) continue;

    // Check if we can plausibly beat or match them to the intercept/overtake point.
    const myEta = interceptDist / Math.max(180, boostSpeed);
    const etaLimit = relAlong > 45 ? leadTime + 0.35 : leadTime + 0.85;
    if (myEta > etaLimit) continue;

    const aggressionMult = aiState.personality === 'interceptor' ? 1.35 : 1.1;
    const boostBonus = other.boosting ? 1.25 : 1.0;
    const massLootAppeal = clamp((other.mass || 30) / 50, 0.85, 2.2);
    const score = (aggressionMult * boostBonus * massLootAppeal * 320) / (interceptDist + 80 + turn * 130);

    if (score > bestScore) {
      bestScore = score;
      best = {
        snakeId: other.id,
        x: ix,
        y: iy,
        distToTarget: interceptDist,
        shouldBoost: turn < 0.72 && interceptDist > 90,
      };
    }
  }

  return best;
}

/**
 * Hard-only tactical coiling around smaller vulnerable snakes.
 */
function findCoilTarget(snake, aiState, context, profile) {
  if (!profile.canCoil || !Array.isArray(context.snakes)) return null;
  if ((snake.mass || 30) < 70) return null;

  const arenaRadius = context.arenaRadius || 2800;
  const safeRadius = arenaRadius - 350;
  const myMass = snake.mass || 30;

  // Continue coiling current target if still valid and within range.
  let bestTarget = null;
  let bestDist = Infinity;

  for (let i = 0; i < context.snakes.length; i++) {
    const other = context.snakes[i];
    if (!other || other.id === snake.id || other.alive === false) continue;
    if ((other.spawnProtection || 0) > 0) continue;

    const otherMass = other.mass || 30;
    if (myMass < otherMass * 1.55) continue;
    if (myMass > 550 && otherMass < myMass * 0.14) continue;
    if (Math.hypot(other.x, other.y) > safeRadius) continue;

    const dist = Math.hypot(other.x - snake.x, other.y - snake.y);
    const maxCoilDist = other.id === aiState.targetSnakeId ? 330 : 270;
    if (dist < 65 || dist > maxCoilDist) continue;

    // Prefer continuing active coil target, otherwise closest vulnerable prey.
    const effectiveDist = other.id === aiState.targetSnakeId ? dist * 0.72 : dist;
    if (effectiveDist < bestDist) {
      bestDist = effectiveDist;
      bestTarget = other;
    }
  }

  if (!bestTarget) return null;

  const anchorX = bestTarget.x + Math.cos(bestTarget.angle || 0) * 26;
  const anchorY = bestTarget.y + Math.sin(bestTarget.angle || 0) * 26;
  const actualDist = Math.hypot(anchorX - snake.x, anchorY - snake.y);
  const radialAngle = Math.atan2(snake.y - anchorY, snake.x - anchorX);

  // Set coil direction cleanly once when locking onto a prey.
  if (aiState.targetMode !== 'coil' || aiState.targetSnakeId !== bestTarget.id) {
    const tangentCW = normalizeAngle(radialAngle - Math.PI * 0.5);
    const tangentCCW = normalizeAngle(radialAngle + Math.PI * 0.5);
    aiState.coilDirection =
      Math.abs(angleDiff(snake.angle, tangentCCW)) <= Math.abs(angleDiff(snake.angle, tangentCW))
        ? 1
        : -1;
    aiState.coilTimer = 0;
  }

  const minSafeOrbit = Math.max(
    (snake.radius || 14) + (bestTarget.radius || 12) + 36,
    (context._turnRadius || 50) * 1.25
  );
  const tightenBonus = clamp(aiState.coilTimer * 12, 0, 26);
  const desiredOrbitR = clamp(
    Math.max(minSafeOrbit, actualDist * 0.86 - tightenBonus),
    Math.max(72, minSafeOrbit),
    210
  );
  const radialError = actualDist - desiredOrbitR;
  const inwardBias = clamp(radialError / 80, -0.5, 0.74);
  const tangentAngle = radialAngle + aiState.coilDirection * (Math.PI * 0.5);
  const coilAngle = normalizeAngle(tangentAngle + aiState.coilDirection * inwardBias);

  return {
    snakeId: bestTarget.id,
    angle: coilAngle,
    x: anchorX,
    y: anchorY,
    shouldBoost: actualDist > desiredOrbitR * 1.15 && actualDist > 115,
  };
}

/**
 * Update wandering heading inside safe arena bounds.
 */
function updateWanderAngle(snake, aiState, context, profile, dt) {
  aiState.wanderTimer -= dt;
  const arenaRadius = context.arenaRadius || 2800;
  const distFromCenter = Math.hypot(snake.x, snake.y);

  if (distFromCenter > arenaRadius - profile.wallMargin * 1.1) {
    // Gently pull wander target back toward inner arena.
    const toCenter = Math.atan2(-snake.y, -snake.x);
    const offset = (nextRand(aiState) - 0.5) * 0.9;
    aiState.wanderAngle = normalizeAngle(toCenter + offset);
    aiState.wanderTimer = 0.8 + nextRand(aiState) * 0.8;
  } else if (aiState.wanderTimer <= 0) {
    const maxTurn = profile.difficultyId === 'easy' ? 0.9 : 1.25;
    aiState.wanderAngle = normalizeAngle(
      (snake.angle || aiState.wanderAngle) + (nextRand(aiState) - 0.5) * maxTurn
    );
    aiState.wanderTimer = 0.9 + nextRand(aiState) * 1.5;
  }
  return aiState.wanderAngle;
}

/**
 * Compute steering `{ targetAngle, boosting }` for an AI snake.
 */
export function computeAISteering(snake, context = {}) {
  if (!snake.aiState) {
    snake.aiState = createAIState(snake, context.difficulty);
  }
  const aiState = snake.aiState;
  const diffConfig = context.difficulty || { id: aiState.difficultyId };
  const difficultyId = resolveDifficultyId(diffConfig);
  const profile = PROFILES[difficultyId];

  const rawDt = Number.isFinite(context.dt) ? Math.max(0, Math.min(0.1, context.dt)) : 1 / 60;
  const smoothDt = rawDt > 0 ? rawDt : 1 / 60;
  const dynamics = getSnakeTurnDynamics(diffConfig, snake);
  context._turnRadius = dynamics.turnRadius;
  const lookahead = getEffectiveLookahead(profile, diffConfig, snake, dynamics.turnRadius);
  const arenaRadius = context.arenaRadius || 3600;
  const boostChance = Number.isFinite(diffConfig.boostChance)
    ? diffConfig.boostChance
    : profile.defaultBoostChance;
  const aggression = Number.isFinite(diffConfig.aggression)
    ? diffConfig.aggression
    : difficultyId === 'easy'
      ? 0.1
      : difficultyId === 'medium'
        ? 0.45
        : 0.85;

  aiState.decisionTimer -= rawDt;
  aiState.evadeTimer = Math.max(0, aiState.evadeTimer - rawDt);
  aiState.boostTimer = Math.max(0, aiState.boostTimer - rawDt);
  aiState.boostCooldown = Math.max(0, aiState.boostCooldown - rawDt);
  aiState.guardTimer = Math.max(0, aiState.guardTimer - rawDt);
  if (aiState.targetMode === 'coil') aiState.coilTimer += rawDt;

  collectObstacles(snake, context, profile, lookahead);

  // Re-evaluate strategic goal on reaction cadence (or continuously while actively coiling).
  let wantBoost = false;
  let desiredAngle = aiState.targetCoords
    ? Math.atan2(aiState.targetCoords.y - snake.y, aiState.targetCoords.x - snake.x)
    : aiState.wanderAngle;

  const shouldThink = aiState.decisionTimer <= 0 || aiState.targetMode === 'coil';

  if (shouldThink) {
    aiState.decisionTimer = getReactionSeconds(profile, diffConfig) * (0.85 + nextRand(aiState) * 0.3);

    const coilTarget = profile.canCoil ? findCoilTarget(snake, aiState, context, profile) : null;
    const committedCoil = coilTarget && (aiState.personality === 'coiler' || aiState.personality === 'apex');
    const foodTarget = committedCoil ? null : findBestFoodTarget(snake, aiState, context, profile);
    const interceptTarget =
      profile.canCutOff && !coilTarget ? findInterceptTarget(snake, aiState, context, profile) : null;

    const hasBigLoot = Boolean(foodTarget && foodTarget.isLoot && foodTarget.clusterValue >= 7);

    // Priority arbitration by difficulty & personality:
    if (profile.difficultyId === 'hard') {
      const preferCoil = committedCoil || (coilTarget && !hasBigLoot);
      const preferIntercept =
        interceptTarget &&
        (!hasBigLoot || aiState.personality === 'interceptor' || interceptTarget.distToTarget < 260) &&
        aggression >= 0.4;

      if (preferCoil) {
        aiState.targetMode = 'coil';
        aiState.targetSnakeId = coilTarget.snakeId;
        aiState.targetCoords = { x: coilTarget.x, y: coilTarget.y };
        desiredAngle = coilTarget.angle;
        wantBoost = coilTarget.shouldBoost;
      } else if (hasBigLoot && (!preferIntercept || foodTarget.dist < 280)) {
        aiState.targetMode = 'loot';
        aiState.targetSnakeId = null;
        aiState.targetCoords = { x: foodTarget.x, y: foodTarget.y };
        desiredAngle = Math.atan2(foodTarget.y - snake.y, foodTarget.x - snake.x);
        wantBoost = foodTarget.dist > 110 && foodTarget.dist < 520;
        if (profile.canGuardLoot) {
          aiState.guardCenter = { x: foodTarget.x, y: foodTarget.y };
          aiState.guardTimer = 2.0;
        }
      } else if (preferIntercept) {
        aiState.targetMode = 'intercept';
        aiState.targetSnakeId = interceptTarget.snakeId;
        aiState.targetCoords = { x: interceptTarget.x, y: interceptTarget.y };
        desiredAngle = Math.atan2(interceptTarget.y - snake.y, interceptTarget.x - snake.x);
        wantBoost = interceptTarget.shouldBoost;
      } else if (foodTarget) {
        aiState.targetMode = foodTarget.isLoot ? 'loot' : 'food';
        aiState.targetSnakeId = null;
        aiState.targetCoords = { x: foodTarget.x, y: foodTarget.y };
        desiredAngle = Math.atan2(foodTarget.y - snake.y, foodTarget.x - snake.x);
        wantBoost = foodTarget.isLoot && foodTarget.clusterValue >= 8 && foodTarget.dist > 100;
      } else if (aiState.guardTimer > 0 && aiState.guardCenter) {
        aiState.targetMode = 'guard';
        aiState.targetSnakeId = null;
        const gDist = Math.hypot(snake.x - aiState.guardCenter.x, snake.y - aiState.guardCenter.y);
        const radial = Math.atan2(snake.y - aiState.guardCenter.y, snake.x - aiState.guardCenter.x);
        desiredAngle = normalizeAngle(radial + aiState.coilDirection * (Math.PI * 0.5 + clamp((gDist - 120) / 140, -0.4, 0.5)));
      } else {
        aiState.targetMode = 'wander';
        aiState.targetSnakeId = null;
        aiState.targetCoords = null;
        desiredAngle = updateWanderAngle(snake, aiState, context, profile, rawDt || 0.05);
      }
    } else if (profile.difficultyId === 'medium') {
      const opportunistCutoff =
        interceptTarget &&
        (!hasBigLoot || aiState.personality === 'opportunist') &&
        aggression >= 0.25 &&
        (aiState.personality === 'opportunist' || nextRand(aiState) < 0.35);

      if (hasBigLoot && (aiState.personality === 'scavenger' || !opportunistCutoff)) {
        aiState.targetMode = 'loot';
        aiState.targetSnakeId = null;
        aiState.targetCoords = { x: foodTarget.x, y: foodTarget.y };
        desiredAngle = Math.atan2(foodTarget.y - snake.y, foodTarget.x - snake.x);
        wantBoost = foodTarget.dist > 130 && foodTarget.dist < 420;
      } else if (opportunistCutoff) {
        aiState.targetMode = 'intercept';
        aiState.targetSnakeId = interceptTarget.snakeId;
        aiState.targetCoords = { x: interceptTarget.x, y: interceptTarget.y };
        desiredAngle = Math.atan2(interceptTarget.y - snake.y, interceptTarget.x - snake.x);
        wantBoost = interceptTarget.shouldBoost;
      } else if (foodTarget) {
        aiState.targetMode = foodTarget.isLoot ? 'loot' : 'food';
        aiState.targetSnakeId = null;
        aiState.targetCoords = { x: foodTarget.x, y: foodTarget.y };
        desiredAngle = Math.atan2(foodTarget.y - snake.y, foodTarget.x - snake.x);
      } else {
        aiState.targetMode = 'wander';
        aiState.targetSnakeId = null;
        aiState.targetCoords = null;
        desiredAngle = updateWanderAngle(snake, aiState, context, profile, rawDt || 0.15);
      }
    } else {
      // Easy: casual nearby pellet grazing or gentle wandering.
      aiState.targetSnakeId = null;
      if (foodTarget) {
        aiState.targetMode = 'food';
        aiState.targetCoords = { x: foodTarget.x, y: foodTarget.y };
        desiredAngle = Math.atan2(foodTarget.y - snake.y, foodTarget.x - snake.x);
      } else {
        aiState.targetMode = 'wander';
        aiState.targetCoords = null;
        desiredAngle = updateWanderAngle(snake, aiState, context, profile, rawDt || 0.35);
      }
    }
  } else if (aiState.targetMode === 'wander') {
    desiredAngle = updateWanderAngle(snake, aiState, context, profile, rawDt);
  }

  // Always run spatial hazard & wall avoidance on top of strategic goal.
  const nav = steerWithRays(snake, aiState, context, profile, lookahead, desiredAngle, false, dynamics);
  if (nav.criticalThreat || nav.inDanger) {
    const nearBoundaryMargin =
      profile.difficultyId === 'easy'
        ? profile.wallMargin * 0.7
        : Math.max(profile.wallMargin * 0.7, dynamics.turnRadius * 1.5 + 100);
    if (Math.hypot(snake.x, snake.y) > arenaRadius - nearBoundaryMargin) {
      aiState.targetMode = 'boundary';
    } else {
      aiState.targetMode = 'evade';
    }
  }

  // Boost arbitration with strict MIN_BOOST_MASS conservation and turning-radius awareness.
  const mass = snake.mass || 0;
  const canEmergencyBoost = mass > profile.boostReserveMass;
  const canOffensiveBoost = mass > profile.offensiveReserveMass;
  const turnNeeded = Math.abs(angleDiff(snake.angle, nav.angle));
  let boosting = false;

  // Large apex snakes conserve boost mass and agility, sprinting selectively for high-payoff openings.
  const sizeBoostDiscipline = mass > 900 ? 0.55 : mass > 450 ? 0.75 : 1.0;

  if (nav.inDanger && turnNeeded > 0.38 && profile.difficultyId !== 'easy') {
    // Drop boost immediately whenever we need to turn around danger so turning radius cuts in half.
    aiState.boostTimer = 0;
    boosting = false;
  } else if (nav.criticalThreat && canEmergencyBoost) {
    if (turnNeeded > 0.52) {
      // Drop boost while carving a sharp turn so turning radius shrinks by ~1.85x.
      aiState.boostTimer = 0;
      boosting = false;
    } else if (profile.difficultyId === 'easy') {
      // Easy rarely panics into a brief boost when an obstacle is suddenly right in front.
      if (aiState.boostTimer > 0 && nav.bestClearance > 85) {
        boosting = true;
      } else if (
        nav.bestClearance > 95 &&
        aiState.boostCooldown <= 0 &&
        nextRand(aiState) < Math.min(0.22, boostChance * 1.5)
      ) {
        aiState.boostTimer = 0.2;
        aiState.boostCooldown = 1.6;
        boosting = true;
      }
    } else if (nav.bestClearance > Math.max(120, (snake.radius || 12) * 5.5, dynamics.turnRadius * 1.6)) {
      // Medium & Hard burst cleanly once aligned with an open escape corridor.
      aiState.boostTimer = Math.max(aiState.boostTimer, profile.difficultyId === 'hard' ? 0.24 : 0.2);
      aiState.boostCooldown = profile.difficultyId === 'hard' ? 0.35 : 0.65;
      boosting = true;
    }
  } else if (!nav.inDanger && canOffensiveBoost && profile.difficultyId !== 'easy') {
    const safeSprintClearance = Math.max(lookahead * 0.85, dynamics.turnRadius * 1.75);
    if (aiState.boostTimer > 0) {
      // Cancel active offensive burst early if path narrows or sharp turn is needed.
      if (nav.forwardClearance < safeSprintClearance * 0.85 || turnNeeded > 0.68) {
        aiState.boostTimer = 0;
      } else {
        boosting = true;
      }
    } else if (
      wantBoost &&
      aiState.boostCooldown <= 0 &&
      nav.forwardClearance > safeSprintClearance &&
      turnNeeded < 0.72
    ) {
      const baseTrigger = profile.difficultyId === 'hard' ? Math.max(0.6, boostChance) : Math.max(0.3, boostChance);
      const triggerProb = baseTrigger * sizeBoostDiscipline;
      if (nextRand(aiState) < triggerProb) {
        aiState.boostTimer = profile.difficultyId === 'hard' ? 0.44 : 0.32;
        aiState.boostCooldown = profile.difficultyId === 'hard' ? (mass > 900 ? 0.55 : 0.38) : 0.7;
        boosting = true;
      } else {
        aiState.boostCooldown = 0.25;
      }
    }
  } else {
    aiState.boostTimer = 0;
  }

  // Hard stop: never allow boosting to drain near or below MIN_BOOST_MASS.
  if (mass <= MIN_BOOST_MASS + 2) {
    aiState.boostTimer = 0;
    boosting = false;
  }

  // Gentle steering smoothing for Easy non-emergency cruising; snappy response when evading or Medium/Hard.
  let outAngle = nav.angle;
  if (profile.difficultyId === 'easy' && !nav.criticalThreat && !nav.inDanger) {
    outAngle = lerpAngle(aiState.lastTargetAngle, nav.angle, profile.steerRate * smoothDt);
  }
  aiState.lastTargetAngle = outAngle;

  return {
    targetAngle: outAngle,
    boosting,
  };
}
