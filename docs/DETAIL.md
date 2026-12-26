## What it does

`dsh-tasks` adds a **Tasks** panel to the DeepSeek Harness web sidebar. Each task belongs to one workspace (projects are intentionally not part of this plugin).
The sidebar entry is labelled「待办任务」/ `Tasks`, the same as the panel title. Disable the reference `@gorwayne/dsh-gor-tasks` plugin if the two entries collide.

- Create tasks with a title, description, workspace, optional due date, priority, model, agent mode (one of the DSH agent presets: Standard, Chat, PTC, Minimal, Creator) and permission preset.
- Paste screenshots into the description with `Ctrl+V` (or attach image files, up to 4 per task).
- Press **开始执行** on a task to create a new conversation in that workspace, configure the model, agent mode and permission preset, and send the task to it.
- Use **添加进行中会话** in the toolbar to add existing running ordinary conversations from DSH as tasks. Candidates show their workspace, pending approval/question state and why they cannot be selected (already linked to a task / workspace not found). Importing never creates or rewrites a session: approval- or question-blocked conversations enter **阻塞**, others enter **进行中**, and the imported tasks reuse the normal confirmation, stop, continue and error-handling flows.
- The task moves through **待办 → 进行中 → 待确认 → 已完成**, with a **阻塞** (blocked) state when it is waiting for authorization, waiting for an answer to a question, or failed with an error.
- Execution modes: **手动** (default), **定时** (one-time scheduled start), and **依赖触发** (starts when another task enters a chosen status, e.g. 待确认).
- Error handling: **手动继续** (manual), **延迟后自动继续** (auto-continue after a fixed delay in seconds) or **按 cron 定时自动继续** (auto-continue at the next matching cron time, 5-field expression in the server's local time zone). Blocked tasks offer **继续** and **停止** actions; an automatic reply resumes the same conversation with「继续」exactly once per error.
- Editing follows the task status: a **待办** task can be edited in full; a **进行中** or error-blocked task only accepts the three error-handling fields (every other field keeps its current value); a **待确认** or **已完成** task cannot be saved at all. Deleting a task is not affected by these rules.
- When the conversation turn finishes, the task waits for your confirmation; confirm it to mark the task complete. Interrupted regular runs return the task to **待办** with the reason shown; interrupted imported runs enter **阻塞**, keep the original conversation, and can be continued or restarted.
- Two view modes: **列表** (list) and **看板** (board). The toolbar toggle switches between them; the board shows one column per status (待办 / 进行中 / 阻塞 / 待确认 / 已完成). The choice is remembered in the browser (`localStorage`) and can also be pinned as the default view.
- A gear button in the toolbar opens **默认设置**, which stores the defaults used when a task is created: default model, default reasoning effort, default agent mode, default permission, default error handling (**手动继续** / **延迟后自动继续** with the delay / **按 cron 定时自动继续** with the cron expression) and default view. The defaults live on the host, so they apply to every browser and to API clients that omit the fields. A configured default permission is applied to the session when the task starts; leaving it unspecified follows DSH's current default.
- The same dialog has an **自动收录新会话** switch (off by default). When on, every main DSH conversation created afterwards is added as a **进行中** task linked to that conversation; subagent and side conversations are ignored, and a conversation that already has a task is not linked twice. The task's title, description (the first user message), model and reasoning effort, agent preset and permission preset mirror the conversation as it changes, and stop syncing once the task is stopped or deleted. Tasks linked before this version are backfilled once from the conversation's history when the plugin loads (cold sessions use the projection/history API).

## Storage

Task data lives in `$DSH_HOME/integrations/dsh-tasks/tasks.json`; pasted screenshots are stored next to it under `images/`. Plugin defaults live in `$DSH_HOME/integrations/dsh-tasks/settings.json` and are written atomically.

## Requirements

- DeepSeek Harness web profile.
- DSH `^0.3.0-rc.2`.

## Install

```bash
dsh plugin --profile web add github:sorchk/dsh-tasks
```

The command forwards to `pnpm add` inside `~/.dsh/profiles/<profile>/`; DSH then appends the bundle to that profile's `dsh.profile.bundles` list. Restart the profile's DSH process to load it.

The browser half registers itself under every id the host may use for this package: the id is the bundle entry name, so an install under an alias (for example `@local/dsh-tasks`) keeps working after the package is renamed, and a still-running DSH process that still publishes the old id no longer fails with `loaded without registering "<id>" via __ModuleLoader__.load`.

## Layout

| File | Role |
| --- | --- |
| `index.js` | Host half: persistence, session creation, model/permission setup, `turn`/`end` listeners, scheduler and dependency triggers |
| `client.js` | Browser half: the Tasks panel, sidebar entry, list/board views and the create/edit drawer |
| `cron.js` | Zero-dependency cron parser and scheduler used by the error handler |
| `test/*.test.js` | `node --test` suites for cron parsing, host behavior, scheduling and running-session import (`npm test`) |
| `cordis.patch.yml` | Bundle patch that registers the plugin in the profile |
| `locale/zh.json`, `locale/en.json` | Plugin metadata (title, description, detail link) |
| `docs/DETAIL.md` | This document |

## License

MIT — see [LICENSE](../LICENSE), copyright (c) 2026 sorchk.
