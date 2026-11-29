-- Inside herdr, report the state of the claude running in claudecode.nvim's terminal to herdr, which can't see
-- inside an nvim terminal buffer: every nvim pane is registered as agent `nvim`; its state is claude's (idle,
-- working, blocked) when claude's terminal is alive, else idle. Nothing here uses the terminal title.
-- The source and the token (kind=nvim, which the agents panel sorts by) are those of the herdr-task-runner plugin
-- (settings herdr.source and kinds.* in its config.default.toml); sidebar.py leaves a pane with that token alone.
-- herdr is $HERDR_BIN_PATH, else herdr from PATH. Outside herdr nothing happens.
local pane = vim.env.HERDR_PANE_ID
if not pane or pane == "" then
  return
end

local herdr = (vim.env.HERDR_BIN_PATH and vim.env.HERDR_BIN_PATH ~= "") and vim.env.HERDR_BIN_PATH or "herdr"
local source, agent = "agent-sort", "nvim"
local last = nil -- nil (not registered) | "idle" | "working" | "blocked"

local function call(...)
  -- a missing herdr binary is not an error worth showing
  local ok, job = pcall(vim.system, { herdr, ... })
  if ok and vim.v.exiting ~= vim.NIL then
    job:wait(1000) -- nvim is quitting: let the call finish
  end
end

-- seq must be above any earlier report of the source, from any process: wall-clock nanoseconds like sidebar.py
local function now()
  local s, us = vim.uv.gettimeofday()
  return string.format("%d%06d000", s, us)
end

local function report(state)
  call("pane", "report-agent", pane, "--source", source, "--agent", agent, "--state", state, "--seq", now())
  if last == nil then
    call("pane", "report-metadata", pane, "--source", source, "--agent", agent, "--token", "kind=nvim")
  end
  last = state
end

local function release()
  if last == nil then
    return
  end
  call("pane", "release-agent", pane, "--source", source, "--agent", agent, "--seq", now())
  call("pane", "report-metadata", pane, "--source", source, "--clear-token", "kind")
  last = nil
end

local claude_state = require("plugins.herdr.claude-state")

-- Registered for as long as nvim runs (released on exit), claude or not: without claude the state is idle.
local timer = vim.uv.new_timer()
timer:start(
  1000,
  1000,
  vim.schedule_wrap(function()
    local state = claude_state() or "idle"
    if state ~= last then
      report(state)
    end
  end)
)

vim.api.nvim_create_autocmd("VimLeavePre", { callback = release })
