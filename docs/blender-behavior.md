# Blender behavior spec (own words)

Status: **draft — implemented in layout-app; Blender verification pending.** Rules here are what the
implementation must do. Do not copy Blender code (ADR-0002). Entries marked `unverified against real
Blender` come from the prototype + layout-app implementation and have **not** been checked against
Blender. Nothing in this file claims verification against real Blender. Claude/owner may fill in
`verified` / corrections after comparing with Blender (UI behavior and, for rules, its source).

**State column** below says what layout-app does today. The verification marker is separate: every
item is `unverified against real Blender` unless explicitly checked (none are, as of v0.2.0 prep).

| # | Operation | Rule | State |
|---|---|---|---|
| B1 | Split by corner drag | Dragging from an area corner into the same area splits it. Horizontal vs vertical movement picks the direction. The corner picks which side the new area takes. Preview line follows the pointer. Release commits, Esc cancels. | **Implemented**: `Screen.startCorner`; four corner handles (`tl/tr/bl/br`); `DRAG_MIN`; horizontal vs vertical by `\|dx\|` vs `\|dy\|`; `splitArea` `newFirst` from corner; ratio clamped to min 90px; `showSplit` preview; pointerup commits; Esc cancels; disabled while maximized. **Unverified against real Blender.** |
| B2 | Join by corner drag | Dragging from a corner into a neighbor: the dragged-from area expands; the area under the pointer is removed. Only allowed when the two share a full edge. Otherwise show a "not allowed" state. | **Implemented**: `Screen.startCorner`; `joinAreas(root, hit, areaId)` checks full-edge sharing; `mode.removeId = hit` (area under pointer); keep `areaId` (dragged-from); `showJoin` `hot` (allowed; arrow toward removed side) / `bad` ("not allowed"); pointerup commits only if allowed; Esc cancels. **Unverified against real Blender.** |
| B3 | Swap | Ctrl + corner drag onto another area swaps the two areas. | **Implemented**: `Screen.startCorner` with `e.ctrlKey`; `showSwap`; `swapAreas(root, areaId, otherId)`; pointerup commits; Esc cancels. **Unverified against real Blender.** |
| B4 | Edge resize | Dragging an edge changes the split ratio. Snap to 1/4, 1/3, 1/2, 2/3, 3/4 within ~6px; Alt disables snap. Neither side goes below the minimum size (90px in the prototype). | **Implemented**: `Screen.startEdge`; `SNAPS = 1/4,1/3,1/2,2/3,3/4`; `SNAP_PX ~6`; `!e.altKey` disables snap; `clampRatio(..., MIN_PX=90)`; preview at most one rAF/frame; store commits once on pointerup; Esc cancels without writing; disabled while maximized. **Unverified against real Blender.** |
| B5 | Edge right-click menu | Vertical Split / Horizontal Split / Join / Swap act on the area under the pointer; each is modal: preview follows pointer, click confirms, Esc or right-click cancels. | **Implemented**: `Screen.onEdgeContext`; header right-click uses `showAreaMenu`; modal `startModal('split'\|'join'\|'swap', areaId, dir)`. App labels: `menu.splitRow`（左右に分割）, `menu.splitCol`（上下に分割）, `menu.join`, `menu.swap`. Split previews / snaps; Join `hot`/`bad`; Swap; source highlight; preview follows; **left-click on any button confirms only `pending`, right-click cancels, Esc cancels**; `screen.contextMenu` Shift+F10 / ContextMenu. **Labels differ from Blender names; behavior unverified against real Blender.** |
| B6 | Maximize | Ctrl+Space toggles maximize of the area under the pointer (other areas hidden, layout kept). | **Implemented**: `screen.maximizeArea` `Ctrl+Space` + `Ctrl+Shift+M`; `toggleMaximize(hoveredId)`; `maximizedId`; layout kept; restores on toggle; `Ctrl+Space` while fullscreen exits. **Unverified against real Blender.** |
| B7 | Fullscreen area | Ctrl+Alt+Space maximizes and also hides the app chrome; a back control and Esc restore. | **Implemented**: `screen.fullscreenArea` `Ctrl+Alt+Space`; `toggleFullscreen`; `maximizedId` + `fullscreen`; `body.chrome-hidden`; only one area rendered; `backBtn` back control; Esc restores; `exitFullscreen`. **Unverified against real Blender.** |
| B8 | Header | Header can be hidden, flipped top/bottom. A hidden header leaves a small reveal control and remembers the side it was hidden from. | **Implemented**: `AreaNode.header` `top\|bottom\|hidden`; `headerSide` `top\|bottom` remembers hidden side; hide button + reveal control; `setHeader` / `revealHeader` / `flipHeader`; `Ctrl+Alt+H` headerToggle; `Ctrl+Alt+J` headerFlip; hidden `Ctrl+Alt+J` flips only `headerSide`; reveal restores original side; glyph points toward expansion; context menu header show/hide + flip; `headerSide` carried through split/join/swap/duplicate/presets/snapshot/undo; unknown values dropped. **Unverified against real Blender.** |
| B9 | Hover focus | Key events go to the area under the pointer, not the keyboard-focused area. | **Implemented**: `Screen.hoveredId`; `onKey` uses hovered area for editor-specific + global commands; `screen.contextMenu` fallback for `screen.contextMenu` only: hovered → keyboard-focused → first area; tab-scope checks actual tablist focus; `whileTyping` + IME rules still apply. **Unverified against real Blender.** |
| B10 | Cursor feedback | Cursor changes for edge resize and during corner operations. | **Implemented**: CSS body classes `cur-row` → `row-resize`, `cur-col` → `col-resize`, `cur-cross` → `crosshair`. `Screen.startEdge` uses `cur-col` for `row` splits + `cur-row` for `col` splits; `startCorner`, `startModal` use `cur-cross` (and `beginOp` applies it); `!important` + `user-select: none`. **Unverified against real Blender.** |
| B11 | Workspace tabs | Right-clicking a workspace tab offers Rename / Duplicate / Delete; tabs can be dragged to reorder. Our v0.1.0 menu also has Move Left/Right and New Workspace, and reordering is keyboard-operable (Alt+Arrow). | **Implemented in v0.2.0 (UI-1; was unverified v0.1.0)**: keyboard-operable `role=tablist/tab`, `aria-selected`, roving tabindex; pointer drag reorder + drop indicator + auto-scroll; **Alt+←/→** reorder; **←/→** focus; right-click / **Shift+F10** / ContextMenu menu; **Rename** (double-click + menu; inline; IME-safe; Escape cancels; empty rejected); **Duplicate**; **Move Left / Move Right**; **Delete** (confirm; last disabled); **New Workspace**; empty strip new only; persisted order; rename/duplicate/move/delete + `addWorkspace` etc.; one undo step per change; active tab restored on undo for move/delete/duplicate. **Unverified against real Blender.** |

