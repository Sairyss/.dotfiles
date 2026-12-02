// The Timeline: your prompts in all Claude Code agents (every machine), or just the one you're in, the right panel's "Timeline"
// (its own layout block "timeline": ✕ in its header hides it and stops all
// reading; the palette entry "Toggle Timeline" shows it again). Newest first, on a line with a dot each: the
// prompt, when you sent it, how long the agent worked on it and when it finished
// (or that it's still working), the tokens it wrote (↓, as the CLI counts them:
// while it works, the CLI's own counter, read off its screen, since the transcript
// only gets a message's tokens once it's finished), the files it changed and
// the commands it ran, and the start of its reply. Click one, or ↑/↓ then Enter,
// to read the whole prompt and the reply (Markdown) here; Esc closes it.
// Claude Code agents only: this mod's claude-info.py, run once per pass on each machine,
// says which conversation runs in each terminal, from Claude Code's own session files
// (it also writes ~/.cache/over9k/agents/<terminal>.json, which this mod doesn't read:
// nothing keeps it current); prompts.py reads that conversation.
// Followed: all agents (default), or with "This agent" the one you're in, else the last one you were in.
// Agents on other machines: the scripts run there with `exec(..., {on})` as `python -c`.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { theme, exec, home, appHome, focused, agents, panes, readTextFile, hc, run, layout, checking, window as appWindow } from "herdr";


const READER = () => `${appHome()}/mods/over9k-prompts/prompts.py`;
// Lines of the prompt shown on a closed card. gpui has no line clamp: the height
// cuts the text at the line, and clip() adds the "…" at about that many characters.
const PROMPT_LINES = 3;
const clip = (s) => (s.length > PROMPT_LINES * 46 ? `${s.slice(0, PROMPT_LINES * 46 - 1)}…` : s);
const pad = (n) => String(n).padStart(2, "0");

// "15:30" today, "yesterday 9:00", "mon 15:30", else the date.
function when(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const now = new Date(), day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
  const diff = Math.round((day(now) - day(d)) / 86400000), hm = `${d.getHours()}:${pad(d.getMinutes())}`;
  if (diff === 0) return hm;
  if (diff === 1) return `yesterday ${hm}`;
  if (diff < 7) return `${["sun", "mon", "tue", "wed", "thu", "fri", "sat"][d.getDay()]} ${hm}`;
  return d.toLocaleDateString();
}
// Plain text from Markdown, on one line.
const plain = (s) => (s ?? "").replace(/```[\s\S]*?```/g, " ").replace(/\*\*|__|`|^#+\s*|^>\s*/gm, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
// "45s", "5m 12s", "1h 3m".
function took(a, b) {
  const s = Math.max(0, Math.round((new Date(b) - new Date(a)) / 1000));
  if (isNaN(s)) return "";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ""}`;
  return `${Math.floor(s / 3600)}h${Math.floor(s / 60) % 60 ? ` ${Math.floor(s / 60) % 60}m` : ""}`;
}
// "840", "12.3k", "1.2M".
const count = (n) => (n < 1000 ? String(n) : n < 1e6 ? `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k` : `${(n / 1e6).toFixed(1)}M`);
const hhmm = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : `${d.getHours()}:${pad(d.getMinutes())}`; };
// The start of the reply to a prompt.
function summary(p) {
  // Its first sentence (two when the first is a word or two, like "Done.").
  const parts = plain(p.reply).split(/(?<=[.!?])\s/);
  const first = (parts[0]?.length < 25 && parts[1] ? `${parts[0]} ${parts[1]}` : parts[0]) ?? "";
  return first.length > 140 ? `${first.slice(0, 139)}…` : first;
}

// Which agents are Claude Code, and where one runs: "vps/t7" is terminal t7 on machine vps.
const isClaude = (a) => a.app === "claude-code" || a.program?.key === "claude" || /claude/i.test(a.program?.name ?? "");
const where = (addr) => { const i = addr.indexOf("/"); return i > 0 ? { machine: addr.slice(0, i), term: addr.slice(i + 1) } : { machine: null, term: addr }; };
// The layout block that holds this mod (layouts/main-copy.json). Hiding it
// (close button, or the palette entry "Toggle Timeline" = layout.toggle:timeline) pauses all reading.
const BLOCK = "timeline";
const hidden = () => {
  const walk = (n) => (n?.id === BLOCK ? n : (n?.children ?? []).map(walk).find(Boolean));
  return Boolean(walk(layout())?.hidden);
};
const MAX_ALL = 200; // cards shown when following every agent

