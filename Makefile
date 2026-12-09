# Checks for every part of "while you were away", on synthetic data only.
#   make check          every part
#   make check-<part>   one part: engine, render, story, score, cli, link, fixtures, scripts
#   make check-verify   the verify-wywo skill's script tests (not part of check)
#   make offline-linux  the command end to end with no network (Linux, CI)
# scripts/pre-push.sh runs the parts a push changes.
#
# No check may read a real agent history. Every recipe runs without
# agent home overrides, and with HOME set to a synthetic home copied
# from engine/fixtures, so finding homes finds only that one. Cargo alone keeps
# the real HOME, where it and its compiler cache keep their state; the Rust
# tests that find homes set HOME themselves (engine/tests/golden.rs).
#
# Checkouts and runs share no build or scratch folder. Cargo judges freshness
# by package-relative paths and modification times, so with one target folder a
# checkout's gate could run test binaries and release builds a sibling checkout
# had compiled. Each checkout builds Rust into
# ~/.cache/agent-wrapped/target-check-<id>, where <id> is the first 12 hex
# digits of the SHA-256 of the checkout's real path; CARGO_TARGET overrides it,
# as CI does. Each run's synthetic home and outputs go to
# check-runs/<id>/<time>-<make's PID>/. scripts/check-run.sh keeps the last
# finished run of each checkout, and removes the runs and target folder of a
# checkout that no longer exists.

SHELL := /bin/sh
REPO := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))

ifndef WYWO_REAL_HOME
  WYWO_REAL_HOME := $(HOME)
endif
export WYWO_REAL_HOME
ifeq ($(filter /%,$(WYWO_REAL_HOME)),)
  $(error HOME must be an absolute path)
endif

