// Secrets on demand, never exported by shell startup files (AGENTS.md, "Secrets"). Source in lib/; a mod imports
// its copy `./shared-secrets.js` (see mods/README.md, "Shared code"). Only defines functions.
//
// secretValues(names, options) -> { NAME: value } ("" when not found). Each step runs only for what is still
// missing:
//   1. the app's own environment,
//   2. `secret-get NAME` (the environment, then the desktop keyring: ~/.config/.zsh/scripts/secret-get),
//   3. a login shell (`$SHELL -ic`), for setups that export them in the shell config.
// The names go in the script or arguments, the values only come back on stdout: never in a command line.
// Markers keep whatever an interactive shell prints at startup out of the value. The caller caches the result
// for the session (this asks the keyring, which may prompt).
//
// options:
//   keyring      names to ask `secret-get` for, in this order (default: all of them)
//   loginShell   false: skip step 3 and, with keyring: [], step 2 (default true)
//   done         (values) => bool: enough found, stop asking (default: every name has a value)
//   skip         (name, values) => bool: don't ask the keyring for this one now
//   valid        (value) => bool: a value that fails is treated as missing (default: not empty)

import { exec } from "herdr";

// SECRET_GET overrides where the script is; then PATH; then the default path (the app may not have the shell's
// PATH, as when it is started from a launcher).
const SECRET_GET = '"${SECRET_GET:-$(command -v secret-get || echo "${XDG_CONFIG_HOME:-$HOME/.config}/.zsh/scripts/secret-get")}" -q "$1"';

export async function secretValues(names, { keyring = names, loginShell = true, done, skip, valid = (v) => v !== "" } = {}) {
  if (names.some((n) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(n))) return Object.fromEntries(names.map((n) => [n, ""]));
  const script = names.map((n, i) => `printf '<${i}>%s</${i}>' "$${n}"`).join(";");
  const parse = (out) => names.map((_, i) => (out?.match(new RegExp(`<${i}>([^<]*)</${i}>`))?.[1] ?? "").trim());
  const ask = async (cmd, args) => (await exec(cmd, args, { timeout: 15000 }).catch(() => null))?.stdout ?? null;
  const clean = (v) => (valid(v) ? v : "");
  const asObject = (v) => Object.fromEntries(names.map((n, i) => [n, v[i]]));
  const finished = (v) => (done ? done(asObject(v)) : v.every(Boolean));
  let v = parse(await ask("sh", ["-c", script])).map(clean);
  if (!finished(v) && keyring.length) {
    for (const name of keyring) {
      const i = names.indexOf(name);
      if (i < 0 || v[i] || skip?.(name, asObject(v))) continue;
      v[i] = clean(((await ask("sh", ["-c", SECRET_GET, "sh", name])) ?? "").trim());
    }
  }
  if (loginShell && !finished(v)) {
    const shell = ((await ask("sh", ["-c", 'printf %s "$SHELL"'])) ?? "").trim();
    if (shell) {
      const w = parse(await ask(shell, ["-ic", script])).map(clean);
      v = v.map((x, i) => x || w[i]);
    }
  }
  return asObject(v);
}