export default class Prompts extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.mode = "all"; // "all": every Claude Code agent on every machine; "one": the one you're in
    this.agent = null; // the terminal you're in (or were last)
    this.feeds = new Map(); // address -> { prompts (newest first), context, transcript, size }
    this.lives = new Map(); // address -> the working agent's own counter { secs, tokens }
    this.srcs = new Map(); // script name -> source, for machines that don't have this mod's files
    this.open = null; // key of the card read in full
    this.at = 0; // the keyboard's row (newest first)
    if (checking()) return; // a mod check: start no processes
    this.follow(cx);
    cx.timer.every(2000, (cx) => {
      // The window is hidden: keep what was read, but start no process until it shows again.
      if (appWindow()?.visible === false) return;
      // Hidden: track nothing, and drop what was read (it is read again when shown).
      if (hidden()) {
        if (this.feeds.size || this.lives.size) { this.feeds.clear(); this.lives.clear(); this.open = null; this.atKey = null; }
        return;
      }
      this.follow(cx);
      const all = agents();
      for (const addr of this.targets()) if (all.find((x) => x.address === addr)?.status === "working") this.readLive(addr, cx);
      else this.lives.delete(addr);
    });
  }

  // The agents whose conversations are read: all the Claude Code ones, or the one you're in.
  targets() {
    const all = agents();
    if (this.mode === "all") return all.filter(isClaude).map((a) => a.address);
    return this.agent && all.some((a) => a.address === this.agent) ? [this.agent] : [];
  }

  // Runs one of this mod's scripts here, or on another machine: there it isn't installed,
  // so its source goes over as `python -c` (the script only uses sys.argv[1:]).
  async run(script, args, machine) {
    // Python 3 runs as "python3", else "python" (as on Windows): found once per copy.
    this.py ??= exec("python3", ["-c", "1"]).then((r) => (r?.code === 0 ? "python3" : "python"), () => "python");
    if (!machine) return exec(await this.py, ["-I", `${appHome()}/mods/over9k-prompts/${script}`, ...args]);
    // a failed read is not kept: the next pass tries again
    if (!this.srcs.get(script)) this.srcs.set(script, await readTextFile(`${appHome()}/mods/over9k-prompts/${script}`).catch(() => null));
    const src = this.srcs.get(script);
    return src ? exec("python3", ["-I", "-c", src, ...args], { on: machine, timeout: 8000 }) : null;
  }

  // The agent you're in (else the last one), and every followed agent's transcript,
  // re-read when it grows.
  follow(cx) {
    const f = focused();
    const here = f?.agent ?? (f?.terminal && agents().some((a) => a.address === f.terminal) ? f.terminal : null);
    if (here && here !== this.agent) { this.agent = here; this.open = null; this.at = 0; this.atKey = null; cx.notify(); }
    // A pass is running: ask for another right after it (a mode switch must not wait for a tick).
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const infos = new Map(); // one claude-info.py run per machine and pass
        // A few at a time, so one slow machine doesn't hold the others up.
        const queue = [...this.targets()];
        const worker = async () => {
          for (let addr = queue.shift(); addr; addr = queue.shift()) { await this.load(addr, infos).catch(() => {}); cx.notify(); }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
        for (const k of [...this.feeds.keys()]) if (!agents().some((a) => a.address === k)) { this.feeds.delete(k); this.lives.delete(k); }
        cx.notify();
      } finally {
        this.busy = false;
        if (this.again) { this.again = false; this.follow(cx); }
      }
    });
  }

  // claude-info.py's answer for a machine (keyed by terminal): which conversation runs where.
  info(infos, machine) {
    if (!infos.has(machine ?? "")) {
      infos.set(machine ?? "", this.run("claude-info.py", [], machine).then((r) => { try { return JSON.parse(r?.stdout || "{}"); } catch { return {}; } }, () => ({})));
    }
    return infos.get(machine ?? "");
  }

  async load(addr, infos) {
    const { machine, term } = where(addr);
    const feed = this.feeds.get(addr) ?? { prompts: [], context: 0, transcript: null, size: null };
    this.feeds.set(addr, feed);
    let path = null;
    if (machine) {
      path = (await this.info(infos, machine))[term]?.transcript ?? null;
    } else {
      // claude-info.py runs once per pass (its cache file is only written when it runs, so it can't be trusted to be
      // current: a /clear or a new Claude in the same terminal changes the transcript)
      path = (await this.info(infos, null))[addr]?.transcript ?? null;
      // Without that: Claude Code's folder for the agent's working directory
      // (the reader takes its newest conversation).
      const a = agents().find((x) => x.address === addr);
      const cwd = panes().find((p) => p.terminal === addr)?.cwd;
      if (!path && a && isClaude(a) && cwd) path = `${home()}/.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, "-")}`;
    }
    if (!path) { feed.prompts = []; feed.title = null; feed.context = 0; feed.transcript = null; feed.size = null; return; }
    // Read only when it has grown (the reader checks its size).
    const r = await this.run("prompts.py", [path, feed.transcript && feed.size != null ? `${feed.transcript}\t${feed.size}` : ""], machine).catch(() => null);
    let got = null;
    try { got = JSON.parse(r?.stdout ?? ""); } catch {}
    if (!Array.isArray(got?.prompts)) return;
    feed.prompts = got.prompts.reverse();
    feed.context = got.context ?? 0;
    feed.title = got.title ?? null;
    feed.transcript = got.path ?? path;
    feed.size = got.size ?? null;
  }

  // A working agent's own counter, from the bottom of its screen: Claude Code's
  // "(2m 5s · ↓ 11.4k tokens · …)". Gone when it isn't showing.
  readLive(at, cx) {
    this.reading ??= new Set();
    if (this.reading.has(at)) return;
    this.reading.add(at);
    cx.spawn(async (cx) => {
      const r = await hc(["read", at]).catch(() => null);
      this.reading.delete(at);
      const before = JSON.stringify(this.lives.get(at) ?? null);
      const lines = (r?.stdout ?? "").split("\n").filter((l) => /\(\s*(?:\d+h\s*)?(?:\d+m\s*)?\d+s\s*·\s*↓\s*[\d.]+k?\s*tokens/.test(l));
      const m = /\(\s*(?:(\d+)h\s*)?(?:(\d+)m\s*)?(\d+)s\s*·\s*↓\s*([\d.]+)(k?)\s*tokens/.exec(lines.pop() ?? "");
      if (m) this.lives.set(at, { secs: (+(m[1] ?? 0)) * 3600 + (+(m[2] ?? 0)) * 60 + +m[3], tokens: Math.round(parseFloat(m[4]) * (m[5] ? 1000 : 1)) });
      else this.lives.delete(at);
      if (JSON.stringify(this.lives.get(at) ?? null) !== before) cx.notify();
    });
  }

  // Takes you to an agent: its space, its tab, then its pane.
  jump(addr) {
    const a = agents().find((x) => x.address === addr);
    if (!a) return;
    if (a.space) run("space.select", { id: a.space });
    if (a.tab) run("tab.select", { id: a.tab });
    run("pane.focus", a.pane ? { pane: a.pane } : { terminal: addr });
  }

  // The workspace an agent is in.
  space(addr) {
    return agents().find((x) => x.address === addr)?.space_name ?? "";
  }

  // An agent's name, and its machine when it isn't this one.
  label(addr) {
    const a = agents().find((x) => x.address === addr);
    const name = a?.tab_name || a?.program?.name || addr;
    const { machine } = where(addr);
    return machine ? `${name} · ${machine}` : name;
  }

  render(cx) {
    const t = theme();
    const all = this.mode === "all";
    const live = agents();
    // One list of cards, newest first: every followed agent's prompts.
    const list = [];
    for (const addr of this.targets()) {
      const feed = this.feeds.get(addr);
      const working = live.find((x) => x.address === addr)?.status === "working";
      feed?.prompts.forEach((p, j) => list.push({ p, addr, n: feed.prompts.length - j, working: j === 0 && working, key: `${addr}\t${p.at ?? p.text.slice(0, 40)}` }));
    }
    list.sort((a, b) => ((b.p.at ?? "") < (a.p.at ?? "") ? -1 : (b.p.at ?? "") > (a.p.at ?? "") ? 1 : 0));
    if (list.length > MAX_ALL) list.length = MAX_ALL;
    // The cursor stays on its card when new prompts shift the rows.
    if (this.atKey) { const k = list.findIndex((r) => r.key === this.atKey); if (k >= 0) this.at = k; }
    if (this.at >= list.length) this.at = 0;
    const one = this.feeds.get(this.agent);
    const oneAgent = live.find((x) => x.address === this.agent);
    const note = all
      ? (this.targets().length === 0 ? "No Claude Code agents are running" : list.length ? "" : "No prompts yet")
      : (!oneAgent ? "Open an agent to see its prompts" : !isClaude(oneAgent) ? "The timeline shows Claude Code agents" : list.length ? "" : "No prompts yet");
    const tokens = (r) => (r.working && this.lives.get(r.addr) ? this.lives.get(r.addr).tokens : r.p.tokens || 0);
    const item = (r, i) => {
      const { p } = r;
      const on = this.open === r.key, picked = this.at === i, working = r.working;
      const lv = working ? this.lives.get(r.addr) : null;
      const last = i === list.length - 1;
      // Plain words, joined by dots: done at, time worked, tokens, files, commands.
      const facts = [
        working ? "working" : p.done ? `done ${hhmm(p.done)}` : "",
        working && lv ? took(0, lv.secs * 1000) : p.done ? took(p.at, working ? new Date().toISOString() : p.done) : "",
        working && lv ? `↓ ${count(lv.tokens)} tokens` : p.tokens ? `↓ ${count(p.tokens)} tokens` : "",
        p.edits.length ? `${p.edits.length} file${p.edits.length > 1 ? "s" : ""}` : "",
        p.cmds ? `${p.cmds} command${p.cmds > 1 ? "s" : ""}` : "",
      ].filter(Boolean);
      // The line and its dot, then the card.
      return h_flex().id(`prompt-${i}`).items_stretch().gap(8).cursor_pointer()
        .on_mouse_down("left", (e) => { this.down = e.position; })
        .on_mouse_up("left", (e, cx) => {
          // A click, not the end of a text selection: the pointer must not have moved
          // since the press (and the press must have reached the card at all: the
          // selectable reply keeps its own).
          const d = this.down; this.down = null;
          if (!d || Math.hypot(e.position.x - d.x, e.position.y - d.y) > 4) return;
          this.at = i; this.atKey = r.key; this.open = on ? null : r.key; this.handle.focus(); cx.notify();
        })
        .child(v_flex().w(14).flex_none().items_center()
          .child(div().w(2).h(14).bg(i === 0 ? t.background : t.border))
          .child(div().size(10).flex_none().rounded(5).border_2().border_color(working ? t.working : picked || on ? t.accent : t.border).bg(working ? t.working : t.background))
          .child(div().w(2).flex_1().bg(last ? t.background : t.border)))
        .child(v_flex().flex_1().min_w(0).my(4).px(10).py(7).gap(4).rounded(8)
          .bg(on || picked ? t.raised : t.background).border_1().border_color(on ? t.accent : picked ? t.border : t.background).hover((x) => x.bg(t.hover))
          .child(h_flex().gap(6).text_size(10.5).text_color(t.dim)
            .child(div().flex_none().child(`#${r.n}`)).child(div().flex_none().child(when(p.at)))
            // The workspace it ran in, then the conversation's title (what it is about):
            // both bold and in the main text colour.
            .child(div().min_w(0).truncate().text_size(11.5).font_bold().text_color(t.foreground)
              .when(all && Boolean(this.feeds.get(r.addr)?.title), (el) => el.flex_none().max_w(130)).when(!(all && this.feeds.get(r.addr)?.title), (el) => el.flex_1())
              .child(this.space(r.addr)))
            .when(all && Boolean(this.feeds.get(r.addr)?.title), (el) => el.child(div().flex_none().text_color(t.dim).child("·"))
              .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_bold().text_color(t.foreground).child(this.feeds.get(r.addr).title)))
            .when(all && where(r.addr).machine, (el) => el.child(div().flex_none().text_color(t.dim).child(where(r.addr).machine)))
            // Jump to the agent's space and tab (the press stays here, it isn't a click on the card).
            .when(all, (el) => el.child(h_flex().id(`jump-${i}`).flex_none().items_center().px(6).py(1).rounded(4).border_1().border_color(t.border)
              .text_size(10.5).text_color(t.muted).cursor_pointer().hover((x) => x.bg(t.hover))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_mouse_up("left", (_e, cx) => { cx.stop_propagation(); this.jump(r.addr); })
              .child("↗"))))
          .child(div().text_size(12.5).line_height("17px").text_color(t.foreground)
            .when(!on, (el) => el.whitespace_normal().max_h(17 * PROMPT_LINES).overflow_hidden().child(clip(plain(p.text)))).when(on, (el) => el.whitespace_normal().child(p.text)))
          // Messages you sent while it worked on this one.
          .when(p.also?.length > 0 && !on, (el) => el.child(div().text_size(11).text_color(t.dim).truncate()
            .child(`+ ${p.also.length} more message${p.also.length > 1 ? "s" : ""}: ${p.also.map((m) => plain(m.text)).join(" · ")}`)))
          .when(p.also?.length > 0 && on, (el) => el.child(v_flex().gap(3).pl(8).border_l(2).border_color(t.border)
            .children(p.also.map((m) => h_flex().gap(6).items_start().text_size(12).line_height("16px")
              .child(div().flex_none().text_size(10.5).text_color(t.dim).pt(1).child(hhmm(m.at)))
              .child(div().flex_1().min_w(0).whitespace_normal().text_color(t.foreground).child(m.text))))))
          .when(facts.length > 0, (el) => el.child(div().text_size(11).text_color(t.dim).truncate()
            .when(working, (el) => el.child(h_flex().gap(0).child(div().text_color(t.working).child(facts[0])).child(div().child(` · ${facts.slice(1).join(" · ")}`))))
            .when(!working, (el) => el.child(facts.join(" · ")))))
          .when(!on && Boolean(p.reply), (el) => el.child(div().text_size(11.5).line_height("16px").text_color(t.muted).truncate().child(summary(p))))
          // Read in full: the reply as Markdown, then what it changed.
          .when(on, (el) => el.child(v_flex().mt(4).pt(6).gap(6).border_t_1().border_color(t.border)
            .child(p.reply ? TextView.markdown(`reply-${r.key}`, p.reply).selectable(true).text_size(12.5) : div().text_size(12).text_color(t.dim).child(working ? "Working…" : "(no reply text)"))
            .when(p.edits.length > 0, (el) => el.child(v_flex().gap(1).text_size(11).text_color(t.dim)
              .child(div().child("Changed"))
              .children(p.edits.map((x) => div().truncate().text_color(t.muted).child(x.replace(home(), "~")))))))));
    };
    // The two buttons: follow the agent you're in, or all of them.
    const button = (id, text, mode) => h_flex().id(id).flex_none().items_center().px(8).py(3).rounded(5).text_size(11).cursor_pointer()
      .border_1().border_color(this.mode === mode ? t.accent : t.border).bg(this.mode === mode ? t.raised : t.background)
      .text_color(this.mode === mode ? t.foreground : t.dim).hover((x) => x.bg(t.hover))
      .on_click((_e, cx) => { if (this.mode !== mode) { this.mode = mode; this.open = null; this.at = 0; this.atKey = null; this.follow(cx); cx.notify(); } })
      .child(text);
    // As the CLI words them: ↓ what it wrote this session, and the context it holds now.
    const stats = all
      ? [`${new Set(list.map((r) => r.addr)).size} agents`]
      : [one?.title || this.label(this.agent ?? ""), list.length ? `↓ ${count(list.reduce((n, r) => n + tokens(r), 0))}` : "", one?.context ? `context ${count(one.context)}` : ""];
    return v_flex().id("over9k-prompts").track_focus(this.handle).size_full().min_h(0).rounded(10).overflow_hidden()
      .bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (!list.length) return;
        if (e.key === "down") this.at = Math.min(list.length - 1, this.at + 1);
        else if (e.key === "up") this.at = Math.max(0, this.at - 1);
        else if (e.key === "enter") this.open = this.open === list[this.at]?.key ? null : list[this.at]?.key;
        else if (e.key === "escape") this.open = null;
        else return;
        if (this.open != null && e.key !== "enter" && e.key !== "escape") this.open = list[this.at]?.key ?? null;
        this.atKey = list[this.at]?.key ?? null;
        cx.notify();
      })
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().font_semibold().child("Timeline"))
        .when(list.length > 0, (el) => el.child(div().flex_none().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted)
          .child(`${list.length} prompt${list.length > 1 ? "s" : ""}`)))
        .child(div().flex_1())
        .child(button("mode-one", "This agent", "one"))
        .child(button("mode-all", "All agents", "all"))
        // Hides the panel and stops tracking; the palette entry "Toggle Timeline" brings it back.
        .child(h_flex().id("timeline-close").flex_none().items_center().justify_center().size(22).rounded(5).text_size(13).cursor_pointer()
          .text_color(t.dim).hover((x) => x.bg(t.hover))
          .on_click((_e, cx) => { cx.stop_propagation(); run("layout.hide", { id: BLOCK }); })
          .child("✕")))
      .child(div().flex_none().px(14).py(4).truncate().text_size(11).text_color(t.dim).child(stats.filter(Boolean).join(" · ")))
      .when(Boolean(note), (el) => el.child(div().px(14).py(10).text_size(12).text_color(t.dim).child(note)))
      .child(v_flex().id("prompts-scroll").flex_1().min_h(0).overflow_y_scrollbar().pl(8).pr(8).pt(6).pb(8)
        .children(list.map(item)));
  }
}