CACHE := $(WYWO_REAL_HOME)/.cache/agent-wrapped
CHECKOUT := $(shell cd "$(REPO)" && pwd -P)
CHECKOUT_ID := $(shell printf '%s' "$(CHECKOUT)" | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c1-12)
ifeq ($(CHECKOUT),)
  $(error cannot find this checkout's real path)
endif
ifeq ($(CHECKOUT_ID),)
  $(error cannot hash this checkout's real path: no sha256sum or shasum)
endif
RUN := $(CACHE)/check-runs/$(CHECKOUT_ID)/$(shell echo "$$(date +%Y%m%d-%H%M%S)-$$PPID")
CHECK_HOME := $(RUN)/home
OUT := $(RUN)/out
CARGO_TARGET ?= $(CACHE)/target-check-$(CHECKOUT_ID)
ENGINE_BIN := $(CARGO_TARGET)/release/wrapped
TIMEOUT := $(shell command -v timeout || command -v gtimeout)
TIMEOUT_OPTS := $(if $(TIMEOUT),$(shell $(TIMEOUT) --foreground -k 10 1 true 2>/dev/null && echo --foreground -k 10))
T = $(if $(TIMEOUT),$(TIMEOUT) $(TIMEOUT_OPTS) $(1))
CARGO = HOME="$(WYWO_REAL_HOME)" CARGO_TARGET_DIR="$(CARGO_TARGET)" $(call T,1800) cargo
NODE_DIR := $(dir $(shell node -p process.execPath 2>/dev/null))

unexport CLAUDE_CONFIG_DIR CODEX_HOME T3CODE_HOME PI_CODING_AGENT_DIR PI_CODING_AGENT_SESSION_DIR
override WYWO_LINK_ENDPOINT := off
override WYWO_LINK_TEST := 1
export WYWO_LINK_ENDPOINT WYWO_LINK_TEST
# Git's repository variables (scripts/git-env.sh): a hook in a linked worktree sets GIT_DIR, and a check's
# git init or git -C in a scratch folder would act on the real repo.
unexport GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_PREFIX GIT_NAMESPACE
export HOME := $(CHECK_HOME)
export CARGO_HOME ?= $(WYWO_REAL_HOME)/.cargo
export RUSTUP_HOME ?= $(WYWO_REAL_HOME)/.rustup
export BUN_INSTALL_CACHE_DIR ?= $(WYWO_REAL_HOME)/.bun/install/cache
export npm_config_cache ?= $(WYWO_REAL_HOME)/.npm
ifneq ($(NODE_DIR),)
  export PATH := $(NODE_DIR):$(PATH)
endif

PARTS := fixtures engine render score story cli link scripts
STORY_SHARD ?=

.PHONY: check $(addprefix check-,$(PARTS)) check-story-sweep check-story-rest check-verify home offline-linux

check: $(addprefix check-,$(PARTS))

home:
	@test -z "$${CLAUDE_CONFIG_DIR-}" && test -z "$${CODEX_HOME-}" && test -z "$${T3CODE_HOME-}" && test -z "$${PI_CODING_AGENT_DIR-}$${PI_CODING_AGENT_SESSION_DIR-}" && test "$$HOME" = "$(CHECK_HOME)"
	@sh "$(REPO)/scripts/check-run.sh" "$(CACHE)" "$(CHECKOUT)" "$(CHECKOUT_ID)" "$(RUN)"
	@cp -R "$(REPO)/engine/fixtures/claude/." "$(CHECK_HOME)/.claude"
	@cp -R "$(REPO)/engine/fixtures/codex/." "$(CHECK_HOME)/.codex"
	@cp -R "$(REPO)/engine/fixtures/pi/." "$(CHECK_HOME)/.pi"
	@echo "synthetic home: $(CHECK_HOME)"
	@echo "rust target: $(CARGO_TARGET)"

check-fixtures: home
	cd fixtures && $(call T,300) bun install --frozen-lockfile
	cd fixtures && $(call T,300) bun run typecheck
	cd fixtures && $(call T,300) bun test
	cd fixtures && $(call T,300) bun check.ts
	$(call T,300) bun engine/scripts/check-schema.ts fixtures/recap.sample.json

check-engine: home
	cd engine && $(CARGO) test --release --locked
	cd engine && $(CARGO) build --release --locked
	WYWO_TEST_HOME="$(CHECK_HOME)" $(call T,300) "$(ENGINE_BIN)" scan --only-dirs --claude-dir "$(CHECK_HOME)/.claude" --codex-dir "$(CHECK_HOME)/.codex" --pi-dir "$(CHECK_HOME)/.pi" --from 2026-01-01 --to 2026-12-31 --quiet --out "$(OUT)/engine-recap.json"
	$(call T,300) bun engine/scripts/check-schema.ts "$(OUT)/engine-recap.json"

check-render: home
	cd render-native && $(CARGO) test --release --locked
	cd render-native && $(CARGO) build --release --locked
	cd render-native && $(call T,300) bun scripts/then-now-agree.ts "$(CARGO_TARGET)/release/wywo-render"

check-score: home
	cd score && $(call T,600) bun test
	cd score && $(call T,900) bun scripts/check.ts
	cd score && $(call T,600) bun scripts/determinism.ts
	cd score && $(call T,600) node scripts/determinism.ts

check-story: home
	cd story && $(call T,600) bun install --frozen-lockfile
	cd story && $(call T,600) bun scripts/unit-tests.ts
	cd story && $(call T,600) bun run build
	cd story && $(call T,600) bun scripts/layout.ts
	cd story && $(call T,1800) bun scripts/check.ts --headless $(if $(STORY_SHARD),--shard=$(STORY_SHARD))
	cd story && $(call T,300) bun scripts/determinism.ts
	cd story && $(call T,300) bun scripts/determinism.ts "--q=paused=1&nosound=1&frame=wide"
	cd story && $(call T,600) bun scripts/context-loss.ts
	cd story && $(call T,300) bun scripts/local-page.ts
	cd story && $(call T,300) bun scripts/access.ts

check-story-sweep: home
	cd story && $(call T,600) bun install --frozen-lockfile
	cd story && $(call T,600) bun run build
	cd story && $(call T,1200) bun scripts/check.ts --headless $(if $(STORY_SHARD),--shard=$(STORY_SHARD))

check-story-rest: home
	cd story && $(call T,600) bun install --frozen-lockfile
	cd story && $(call T,600) bun scripts/unit-tests.ts
	cd story && $(call T,600) bun run build
	cd story && $(call T,600) bun scripts/layout.ts
	cd story && $(call T,300) bun scripts/determinism.ts
	cd story && $(call T,300) bun scripts/determinism.ts "--q=paused=1&nosound=1&frame=wide"
	cd story && $(call T,600) bun scripts/context-loss.ts
	cd story && $(call T,300) bun scripts/local-page.ts
	cd story && $(call T,300) bun scripts/access.ts

check-cli: home
	cd engine && $(CARGO) build --release --locked
	WYWO_ENGINE_BIN="$(ENGINE_BIN)" $(call T,300) node --test cli/test/*.test.mjs
	# What each agent is sent, end to end (cli/scripts/measure/canary.mjs): two synthetic people's homes, stand-in agents.
	$(call T,300) bun cli/scripts/measure/gen-history.ts --out "$(OUT)/canary-home" --persona more-hands
	$(call T,300) bun cli/scripts/measure/gen-history.ts --out "$(OUT)/canary-other" --persona night-leash --seed 7
	$(call T,300) bun cli/scripts/measure/gen-history.ts --out "$(OUT)/canary-siblings" --persona siblings
	HOME="$(OUT)/canary-home" $(call T,900) node cli/scripts/measure/canary.mjs --engine "$(ENGINE_BIN)" --home "$(OUT)/canary-home" --other "$(OUT)/canary-other" --siblings "$(OUT)/canary-siblings" --pi engine/fixtures/pi --out "$(OUT)/canary"

check-link: home
	$(call T,300) node scripts/link-media.mjs "$(OUT)/link-media"
	SHARE_LINK_SYNTHETIC="$(OUT)/link-media" $(call T,600) node --test share-link/test/*.test.mjs
	$(call T,300) bun share-link/scripts/build-look.mjs --check
	$(call T,300) bun share-link/scripts/build-home.mjs --check

check-scripts: home
	$(call T,300) node --test scripts/test/*.test.mjs

check-verify: home
	$(call T,600) node --test .agents/skills/verify-wywo/scripts/test/*.test.mjs

offline-linux: home
	HOME="$(WYWO_REAL_HOME)" $(call T,1800) sh scripts/offline-linux.sh
