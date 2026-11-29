-- State of the claude running in claudecode.nvim's terminal, for claude.lua (the TUI's agents panel) and
-- app-labels.lua (the desktop app's nvim panel): returns a function giving nil (no live claude), "idle", "working" or
-- "blocked".
-- Its terminal title is "✳ <topic>" when idle (or plain text before the first prompt) and its leading glyph
-- animates (◐◑, braille, ...) while working; permission prompts are matched on the visible screen text.
-- The result is cached for 400 ms: in the desktop app two pollers (app-agent, app-labels) ask once a second each.
local cached, cached_at = nil, 0

local function compute()
  local ok, term = pcall(require, "claudecode.terminal")
  local buf = ok and term.get_active_terminal_bufnr and term.get_active_terminal_bufnr()
  if not buf or not vim.api.nvim_buf_is_valid(buf) then
    return nil
  end
  local chan = vim.bo[buf].channel
  if not chan or chan == 0 or vim.fn.jobwait({ chan }, 0)[1] ~= -1 then
    return nil
  end
  local c = vim.fn.char2nr(vim.fn.strcharpart(vim.b[buf].term_title or "", 0, 1))
  if c > 0x2000 and c ~= 0x2733 then
    return "working"
  end
  local count = vim.api.nvim_buf_line_count(buf)
  local tail = table.concat(vim.api.nvim_buf_get_lines(buf, math.max(0, count - vim.o.lines), -1, false), "\n")
  for _, needle in ipairs({ "Do you want to", "Would you like to", "Enter to confirm" }) do
    if tail:find(needle, 1, true) then
      return "blocked"
    end
  end
  return "idle"
end

return function()
  local t = vim.uv.now()
  if t - cached_at >= 400 or t < cached_at then
    cached, cached_at = compute(), t
  end
  return cached
end
