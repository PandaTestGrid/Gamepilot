# Dual-protocol fast/slow automation implementation plan

**Goal:** Support HTTP simplex vision models and realtime duplex voice models under one direct-device fast/slow automation contract, without replacing either existing legacy mode.

**Architecture:** Two independent direct-control loops share the device writer and fresh-frame contract. HTTP simplex uses one configured vision model for fast no-thinking streamed command lines, low-thinking JSON reflection and background prefix prefill, with a shared append-only multimodal window and a persistent on-disk timeline for slow recall. Realtime duplex uses its own provider bridge: native tools (or provider action lines), direct execution, fresh post-action frames and self-continuation; it never calls the HTTP slow brain or creates Agent tasks. Reflection is smart: pure non-GUI say/done answers directly, while GUI work, noop/escalate, errors, loops and budget stops are verified. Legacy Agent remains available only as an explicit mode.

**Tech Stack:** React/Zustand, TypeScript engine RPC, Python realtime adapters, Vitest/pytest.

---

### Task 1: Verify MiniSkydive contract (read-only)
- Read supplied src/skydive_agent/{agent/runtime.py,llm/client.py,llm/realtime_bridge.py,api/skydive_session.py}.
- Check one action owner, fresh-frame continuation, slow reflection, partial speech and cancellation.
- Review results before final integration; do not copy model credentials or unrelated implementation.

### Task 2: HTTP fast transport
- Create apps/desktop/src/lib/ai/http-fast-brain.ts and http-fast-brain.test.ts.
- Extend apps/desktop/src/lib/ai/ai-chat-once.ts with a streaming callback and robust abort/RPC-error handling.
- Request no tools, maxTokens=768, reasoningEffort=off. Process the first complete validated JSONL action before stream end; reject unknown tools; serialize a single execute callback.
- Test streaming action latency, duplicate commands, malformed content, cancellation and answer/wait/done results.

### Task 3: HTTP automation loop
- Create lib/ai/http-automation.ts (dependency-injected controller), stores/httpAutomation.store.ts (UI/engine binding), and tests.
- Feed annotated fresh frames and a bounded timeline to the fast loop. Run up to 12 steps per burst, then invoke the shared slow prompt with reasoningEffort=low and no tools.
- Never mark a goal complete from a fast done alone. Slow complete must validate latest action state; interrupted/replaced goals discard stale results.
- Abort and drain old writer before replacement; enforce connected device, unchanged permissions/model, finite budgets, safety events and input ownership. Do not silently fall back to Agent.

### Task 4: Unified entry and realtime instructions
- Add live.video.instruction plus docs/tests to inject typed user instructions directly into the realtime provider instead of Agent.
- In realtime automation handle local stop/pause/status/resume controls without background tasks; reset slow work on user interruption. Reject any delegate tool even if a provider hallucinates it.
- Add lib/ai/automation-input.ts routing for typed and recognized voice input. Legacy routes unchanged when fast/slow opt-in is disabled.

### Task 5: Settings and UI
- Show a protocol-independent fast/slow switch for HTTP, ModelBest and Google Live. Disable changes during either active call.
- Add compact HTTP automation call UI with transcript, fast/slow status, stop/pause/resume and one instruction input. Route chat composer text and voice start consistently into selected automation mode.
- Reuse existing microphone recorder and configured STT; continuous listening must not wait for Agent. Partial text prepares context, final text updates the goal; destructive actions never execute from unconfirmed partial speech.
- Update tests to cover both protocol entries and legacy fallback.

### Task 6: Validation and delivery
- Run desktop typecheck, eslint and scoped Vitest; run realtime pytest and ruff.
- Review final diff against preexisting dirty edits. Stage only this work, preserving CRLF in existing files.
- Verify existing development app without restarting an active call, submitting game actions or exposing secrets. Explicitly distinguish unit tests from physical microphone/model end-to-end verification.

## Decisions / trade-offs
- Keep two transports, not a mandatory migration to HTTP; same execution contract need not mean identical wire timing. Realtime has no HTTP slow brain; HTTP has no Agent delegation.
- HTTP uses the active configured vision model for fast, reflect, rescue and prefill with different decoding settings. Realtime uses the configured realtime provider model and continues itself.
- Existing provider audio unit timing is preserved; Google independent frame feedback is available, ModelBest takes the next unit. Do not claim parity in measured performance.
- No broad workspace refactor, no source copied into the Tauri shell, no changes to unrelated Agent permissions/docking work.
- Partial ASR may prepare reversible actions (open/scroll/say; click/double_click only for a resolved target and non-destructive text); input, submit and delete remain final-speech only. Live partial speech is injected into the next fast/slow prompt while an action runs.
- Slow-brain local shell execution is intentionally not ported. Slow recall is read-only over the resident window and the persistent timeline; `run_bash` pauses and asks the user.
- Persistent timeline is append-only (`events.jsonl` + `history.txt` + `frames/`), bounded by frame retention, and strictly read-only recall; archive write failure degrades to the memory window without affecting device control.
- Fast actions stay one GUI action per model request (the prompt requires one); multi-command lines are not executed blind from one generation. A missing post-action frame stops instead of acting on stale pixels.
- Completion, cancellation, permissions and fresh-frame evidence are acceptance criteria, not optional UX decoration.

