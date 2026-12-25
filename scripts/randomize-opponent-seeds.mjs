import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const traitsPath = path.join(__dirname, '../assets/opponents/traits.json');
const traits = JSON.parse(fs.readFileSync(traitsPath, 'utf-8'));

// Deterministic PRNG (Mulberry32) so trait randomization is reproducible and auditable
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(20261225);

const ARCHETYPES = [
  'vip_whale',
  'maniac',
  'lag',
  'icm_shark',
  'tag',
  'nit',
  'trappy_limper',
  'calling_station',
  'abc_reg',
  'short_stack_ninja',
];

const INTENSITIES = ['subtle', 'pointed', 'jarring'];
const GENDERS = ['man', 'woman', 'non-binary'];
const AGES = ['late 20s', '30s', '40s', '50s', '60s', '70s'];
const BACKGROUNDS = [
  'East Coast American', 'Silicon Valley American', 'Southern American', 'British aristocratic',
  'Swiss-German', 'French Riviera', 'Singaporean', 'South Asian diasporic',
  'East Asian American', 'Latin American dynastic', 'Scandinavian', 'Australian mining',
  'Middle Eastern sovereign', 'Eastern European oligarch', 'Italian industrialist', 'Canadian finance',
];
const INDUSTRIES = [
  'Private Equity', 'Venture Capital', 'Crypto Exchange', 'AI Foundation Model Startup',
  'Pharma Pricing', 'Commercial Real Estate', 'Heritage Shipping Dynasty', 'Hedge Fund Quant',
  'Longevity Biohacking', 'Luxury Hospitality', 'Defense Tech', 'Social Media Algorithms',
  'Private Healthcare Chain', 'Oil & Commodities', 'Fast-Fashion Empire', 'Media Conglomerate',
  'Commercial Aviation / Jets', 'Art & Auction Speculation', 'Mining & Lithium', 'Wellness Cult Brand',
];

function pick(arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function sampleDistinct(arr, count) {
  const pool = [...arr];
  const out = [];
  while (out.length < count && pool.length > 0) {
    const idx = Math.floor(rng() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

const seeds = [];
for (let i = 1; i <= 50; i++) {
  const numTraits = rng() < 0.45 ? 3 : 2;
  const chosenTraits = sampleDistinct(traits, numTraits).map((t) => t.id);

  // Calibrate banter intensity organically with traits + randomness
  let intensity = pick(INTENSITIES);
  if (
    chosenTraits.includes('sociopathic_narcissism') ||
    chosenTraits.includes('zero_empathy') ||
    chosenTraits.includes('union_buster')
  ) {
    intensity = rng() < 0.6 ? 'jarring' : 'pointed';
  } else if (
    chosenTraits.includes('old_money_snob') ||
    chosenTraits.includes('performative_philanthropy') ||
    chosenTraits.includes('arrogant_ea')
  ) {
    intensity = rng() < 0.55 ? 'subtle' : 'pointed';
  }

  const genderRoll = rng();
  const gender = genderRoll < 0.48 ? 'man' : genderRoll < 0.94 ? 'woman' : 'non-binary';

  seeds.push({
    id: `opp_${String(i).padStart(2, '0')}`,
    traits: chosenTraits,
    banterIntensity: intensity,
    archetypeId: ARCHETYPES[(i - 1) % ARCHETYPES.length],
    gender,
    ageRange: pick(AGES),
    background: pick(BACKGROUNDS),
    industry: pick(INDUSTRIES),
  });
}

const outPath = path.join(__dirname, '../assets/opponents/seeds.json');
fs.writeFileSync(outPath, JSON.stringify(seeds, null, 2));
console.log(`Generated ${seeds.length} randomized opponent trait seeds -> ${outPath}`);
