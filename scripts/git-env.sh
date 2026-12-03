# Sourced, not run: clears git's repository variables from this shell and everything it starts.
# A hook in a linked worktree runs with GIT_DIR set to an absolute path inside the main repo's .git, so a
# `git init`, `git clone` or `git -C <other folder>` started below it would act on that repo instead: a test's
# `git init` in a scratch folder once set core.bare = true in the real repo. Without them, git finds the
# repository from the folder it works in. scripts/git-env.mjs holds the same list for Node.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_PREFIX GIT_NAMESPACE
