// Git's repository variables, which scripts/git-env.sh clears for shell scripts. A hook in a linked worktree runs
// with GIT_DIR set to an absolute path inside the main repo's .git, so a `git init`, `git clone` or `git -C <other
// folder>` that inherits it acts on that repo instead: a test's `git init` in a scratch folder once set
// core.bare = true in the real repo. Without them, git finds the repository from the folder it works in.
export const GIT_REPO_VARS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_PREFIX",
  "GIT_NAMESPACE",
];

/** Removes them from this process, so every git it starts, with or without its own env, finds its repo itself. */
export function clearGitRepoEnv(env = process.env) {
  for (const k of GIT_REPO_VARS) delete env[k];
  return env;
}
