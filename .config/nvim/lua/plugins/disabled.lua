return {
  --  Disable plugins
  { "akinsho/bufferline.nvim", enabled = false },
  -- inside the herdr app the status bar is hidden (see config/options.lua)
  { "nvim-lualine/lualine.nvim", enabled = (vim.env.HC_TERMINAL_ID or "") == "" },
}
