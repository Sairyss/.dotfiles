// slack-unread: new Slack messages in the right panel, below the pipelines. Read-only: no replies,
// reactions or downloads, so the Slack app asks for read scopes only.
//
// Needs (all in Slack's API, nothing else is contacted):
//   - an app-level token (xapp-, scope connections:write): Socket Mode pushes new messages
//   - a user token (xoxp-, read scopes only, see SCOPES): names, and which conversations you are in
// Where the tokens come from, first match wins:
//   1. the environment: SLACK_APP_TOKEN and SLACK_USER_TOKEN, as the app sees them
//   2. `secret-get NAME` (environment, then the desktop keyring; see ~/.config/.zsh/scripts/secret-get)
//   3. as your login shell sees them (a shell started with -i, so what .zshrc or .bashrc sources counts)
// Tokens are never typed into the app or saved by it: without them the block shows how to store them.
// Props (set on the layout block):
//   block     the layout block's id, so the block can grow and shrink with its list
//   channels  "mentions" (default): channel messages only when they mention you (or @here,
//             @channel, @everyone); "all"; "none"
//   app_env, user_env  names of the environment variables (SLACK_APP_TOKEN, SLACK_USER_TOKEN)
//
// Slack gives a user token no way to mark a conversation read, so a message stays listed until
// you click its row (opens the conversation in the Slack desktop app if installed, else the web client), right-click it (dismisses it)
// or write in that conversation yourself. The list (conversation, sender, count and the start of
// the last message) and the names it has looked up are kept in memory only, never on disk, so a
// restart empties them.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { WebSocket } from "websocket";
import { props, exec, run, shared, setShared, checking } from "herdr";
import { panelTheme as theme } from "./shared-theme.js";
import { secretValues } from "./shared-secrets.js";
import { PANEL_HEAD as HEAD, IDLE_HEAD } from "./shared-theme.js";


const MAX_ITEMS = 40;
const ROW = 46, PAD = 6, MAX_H = 290, SETUP_H = 230, IDLE_H = IDLE_HEAD;
// Header row in the look of the usage panel (over9k-usage): name and summary toggle the list, `extra` (a button) keeps
// its own click, and a chevron closes the row on the right. Kept the same in every sidebar mod.
function header(t, id, open, toggle, name, summary, extra) {
  return h_flex().id(id).h(HEAD).mx(10).px(4).gap(6).items_center().rounded(6).flex_none().hover((x) => x.bg(t.hover))
    .child(h_flex().id(`${id}-toggle`).flex_1().min_w(0).h_full().gap(6).items_center().cursor_pointer()
      .tooltip(open ? "Collapse" : "Expand").on_click(toggle)
      .child(div().flex_none().text_size(11.5).text_color(t.muted).child(name)).child(summary))
    .when(Boolean(extra), (el) => el.child(extra))
    .child(div().id(`${id}-chevron`).h_full().flex_none().flex().items_center().cursor_pointer().on_click(toggle)
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(8).flex_none().text_color(t.dim)));
}


// Read-only: no chat:write, reactions:write or files:read. The *:history scopes are what lets
// Slack deliver message events for a conversation type.
const SCOPES = [
  "channels:read", "groups:read", "im:read", "mpim:read",
  "channels:history", "groups:history", "im:history", "mpim:history",
  "users:read",
];
const MANIFEST = {
  display_information: { name: "Herdr unread", description: "Shows new Slack messages in Herdr's sidebar. Read-only." },
  oauth_config: { scopes: { user: SCOPES } },
  settings: {
    event_subscriptions: { user_events: ["message.channels", "message.groups", "message.im", "message.mpim"] },
    interactivity: { is_enabled: false },
    org_deploy_enabled: false,
    socket_mode_enabled: true,
    token_rotation_enabled: false,
  },
};
const MANIFEST_URL = `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(MANIFEST))}`;

// Errors that mean the token itself is wrong, so the block goes back to setup. Anything else
// (rate limits, Slack being down) is retried.
const AUTH_ERRORS = new Set(["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive", "not_allowed_token_type", "missing_scope"]);

