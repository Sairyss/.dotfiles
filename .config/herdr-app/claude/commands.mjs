#!/usr/bin/env node
// The slash commands and skills Claude Code offers in a folder, as JSON for mods/annotate's chat box (it completes
// what you type after "/").
// Usage:  commands.mjs [folder]      (default: the current folder)   Prints [{ n: name, d: description, k: kind }]
// kind: "skill" | "command" | "builtin". Read from the files Claude Code reads: <config>/skills and <config>/commands,
// the same two in .claude/ of the folder and of its parents (up to the home folder), and the skills and commands of
// the plugins (installed ones, and the ones synced from your organisation), named plugin:name as Claude Code names
// them. A short list of Claude Code's own commands that need no dialog is added. Nothing is written; unreadable files are skipped.
// Config folder: $CLAUDE_CONFIG_DIR, else ~/.claude. Needs node.
import { readFileSync, readdirSync, statSync } from "fs";
import { homedir } from "os";
import { join, relative, dirname, sep } from "path";

const home = homedir();
const cfg = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
const cwd = process.argv[2] || process.cwd();
const out = new Map(); // name -> { n, d, k }: the first one wins (project before user before plugin)
const MAX = 600, DESC = 140;

const read = (p) => { try { return readFileSync(p, "utf8"); } catch { return null; } };
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const list = (p) => { try { return readdirSync(p); } catch { return []; } };

// `key: value` lines of a file's front matter (between the first two "---" lines); a value of `>` or `|` takes the
// next indented line; quotes are dropped.
function front(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text ?? "");
  const out = {};
  if (!m) return out;
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v === ">" || v === "|" || v === ">-" || v === "|-") v = (lines[i + 1] ?? "").trim();
    out[kv[1]] = v.replace(/^["']|["']$/g, "");
  }
  return out;
}
const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, DESC);
const add = (n, d, k) => { if (n && !out.has(n) && out.size < MAX) out.set(n, { n, d: oneLine(d), k }); };

// every *.md under dir, depth-limited; a subfolder names the command (a/b.md -> a:b)
function commandsIn(dir, prefix = "") {
  const walk = (d, depth) => {
    for (const f of list(d).sort()) {
      const p = join(d, f);
      if (isDir(p)) { if (depth < 3) walk(p, depth + 1); continue; }
      if (!f.endsWith(".md")) continue;
      const rel = relative(dir, p).slice(0, -3).split(sep).join(":");
      const fm = front(read(p));
      add(prefix + rel, fm.description, "command");
    }
  };
  walk(dir, 0);
}
// every SKILL.md under dir (folders nest: synced skills sit one folder deeper), named by its front matter or its folder
function skillsIn(dir, prefix = "") {
  const walk = (d, depth) => {
    for (const f of list(d).sort()) {
      const p = join(d, f);
      if (!isDir(p)) continue;
      const text = read(join(p, "SKILL.md"));
      if (text !== null) { const fm = front(text); add(prefix + (fm.name || f), fm.description, "skill"); }
      else if (depth < 3) walk(p, depth + 1);
    }
  };
  walk(dir, 0);
}
function pluginIn(dir, name) {
  commandsIn(join(dir, "commands"), `${name}:`);
  skillsIn(join(dir, "skills"), `${name}:`);
}

// the folder and its parents: .claude/commands and .claude/skills of each (the home folder's is the user's own)
for (let d = cwd; ; d = dirname(d)) {
  if (d !== home && isDir(join(d, ".claude"))) { commandsIn(join(d, ".claude", "commands")); skillsIn(join(d, ".claude", "skills")); }
  if (d === home || dirname(d) === d) break;
}
commandsIn(join(cfg, "commands"));
skillsIn(join(cfg, "skills"));

// plugins: the installed ones (installed_plugins.json, minus the ones settings.json turns off) and the synced ones
let enabled = {};
try { enabled = JSON.parse(read(join(cfg, "settings.json")) ?? "{}").enabledPlugins ?? {}; } catch { /* none */ }
try {
  const data = JSON.parse(read(join(cfg, "plugins", "installed_plugins.json")) ?? "{}");
  for (const [id, entries] of Object.entries(data.plugins ?? data)) {
    if (enabled[id] === false) continue;
    for (const e of Array.isArray(entries) ? entries : [entries]) if (e?.installPath) pluginIn(e.installPath, id.split("@")[0]);
  }
} catch { /* none */ }
const synced = join(cfg, "plugins", "synced");
for (const batch of list(synced)) for (const name of list(join(synced, batch))) if (isDir(join(synced, batch, name))) pluginIn(join(synced, batch, name), name);
// skills synced as plain folders (<config>/skills/synced/<id>/<skill>) are found by skillsIn above, without a prefix

// Claude Code's own commands that run without a dialog, so the chat box can send them: the ones that open a menu or
// print into the terminal (/model, /resume, /config, /context ...) are left out.
const BUILTIN = {
  compact: "Summarize the conversation to free context", clear: "Clear the conversation and start a new one",
  init: "Create a CLAUDE.md for this project",
};
for (const [n, d] of Object.entries(BUILTIN)) add(n, d, "builtin");

process.stdout.write(JSON.stringify([...out.values()]));
