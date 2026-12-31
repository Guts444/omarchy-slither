/**
 * Core configuration constants, difficulty presets, skins, and bot names
 * for Slither Arena (Omarchy Shell Plugin).
 */

export const ARENA_RADIUS = 3600;
export const TICK_RATE = 60;
export const MIN_BOOST_MASS = 18;
export const INITIAL_PLAYER_MASS = 30;

export const BASE_SNAKE_SPEED = 205;
export const BOOST_SPEED_MULTIPLIER = 1.85;
export const BOOST_MASS_DRAIN_PER_SEC = 7.2;
export const BOOST_ORB_VALUE = 1.2;
export const SEGMENT_SPACING = 9;
export const SPAWN_PROTECTION_SECONDS = 2.2;

export const DIFFICULTIES = {
  easy: {
    id: 'easy',
    label: 'Easy',
    subtitle: 'Relaxed pace, forgiving bots & abundant pellets',
    botCount: 16,
    foodCount: 720,
    botInitialMassRange: [20, 80],
    botSpeedMultiplier: 0.9,
    botTurnMultiplier: 0.82,
    reactionIntervalMs: 260,
    hazardLookahead: 150,
    aggression: 0.15,
    boostChance: 0.08,
  },
  medium: {
    id: 'medium',
    label: 'Medium',
    subtitle: 'Balanced arena with opportunistic scavengers',
    botCount: 22,
    foodCount: 680,
    botInitialMassRange: [28, 160],
    botSpeedMultiplier: 1.0,
    botTurnMultiplier: 1.0,
    reactionIntervalMs: 120,
    hazardLookahead: 250,
    aggression: 0.5,
    boostChance: 0.35,
  },
  hard: {
    id: 'hard',
    label: 'Hard',
    subtitle: 'Ruthless apex hunters, sharp reflexes & traps',
    botCount: 28,
    foodCount: 640,
    botInitialMassRange: [40, 260],
    botSpeedMultiplier: 1.05,
    botTurnMultiplier: 1.18,
    reactionIntervalMs: 45,
    hazardLookahead: 360,
    aggression: 0.88,
    boostChance: 0.72,
  },
};

export const SKINS = [
  {
    id: 'theme-match',
    name: 'Theme Match',
    colors: ['#00f5d4', '#38bdf8'],
    glow: '#00f5d4',
    eyeColor: '#ffffff',
    pattern: 'gradient',
    isThemeMatch: true,
  },
  {
    id: 'cyber-cyan',
    name: 'Cyber Cyan',
    colors: ['#00f5d4', '#00bbf9'],
    glow: '#00f5d4',
    eyeColor: '#ffffff',
    pattern: 'gradient',
  },
  {
    id: 'solar-flare',
    name: 'Solar Flare',
    colors: ['#ffbe0b', '#fb5607', '#ff006e'],
    glow: '#fb5607',
    eyeColor: '#fff8e7',
    pattern: 'stripe',
  },
  {
    id: 'plasma-violet',
    name: 'Plasma Violet',
    colors: ['#9b5de5', '#f15bb5'],
    glow: '#f15bb5',
    eyeColor: '#ffffff',
    pattern: 'pulse',
  },
  {
    id: 'toxic-lime',
    name: 'Toxic Lime',
    colors: ['#38b000', '#9ef01a', '#ccff33'],
    glow: '#9ef01a',
    eyeColor: '#ffffff',
    pattern: 'stripe',
  },
  {
    id: 'crimson-viper',
    name: 'Crimson Viper',
    colors: ['#ff2a54'],
    glow: '#ff2a54',
    eyeColor: '#ffe5ec',
    pattern: 'solid',
  },
  {
    id: 'aurora-prism',
    name: 'Aurora Prism',
    colors: ['#00f5d4', '#4cc9f0', '#9b5de5', '#f72585'],
    glow: '#4cc9f0',
    eyeColor: '#ffffff',
    pattern: 'gradient',
  },
  {
    id: 'synthwave',
    name: 'Synthwave',
    colors: ['#ff007f', '#7928ca', '#00d4ff'],
    glow: '#ff007f',
    eyeColor: '#ffffff',
    pattern: 'stripe',
  },
  {
    id: 'emerald-pulse',
    name: 'Emerald Pulse',
    colors: ['#10b981', '#34d399'],
    glow: '#10b981',
    eyeColor: '#ecfdf5',
    pattern: 'pulse',
  },
  {
    id: 'cobalt-volt',
    name: 'Cobalt Volt',
    colors: ['#3a86ff'],
    glow: '#3a86ff',
    eyeColor: '#ffffff',
    pattern: 'solid',
  },
  {
    id: 'gold-sovereign',
    name: 'Gold Sovereign',
    colors: ['#ffd166', '#f77f00', '#ffd166'],
    glow: '#ffd166',
    eyeColor: '#ffffff',
    pattern: 'pulse',
  },
];

export const BOT_NAMES = [
  'NeonViper',
  'ByteFang',
  'ApexCoil',
  'VoltSerpent',
  'PixelHydra',
  'SynthAdder',
  'NovaScale',
  'FluxMamba',
  'ShadowTail',
  'CyberCobra',
  'LaserEel',
  'GlitchWorm',
  'TurboAsp',
  'HyperFang',
  'PrismBoa',
  'OrbitWyrm',
  'PulseKrait',
  'QuantumScale',
  'RazorLoop',
  'ChromeNaga',
  'IonPython',
  'VectorViper',
  'RogueCoil',
  'VortexRacer',
  'PhantomByte',
  'BlazeDrifter',
  'EchoStriker',
  'SparkSidewinder',
  'OmegaSlither',
  'CobaltBasilisk',
  'DriftSerpent',
  'NovaSidewinder',
  'ArcaneMamba',
  'SolarTaipan',
  'CryoOuroboros',
  'TitanAnaconda',
  'ZephyrViper',
  'ObsidianFang',
  'PulseWyvern',
  'NeonRattler',
  'KiloPython',
  'ZeroCobra',
  'VenomVector',
  'AetherSerpent',
];

export const FOOD_PALETTE = [
  '#00f5d4',
  '#00bbf9',
  '#9ef01a',
  '#ffbe0b',
  '#fb5607',
  '#ff006e',
  '#f15bb5',
  '#9b5de5',
  '#4cc9f0',
];
