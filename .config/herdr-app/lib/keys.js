// One way to define a mod's keys. This is the source; a mod imports `./shared-keys.js`, the copy that
// `bin/herdr-app-libs sync` puts in its folder (see mods/README.md, "Shared code").
//
// A mod lists its actions with default keys and a description, and asks the keymap which action a key event is:
//
//   const ACTIONS = {
//     down: { keys: ["j", "down"], desc: "next row", group: "MOVE" },
//     "copy-abs": { keys: ["shift-y"], desc: "copy the absolute path", group: "ACT" },
//   };
//   this.keys = new Keymap("file-tree", ACTIONS);             // in init: the defaults are in force at once
//   cx.spawn(async (cx) => { await this.keys.load(); cx.notify(); });   // then keys.json on top of them
//   const action = this.keys.match(e);                        // in on_key_down: "down", or null
//   openOverlay({ mod: "keys-help", ..., props: { groups: this.keys.groups() } });  // the help, from the same table
//
// The user's file is `keys.json` in the app folder, in the format of keys.json: one section per mod,
// key -> action, the action written `<mod>.<action>` like a mod command there:
//   { "mod:example": { "j": "example.down", "down": "example.down", "shift-y": "example.copy-abs" } }
// A mod's section replaces its defaults as a whole (as keys.json does for the app): what is not listed is
// unbound. No section for the mod: the defaults in code apply.
// Key specs: a key name as the app reports it ("j", "down", "enter", "escape", "/", "?"), with optional
// "ctrl-", "alt-" and "shift-" in front ("ctrl-u", "shift-y"); a capital letter ("Y") means shift too. Shift is
// ignored for symbols ("?", "/"), which shift themselves.

// A text field in a mod. The app binds every key of a `mod:<name>` section in the mod's key context and sends it as
// a command (nextCommand()) before anything else sees it: a native Input inside the mod never gets those keys, so
// bound letters (j, k, h, ...) can't be typed into it, and on_key_down doesn't see them either. Two ways out:
//   - the field lives in a mod of its own with no section (mods/keys-help: the `?` help of the file tree), or
//   - the mod's keys go in a section no element declares as its context, which the app binds to nothing
//     (`mod:<name>-keys`, as `mod:prefix-tree` does), read here with { section } and matched in on_key_down with
//     match(e), which the mod skips while its field has the keyboard. Keys that never type text and must beat the
//     app (Esc, which otherwise closes a popup) stay in `mod:<name>`. mods/jobs-popup and
//     mods/file-tree do this.

import { readTextFile, appHome, notify } from "herdr";

const isSymbol = (k) => k.length === 1 && k.toLowerCase() === k.toUpperCase();

// "ctrl-shift-u" -> { key: "u", ctrl: true, alt: false, shift: true }
export function parseKey(spec) {
  const out = { key: "", ctrl: false, alt: false, shift: false };
  let rest = spec;
  for (;;) {
    const m = /^(ctrl|alt|shift)-(.+)$/.exec(rest);
    if (!m) break;
    out[m[1]] = true;
    rest = m[2];
  }
  if (rest.length === 1 && rest !== rest.toLowerCase()) out.shift = true;
  out.key = rest.length === 1 ? rest.toLowerCase() : rest;
  return out;
}

// The same shape from a key event.
export function eventKey(e) {
  const raw = e.key ?? "";
  const m = e.modifiers ?? {};
  return {
    key: raw.length === 1 ? raw.toLowerCase() : raw,
    ctrl: Boolean(m.control), alt: Boolean(m.alt),
    shift: Boolean(m.shift) || (raw.length === 1 && raw !== raw.toLowerCase()),
  };
}

export class Keymap {
  // actions: { name: { keys: string[], desc: string, group?: string } }, in the order the help lists them.
  // section: the keys.json section to read (default `mod:<mod>`), or several, merged. A mod with a text field of its
  // own reads the one the app doesn't bind and the bound one: [`mod:<mod>-keys`, `mod:<mod>`] (see "A text field in
  // a mod" above), so that its help lists Esc too. A key the app binds never reaches match(): it comes as a command.
  constructor(mod, actions, { section = `mod:${mod}` } = {}) {
    this.mod = mod;
    this.sections = [section].flat();
    this.actions = actions;
    this.keysOf = {};
    for (const [name, a] of Object.entries(actions)) this.keysOf[name] = a.keys ?? [];
    this.parsed = null;
  }

  // Reads keys.json (missing or broken: the defaults stay; a broken file is said once).
  async load() {
    let text = null;
    try { text = await readTextFile(`${appHome()}/keys.json`); } catch {}
    if (!text) return;
    try {
      const json = JSON.parse(text);
      const mine = this.sections.map((s) => json?.[s]).filter((m) => m && typeof m === "object");
      if (mine.length) {
        for (const name of Object.keys(this.keysOf)) this.keysOf[name] = [];
        for (const [key, action] of mine.flatMap((m) => Object.entries(m))) {
          const name = String(action).replace(`${this.mod}.`, "");
          if (name in this.actions) this.keysOf[name].push(key);
        }
      }
      this.parsed = null;
    } catch (e) {
      notify({ title: "keys.json is not valid JSON", body: String(e).slice(0, 160), level: "warning", timeout: 4000 });
    }
  }

  // The action a key event triggers, or null. Ctrl and alt must match; shift too, except for symbols.
  match(e) {
    const ev = eventKey(e);
    this.parsed ??= Object.entries(this.keysOf).map(([name, keys]) => [name, keys.map(parseKey)]);
    for (const [name, specs] of this.parsed) {
      for (const s of specs) {
        if (s.key === ev.key && s.ctrl === ev.ctrl && s.alt === ev.alt && (isSymbol(ev.key) || s.shift === ev.shift)) return name;
      }
    }
    return null;
  }

  // The keys of one action, for a label.
  keys(name) { return this.keysOf[name] ?? []; }

  // Groups for the keys-help popup (mods/keys-help): [[group title, [[keys, desc], ...]], ...]. Unbound actions are
  // left out.
  groups() {
    const by = new Map();
    for (const [name, a] of Object.entries(this.actions)) {
      const keys = this.keysOf[name];
      if (!keys.length) continue;
      const g = a.group ?? "KEYS";
      if (!by.has(g)) by.set(g, []);
      by.get(g).push([keys, a.desc]);
    }
    return [...by];
  }
}
