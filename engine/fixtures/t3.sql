-- The T3 Code tables the engine reads, with the columns it uses, and invented rows.
-- t-main: a thread the person started, on Claude session 1111.
-- t-child: delegated by t-main's agent onto Claude session 2222; the person steers it once.
-- t-gone: a thread the person started whose session file is gone.
-- t-imported: history imported from the Codex CLI, on session 3333: the record says nothing.
-- t-pi: a Pi thread with no session-file path, so its message has no session.

create table orchestration_v2_projection_threads (thread_id text primary key, created_at text not null, deleted_at text, payload_json text not null);
create table orchestration_v2_projection_provider_threads (provider_thread_id text primary key, thread_id text, provider text not null, driver text, payload_json text not null);
create table orchestration_v2_projection_subagents (subagent_id text primary key, thread_id text not null, provider_thread_id text, child_thread_id text, origin text not null, driver text, payload_json text not null);
create table orchestration_v2_projection_messages (message_id text primary key, thread_id text not null, run_id text, role text not null, created_at text not null, payload_json text not null);
create table orchestration_v2_projection_runs (run_id text primary key, thread_id text not null, provider text not null, provider_thread_id text, payload_json text not null);
create table orchestration_v2_projection_turn_items (turn_item_id text primary key, thread_id text not null, run_id text, provider_thread_id text, type text not null, updated_at text not null, payload_json text not null);

insert into orchestration_v2_projection_threads values
  ('t-main', '2026-03-02T09:59:00Z', null, '{"createdBy":"user","creationSource":"web","title":"CANARY-T3-TITLE"}'),
  ('t-child', '2026-03-02T10:59:50Z', null, '{"createdBy":"agent","creationSource":"mcp","lineage":{"relationshipToParent":"subagent","parentThreadId":"t-main"}}'),
  ('t-gone', '2026-03-04T20:59:00Z', null, '{"createdBy":"user","creationSource":"mobile"}'),
  ('t-imported', '2026-03-03T08:59:00Z', null, '{"createdBy":"system","historyOrigin":"cli"}'),
  ('t-pi', '2026-03-05T11:00:00Z', null, '{"createdBy":"user","creationSource":"web"}');

insert into orchestration_v2_projection_provider_threads values
  ('p-main', 't-main', 'claudeAgent', 'claudeAgent', '{"id":"p-main","nativeThreadRef":{"nativeId":"11111111-1111-4111-8111-111111111111"},"createdAt":"2026-03-02T09:59:30Z"}'),
  ('p-child', 't-child', 'claudeAgent', 'claudeAgent', '{"id":"p-child","nativeThreadRef":{"nativeId":"22222222-2222-4222-8222-222222222222"},"createdAt":"2026-03-02T10:59:55Z"}'),
  ('p-gone', 't-gone', 'claudeAgent', 'claudeAgent', '{"id":"p-gone","nativeThreadRef":{"nativeId":"cccccccc-0000-4000-8000-00000000000c"},"createdAt":"2026-03-04T20:59:30Z"}'),
  ('p-imp', 't-imported', 'codex', 'codex', '{"id":"p-imp","nativeThreadRef":{"nativeId":"33333333-3333-4333-8333-333333333333"},"createdAt":"2026-03-03T08:59:30Z"}'),
  ('p-pi', 't-pi', 'pi', 'pi', '{"id":"p-pi","nativeThreadRef":{"nativeId":"pi-1"}}');

insert into orchestration_v2_projection_runs values
  ('r-main', 't-main', 'claudeAgent', 'p-main', '{}'),
  ('r-child', 't-child', 'claudeAgent', 'p-child', '{}'),
  ('r-gone', 't-gone', 'claudeAgent', 'p-gone', '{}'),
  ('r-imp', 't-imported', 'codex', 'p-imp', '{}'),
  ('r-pi', 't-pi', 'pi', 'p-pi', '{}');

insert into orchestration_v2_projection_messages values
  ('m1', 't-main', 'r-main', 'user', '2026-03-02T10:00:00Z', '{"createdBy":"user","creationSource":"web","text":"fix the login bug please"}'),
  ('m2', 't-main', 'r-main', 'user', '2026-03-02T10:05:00Z', '{"createdBy":"user","creationSource":"web","text":"No, not that. Revert the README change"}'),
  ('m3', 't-main', 'r-main', 'user', '2026-03-02T10:12:00Z', '{"createdBy":"agent","creationSource":"server","text":"Delegated task dt_1 reached a terminal state. CANARY-T3-AGENT-TEXT","delegatedCompletion":{"taskIds":["dt_1"]}}'),
  ('m4', 't-main', 'r-main', 'user', '2026-03-02T10:20:00Z', '{"createdBy":"user","creationSource":"mobile","text":"thanks, ship it"}'),
  ('m5', 't-main', 'r-main', 'user', '2026-03-02T10:45:00Z', '{"createdBy":"user","creationSource":"web","text":"[Assistant quote](t3-citation://x?text=CANARY-T3-QUOTE)\nis this right?"}'),
  ('m6', 't-child', 'r-child', 'user', '2026-03-02T11:00:00Z', '{"createdBy":"agent","creationSource":"mcp","text":"Act as the implementation sub-agent for this task. CANARY-T3-BRIEF","senderThreadId":"t-main"}'),
  ('m7', 't-child', 'r-child', 'user', '2026-03-02T11:00:30Z', '{"createdBy":"user","creationSource":"web","text":"and make it blue"}'),
  ('m8', 't-gone', 'r-gone', 'user', '2026-03-04T21:00:00Z', '{"createdBy":"user","creationSource":"mobile","text":"hello there CANARY-T3-OFF-DISK"}'),
  ('m9', 't-pi', 'r-pi', 'user', '2026-03-05T12:00:00Z', '{"createdBy":"user","creationSource":"web","text":"try the other model"}'),
  ('m10', 't-imported', 'r-imp', 'user', '2026-03-03T09:00:02Z', '{"createdBy":"user","creationSource":"web","text":"add a footer to the page"}'),
  ('m11', 't-main', 'r-main', 'user', '2025-12-31T09:00:00Z', '{"createdBy":"user","creationSource":"web","text":"before the period"}'),
  ('a1', 't-main', 'r-main', 'assistant', '2026-03-02T10:00:05Z', '{"createdBy":"agent","text":"CANARY-T3-ASSISTANT"}');

insert into orchestration_v2_projection_turn_items values
  ('i1', 't-main', 'r-main', 'p-main', 'run_interrupt_request', '2026-03-02T10:05:20Z', '{"message":"Stopped by user","startedAt":"2026-03-02T10:05:20Z"}'),
  ('i2', 't-main', 'r-main', 'p-main', 'run_interrupt_request', '2026-03-02T10:50:00Z', '{"message":"Superseded by a newer request","startedAt":"2026-03-02T10:50:00Z"}');

create table projection_projects (project_id text primary key, workspace_root text not null);
create table projection_threads (thread_id text primary key, project_id text not null, worktree_path text, deleted_at text);
insert into projection_projects values ('proj-moonbase', '/Users/test/code/moonbase');
insert into projection_threads values ('t-child', 'proj-moonbase', '/Users/test/.t3/worktrees/moonbase/task-7', null);