## Required checks
`pnpm --filter @gamepilot/desktop typecheck`
`pnpm --filter @gamepilot/desktop exec vitest run src/lib/ai/http-fast-brain.test.ts src/lib/ai/http-automation.test.ts src/lib/ai/ai-chat-once.test.ts src/stores/liveVideo.store.test.ts src/layout/settings/VoiceSettings.http.test.tsx`
`engine/.venv/bin/python -m pytest engine/tests/test_live_video.py engine/tests/test_google_live.py -q` (run in engine with paths adjusted)
`engine/.venv/bin/ruff check <changed Python paths>`

Expected: relevant tests pass, HTTP automation invokes zero Agent submissions, both adapters preserve the same goal and device-control ownership, legacy tests remain green. External gateway availability and physical microphone testing must be reported separately.

## Phase 2: MiniSkydive parity follow-up

Added after comparing the two control loops with the reference source:

- Persistent single-mode timeline: engine `automation.history.append` / `automation.history.recall` with append-only `events.jsonl`, `history.txt`, JPEG/PNG `frames/`, bounded frame retention and strict session-id/range validation. Frontend `HistoryArchive` queues writes off the hot path, degrades silently, and feeds `ActionDialogue` slow recall with resident-memory fallback.
- Fast logging records fast user/assistant turns, actions/results (with post-action frames), reflections and recalls. Significant screen changes observed while thinking or during idle fallback are archived without an LLM probe.
- Smart reflection: pure non-GUI say/done answers directly; GUI actions, noop/escalate, errors, cycles, 12-step bursts and wait limits still invoke slow verification.
- Partial speech may prepare a reversible click/double-click on a clear target; running partial speech is included in the next fast/slow prompt.
- Context window is configurable per model (8K–1M; default 32768). Compaction marks the prefix for a background `automationMode: "prefill"` warm-up; failure is ignored and never delays the active goal.
- Checked reference details: the reference's active-watch list is declared but not populated in the sampled version; GamePilot keeps its regex-armed watch plus last-alert dedup instead of porting an empty cleanup shell. Realtime remains native provider tool-calling (not the reference's text-action-line bridge); provider matrix was ModelBest + Google Live until the Phase 3 adapter.

## Phase 3: OpenAI Realtime adapter

Added after the user asked for OpenAI Realtime support:

- New engine adapter `core/openai_realtime.py`: WebSocket transport for `https://api.openai.com/v1` (and custom gateways exposing a GPT realtime model), with `gpt-realtime` GA session schema and `gpt-4o-realtime-preview` legacy schema/header. 16 kHz Float32 microphone input is resampled to 24 kHz PCM16; audio output is emitted as 24 kHz PCM16 with audio-transcript deltas.
- Reuses the shared native FC tools and the existing frontend continuation loop: fresh frame + user text are sent as one `conversation.item.create` followed by `response.create`; in direct mode tool results only append `function_call_output` and the next `continue`/`instruction` triggers the response, while legacy mode auto-triggers `response.create`. `response.done` emits `turn_completed`; interrupt cancels the active response and suppresses its late audio/tool events.
- Frames are cached from audio units and attached as an `input_image` message on speech start; tool calls are normalized through the same `tap_screen` argument contract; invalid tool calls produce `tool_error` and an error function output. Error messages map auth/quota/model/image/network/timeout failures to actionable Chinese text.
- Voice protocol setting now offers `OpenAI Realtime` (defaults to `https://api.openai.com/v1` + `gpt-realtime`), and the live-profile label helper recognizes OpenAI hosts. The `LiveVoiceSettings` provider dropdown is part of separate uncommitted provider-preset work and is not staged by this change.

## Phase 4: 前台控制画面浮层

Added for foreground Windows/macOS control, where the target window covers the main GamePilot UI:

