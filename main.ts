// Pump.fun 6h paper sprint entry — "bank half, trail the rest".
//
// The grader runs `node main.ts` (Node 22.18+ runs TypeScript as-is; no
// build step, no dependencies). Strategy logic is in strategy.ts; the SDK
// shim in vendor/makefun-bot.ts is the kit's sdk/ts/makefun-bot.ts vendored
// byte for byte. The harness speaks agent-fun/replay/v2 on stdin/stdout.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
