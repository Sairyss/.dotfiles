return {
  {
    "folke/tokyonight.nvim",
    lazy = true,
    opts = {
      transparent = false,
      styles = {
        sidebars = "dark",
        floats = "dark",
      },
      style = "moon",
      on_colors = function(colors)
        -- Match the herdr-app theme (herdr-app/themes/tokyo-night.json).
        -- bg_sidebar/bg_float/... are derived before on_colors runs, so set
        -- them explicitly or neo-tree, floats and the statusline keep the old shade.
        local bg = "#1a1b26"
        colors.bg = bg
        colors.bg_dark = bg
        colors.bg_dark1 = bg
        colors.bg_sidebar = bg
        colors.bg_float = bg
        colors.bg_popup = bg
        colors.bg_statusline = bg
        colors.border_highlight = "#04d1f9"
      end,
      on_highlights = function(hl, colors)
        -- Telescope
        hl.TelescopeBorder = {
          bg = colors.bg,
          fg = "#04d1f9",
        }
        hl.TelescopePromptBorder = {
          bg = colors.bg,
          fg = "#04d1f9",
        }
        hl.TelescopePromptTitle = {
          bg = colors.bg,
          fg = "#04d1f9",
        }
        -- Snacks picker: NvChad-style borderless with theme accent colors
        -- local bg = "#1a1b26"
        -- local cyan = "#04d1f9"
        -- local green = colors.green
        -- hl.SnacksPickerBorder = { fg = bg, bg = bg }
        -- hl.SnacksPicker = { bg = bg }
        -- hl.SnacksPickerPreviewBorder = { fg = bg, bg = bg }
        -- hl.SnacksPickerPreview = { bg = bg }
        -- hl.SnacksPickerPreviewTitle = { fg = bg, bg = cyan }
        -- hl.SnacksPickerBoxBorder = { fg = bg, bg = bg }
        -- hl.SnacksPickerInputBorder = { fg = bg, bg = bg }
        -- hl.SnacksPickerInputSearch = { fg = cyan, bg = bg }
        -- hl.SnacksPickerListBorder = { fg = bg, bg = bg }
        -- hl.SnacksPickerList = { bg = bg }
        -- hl.SnacksPickerListTitle = { fg = bg, bg = green }
      end,
    },
  },
}
