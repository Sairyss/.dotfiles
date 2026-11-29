-- Inside the herdr desktop app, publish this nvim as labels on its terminal (`hc label`), so that the app's `nvim`
-- mod can list every open neovim, in any tab, space or connected machine:
--   nvim      the directory's name           nvim.cwd   the working directory
--   nvim.file the current file (absolute)    nvim.mod   how many buffers have unsaved changes (empty: none)
--   nvim.claude idle | working | blocked while claudecode.nvim's claude is alive (empty: none)
--   nvim.seen epoch seconds of the last sign of life (a crashed nvim cannot clear its labels, the mod ignores old ones)
-- nvim.seen is not compared with the clock: the mod watches whether it changes. Needs `hc` ($HC_BIN, else PATH).
-- Does nothing in an nvim started by another nvim (:terminal inherits the terminal id).
local id = vim.env.HC_TERMINAL_ID
-- an empty $HC_BIN counts as unset, as in server.lua
local hc = (vim.env.HC_BIN or "") ~= "" and vim.env.HC_BIN or "hc"
if not id or id == "" or (vim.env.NVIM or "") ~= "" or vim.fn.executable(hc) ~= 1 then
  return
end
local claude_state = require("plugins.herdr.claude-state")

local last = ""
local lastfile = "" -- the last real file: a terminal, help or picker window is focused while claude works
local busy, pending, closing = nil, false, false -- one hc at a time keeps the labels in order

local publish
local function run(args)
  -- hc may be gone or stuck: never an error here, never a pile of processes
  local ok, job = pcall(vim.system, args, { text = true, timeout = 3000 }, function(obj)
    vim.schedule(function()
      busy = nil
      if obj.code ~= 0 then
        last = "" -- failed or timed out: the next poll sends it again
      end
      if pending and not closing then
        pending = false
        publish(true)
      end
    end)
  end)
  if ok then
    busy = job
  end
end

publish = function(force)
  if closing then
    return
  end
  local cwd = vim.fn.getcwd()
  if vim.bo.buftype == "" and vim.api.nvim_buf_get_name(0) ~= "" then
    lastfile = vim.api.nvim_buf_get_name(0)
  end
  local file = lastfile
  local mod = 0
  for _, b in ipairs(vim.api.nvim_list_bufs()) do
    if vim.bo[b].buflisted and vim.bo[b].modified and vim.bo[b].buftype == "" then
      mod = mod + 1
    end
  end
  local claude = claude_state() or ""
  local sig = table.concat({ cwd, file, mod, claude }, "\0")
  if sig == last and not force then
    return
  end
  last = sig
  if busy then
    pending = true
    return
  end
  run({
    hc, "label", id,
    "nvim=" .. (cwd:match("([^/]+)/*$") or "/"),
    "nvim.cwd=" .. cwd,
    "nvim.file=" .. file,
    "nvim.mod=" .. (mod > 0 and tostring(mod) or ""),
    "nvim.claude=" .. claude,
    "nvim.seen=" .. os.time(),
  })
end

-- events come in bursts (a session restore, a plugin opening buffers): one call per quiet 250 ms
local timer = vim.uv.new_timer()
local function soon()
  timer:stop()
  timer:start(250, 0, vim.schedule_wrap(function() publish(false) end))
end

-- claude's state changes without any event nvim could hook, so it is polled (a call is made only when it changed)
local poll = vim.uv.new_timer()
poll:start(1000, 1000, vim.schedule_wrap(function() publish(false) end))

local group = vim.api.nvim_create_augroup("herdr_app_labels", { clear = true })
vim.api.nvim_create_autocmd(
  { "VimEnter", "BufEnter", "DirChanged", "TextChanged", "TextChangedI", "BufWritePost", "BufModifiedSet" },
  { group = group, callback = soon }
)
-- the heartbeat; also what puts the labels back if something cleared them
local beat = vim.uv.new_timer()
beat:start(30000, 30000, vim.schedule_wrap(function() publish(true) end))

vim.api.nvim_create_autocmd("VimLeavePre", {
  group = group,
  callback = function()
    closing = true
    timer:stop()
    beat:stop()
    poll:stop()
    local keys = { "nvim", "nvim.cwd", "nvim.file", "nvim.mod", "nvim.claude", "nvim.seen" }
    for i, k in ipairs(keys) do
      keys[i] = k .. "="
    end
    -- synchronous, after the call still in flight is stopped: nvim is about to exit, and a late label would
    -- outlive it. Bounded, so a stuck hc delays :q by well under a second
    pcall(function()
      if busy then
        busy:kill(15)
        busy:wait(200)
      end
      vim.system(vim.list_extend({ hc, "label", id }, keys), { timeout = 500 }):wait(700)
    end)
  end,
})
