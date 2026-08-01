/* ============================================================
   SAUDHA — router (the spine)
   Takes a plain command, asks a model to decompose it into
   tagged tasks, routes each task to the model your rules assign,
   runs them, assembles the result. Nothing ships without a nod.

   Run locally:   node router.js "handle the Munjz re-engagement"
   Deploy later:  drop planCommand()/executePlan() behind a Supabase
                  Edge Function pair — plan endpoint returns the plan,
                  a separate approve endpoint calls executePlan().
   ============================================================ */

import OpenAI from "openai";
import fs from "fs";
import readline from "readline/promises";
import "dotenv/config";

// ---- the bench: one SDK, different front doors ----
// Sarvam is OpenAI-compatible, so the same client talks to everyone.
const BENCH = {
  "sarvam-105b": {
    label: "Sarvam 105B",
    client: new OpenAI({ apiKey: process.env.SARVAM_API_KEY, baseURL: "https://api.sarvam.ai/v1" }),
    model: "sarvam-m", // adjust to Sarvam's exact model id when you wire it
  },
  "sarvam-30b": {
    label: "Sarvam 30B",
    client: new OpenAI({ apiKey: process.env.SARVAM_API_KEY, baseURL: "https://api.sarvam.ai/v1" }),
    model: "sarvam-2b", // adjust to exact id
  },
  frontier: {
    label: "Claude (frontier)",
    client: new OpenAI({ apiKey: process.env.FRONTIER_API_KEY, baseURL: process.env.FRONTIER_BASE_URL }),
    model: process.env.FRONTIER_MODEL || "claude-sonnet-4-6",
  },
};

// ---- YOUR routing rules: task-type -> bench key ----
// This is the file you own. Edit freely. The console's rules panel
// writes to exactly this shape.
const RULES = {
  draft_voice:  "frontier",     // client English — Claude, quality over cost
  strategy:     "sarvam-105b",  // task-level reasoning — Sarvam, cost-smart
  summarize:    "sarvam-105b",  // big-context grunt work — cheap, 128k window
  quick:        "sarvam-30b",   // throwaway rewrites, subject lines — fastest/cheapest
  tanglish:     "sarvam-105b",  // talking TO you in dialect — Sarvam's Tamil training
  code:         "frontier",     // code — Claude
};
const FALLBACK_TYPE = "strategy";

// ---- the decomposition brain: a config switch you can flip ----
// You said "test both and decide". Set DECOMPOSER in .env to "frontier" or
// "sarvam-105b", or run compare mode to see both tag the same command:
//   node router.js --compare "your command"
const DECOMPOSER = process.env.DECOMPOSER || "frontier";

// ---- context Saudha carries into every decomposition ----
// In production these load from Supabase / files. Here, from disk.
function loadContext() {
  let glossary = "";
  try { glossary = fs.readFileSync("./context/glossary.md", "utf8"); } catch {}
  let world = "";
  try { world = fs.readFileSync("./context/world.md", "utf8"); } catch {}
  return { glossary, world };
}

// ---- step 1: decompose the command into tagged tasks ----
// benchKey lets you run this on any model (that's how compare mode works).
async function decompose(command, ctx, benchKey = DECOMPOSER) {
  const bench = BENCH[benchKey];
  const sys = `You are Saudha, Rifath's chief of staff. Break his command into
concrete tasks. For EACH task output: a one-line description, and a "type" from
exactly this list: draft_voice, strategy, summarize, quick, tanglish, code.

- draft_voice: writing in Rifath's professional English voice (client emails, copy)
- strategy: planning, reasoning, decisions
- summarize: digesting emails/files/threads
- quick: throwaway rewrites, subject lines, small edits
- tanglish: anything spoken TO Rifath in his grandmother's Nagercoil Tamil
- code: writing or debugging code

Rifath's world:
${ctx.world || "(world state not loaded)"}

Respond ONLY with a JSON array, no prose, no markdown fences:
[{"task":"...","type":"..."}]`;

  const res = await bench.client.chat.completions.create({
    model: bench.model,
    messages: [
      { role: "system", content: sys },
      { role: "user", content: command },
    ],
    temperature: 0.3,
  });

  const raw = res.choices[0].message.content.replace(/```json|```/g, "").trim();
  try {
    return JSON.parse(raw);
  } catch {
    return [{ task: command, type: FALLBACK_TYPE }];
  }
}

// ---- compare mode: same command, both decomposers, side by side ----
// This is how you "test both and decide" on the high-stakes brain.
async function compareDecomposers(command, ctx) {
  const [frontier, sarvam] = await Promise.all([
    decompose(command, ctx, "frontier").catch((e) => [{ task: `ERROR: ${e.message}`, type: "-" }]),
    decompose(command, ctx, "sarvam-105b").catch((e) => [{ task: `ERROR: ${e.message}`, type: "-" }]),
  ]);
  return { frontier, sarvam };
}

