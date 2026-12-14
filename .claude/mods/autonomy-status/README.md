# autonomy-status

Claude Code mod that shows the autonomous-mode and ship-goal status.

## Data

The mod uses `agent-harness autonomy snapshot` with the current Claude session ID and checkout.
It reads the branch goal under `.claude/state/goals/` without adopting or migrating anything.
The installed CLI must be on PATH. Only the matching live session displays autonomous mode.
A legacy shared flag has no effect.

## Surfaces

- No status line: `$.ui.status` renders as plain text under the prompt and the host offers no footer component for styled output, so the capsule lives in the band.
- Band above the prompt, shown in any harness-aware repo: the capsule ` ● AUTONOMOUS ` (accent background, bold dark text) while autonomy is on, ` ○ manual ` (muted background) otherwise; when a goal exists, a second row with the clipped goal and `PR #n`.
- Below the prompt: a `PromptHint` hook shows `fix i/max · stop blocks n` just under the textarea, then the engine's own hint line (pills stay live), then the status (`escalated: <reason>` in the escalated color, or `done`; omitted while active). Nothing is added when there is no goal to show.
- `/autonomy-status`: multi-line summary of every field.
- Toasts on transition: escalated, done, autonomy toggled on or off.

State refreshes every 3 s, on prompt submit and after each tool call.

## Colors

Palette from the community "Cursor Dark Theme" (publisher flawlessnitin), file `themes/my-custom-theme-color-theme.json` of https://github.com/flawlessnitin/cursor-theme, theme label "Cursor Dark Theme".

| Role | Hex | Theme key |
| --- | --- | --- |
| Accent: badge background (ON), active, PR | `#4c9df3` | `button.background`, `textLink.foreground` |
| Badge text | `#141414` | `terminal.background` |
| Done | `#a3be8c` | `terminal.ansiGreen` |
| Escalated | `#bf616a` | `terminal.ansiRed`, `errorForeground` |
| Muted text | `#828282` | `sideBar.foreground` (`#cccccc99`) flattened over `#141414` |

The theme defines no `descriptionForeground`, so muted text uses the flattened `sideBar.foreground`, VS Code's own description-text fallback tier. `focusBorder` is transparent in this theme, so the accent comes from the button and link blue. The palette lives in one const, `PALETTE`, in `hooks/model.ts`.

## Checks

```
claude plugin validate .
claude plugin test .
```