## Unverified items (owner: check manually against real Blender)

Everything above is **implemented in layout-app but unverified against real Blender.** Do not mark
`verified` until compared with Blender UI behavior and, where relevant, source. Items marked
"unverified against real Blender" in the state column must stay so. Manual checklist for owner:

- [ ] **B1 Split by corner drag** — corner choice, direction threshold, `newFirst`, preview, min size,
      Esc, release; compare horizontal vs vertical and `tl/tr/bl/br`.
- [ ] **B2 Join by corner drag** — which area expands / is removed, full-edge-only, "not allowed",
      arrow, Esc, partial edge negative cases.
- [ ] **B3 Swap** — Ctrl + corner drag onto neighbor; swap; preview; Esc; no accidental join.
- [ ] **B4 Edge resize** — snap positions 1/4 1/3 1/2 2/3 3/4, ~6px, Alt, min 90px both sides, Esc,
      ratio; horizontal + vertical.
- [ ] **B5 Edge right-click menu** — Split horizontal / vertical / Join / Swap naming + semantics,
      which area, modal preview, click confirm, Esc / right-click cancel, extra join entries,
      maximize/fullscreen/header/toWindow entries (app extras).
- [ ] **B6 Maximize** — Ctrl+Space area under pointer; layout kept; restore; interaction with
      fullscreen.
- [ ] **B7 Fullscreen area** — Ctrl+Alt+Space; chrome hidden; back control; Esc; restore layout;
      maximized + fullscreen combinations.
- [ ] **B8 Header** — hidden + top/bottom; reveal; remembered side; `Ctrl+Alt+H` / `Ctrl+Alt+J`;
      glyph direction; focus to editor select; context menu; persistence; `headerSide` old data.
- [ ] **B9 Hover focus** — key events to area under pointer; editor-specific vs global; typing /
      IME; hovered vs keyboard focus; app `contextMenu` fallback; tabs.
- [ ] **B10 Cursor feedback** — edge resize cursors; corner operation cursors; modal; disabled
      states; DPR / Windows.
- [ ] **B11 Workspace tabs** — Rename / Duplicate / Delete; reorder drag; Move Left/Right; New;
      keyboard; menu triggers; confirm; undo; empty strip; app-specific extras; Blender comparison
      of anything beyond original B11 wording.
