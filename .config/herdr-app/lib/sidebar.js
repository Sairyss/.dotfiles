// Sidebar layout helpers shared by the panel mods. Source in lib/; a mod imports its copy `./shared-sidebar.js`
// (see mods/README.md, "Shared code"). Only defines functions.

import { layout, shared, setShared, run } from "herdr";
import { PANEL_HEAD } from "./shared-theme.js";

// A block of the layout tree by id.
export function findBlock(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findBlock(child, id);
    if (found) return found;
  }
  return null;
}

// A column (`sidebar`, `rightbar`) dragged or collapsed to a rail: narrower than this many px.
export const RAIL_PX = 160;
export const isNarrow = (blockId) => (findBlock(layout(), blockId)?.size?.px ?? Infinity) < RAIL_PX;

// A panel that folds to its header: the block shrinks to the header's height and grows back to its layout
// weight. The flag is in shared state (`<key>.open`), so it survives a restart. Use with panelHeader (ui.js):
//   const { isOpen, setOpen } = collapsiblePanel("agents", "agents", 2);   // key, block id, layout weight
export function collapsiblePanel(key, blockId, weight) {
  return {
    isOpen: () => shared(`${key}.open`) !== false,
    setOpen(open) {
      setShared(`${key}.open`, open);
      run("layout.resize", open ? { id: blockId, weight } : { id: blockId, px: PANEL_HEAD });
    },
  };
}
