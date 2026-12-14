# Per-file preferences

Content direction, content width, and theme can be set for a single file without touching your global settings. Right-click inside the preview to reach them:

<p align="center">
  <img src="../../images/readme/context-menu.png" alt="The preview context menu" />
</p>

- **Preferences** - a submenu that lists every option in three groups, with a check mark (✔) beside the option in effect for this file:
    - **Width** - `Narrow` (640px), `Normal` (838px, GitHub's own width), `Wide` (1024px), or `Full` (the entire preview width).
    - **Direction** - `Auto` (detected from the content), `LTR`, or `RTL`.
    - **Theme** - `Auto` (follow the editor's light or dark theme, even when your global theme setting is pinned), `Dark`, or `Light`.
    - **Increase Width** / **Decrease Width** - move one step along the four widths; they stop at `Narrow` and `Full`.
- **Reset Preferences for this file** - clear this file's overrides and return to your global settings.

## Keyboard shortcuts

While the preview has the focus, these keys change the preferences of the file it shows. A small message at the bottom of the preview names the value now in effect.

| Key                 | Action                                                           |
| ------------------- | ---------------------------------------------------------------- |
| `Ctrl+Shift+Left`   | Direction LTR                                                    |
| `Ctrl+Shift+Right`  | Direction RTL                                                    |
| `Ctrl+Shift+Up`     | Increase Width                                                   |
| `Ctrl+Shift+Down`   | Decrease Width                                                   |
| `Ctrl+Shift+L`      | Theme Light                                                      |
| `Ctrl+Shift+D`      | Theme Dark                                                       |
| `Ctrl+Shift+Delete` | Reset Preferences for this file (back to Auto and your settings) |

There is no shortcut for the `Auto` options: reset the file instead. You can change any key in **Keyboard Shortcuts**.

<p align="center">
  <img src="../../images/readme/context-menu-preferences-submenu.png" alt="The Preferences submenu with a check mark beside each option in effect" />
</p>

<!--Auto-Stripping-By-DevDeck-During-The-Publishing-Process-For-Marketplace--[!NOTE]-not-supported-->

> [!NOTE]
> These choices are remembered for the file in the current workspace, and they never affect other files.
