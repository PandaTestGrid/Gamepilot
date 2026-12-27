# Dual-protocol fast/slow automation implementation plan

**Goal:** Support HTTP simplex vision models and realtime duplex voice models under one direct-device fast/slow automation contract, without replacing either existing legacy mode.

**Architecture:** Keep the selected protocol independent from the persisted fast/slow opt-in. Both routes consume a latest user goal, annotated device frames and action-result timeline, use a single LiveTaskRunner device writer, and treat slow-brain results only as plans or verification. HTTP fast turns stream one validated JSONL command with thinking off; realtime keeps provider tools. Neither automation route calls submitTask/delegate_task. Legacy Agent remains available with the opt-in disabled.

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
- Keep two transports, not a mandatory migration to HTTP; same execution contract need not mean identical wire timing.
- HTTP uses the active configured vision model for both fast and slow with different reasoning settings. Realtime uses configured voice fast model and active HTTP slow model.
- Existing provider audio unit timing is preserved; Google independent frame feedback is available, ModelBest takes the next unit. Do not claim parity in measured performance.
- No broad workspace refactor, no source copied into the Tauri shell, no changes to unrelated Agent permissions/docking work.
- Partial ASR preprocessing is supported, but final intent/explicit safe controls are required before device writes.
- Completion, cancellation, permissions and fresh-frame evidence are acceptance criteria, not optional UX decoration.

## Required checks
`pnpm --filter @gamepilot/desktop typecheck`
`pnpm --filter @gamepilot/desktop exec vitest run src/lib/ai/http-fast-brain.test.ts src/lib/ai/http-automation.test.ts src/lib/ai/ai-chat-once.test.ts src/stores/liveVideo.store.test.ts src/layout/settings/VoiceSettings.http.test.tsx`
`engine/.venv/bin/python -m pytest engine/tests/test_live_video.py engine/tests/test_google_live.py -q` (run in engine with paths adjusted)
`engine/.venv/bin/ruff check <changed Python paths>`

Expected: relevant tests pass, HTTP automation invokes zero Agent submissions, both adapters preserve the same goal and device-control ownership, legacy tests remain green. External gateway availability and physical microphone testing must be reported separately.

## Status
Implementation complete. Both protocol routes are wired; isolated staged snapshot typecheck and 213 scoped frontend tests pass, 50 realtime/frame engine tests pass, and changed source lint passes. The existing application shows the protocol-independent fast/slow setting. No physical microphone/model/game-action end-to-end test was performed and no active engine session was restarted. Unrelated dirty edits were excluded from the staged snapshot.
