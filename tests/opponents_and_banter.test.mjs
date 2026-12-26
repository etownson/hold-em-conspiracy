import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadOpponentCatalog, sampleRichOpponents } from '../src/career/opponents.js';
import {
  DEFAULT_LLM_SETTINGS,
  buildBanterMessages,
  cleanBanterOutput,
  isBanterEnabled,
  validateLLMSettings,
} from '../src/ai/banter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('All 50 rich opponent assets exist with valid randomized traits, bios, and non-empty avatar JPEGs', async () => {
  const { opponents, traits, traitMap } = await loadOpponentCatalog();
  assert.equal(opponents.length, 50, 'Must have exactly 50 rich opponents');
  assert.ok(traits.length >= 12, 'Must have a rich trait taxonomy');

  const seenIds = new Set();
  const seenNames = new Set();
  const intensities = new Set();

  for (const opp of opponents) {
    assert.ok(!seenIds.has(opp.id), `Duplicate ID ${opp.id}`);
    assert.ok(!seenNames.has(opp.name), `Duplicate name ${opp.name}`);
    seenIds.add(opp.id);
    seenNames.add(opp.name);

    assert.ok(Array.isArray(opp.traits) && opp.traits.length >= 2, `${opp.id} needs >=2 traits`);
    for (const tid of opp.traits) {
      assert.ok(traitMap[tid], `${opp.id} references unknown trait ${tid}`);
    }
    assert.ok(opp.bio && opp.bio.length >= 60, `${opp.id} bio is too short`);
    assert.ok(['subtle', 'pointed', 'jarring'].includes(opp.banterIntensity));
    intensities.add(opp.banterIntensity);

    const avatarDiskPath = path.join(rootDir, opp.avatarPath.replace(/^\.\//, ''));
    assert.ok(fs.existsSync(avatarDiskPath), `Missing avatar image on disk: ${avatarDiskPath}`);
    const stat = fs.statSync(avatarDiskPath);
    assert.ok(stat.size > 5000, `Avatar image too small (${stat.size} bytes): ${avatarDiskPath}`);
  }

  assert.equal(intensities.size, 3, 'Roster must span subtle, pointed, and jarring banter intensities');

  const sampled = sampleRichOpponents(3, { catalog: opponents });
  assert.equal(sampled.length, 3);
  assert.equal(new Set(sampled.map((o) => o.id)).size, 3);
});

test('LLM Banter settings enforce disabled default, optional OpenAI key, and mandatory OpenRouter key', () => {
  // Disabled by default
  assert.equal(isBanterEnabled(DEFAULT_LLM_SETTINGS), false);

  // OpenAI-compatible API works WITHOUT an API key (e.g., Ollama / LM Studio)
  const localOpenAI = {
    provider: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    model: 'llama3.1:8b',
    apiKey: '',
  };
  assert.equal(validateLLMSettings(localOpenAI).ok, true);
  assert.equal(isBanterEnabled(localOpenAI), true);

  // OpenRouter MUST reject empty API key
  const badOpenRouter = {
    provider: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'google/gemini-2.5-flash',
    apiKey: '',
  };
  const checkBad = validateLLMSettings(badOpenRouter);
  assert.equal(checkBad.ok, false);
  assert.equal(isBanterEnabled(badOpenRouter), false);

  // OpenRouter with key + model passes
  const goodOpenRouter = {
    ...badOpenRouter,
    apiKey: 'sk-or-v1-test-key',
  };
  assert.equal(validateLLMSettings(goodOpenRouter).ok, true);
  assert.equal(isBanterEnabled(goodOpenRouter), true);
});

test('Banter prompt reflects character traits/bio and cleans reasoning tags & quotes', async () => {
  const { opponents } = await loadOpponentCatalog();
  const speaker = opponents[0];
  const msgs = buildBanterMessages({
    speaker,
    venueName: 'Monte Carlo Salon',
    eventName: '$35k High Roller',
    situation: `${speaker.name} won a big pot.`,
    tableSummary: 'Pot $12,000; board Ah Kd 7c.',
  });

  assert.equal(msgs.length, 2);
  assert.ok(msgs[0].content.includes(speaker.name));
  assert.ok(msgs[0].content.includes(speaker.bio));
  assert.ok(!msgs[0].content.includes('Net Worth'), 'Banter prompt should not include net worth');
  assert.ok(!msgs[0].content.includes(speaker.netWorthLabel), 'Banter prompt should not include netWorthLabel');

  const cleaned = cleanBanterOutput('<think>hmm let me be snobby</think> "Honestly, $500 is tip money for my sommelier."');
  assert.equal(cleaned, 'Honestly, $500 is tip money for my sommelier.');
});