const API_TIMEOUT = 15000;
// A socket that ends sooner than this after opening is a failure, not a routine renewal.
const MIN_LIFE = 10000;
// Slack pings often enough that this much silence means the socket is dead (sleep, a network
// change). Reconnecting on a quiet socket is cheap, so the limit is generous.
const READ_TIMEOUT = 5 * 60 * 1000;

// An error's text, with anything that looks like a websocket address (it carries a one-time
// ticket) cut out.
const reason = (e) => String(e?.message ?? e).replace(/wss?:\/\/\S+/gi, "wss://…").slice(0, 200);

// Gives up on a promise after `ms`. There is no setTimeout, so cx.sleep is the clock.
const within = (cx, promise, ms, what) => Promise.race([promise, cx.sleep(ms).then(() => { throw new Error(`${what} took too long`); })]);

async function api(cx, token, method, params = {}, post = false) {
  const res = await within(cx, post
    ? fetch(`https://slack.com/api/${method}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(params) })
    : fetch(`https://slack.com/api/${method}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` } }), API_TIMEOUT, "Slack");
  if (res.status === 429) throw new Error("Slack is rate limiting this app");
  const text = await within(cx, res.text(), API_TIMEOUT, "Slack");
  try { return JSON.parse(text); } catch (_) { throw new Error(`Slack answered with status ${res.status}`); }
}

export default class SlackUnread extends View {
  init(p, cx) {
    // Unread items and names live in memory only (nothing about messages touches the disk). Older
    // versions stored them in localStorage: drop what they left behind.
    for (const k of ["items", "names"]) { try { localStorage.removeItem(k); } catch (_) {} }
    this.opts = props() ?? p ?? {};
    this.gen = 0;
    this.open = shared("slack.open") !== false; // list shown or only the header; remembered
    this.status = "starting"; // starting | live | reconnecting | setup
    this.error = null;
    this.items = [];
    this.names = new Map();
    this.seen = [];
    this.queues = new Map(); // conversation id -> the last event being handled there
    this.me = null;
    this.team = null;
    this.userToken = null;
    this.env = null; // the environment's tokens, asked for once
        this.ws = null;
    this.px = null;

    if (checking()) { this.status = "setup"; return; }
    cx.spawn((cx) => this.start(cx));
  }

  async close(_cx) {
    this.gen++;
    await this.ws?.close().catch(() => {});
  }

  // ── connection ─────────────────────────────────────────────────────────────────────────
  needSetup(cx, error = null) {
    this.status = "setup";
    this.error = error;
    this.touch(cx);
  }

  // The tokens from the environment. The app may not have the variables a shell sets up (it can
  // be started from a launcher), so with `loginShell` a login shell is asked too. The variable
  // names go in the script, the values only come back on stdout: they never appear in a command
  // line. Markers keep whatever an interactive shell prints at startup out of the value.
  async envTokens(loginShell) {
    const names = { app: this.opts.app_env ?? "SLACK_APP_TOKEN", user: this.opts.user_env ?? "SLACK_USER_TOKEN" };
    // The keyring and the login shell are asked only for what is missing, and only when `loginShell`.
    const v = await secretValues([names.app, names.user], { keyring: loginShell ? undefined : [], loginShell, valid: (x) => /^\S+$/.test(x) });
    return { app: v[names.app] || null, user: v[names.user] || null };
  }

  async start(cx) {
    const gen = ++this.gen;
    await this.ws?.close().catch(() => {});
    this.ws = null;
    this.status = "starting";
    this.error = null;
    this.touch(cx);
    this.env ??= await this.envTokens(true);
    const app = this.env.app, user = this.env.user;
    if (gen !== this.gen) return;
    if (!app || !user) return this.needSetup(cx);
    this.userToken = user;
    // Who you are. Only a rejected token goes back to setup; anything else (Slack down, no
    // network, rate limit) is tried again, with growing pauses.
    let pause = 5000;
    for (;;) {
      try {
        const who = await api(cx, user, "auth.test");
        if (gen !== this.gen) return;
        if (!who.ok && AUTH_ERRORS.has(who.error)) return this.needSetup(cx, `Slack rejected the user token(${who.error}).`);
        if (!who.ok) throw new Error(`Slack says ${who.error}`);
        this.me = who.user_id;
        this.team = who.team_id;
        break;
      } catch (e) {
        if (gen !== this.gen) return;
        this.status = "reconnecting";
        this.error = reason(e);
        this.touch(cx);
        await cx.sleep(pause);
        pause = Math.min(pause * 2, 60000);
        if (gen !== this.gen) return;
      }
    }
    await this.connectLoop(cx, gen, app);
  }

  // Socket Mode: Slack names a websocket, then pushes every event on it.
  async connectLoop(cx, gen, appToken) {
    let wait = 2000;
    while (gen === this.gen) {
      // A routine end of a socket (Slack asks for a new one now and then, or it went quiet) is
      // reconnected at once and without saying so; a failure waits and shows "reconnecting".
      let routine = false, opened = 0;
      try {
        const o = await api(cx, appToken, "apps.connections.open", {}, true);
        if (gen !== this.gen) return;
        if (!o.ok && AUTH_ERRORS.has(o.error)) return this.needSetup(cx, `Slack rejected the app token(${o.error}).`);
        if (!o.ok) throw new Error(`Slack says ${o.error}`);
        if (!/^wss:\/\/[a-z0-9.-]+\.slack\.com\//i.test(String(o.url))) throw new Error("Slack sent an unexpected socket address");
        const ws = await within(cx, WebSocket.connect(o.url), API_TIMEOUT, "Connecting to Slack");
        if (gen !== this.gen) { await ws.close().catch(() => {}); return; }
        this.ws = ws;
        opened = Date.now();
        for (;;) {
          const reading = ws.read();
          reading.catch(() => {}); // when the wait below gives up, the read fails once the socket closes
          let raw;
          try { raw = await within(cx, reading, READ_TIMEOUT, "Waiting for Slack"); } catch (e) {
            if (gen !== this.gen) return;
            if (/took too long/.test(String(e?.message))) { routine = true; break; }
            throw e;
          }
          if (gen !== this.gen) return;
          let msg;
          try { msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)); } catch (_) { continue; }
          if (msg.envelope_id) await ws.write(JSON.stringify({ envelope_id: msg.envelope_id }));
          if (msg.type === "hello") { wait = 2000; this.status = "live"; this.error = null; this.touch(cx); }
          else if (msg.type === "disconnect") { routine = true; break; }
          else if (msg.type === "events_api") this.enqueue(msg.payload?.event, cx);
        }
        await ws.close().catch(() => {});
      } catch (e) {
        if (gen !== this.gen) return;
        this.error = reason(e);
      }
      if (gen !== this.gen) return;
      this.ws = null;
      if (routine && opened && Date.now() - opened >= MIN_LIFE) continue;
      this.status = "reconnecting";
      this.touch(cx);
      await cx.sleep(wait);
      wait = Math.min(wait * 2, 60000);
    }
  }

  // ── messages ───────────────────────────────────────────────────────────────────────────
  // Events are handled off the read loop, so Slack gets its acknowledgement at once however long
  // the name lookups take. One conversation's events stay in order; a failed one is dropped.
  enqueue(ev, cx) {
    const key = String(ev?.channel ?? "");
    const before = this.queues.get(key) ?? Promise.resolve();
    const done = new Promise((resolve) => {
      cx.spawn(async (cx) => {
        await before;
        try { await this.onEvent(ev, cx); } catch (_) {}
        resolve();
      });
    });
    this.queues.set(key, done);
    done.then(() => { if (this.queues.get(key) === done) this.queues.delete(key); });
  }

  // A person's name, or null when Slack wouldn't say (nothing is remembered then).
  async userName(cx, id) {
    const key = `u:${id}`;
    if (this.names.has(key)) return this.names.get(key);
    const j = await api(cx, this.userToken, "users.info", { user: id }).catch(() => null);
    const u = j?.ok ? j.user : null;
    const name = u ? u.profile?.display_name || u.real_name || u.name : null;
    if (!name) return null;
    this.names.set(key, name);
    if (this.names.size > 1000) this.names.delete(this.names.keys().next().value);
    return name;
  }

  // Whether you are in a channel, remembered per channel once yes. A failed lookup counts as "yes" (not cached), so nothing is lost.
  async isMember(cx, channel) {
    const key = `m:${channel}`;
    if (this.names.has(key)) return this.names.get(key);
    const j = await api(cx, this.userToken, "conversations.info", { channel }).catch(() => null);
    if (!j?.ok || typeof j.channel?.is_member !== "boolean") return true;
    if (j.channel.is_member) this.names.set(key, true); // "no" is asked again: you may join later
    return j.channel.is_member;
  }

  async convTitle(cx, ev, kind) {
    if (kind === "im") {
      const kept = this.items.find((i) => i.id === ev.channel)?.title; // a failed lookup must not rename the row
      return (ev.user ? await this.userName(cx, ev.user) : ev.username) || kept || "Direct message";
    }
    const key = `c:${ev.channel}`;
    if (this.names.has(key)) return this.names.get(key);
    const j = await api(cx, this.userToken, "conversations.info", { channel: ev.channel }).catch(() => null);
    const raw = j?.ok ? j.channel?.name : null;
    if (!raw) return this.items.find((i) => i.id === ev.channel)?.title ?? (kind === "mpim" ? "Group message" : "Channel");
    // A group message is named mpdm-alice--bob--carol-1.
    const title = kind === "mpim" ? raw.replace(/^mpdm-/, "").replace(/-\d+$/, "").split("--").join(", ") : `#${raw}`;
    this.names.set(key, title);
    return title;
  }

  // Slack's message markup as plain text: mentions by name, links by their label.
  async plain(cx, text) {
    for (const id of [...new Set([...text.matchAll(/<@([UW][A-Z0-9]+)/g)].map((m) => m[1]))].slice(0, 5)) await this.userName(cx, id);
    return text
      .replace(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g, (_m, id) => `@${this.names.get(`u:${id}`) ?? "someone"}`)
      .replace(/<#[A-Z0-9]+\|([^>]+)>/g, "#$1")
      .replace(/<!(here|channel|everyone)[^>]*>/g, "@$1")
      .replace(/<!subteam\^[A-Z0-9]+\|?([^>]*)>/g, (_m, l) => l || "@group")
      .replace(/<([^>|]+)\|([^>]+)>/g, "$2")
      .replace(/<([^>]+)>/g, "$1")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
      .replace(/\s+/g, " ").trim().slice(0, 200);
  }

  async onEvent(ev, cx) {
    if (ev?.type !== "message" || !this.me) return;
    // Edits, deletions, joins and the like are not new messages.
    if (ev.subtype && !["thread_broadcast", "file_share", "bot_message"].includes(ev.subtype)) return;
    // You wrote in it, from another device: you have seen what was there.
    if (ev.user === this.me) {
      if (this.items.some((i) => i.id === ev.channel)) this.dismiss(ev.channel, cx);
      return;
    }
    const dedupe = `${ev.channel}:${ev.ts}`;
    if (this.seen.includes(dedupe)) return;
    this.seen.push(dedupe);
    if (this.seen.length > 200) this.seen.shift();

    const raw = ev.text ?? "";
    // @here, @channel and @everyone count too: Slack itself notifies you for them.
    const mention = raw.includes(`<@${this.me}>`) || /<!(here|channel|everyone)/.test(raw);
    const kind = ev.channel_type ?? (String(ev.channel).startsWith("D") ? "im" : "channel");
    const direct = kind === "im" || kind === "mpim";
    const channels = this.opts.channels ?? "mentions";
    if (!direct && !(channels === "all" || (channels === "mentions" && mention))) return;
    // Slack also delivers @channel from public channels you have not joined, and Slack itself does not notify you there.
    if (!direct && !(await this.isMember(cx, ev.channel))) return;

    const [title, who, text] = await Promise.all([
      this.convTitle(cx, ev, kind),
      ev.user ? this.userName(cx, ev.user).then((n) => n ?? "someone") : Promise.resolve(ev.username || "bot"),
      this.plain(cx, raw || (ev.files?.length ? "sent a file" : "")),
    ]);
    const old = this.items.find((i) => i.id === ev.channel);
    const item = { id: ev.channel, team: this.team, title, kind, count: (old?.count ?? 0) + 1, who, text, ts: Number(ev.ts) || Date.now() / 1000, mention: Boolean(old?.mention || mention) };
    this.items = [item, ...this.items.filter((i) => i.id !== ev.channel)].slice(0, MAX_ITEMS);
    this.touch(cx);
  }

  dismiss(id, cx) {
    this.items = this.items.filter((i) => i.id !== id);
    this.touch(cx);
  }

  // The desktop app first, when one is installed and registered for slack:// links (xdg-mime
  // knows; Flatpak and distro packages both register it). Otherwise Slack's web client, which
  // hands over to the desktop app itself when it can. Opening is detached from the row: the row
  // is dismissed at once either way.
  // A fresh context from cx.spawn: the click handler's own one is not good after an await. The row is
  // dismissed only once something was opened, so a failed open leaves it to try again.
  open(item, cx) {
    const team = item.team ?? this.team;
    cx.spawn(async (cx) => {
      let opened = false;
      try { opened = Boolean(team && /^[A-Z0-9]+$/.test(team) && /^[A-Z0-9]+$/.test(item.id) && await this.openDesktop(team, item.id)); } catch (_) {}
      if (!opened) cx.open_url(team ? `https://app.slack.com/client/${team}/${item.id}` : "https://app.slack.com/");
      this.dismiss(item.id, cx);
    });
  }

  // true when the desktop app was asked to open the conversation.
  async openDesktop(team, id) {
    const ask = (cmd, args) => exec(cmd, args, { timeout: 5000 }).catch(() => null);
    const handler = (await ask("xdg-mime", ["query", "default", "x-scheme-handler/slack"]))?.stdout?.trim();
    if (!handler) return false;
    const r = await ask("xdg-open", [`slack://channel?team=${team}&id=${id}`]);
    if (r === null || (typeof r.code === "number" && r.code !== 0)) return false;
    await this.raiseSlack();
    return true;
  }

  // slack:// only makes a running Slack (a tray icon) switch conversation; Wayland refuses to let it raise itself
  // without an activation token the app doesn't have. On KDE a KWin script may raise it, like the tray icon does.
  // Needs qdbus6 or qdbus; without KWin it does nothing.
  async raiseSlack() {
    const js = 'for (const w of workspace.windowList()) if (/slack/i.test(w.resourceClass)) { w.minimized = false; workspace.activeWindow = w; }';
    const script = `command -v qdbus6 >/dev/null 2>&1 && q=qdbus6 || q=qdbus; command -v "$q" >/dev/null 2>&1 || exit 0
[ "$XDG_CURRENT_DESKTOP" = KDE ] || case "$XDG_CURRENT_DESKTOP" in *KDE*) ;; *) exit 0;; esac
f="\${XDG_RUNTIME_DIR:-/tmp}/herdr-slack-raise.js"; printf '%s' "$1" > "$f"
sleep 0.7
n=$("$q" org.kde.KWin /Scripting org.kde.kwin.Scripting.loadScript "$f" herdr-slack-raise) || exit 0
"$q" org.kde.KWin "/Scripting/Script$n" org.kde.kwin.Script.run >/dev/null
sleep 0.3; "$q" org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript herdr-slack-raise >/dev/null; rm -f "$f"`;
    await exec("sh", ["-c", script, "sh", js], { timeout: 8000 }).catch(() => null);
  }

  // ── view ───────────────────────────────────────────────────────────────────────────────
  // The block sizes itself. Nothing to show is still a slim line, not 0: a copy only starts once
  // its block is shown, so a hidden block would never connect after a restart.
  // Done where the state changes, not in render(), which may not call commands.
  wantPx() {
    if (this.status === "setup") return SETUP_H;
    const n = this.items.length;
    if (n) return this.open ? Math.min(PAD + HEAD + n * ROW + 8, MAX_H) : PAD + HEAD;
    return this.status === "reconnecting" ? 30 : IDLE_H;
  }

  sync() {
    const px = this.wantPx();
    if (!this.opts.block || px === this.px) return;
    this.px = px;
    run("layout.resize", { id: this.opts.block, px });
  }

  toggle(cx) {
    this.open = !this.open;
    setShared("slack.open", this.open);
    this.touch(cx);
  }

  // Redraw, and fit the block to what it now shows.
  touch(cx) {
    this.sync();
    cx.notify();
  }

  renderSetup(t) {
    const button = (id, label, onClick) => div().id(id).h(26).px(10).flex_none().flex().items_center().justify_center()
      .rounded(6).text_size(12).font_medium().bg(t.raised).border(1).border_color(t.input).text_color(t.foreground)
      .cursor_pointer().hover((s) => s.opacity(0.85)).on_click(onClick).child(label);
    // Retry asks the environment and the keyring again, so no restart is needed after storing a token.
    const retry = (_e, cx) => { this.env = null; this.error = null; cx.spawn((cx) => this.start(cx)); };
    return v_flex().size_full().min_h(0).bg(t.chrome).border_t(1).border_color(t.border).p(12).gap(8).text_size(12)
      .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Slack: tokens needed"))
      .child(div().text_color(t.muted).child("Create the Slack app (read permissions only), then store its app-level token and the user token in the keyring: secret-tool store --label=SLACK_APP_TOKEN Title SLACK_APP_TOKEN (and the same for SLACK_USER_TOKEN). Or set them in the environment. Then retry."))
      .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
      .child(h_flex().gap(8)
        .child(button("su-create", "Create Slack app", (_e, cx) => cx.open_url(MANIFEST_URL)))
        .child(button("su-retry", "Retry", retry)));
  }

  render(cx) {
    const t = theme();
    if (this.status === "setup") return this.renderSetup(t);

    const n = this.items.length, trouble = this.status === "reconnecting";
    // Nothing new and nothing wrong: one quiet line.
    if (!n && !trouble) return h_flex().size_full().px(14).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(10.5).text_color(t.dim).child(this.status === "starting" ? "Slack · connecting…" : "Slack · no new messages");
    const total = this.items.reduce((s, i) => s + i.count, 0);

    const row = (it) => h_flex().id(`su-${it.id}`).px(8).py(5).gap(8).flex_none().items_start().rounded(8).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip("Click: open in Slack · Right-click: dismiss")
      .on_click((_e, cx) => this.open(it, cx))
      .on_mouse_down("right", (_e, cx) => this.dismiss(it.id, cx))
      .child(div().size(7).mt(6).flex_none().rounded_full().bg(it.mention ? t.blocked : t.accent))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(it.title))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(String(it.count))))
        .child(div().truncate().text_size(11.5).text_color(t.dim).child(!it.text ? (it.kind === "im" ? "" : it.who) : it.kind === "im" ? it.text : `${it.who}: ${it.text}`)));

    const summary = h_flex().flex_1().min_w(0).gap(6).items_center().overflow_hidden()
      .when(total > 0, (el) => el.child(div().text_size(11).text_color(t.dim).child(String(total))))
      .when(trouble, (el) => el.child(div().truncate().text_size(11).text_color(t.working).tooltip(this.error ?? "").child("reconnecting…")));
    const clear = n > 0 && this.open ? div().id("su-clear").text_size(11).text_color(t.dim).cursor_pointer()
      .hover((s) => s.text_color(t.foreground)).tooltip("Dismiss all")
      .on_click((_e, cx) => { this.items = []; this.touch(cx); }).child("Clear") : null;
    return v_flex().size_full().min_h(0).pt(3).bg(t.chrome).border_t(1).border_color(t.border).text_size(13)
      .child(header(t, "su-head", this.open, (_e, cx) => this.toggle(cx), "Slack", summary, clear))
      .when(this.open, (el) => el.child(v_flex().id("su-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().children(this.items.map(row))));
  }
}
