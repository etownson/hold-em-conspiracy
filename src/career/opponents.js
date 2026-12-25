/**
 * Loader & random sampler for the 50 pre-generated rich opponent assets
 * (traits.json + opponents.json + 50 matching portrait avatars).
 */

let cachedOpponents = null;
let cachedTraits = null;
let cachedTraitMap = null;

async function readJsonAsset(relPath) {
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    const res = await fetch(relPath);
    if (!res.ok) {
      throw new Error(`Failed to load ${relPath} (HTTP ${res.status})`);
    }
    return res.json();
  }
  // Node.js fallback for automated tests
  const [{ readFile }, { fileURLToPath }, path] = await Promise.all([
    import('node:fs/promises'),
    import('node:url'),
    import('node:path'),
  ]);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(here, '../..');
  const fullPath = path.join(root, relPath.replace(/^\.\//, ''));
  const raw = await readFile(fullPath, 'utf-8');
  return JSON.parse(raw);
}

export async function loadOpponentCatalog() {
  if (cachedOpponents && cachedTraits) {
    return {
      opponents: cachedOpponents,
      traits: cachedTraits,
      traitMap: cachedTraitMap,
    };
  }

  const [opponents, traits] = await Promise.all([
    readJsonAsset('./assets/opponents/opponents.json'),
    readJsonAsset('./assets/opponents/traits.json'),
  ]);

  cachedOpponents = opponents;
  cachedTraits = traits;
  cachedTraitMap = Object.fromEntries(traits.map((t) => [t.id, t]));

  return {
    opponents: cachedOpponents,
    traits: cachedTraits,
    traitMap: cachedTraitMap,
  };
}

export function getLoadedOpponents() {
  return cachedOpponents || [];
}

export function getLoadedTraitMap() {
  return cachedTraitMap || {};
}

export function getTraitLabel(traitId) {
  return cachedTraitMap?.[traitId]?.short || cachedTraitMap?.[traitId]?.label || traitId;
}

export function getTraitFull(traitId) {
  return cachedTraitMap?.[traitId] || { id: traitId, label: traitId, short: traitId, description: '' };
}

export function getOpponentById(opponentId) {
  return (cachedOpponents || []).find((o) => o.id === opponentId) || null;
}

/**
 * Randomly sample `count` distinct rich opponents from the 50-character asset pool.
 */
export function sampleRichOpponents(
  count,
  { excludeIds = new Set(), rng = Math.random, catalog = null } = {}
) {
  const source = catalog || cachedOpponents || [];
  if (source.length === 0) {
    throw new Error('Opponent catalog not loaded. Call loadOpponentCatalog() first.');
  }

  const available = source.filter((o) => !excludeIds.has(o.id));
  const pool = available.length >= count ? [...available] : [...source];

  // Fisher-Yates partial shuffle
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  return pool.slice(0, count);
}

/**
 * Build a PokerTable player descriptor from a rich opponent asset record.
 */
export function toSeatedRichPlayer(opp, { id, stack, bountyAmount = 0 }) {
  const initials = opp.name
    .replace(/[^A-Za-z ]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

  return {
    id,
    name: opp.name,
    isHuman: false,
    team: 'rich',
    controller: 'ai',
    archetypeId: opp.archetypeId,
    opponentId: opp.id,
    title: opp.title,
    netWorthLabel: opp.netWorthLabel,
    traits: [...opp.traits],
    bio: opp.bio,
    banterIntensity: opp.banterIntensity,
    avatarUrl: opp.avatarPath,
    avatar: initials || 'VIP',
    bountyAmount,
    stack,
  };
}
