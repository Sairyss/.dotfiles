-- Inside the herdr desktop app, report the claude running in claudecode.nvim's terminal as the status of this
-- terminal, so that it is an agent like any other in the app's agents panel (the app cannot see inside an nvim
-- terminal buffer). The program reports by writing an OSC 7501 record to its terminal: `ESC ] 7501 ; state=<state>
-- : app=<app> ST`; `state=clear` takes the status away. States are claude's: idle, working, blocked
-- (claude-state.lua); no claude, no status. The record goes through nvim's own terminal and needs no hc, so it
-- works on a connected machine too (plain ssh doesn't pass HC_TERMINAL_ID on). (The TUI's equivalent is
-- claude.lua.) Does nothing in an nvim started by another nvim (:terminal inherits the terminal id).
local id = vim.env.HC_TERMINAL_ID
if not id or id == "" or (vim.env.NVIM or "") ~= "" then
  return
end

local claude_state = require("plugins.herdr.claude-state")
local app = "claude-code" -- the app's name and icon for claude

local function send(record)
  local seq = "\27]7501;" .. record .. "\27\\"
  -- to the terminal nvim runs in, not into a buffer
  local ok = vim.api.nvim_ui_send and pcall(vim.api.nvim_ui_send, seq)
  if not ok then
    pcall(vim.fn.chansend, vim.v.stderr, seq)
  end
end

local last = "state=clear" -- what report(nil) sends: nothing to send at startup
local function report(state)
  local record = state and ("state=" .. state .. ":app=" .. app) or "state=clear"
  if record == last then
    return
  end
  last = record
  send(record)
end

local timer = vim.uv.new_timer()
local ticks = 0
timer:start(1000, 1000, vim.schedule_wrap(function()
  -- Every 30 s send the state again even if unchanged, in case the app dropped it (restart, reconnect).
  ticks = ticks + 1
  if ticks % 30 == 0 then
    last = nil
  end
  report(claude_state())
end))

vim.api.nvim_create_autocmd("VimLeavePre", {
  group = vim.api.nvim_create_augroup("herdr_app_agent", { clear = true }),
  callback = function()
    timer:stop()
    send("state=clear")
  end,
})
