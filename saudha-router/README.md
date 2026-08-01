# Saudha — router

The spine. Takes a plain command, breaks it into tasks, routes each to the model
your rules assign, runs them. Nothing ships without your nod.

## Setup (5 minutes)

```bash
cd saudha-router
npm install
cp .env.example .env      # then fill in your keys
```

Get keys:
- **Sarvam** — https://www.sarvam.ai (₹1000 free credits on signup)
- **Claude (frontier)** — https://console.anthropic.com

## Run it

```bash
# give a command — shows the plan, then pauses for your nod before running
node router.js "handle the Munjz re-engagement"

# skip the prompt (scripts/CI) — auto-approves and runs straight through
node router.js --yes "handle the Munjz re-engagement"

# the important one: test both decomposers on the same command
node router.js --compare "draft a re-engagement email and a subject line for Munjz"
```

## The approval gate

This is Principle #1: *propose, then act.* The router never runs a task you
haven't seen tagged and routed first.

- `planCommand(command)` — decomposes the command, returns the plan (task list +
  which model each task would run on). Nothing executes yet.
- `executePlan(planned)` — takes exactly what `planCommand` returned and runs it.
  Only called after the nod.
- `routeCommand(command)` — convenience wrapper (`planCommand` → `executePlan`,
  no gate). For scripts that intentionally want one-shot behavior, not for the
  interactive path.

The CLI shows the plan, then blocks on `Run this plan? [y/N]` before calling
`executePlan`. Answer anything but y/yes and nothing runs. `--yes`/`-y` skips the
prompt for non-interactive use.

**Deploying behind Supabase Edge Functions:** don't wrap `routeCommand` — expose
`planCommand` and `executePlan` as two separate endpoints. The console calls the
plan endpoint, shows it, and only calls the execute endpoint after Rifath taps
the nod in the UI. That keeps the gate real instead of a client-side checkbox
in front of a server that already ran everything.

## What's wired

- **context/glossary.md** — your real Nagercoil dialect glossary. The `tanglish`
  route reads this so Saudha speaks as your grandmother. (Not committed here —
  see the note in the file.)
- **context/world.md** — your bets and working style, fed into decomposition.
- **RULES** in router.js — your routing table. Edit freely; this is the same shape
  the console's rules panel writes to.

## Your stack, as wired

| Task | Model | Why |
|---|---|---|
| Decompose command | **testing** | flip via DECOMPOSER, or --compare |
| Voice-drafts (client English) | Claude | quality |
| Code | Claude | strength |
| Strategy / task reasoning | Sarvam 105B | cost-smart |
| Summarize / digest | Sarvam 105B | cheap, 128k window |
| Quick / throwaway | Sarvam 30B | fastest, cheapest |
| Tanglish (talking to you) | Sarvam 105B | Tamil training |
| Image / media | OpenAI | (wire when you add media tasks) |

## Note on model IDs

The Sarvam model strings in router.js (`sarvam-m`, `sarvam-2b`) are placeholders.
Check your Sarvam dashboard for the exact current IDs and update BENCH. Same for
the frontier model string if you use a gateway.

## Next pieces (not built yet)

- Supabase: move world state off files into a DB (multi-user-shaped for the family v2)
- Gmail connector (MCP): read + draft, never send
- Morning cron: runs the brief while you sleep
- Voice layer: her cloned voice, once the recording's assessed
