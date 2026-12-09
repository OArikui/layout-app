# Blender behavior spec (own words)

Status: **draft — owner/Claude to verify against Blender's behavior and sources.** Rules here are what the
implementation must do. Do not copy Blender code (ADR-0002). Entries marked `unverified` come from the
prototype and have not yet been checked against Blender.

| # | Operation | Rule | State |
|---|---|---|---|
| B1 | Split by corner drag | Dragging from an area corner into the same area splits it. Horizontal vs vertical movement picks the direction. The corner picks which side the new area takes. Preview line follows the pointer. Release commits, Esc cancels. | unverified |
| B2 | Join by corner drag | Dragging from a corner into a neighbor: the dragged-from area expands; the area under the pointer is removed. Only allowed when the two share a full edge. Otherwise show a "not allowed" state. | unverified |
| B3 | Swap | Ctrl + corner drag onto another area swaps the two areas. | unverified |
| B4 | Edge resize | Dragging an edge changes the split ratio. Snap to 1/4, 1/3, 1/2, 2/3, 3/4 within ~6px; Alt disables snap. Neither side goes below the minimum size (90px in the prototype). | unverified |
| B5 | Edge right-click menu | Vertical Split / Horizontal Split / Join / Swap act on the area under the pointer; each is modal: preview follows pointer, click confirms, Esc or right-click cancels. | unverified |
| B6 | Maximize | Ctrl+Space toggles maximize of the area under the pointer (other areas hidden, layout kept). | unverified |
| B7 | Fullscreen area | Ctrl+Alt+Space maximizes and also hides the app chrome; a back control and Esc restore. | unverified |
| B8 | Header | Header can be hidden, flipped top/bottom. A hidden header leaves a small reveal control and remembers the side it was hidden from. | unverified |
| B9 | Hover focus | Key events go to the area under the pointer, not the keyboard-focused area. | unverified |
| B10 | Cursor feedback | Cursor changes for edge resize and during corner operations. | unverified |
| B11 | Workspace tabs | Right-clicking a workspace tab offers Rename / Duplicate / Delete; tabs can be dragged to reorder. Our v0.1.0 menu also has Move Left/Right and New Workspace, and reordering is keyboard-operable (Alt+Arrow). | unverified |

Claude: fill in `verified` / corrections after comparing with Blender (UI behavior and, for rules, its source).