- Tauri `voice-hud` window: a compact 360×36 transparent pill bar (360×120 with the ink drawer open — half the earlier 720×72/720×200 size), borderless, always-on-top, skipped from the taskbar, top-center on the primary display, draggable by its status badge; hidden via its own close button or the settings toggle. A full-screen transparent `voice-ink` window covers the primary display only while drawing mode is active; ink is kept in memory across drawing sessions. A click-through `voice-bubble` window (300×32, 11px text, auto width up to 300 — slightly smaller than the compact 360×36 bar) shows the latest live utterance at the left-center of the primary display. Native commands are `voice_hud_open(drawer)` / `voice_hud_close` / `voice_ink_show(drawing)` / `voice_ink_hide` / `voice_bubble_show` / `voice_bubble_hide` (main window owns all three windows' lifecycle).
- The overlay WebView has no stores of its own. `startVoiceHudBridge` (main window only) publishes snapshots over the shared `gamepilot:voice-hud` BroadcastChannel and executes overlay actions against the real stores.
- One-row layout (360×36, minimal controls): compact status badge (`Windows 前台 · 执行中` / `已暂停` / `正在听` / `待命` / `出错`; full `Windows 前台控制 · …` stays in title/aria-label), inline instruction input whose placeholder surfaces the latest assistant caption / active task / error (Enter submits; the send arrow only appears while the draft is non-empty), ink-drawer toggle, stop-or-resume (hidden while a realtime call is purely listening — nothing to interrupt), and close. The former end-session and open-main-window buttons are gone: closing the bar is the single stop-everything action (it ends an active HTTP/realtime direct session and cancels an active Agent recording, then hides; background Agent tasks keep running). A screen-reader live region carries the full message.
- Ink drawer (opened from the pen icon, compact 360×80): `在屏幕上画画` switch, `细笔` / `马克笔` tool choice, seven-color palette, `回复转字幕` switch, and `清除画笔`. Drawing toggles a full-screen transparent `voice-ink` window (primary display) that embeds the same compact bar and drawer, so its controls stay clickable above the canvas. The ink layer only exists while drawing: leaving drawing mode hides the full-screen window and returns the compact HUD (ink stays in memory, so re-entering drawing shows it again and `清除画笔` still clears it); `清除画笔` or hiding the overlay clears ink. `voice_ink_show(drawing)` / `voice_ink_hide` own that window; `voice_hud_open(drawer)` resizes the compact HUD for the drawer. Leaving the full-screen layer hidden outside drawing mode avoids a permanent transparent full-screen window capturing input or slowing the desktop.
- Dragging and dismissal: the status badge is a `data-tauri-drag-region="deep"` subtree so dragging works on the icon/text, not just empty padding. The compact HUD remembers its dragged position and restores it across drawer/ink/hide/show plus any bubble/task activity; the bubble uses its own layout pass and never reopens/recenters the bar. The bar resizes around the pill (drawer opens upward) instead of recentering; when there is no room above, it keeps its top and restores that top after closing the drawer. Escape closes the bar (or collapses the drawer first; closing also ends direct voice sessions) and exits drawing mode in the ink layer; the ink window always renders the bar with a close button so drawing mode is never a control-less full-screen trap. Action ids carry a per-WebView random prefix, so close/drawer/draw actions from the embedded bar and the standalone bar cannot collide in the bridge's dedupe set.
- Captions for Replies: when enabled, only short assistant replies (≤180 chars, mirroring the reference threshold) are routed to the inline caption; longer replies and the disabled state fall back to the active task/status. User transcripts are not routed to the overlay caption. Tool and color preferences and caption preference are persisted; drawing mode and ink are runtime state cleared when hiding the overlay.
- Left-side live dialogue bubble: flat GamePilot theme (`bg-panel` + 1px `border-line`, no gradient orb or shadow), 32px tall, auto width up to 300px, 11px text, one truncated line with the full text in `title`/`aria-label`; `AudioLines` marks user speech and `Sparkles` marks assistant replies. It follows the latest utterance: HTTP uses the live interim user caption first, then the last transcript entry; realtime uses the last transcript entry (including streaming assistant captions), then live user/assistant text; Agent uses live voice text, then the last chat message, then the active task. It is display-only/click-through, appears only while the overlay is visible and dialogue exists, and is not affected by `回复转字幕`. The bridge auto-dismisses it 5s after a user utterance or 10s after an assistant reply settles (streaming text resets the timer, a new utterance brings it back, and hiding the overlay hides it immediately); there is no manual close or drag on the bubble.
- Snapshot priority: HTTP single > realtime direct > Agent/voice > idle. It keeps the active task, phase/tool activity, latest eligible assistant caption, stop/continue (none while realtime is merely listening), a Windows/macOS foreground/background label, session errors and the overlay chrome settings (drawer/ink/captions/tool/color/hasInk).
- Overlay actions: submit typed instruction (direct mode uses the same `dispatchAutomationInput` path as the composer, including starting the matching text session; Agent mode queues `submitTask`), stop/resume (HTTP pause/resume, realtime interrupt, Agent cancel), close (ends direct HTTP/realtime sessions and cancels active recording, clears ink, hides), drawer/captions toggles, ink tool/color selection and clear. Action failures return an ack message shown in the caption row.
- Settings → 语音 now has a `画面浮层` row with `显示浮层` / `隐藏浮层`; visibility is persisted in `gamepilot.voice-hud.v1`. The row is available for realtime and HTTP protocols and documents that it is intended for Windows/macOS foreground control.
- AI-driven screen ink (the main "AI draws for you" path): both direct protocols expose overlay commands that mark what is on screen without clicking or changing the target, and the overlay renders them even when the user is not in drawing mode.
  - HTTP fast brain: `pen X1 Y1 X2 Y2 ...`, `marker ...`, `circle CX CY R`, `ellipse CX CY RX RY [ANGLE]`, `label X Y "text"`, `clear` (aliases `draw`, `highlight`, `annotate`, `clear_ink`); coordinates use the same 0..1000 grid as clicks; options `color=`, `width=`, `ttl=`; multiple overlay lines stream in one turn without ending it, and an ink-only turn completes as a drawing answer (say+done or bare ink). The shared vision prompt and the fast request prompt teach the commands and tell the model to annotate (not open a drawing app), then `say` + `done`.
  - Realtime: native tool `draw_on_screen` with normalized 0..1 args (`shape`, `color`, `width`, `ttlMs`, `text`, `bg`, `points`, `x/y`, `cx/cy/r`, `cx/cy/rx/ry/angle`, `clear`) is in both direct and Agent tool lists; direct sessions route it through `RealtimeSession`/`RealtimeLoop` (zero-click overlay action that keeps the turn alive for follow-up marks), while non-direct realtime sessions answer it directly with `liveVideoToolResult`. Streamed realtime text lines using the same overlay grammar are also routed to the overlay. The realtime system prompt (dual-brain and base) documents the tool and when to use it.
  - Rendering: `draw_on_screen`/ink commands become `AiInkMark`s (stroke polyline or labelled text box) in an `aiInk` store; the ink overlay draws them on a dedicated canvas via `paintAiInk` (pen/marker alpha, gold/amber circles/ellipses/labels, dark label box with colored border), independent of user drawing. Marks get `expiresAt` (default 10s, clamped 2–20s) and are pruned by timer; `clear` removes all AI marks and also clears user strokes; HUD `清除画笔` clears both; hiding/closing the overlay clears AI marks.
  - Window/coordinate mapping: the engine includes the target window's screen rect in `live.video.frame` and exposes `live.video.target` (Windows: physical client-area rect; macOS: window bounds in screen points). The frontend records the latest target rect per device (HTTP capture, realtime frame snapshot and `currentFrameBase64`) and converts frame-normalized coordinates to overlay-local CSS pixels: Windows divides the rect by the device pixel ratio, macOS uses points, and the overlay's 32px top inset is subtracted. If no target rect is known (e.g. Android/iOS) the tool returns a clear error instead of drawing in the wrong place. The AI ink layer is shown click-through (non-focusable) while marks exist, so it never steals focus or blocks close/drag; it is hidden when marks expire/clear and when the overlay is hidden.
- Performance hardening for the lag/close/drag feedback: ink drawing keeps committed ink and the live stroke on two canvases and repaints via refs without React state on every pointer move; state broadcasts are coalesced to ~20 Hz and identical snapshots are dropped; the bubble is auto-dismissed and hidden natively; the full-screen ink layer is hidden outside drawing mode; bubble presence no longer triggers HUD layout. The bar stays the single interactive surface outside drawing mode.
- Verified with pure snapshot tests (including bubble role/text selection), ink painter tests, bridge/action/layout/TTL tests, HUD/ink/bubble-overlay UI tests and Rust `cargo check`; visual/runtime behavior over a real foreground game/app (dragging with the mouse, close/Esc, ink latency, bubble auto-dismiss and left placement) still needs manual validation on Windows/macOS. Exclusive-fullscreen targets may cover always-on-top overlay windows; the ink layer and the dialogue bubble cover the primary display only, AI marks assume the target window is on the primary display (mapping subtracts the 32px top inset and uses the current frame/target rect), the bubble is fixed at left-center (no drag), the bar cannot be dragged while drawing mode is active, and there is no global hotkey in this phase. AI marks are a local overlay and are not baked into target frames or screenshots.

## Status
Implementation complete for the two direct-control loops plus the Phase 2 follow-up, Phase 3 OpenAI Realtime adapter and Phase 4 foreground-control overlay. Scoped frontend and engine tests, typecheck/lint are run against an isolated staged snapshot; persistent timeline, prefill, smart reflection, partial speech, watch archive, model context window and OpenAI Realtime wire behavior are covered by simulated tests. No physical microphone, remote model or real game-action end-to-end verification was performed; the running engine must be restarted to load the new RPC symbols (`automation.history.*`, prefill mode) and the OpenAI adapter. Unrelated dirty edits are excluded from the staged snapshot.
