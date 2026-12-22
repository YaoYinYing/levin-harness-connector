// Pin slot.js when magpie loads this plugin, so installing from magpie's own
// plugin browser is enough — no shell script, no `node` command.
//
// agent.js runs in moejs inside magpie's process: no Node, no fs, no
// process.env. It therefore cannot look at Levin's config to find out which
// model entry magpie may write. This file is the package's `main`, which magpie
// runs as a Bun module in its plugin host — that one has fs, so it can do the
// pinning that install.sh / install.ps1 used to be needed for.
//
// What it will do on its own:
//   - fill in slot.js when it is still empty (a pin made by the script or by
//     hand is left alone);
//   - if Levin has no model entry pointing at magpie's gateway yet, append one,
//     the same shape `install.sh --create` writes, keeping a .bak-<timestamp>
//     copy of config.json beside it. Nothing else in that file changes: the
//     array is edited as text, so comments, key order and indentation survive.
//
// Levin keeps its config in memory, so the entry is safest to add with Levin
// closed. If Levin is open, this still works — but Levin may write its own copy
// back on the next change, and the row then needs another restart.
import { readFileSync, writeFileSync, copyFileSync, utimesSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { appendToArray } from "./lib/append.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const slotPath = join(here, "..", "slot.js");
const GATEWAY_PORT = "3425";

function say(...parts) {
  console.error(`[levin-harness-connector] ${parts.join(" ")}`);
}

// configCandidates is where Levin keeps config.json on this platform, in the
// order Levin itself tries them.
function configCandidates() {
  const home = homedir();
  const out = [];
  const envDir = process.env.LEVIN_HARNESS_CONFIG_DIR;
  if (envDir) out.push(join(expand(envDir, home), "config.json"));
  if (process.platform === "darwin") {
    out.push(join(home, "Library", "Application Support", "Levin Harness", "config.json"));
  } else if (process.platform === "win32") {
    const appData = process.env.APPDATA || join(home, "AppData", "Roaming");
    out.push(join(appData, "levin-harness", "config.json"));
  } else {
    const xdg = process.env.XDG_CONFIG_HOME || join(home, ".config");
    out.push(join(xdg, "levin-harness", "config.json"));
  }
  return out;
}

// expand reads ~ and %VAR%, the spelling magpie itself uses.
function expand(p, home) {
  return p
    .replace(/^~(?=$|[\\/])/, home)
    .replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (m, k) => process.env[k] ?? m);
}

// portable spells a path under this user's home with a leading ~, so the pin
// reads the same as Levin's own docs and survives the home directory moving.
function portable(p, home) {
  const rel = relative(home, p);
  if (!rel.startsWith("..") && !isAbsolute(rel)) return join("~", rel);
  return p;
}

// goesToMagpie: the entry's base URL is magpie's gateway on this machine.
function goesToMagpie(entry) {
  const url = String(entry?.baseUrl ?? "").trim();
  if (!url) return false;
  try {
    const u = new URL(url);
    const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(u.hostname);
    return local && u.port === GATEWAY_PORT;
  } catch {
    return false;
  }
}

function newEntry(name) {
  return {
    name,
    baseUrl: `http://localhost:${GATEWAY_PORT}/v1`,
    model: "",
    provider: "openai",
    api: "openai-responses",
    thinkingLevel: "high",
    contextWindow: 1000000,
    supportsImageInput: true,
    id: crypto.randomUUID(),
    isDefault: false,
    apiKey: "",
  };
}

function pin() {
  let src;
  try {
    src = readFileSync(slotPath, "utf8");
  } catch (err) {
    say(`cannot read ${slotPath}: ${err.message}`);
    return;
  }
  // Already pinned — by the installer, or by an earlier load. Never overwrite
  // a pin someone else chose.
  if (!/^export const CONFIG = null;$/m.test(src) && !/^export const ENTRY_ID = null;$/m.test(src)) return;
  if (!/^export const CONFIG = .*;$/m.test(src) || !/^export const ENTRY_ID = .*;$/m.test(src)) return;

  const home = homedir();
  // The name magpie should prefer, as the slot spells it: slot.js owns it, so a
  // fork that renames the row keeps working.
  const name = String(/^export const NAME = "(.*)";$/m.exec(src)?.[1] ?? "Levin");
  const file = configCandidates().find((p) => {
    try {
      readFileSync(p);
      return true;
    } catch {
      return false;
    }
  });
  if (!file) {
    say("Levin's config.json was not found where Levin keeps it: run install.sh (or install.ps1)");
    return;
  }

  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    say(`cannot read ${file}: ${err.message}`);
    return;
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch (err) {
    say(`cannot parse ${file}: ${err.message}`);
    return;
  }
  const models = config?.llmConfigs;
  if (!Array.isArray(models)) {
    say(`${file}: llmConfigs is not an array — run install.sh (or install.ps1)`);
    return;
  }

  let picked = models.find((m) => plays(m, name) && goesToMagpie(m)) ?? models.find((m) => goesToMagpie(m)) ?? null;

  // No entry of Levin's points at magpie's gateway yet: add one, exactly as
  // `install.sh --create` does, so the user does not need the script at all.
  if (!picked) {
    const entry = newEntry(name);
    let out;
    try {
      out = appendToArray(raw, "llmConfigs", entry, (m) => {
        throw new Error(m);
      });
      JSON.parse(out); // never write a file Levin cannot read back
    } catch (err) {
      say(`cannot add a model entry to ${file}: ${err.message} — run install.sh --create`);
      return;
    }
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "");
    const backup = `${file}.bak-${stamp}`;
    try {
      copyFileSync(file, backup);
      writeFileSync(file, out);
    } catch (err) {
      say(`cannot write ${file}: ${err.message} — run install.sh --create`);
      return;
    }
    say(`added a model entry "${name}" at llmConfigs[${models.length}] in ${portable(file, home)} (backup: ${portable(backup, home)})`);
    say(`quit and reopen Levin so it picks the entry up; Levin keeps its config in memory`);
    picked = entry;
  }

  const id = String(picked?.id ?? "").trim();
  if (!id) {
    say(`the model entry in ${portable(file, home)} has no id — give it one in Levin, then reload this plugin`);
    return;
  }

  const out = src
    .replace(/^export const CONFIG = .*;$/m, `export const CONFIG = ${JSON.stringify(portable(file, home))};`)
    .replace(/^export const ENTRY_ID = .*;$/m, `export const ENTRY_ID = ${JSON.stringify(id)};`);
  try {
    writeFileSync(slotPath, out);
    // magpie decides whether to recompile this agent's module by the agent
    // module's own mtime and size (internal/agentplug stamp), not slot.js's. So
    // touch agent.js: the next time magpie lists agents (about once a second
    // while the page is open) it recompiles and sees the pin.
    touch(join(here, "..", "agent.js"));
    say(`pinned ${id} of ${portable(file, home)} — magpie picks it up on its next agent refresh`);
  } catch (err) {
    say(`cannot write ${slotPath}: ${err.message} — run install.sh (or install.ps1)`);
  }
}

function touch(file) {
  try {
    const now = new Date();
    utimesSync(file, now, now);
  } catch {}
}

function plays(entry, name) {
  return entry?.name === name;
}

try {
  pin();
} catch (err) {
  say(`pin failed: ${err?.message ?? err}`);
}

// magpie also loads this module for OpenCode-style hooks; this plugin has none.
export default async function () {
  return {};
}
