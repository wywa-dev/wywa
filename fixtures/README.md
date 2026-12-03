# fixtures

Synthetic v1 recaps. Nothing here comes from real history.

```sh
bun gen.ts      # writes recap.sample.json, edge/*.json and expired-home/ from fixed seeds
bun check.ts    # checks archetype.ts against the engine's answers in archetype-cases.json, then each recap is internally consistent (sums, lengths, the peak and the sessions working at it, parent links, sessions started by agents covering the peak day's, projects, no paths)
bun check.ts ~/.cache/agent-wrapped/recap.v1.json   # same check on a real recap; prints field paths and numbers only
```

Every recap is named as the engine would name it: `archetype.ts` is `engine/src/archetype.rs` operation for operation, fed the generator's own numbers, and writes the engine's evidence labels. `archetype-cases.json` holds the engine's answers to 19 cases (the floor, ties, the Open Sky, taglines a year would contradict); the engine's test and `check.ts` both hold to it, and `WYWO_ARCHETYPE_CASES=write cargo test --release archetype` in `engine/` rewrites the answers. `subagentSessions` and `subagentsSpawned` differ as the engine's do: spawn calls run near the subagents on record, and T3 Code's delegations add whole sessions to the calls.

`edge/expired-records.json` is the engine's own scan of `expired-home/`, a Claude Code home with prompt history and no transcripts (made-up text, `/tmp` projects). `engine/tests/golden.rs` scans it again and fails when the two differ; to write it, from the repo root:

```sh
TZ=UTC wrapped scan --quiet --only-dirs --claude-dir fixtures/expired-home/claude --from 2026-01-01 --to 2026-11-23 --out fixtures/edge/expired-records.json
```

`recap.sample.json` is a heavy year on three sources: 8,115 prompts since January, agent work only since 8 October (Claude Code's 30 days, Codex and T3 since they were first used), 21 sessions at once on the peak day, the Conductor (`foreman`).

`edge/` holds 55 recaps, named for the case they cover: every light-user rule (`light-ten`, `single-prompt`, `one-at-a-time`, `no-moons`, `voices-under-5`, `voices-at-5`, `no-trust`), coverage (`partial-30`, `two-weeks`, `full-coverage`, `prompts-only`, and `expired-records` from the engine), `prompts-only-50k` and `prompts-only-200k` (no agent records and the widest sky numbers the clip draws inside its ring), `zero-alone` and `all-alone`, `fleet-500`, `fleet-200-peak`, `few-bodies`, `twin-a`/`twin-b` (fleets one session apart), `deep-chain`, `codex-only`, `t3-only`, 200,000 and 50,000 prompts, many models, more projects than the 12 a recap lists, long, Unicode and blank labels, odd hours, sessions across midnight, two time zones, huge and zero numbers, two years, an unknown archetype, no scores, and one recap shaped for each of the eight scored archetypes.

Archetypes, by the engine's rules: the Diplomat 33 (the generator's default year uses three model families on two sources), the Conductor 9, the Open Sky 6 (`light-ten` and `single-prompt` top out at 0.03 and 0.01, under the 0.15 floor; `prompts-only`, `prompts-only-50k`, `prompts-only-200k` and `expired-records` have no agent work), the Night Shift 2, one each of the other five, and `unknown-archetype`.

All 56 pass `check.ts`.

`lead.json` names the numbers each of the 56 leads with on every share surface. `share-link/shared/lead.mjs` (the story's card and post, the command's post, the link page) and render-native's `card::lead` are both tested against it; regenerate it from `headlineOf` only when that rule changes on purpose.
