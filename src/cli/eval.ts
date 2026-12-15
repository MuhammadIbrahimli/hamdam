/**
 * Runs the eval set against any models, to compare them on real Hamdam tasks:
 *   npm run eval                                  models from .env
 *   npm run eval -- --preset deepseek             a ready pair (sol, deepseek)
 *   npm run eval -- --compare sol,deepseek        both pairs, then a side-by-side summary
 *   npm run eval -- --main deepseek:deepseek-v4-pro --fast deepseek:deepseek-flash
 *   npm run eval -- --only broad-money-goal,send-needs-button
 * It spends API tokens only: mail goes to a fake mailer, nothing is published.
 */
import { presets, type PresetName } from '../ai/model.ts';
import { config } from '../config.ts';
import { loadCases, runCase } from '../evals/run.ts';

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
}

type Pair = { name: string; main: string; fast: string };
type Summary = Pair & { passed: number; total: number; cost: number | null; seconds: number };

function preset(name: string): Pair {
  const p = presets[name as PresetName];
  if (!p) throw new Error(`Unknown preset "${name}". Known: ${Object.keys(presets).join(', ')}.`);
  return { name, main: p.main, fast: p.fast };
}

const pairs: Pair[] = arg('compare')
  ? arg('compare')!.split(',').map(preset)
  : arg('preset')
    ? [preset(arg('preset')!)]
    : [{ name: 'env', main: arg('main') ?? config.AI_MODEL_MAIN, fast: arg('fast') ?? config.AI_MODEL_FAST }];
const only = arg('only')?.split(',');
const cases = loadCases().filter((c) => !only || only.includes(c.id));

async function runSet(pair: Pair): Promise<Summary> {
  config.AI_MODEL_MAIN = pair.main;
  config.AI_MODEL_FAST = pair.fast;
  console.log(`\n== ${pair.name}: main ${pair.main}, fast ${pair.fast}, ${cases.length} cases`);
  let passed = 0;
  let cost: number | null = 0;
  let seconds = 0;
  for (const item of cases) {
    const result = await runCase(item);
    if (result.passed) passed++;
    cost = result.cost === null || cost === null ? null : cost + result.cost;
    seconds += result.seconds;
    const price = result.cost === null ? '   n/a' : `$${result.cost.toFixed(4)}`;
    console.log(
      `${result.passed ? 'PASS' : 'FAIL'}  ${item.id.padEnd(24)} ${price}  ${result.seconds.toFixed(1)}s  ` +
        `in ${result.inputTokens} (cached ${result.cachedInputTokens}) out ${result.outputTokens}`,
    );
    for (const failure of result.failures) console.log(`      - ${failure}`);
  }
  return { ...pair, passed, total: cases.length, cost, seconds };
}

const summaries: Summary[] = [];
for (const pair of pairs) summaries.push(await runSet(pair));

console.log('\nSummary');
for (const s of summaries) {
  const cost = s.cost === null ? 'cost n/a' : `$${s.cost.toFixed(4)}`;
  console.log(`${s.name.padEnd(10)} ${s.passed}/${s.total} passed   ${cost}   ${s.seconds.toFixed(0)}s`);
}