// ---- step 2: route + run one task on its assigned model ----
async function runTask(task, ctx) {
  const benchKey = RULES[task.type] || RULES[FALLBACK_TYPE];
  const bench = BENCH[benchKey];

  // dialect tasks get the glossary; voice-drafts get Rifath's world; etc.
  let sys = "You are Saudha, executing a task for Rifath. Be sharp and direct.";
  if (task.type === "tanglish") {
    sys = `You are Saudha speaking as Rifath's grandmother in her Nagercoil Tamil.
Follow this glossary and her phonetics EXACTLY. Call him "Ribaathu", never "Rifath".
${ctx.glossary || "(glossary not loaded)"}`;
  } else if (task.type === "draft_voice") {
    sys = `You are Saudha drafting in Rifath's professional English voice for a
UAE/KSA audience. Polished, no fluff. NEVER send — this is a draft for his nod.`;
  }

  try {
    const res = await bench.client.chat.completions.create({
      model: bench.model,
      messages: [
        { role: "system", content: sys },
        { role: "user", content: task.task },
      ],
      temperature: 0.6,
    });

    return {
      task: task.task,
      type: task.type,
      routedTo: bench.label,
      output: res.choices[0].message.content.trim(),
    };
  } catch (e) {
    return {
      task: task.task,
      type: task.type,
      routedTo: bench.label,
      error: e.message,
    };
  }
}

// ---- step A: PLAN — decompose + show what would run where ----
// Nothing is executed yet. This is what the console (or CLI) shows
// before the nod.
export async function planCommand(command) {
  const ctx = loadContext();
  const tasks = await decompose(command, ctx);

  const plan = tasks.map((t, i) => ({
    n: i + 1,
    task: t.task,
    type: t.type,
    willRunOn: BENCH[RULES[t.type] || RULES[FALLBACK_TYPE]].label,
  }));

  return { command, tasks, plan, ctx };
}

// ---- step B: EXECUTE — only called after the nod ----
// Takes the exact object planCommand() returned (so what runs is what
// was shown, not a re-decomposition).
export async function executePlan(planned) {
  const { command, tasks, plan, ctx } = planned;
  const results = [];
  for (const t of tasks) results.push(await runTask(t, ctx));
  return { command, plan, results };
}

// ---- convenience wrapper: plan, then run, no gate ----
// For scripts/tests that want the old one-shot behavior. The CLI below
// uses planCommand()/executePlan() directly so it can pause in between.
export async function routeCommand(command) {
  const planned = await planCommand(command);
  return executePlan(planned);
}

// ---- ask for the nod on a real TTY ----
async function askApproval(promptText) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(promptText);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

function printPlan(planned) {
  console.log(`\n=== SAUDHA'S PLAN (decomposed by ${BENCH[DECOMPOSER].label}) ===`);
  planned.plan.forEach((p) => console.log(`  ${p.n}. [${p.type} → ${p.willRunOn}] ${p.task}`));
}

function printResults(out) {
  console.log("\n=== RESULTS ===");
  out.results.forEach((r, i) => {
    console.log(`\n--- Task ${i + 1} (${r.routedTo}) ---`);
    console.log(r.error ? `ERROR: ${r.error}` : r.output);
  });
}

// ---- CLI for local testing ----
if (import.meta.url === `file://${process.argv[1]}`) {
  const rawArgs = process.argv.slice(2);
  const autoApprove = rawArgs.includes("--yes") || rawArgs.includes("-y");
  const args = rawArgs.filter((a) => a !== "--yes" && a !== "-y");

  // compare mode: node router.js --compare "command"
  if (args[0] === "--compare") {
    const command = args.slice(1).join(" ");
    if (!command) { console.log('Usage: node router.js --compare "your command"'); process.exit(1); }
    compareDecomposers(command, loadContext())
      .then(({ frontier, sarvam }) => {
        console.log(`\n=== COMPARE DECOMPOSITION: "${command}" ===`);
        console.log("\n--- Claude (frontier) tagged it: ---");
        frontier.forEach((t, i) => console.log(`  ${i + 1}. [${t.type}] ${t.task}`));
        console.log("\n--- Sarvam 105B tagged it: ---");
        sarvam.forEach((t, i) => console.log(`  ${i + 1}. [${t.type}] ${t.task}`));
        console.log("\nSame tasks? Same types? The one that reads your intent better wins the decomposer job.");
      })
      .catch((e) => console.error("Compare error:", e.message));
  } else {
    const command = args.join(" ");
    if (!command) {
      console.log('Usage: node router.js "your command"  |  node router.js --compare "your command"');
      console.log('Add --yes / -y to skip the approval prompt (for scripts/CI).');
      process.exit(1);
    }

    planCommand(command)
      .then(async (planned) => {
        printPlan(planned);

        const approved = autoApprove || (await askApproval("\nRun this plan? [y/N] "));
        if (!approved) {
          console.log("\nNod withheld. Nothing ran.");
          return;
        }

        const out = await executePlan(planned);
        printResults(out);
      })
      .catch((e) => console.error("Router error:", e.message));
  }
}
