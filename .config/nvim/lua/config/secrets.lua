-- Secrets on demand, through the shared `secret-get` script (environment first,
-- then the desktop keyring; see ~/.config/.zsh/scripts/secret-get). Looked up on
-- first use, so starting nvim never asks. Only hits are cached: a miss (locked
-- keyring, key added later) is tried again next time, no restart needed.
-- SECRET_GET overrides where the script is; then PATH; then the default path.
local M = {}

local cache = {}

-- Finds the script at run time: nvim may not have the shell's PATH.
local FIND = '"${SECRET_GET:-$(command -v secret-get || echo "${XDG_CONFIG_HOME:-$HOME/.config}/.zsh/scripts/secret-get")}" -q "$1"'

---@param name string variable name, also the keyring's Title attribute
---@return string|nil
function M.get(name)
  if cache[name] == nil then
    -- A list, not a string: no shell sees the name as code, and the value only comes back on stdout.
    -- stdout only: a stray stderr line must not end up in the cached value.
    local ok, res = pcall(function()
      return vim.system({ "sh", "-c", FIND, "sh", name }, { text = true }):wait()
    end)
    local out = ok and vim.trim(res.stdout or "") or ""
    if ok and res.code == 0 and out ~= "" then
      cache[name] = out
    end
  end
  return cache[name]
end

return M
