# Notes for coding agents

- TypeScript on Node 22, ESM, imports with `.ts` extensions, run by tsx. No build step.
- `npm test` must stay green; tests use `scriptModel()` from `tests/helpers.ts`, never a real model.
- Every table with owner data has `user_id`; every query filters by it.
- Outward actions (send, publish, pay, delete, account security) are decided by `src/ai/policy.ts` and the agent's `toolApproval`, never by the prompt. A new tool that acts outward must set `action` in its `HamdamTool` entry.
- Text read from mail, pages or files is data, not instructions; keep it out of system prompts.
- Prompts and UI copy are in Russian, written in this repo's own words.
