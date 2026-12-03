//! Reads shell command lines the agents ran: the command word of each
//! segment, and whether a segment commits, opens a pull request or runs
//! tests. Never keeps arguments.

use crate::project::Stack;
use std::borrow::Cow;

#[derive(Default, Debug, PartialEq, Eq)]
pub struct ShellFacts {
    pub commands: Vec<String>,
    pub commits: u32,
    pub pull_requests: u32,
    pub test_runs: u32,
    pub stack: Stack,
}

const WRAPPERS: &[&str] = &[
    "sudo", "env", "time", "nohup", "exec", "command", "builtin", "caffeinate", "if", "then", "else", "elif", "do",
    "while", "until", "!", "{",
];
const NOT_COMMANDS: &[&str] = &[
    "cd", "pushd", "popd", "export", "set", "unset", "source", ".", "true", "false", ":", "for", "case", "esac",
    "fi", "done", "}", "local", "declare", "readonly", "return", "exit", "shift", "wait", "trap",
];

fn heredoc_terminator(line: &str) -> Option<String> {
    let i = line.find("<<")?;
    let rest = line[i + 2..].trim_start_matches('-').trim_start();
    let word: String = rest
        .trim_start_matches(['\'', '"'])
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect();
    (!word.is_empty()).then_some(word)
}

fn segments(line: &str) -> Vec<&str> {
    let b = line.as_bytes();
    let mut out = Vec::new();
    let (mut quote, mut start, mut i, mut depth) = (0u8, 0usize, 0usize, 0i32);
    while i < b.len() {
        let c = b[i];
        if quote != 0 {
            if c == b'\\' && quote == b'"' {
                i += 2;
                continue;
            }
            if c == quote {
                quote = 0;
            }
            i += 1;
            continue;
        }
        match c {
            b'\'' | b'"' | b'`' => quote = c,
            b'\\' => i += 1,
            b'(' if i > 0 && b[i - 1] == b'$' => depth += 1,
            b')' if depth > 0 => depth -= 1,
            b'&' if (i > 0 && b[i - 1] == b'>') || b.get(i + 1) == Some(&b'>') => {}
            b'&' | b'|' | b';' | b'(' | b')' if depth == 0 => {
                out.push(&line[start..i]);
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    out.push(&line[start.min(line.len())..]);
    out
}

/// A Windows program without its `.exe`, `.cmd` or `.bat`: `git.exe`, `npm.cmd` and `C:\Windows\System32\cmd.exe`
/// name `git`, `npm` and `cmd`.
fn windows_program(w: &str) -> Option<&str> {
    let n = w.len().checked_sub(4).filter(|n| w.is_char_boundary(*n))?;
    [".exe", ".cmd", ".bat"].iter().any(|x| w[n..].eq_ignore_ascii_case(x)).then_some(&w[..n])
}

fn command_word(raw: &str) -> Option<String> {
    let w = raw.trim_matches(['\'', '"']);
    let (w, seps): (&str, &[char]) = match windows_program(w) {
        Some(stem) => (stem, &['/', '\\']),
        None => (w, &['/']),
    };
    let base = match w.rfind(seps) {
        Some(i) => {
            let b = &w[i + 1..];
            if b.contains('.') {
                return None;
            }
            b
        }
        None => w,
    };
    let ok = !base.is_empty()
        && base.len() <= 32
        && base.as_bytes()[0].is_ascii_alphanumeric()
        && base.bytes().any(|c| c.is_ascii_alphabetic())
        && base.bytes().all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c));
    ok.then(|| base.to_ascii_lowercase())
}

fn is_test(t: &[&str]) -> bool {
    let at = |i: usize| t.get(i).copied().unwrap_or("");
    let runner = |s: &str| matches!(s, "vitest" | "jest" | "pytest" | "rspec" | "playwright" | "mocha" | "ava");
    match at(0) {
        "cargo" => matches!(at(1), "test" | "nextest" | "t"),
        "npm" | "pnpm" | "yarn" | "bun" => at(1) == "test" || at(1) == "t" || (at(1) == "run" && at(2).starts_with("test")) || at(1).starts_with("test:"),
        "npx" | "bunx" | "pnpx" => runner(at(1)),
        "go" | "swift" | "deno" | "dotnet" | "mix" | "gradle" | "mvn" | "make" | "just" => at(1) == "test",
        "python" | "python3" => at(1) == "-m" && at(2) == "pytest",
        "xcodebuild" => t.contains(&"test") || t.contains(&"test-without-building"),
        s => runner(s),
    }
}

fn is_commit(t: &[&str]) -> bool {
    if t.first() != Some(&"git") {
        return false;
    }
    let mut i = 1;
    while i < t.len() {
        match t[i] {
            "-C" | "-c" | "--git-dir" | "--work-tree" => i += 2,
            s if s.starts_with('-') => i += 1,
            s => return s == "commit",
        }
    }
    false
}

/// What follows a quoted script up to its closing quote, or the whole rest when it is not quoted.
fn unquote(rest: &str) -> &str {
    let b = rest.as_bytes();
    let Some(&q) = b.first().filter(|q| **q == b'"' || **q == b'\'') else { return rest };
    let mut i = 1;
    while i < b.len() && b[i] != q {
        i += if b[i] == b'\\' && q == b'"' { 2 } else { 1 };
    }
    &rest[1..i.min(b.len())]
}

/// Which of a shell's arguments its script starts at: after `-c` or `-lc` for sh, bash and zsh, `/c` for cmd, and
/// `-Command` or an abbreviation such as `-c` for `powershell` and `pwsh`, after other switches and their values. Not
/// `-File` or `-EncodedCommand`, which name no command.
fn script_start(word: &str, args: &[&str]) -> Option<usize> {
    let posix = matches!(word, "sh" | "bash" | "zsh" | "dash");
    let cmd = word == "cmd";
    if !posix && !cmd && word != "powershell" && word != "pwsh" {
        return None;
    }
    let mut after_switch = false;
    for (i, t) in args.iter().enumerate() {
        let t = t.to_ascii_lowercase();
        let runs = if posix {
            t.starts_with('-') && !t.starts_with("--") && t.contains('c')
        } else if cmd {
            t == "/c" || t == "/k"
        } else {
            t.len() >= 2 && "-command".starts_with(&t)
        };
        if runs {
            return (i + 1 < args.len()).then_some(i + 1);
        }
        let switch = t.starts_with(if cmd { '/' } else { '-' });
        if !switch && (cmd || !after_switch) {
            return None;
        }
        after_switch = switch;
    }
    None
}

/// The script a Windows shell in a segment runs: `cmd /c SCRIPT`, and `powershell` or `pwsh` with `-Command SCRIPT`.
fn shell_script<'a>(seg: &'a str, toks: &[&'a str], word: &str) -> Option<&'a str> {
    if !matches!(word, "cmd" | "powershell" | "pwsh") {
        return None;
    }
    let i = script_start(word, &toks[1..])? + 1;
    let start = toks[i].as_ptr() as usize - seg.as_ptr() as usize;
    Some(unquote(seg[start..].trim_end()))
}

/// A command Codex recorded as a list of arguments, as one command line: the script when the list runs a shell
/// (`["bash", "-lc", SCRIPT]`, `["powershell.exe", "-NoProfile", "-Command", SCRIPT]`, `["cmd.exe", "/c", SCRIPT]`),
/// or else the program and its arguments, each quoted where a shell would split it.
pub fn argv_line<'a>(argv: &[&'a str]) -> Cow<'a, str> {
    if let Some((first, rest)) = argv.split_first() {
        if let Some(i) = command_word(first).and_then(|w| script_start(&w, rest)) {
            return match &rest[i..] {
                [one] => Cow::Borrowed(one),
                more => Cow::Owned(more.join(" ")),
            };
        }
    }
    let quoted = |a: &str| {
        if !a.is_empty() && a.bytes().all(|c| c.is_ascii_alphanumeric() || b"%+,-./:=@_^\\".contains(&c)) {
            a.to_string()
        } else {
            format!("'{}'", a.replace('\'', "'\"'\"'"))
        }
    };
    Cow::Owned(argv.iter().map(|a| quoted(a)).collect::<Vec<_>>().join(" "))
}

pub fn read(cmd: &str) -> ShellFacts {
    let mut f = ShellFacts::default();
    read_into(cmd, &mut f, 0);
    f
}

fn read_into(cmd: &str, f: &mut ShellFacts, depth: u8) {
    let mut heredoc: Option<String> = None;
    for line in cmd.lines() {
        if let Some(term) = &heredoc {
            if line.trim() == term {
                heredoc = None;
            }
            continue;
        }
        heredoc = heredoc_terminator(line);
        for seg in segments(line) {
            let mut toks: Vec<&str> = seg.split_whitespace().collect();
            let mut i = 0;
            while i < toks.len() {
                let t = toks[i];
                if t.contains('=') && !t.starts_with('=') && !t.starts_with('-') && t.split('=').next().is_some_and(|k| k.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')) {
                    i += 1;
                } else if WRAPPERS.contains(&t.rsplit('/').next().unwrap_or(t)) {
                    i += 1;
                } else if t == "timeout" || t == "gtimeout" {
                    i += 2;
                } else {
                    break;
                }
            }
            toks.drain(..i.min(toks.len()));
            let Some(first) = toks.first() else { continue };
            if NOT_COMMANDS.contains(first) {
                continue;
            }
            let Some(word) = command_word(first) else { continue };
            if let Some(script) = shell_script(seg, &toks, &word).filter(|_| depth < 8) {
                read_into(script, f, depth + 1);
                continue;
            }
            let mut norm: Vec<&str> = toks.clone();
            norm[0] = word.as_str();
            if is_commit(&norm) {
                f.commits += 1;
            }
            if norm.len() >= 3 && norm[0] == "gh" && norm[1] == "pr" && norm[2] == "create" {
                f.pull_requests += 1;
            }
            if is_test(&norm) {
                f.test_runs += 1;
            }
            if matches!(word.as_str(), "cat" | "head" | "tail" | "less" | "more" | "bat" | "touch" | "cp" | "mv" | "rm") {
                for path in toks.iter().skip(1).filter(|t| !t.starts_with('-')) {
                    f.stack.touch(path.trim_matches(['\'', '"']));
                }
            }
            f.commands.push(word);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_commands() {
        let cases: &[(&str, &[&str], u32, u32, u32)] = &[
            ("git status", &["git"], 0, 0, 0),
            ("cd /tmp/x && git add -A && git commit -m 'a && b'", &["git", "git"], 1, 0, 0),
            ("git -C /repo commit --amend", &["git"], 1, 0, 0),
            ("gh pr create --title t --body-file b.md", &["gh"], 0, 1, 0),
            ("FOO=1 timeout 60 cargo test --release 2>&1 | tail -5", &["cargo", "tail"], 0, 0, 1),
            ("bun run test:unit; npx vitest run", &["bun", "npx"], 0, 0, 2),
            ("python3 -m pytest -q", &["python3"], 0, 0, 1),
            ("/usr/bin/env python3 x.py", &["python3"], 0, 0, 0),
            ("./scripts/deploy.sh --prod", &[], 0, 0, 0),
            ("/opt/homebrew/bin/rg foo", &["rg"], 0, 0, 0),
            ("cat > f.py <<'EOF'\nimport os\nos.system('rm -rf /')\nEOF\npython3 f.py", &["cat", "python3"], 0, 0, 0),
            ("echo \"$(git rev-parse HEAD)\"", &["echo"], 0, 0, 0),
            ("xcodebuild -scheme App test", &["xcodebuild"], 0, 0, 1),
            ("if [ -f x ]; then make test; fi", &["[", "make"], 0, 0, 1),
        ];
        check(cases);
    }

    /// The scripts Codex runs on Windows, the last of its `pwsh.exe -Command`, `powershell.exe -NoProfile -Command`
    /// or `cmd.exe /c` arguments, with the shells and executable names an agent writes inside them.
    #[test]
    fn reads_windows_shells() {
        let cases: &[(&str, &[&str], u32, u32, u32)] = &[
            ("cmd /c npm test", &["npm"], 0, 0, 1),
            ("cmd.exe /d /s /c \"git commit -m x && gh pr create --fill\"", &["git", "gh"], 1, 1, 0),
            ("powershell.exe -NoProfile -Command \"git add -A; git commit -m 'x'\"", &["git", "git"], 1, 0, 0),
            ("pwsh -NoLogo -NoProfile -ExecutionPolicy Bypass -c 'cargo test' 2>&1", &["cargo"], 0, 0, 1),
            ("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -Command \"npx.cmd vitest run\"", &["npx"], 0, 0, 1),
            ("pwsh -Command { cargo test }", &["cargo"], 0, 0, 1),
            ("cmd /c powershell -c \"cmd /c npm test\"", &["npm"], 0, 0, 1),
            ("npm.cmd run test:unit; Git.EXE commit --amend", &["npm", "git"], 1, 0, 1),
            ("C:\\tools\\git\\cmd\\git.exe commit -m fix", &["git"], 1, 0, 0),
            (".\\node_modules\\.bin\\vitest.cmd run", &["vitest"], 0, 0, 1),
            ("pwsh -File .\\scripts\\release.ps1", &["pwsh"], 0, 0, 0),
            ("powershell -EncodedCommand ZwBpAHQA", &["powershell"], 0, 0, 0),
            (".\\scripts\\test.ps1", &[], 0, 0, 0),
        ];
        check(cases);
    }

    /// Commands Codex recorded as argument lists, in a `CommandExecution` item, a `shell` or `container.exec` call or a
    /// `local_shell_call`: the script under the shell, or the program and its arguments as the model wrote them.
    #[test]
    fn reads_argument_lists() {
        let cases: &[(&[&str], &[&str], u32, u32, u32)] = &[
            (&["/bin/zsh", "-lc", "git add -A && git commit -m 'x'"], &["git", "git"], 1, 0, 0),
            (&["bash", "-e", "-c", "make test"], &["make"], 0, 0, 1),
            (&["C:\\Program Files\\PowerShell\\7\\pwsh.exe", "-NoProfile", "-Command", "npm.cmd test"], &["npm"], 0, 0, 1),
            (&["powershell.exe", "-ExecutionPolicy", "Bypass", "-c", "cmd /c \"gh pr create --fill\""], &["gh"], 0, 1, 0),
            (&["cmd.exe", "/d", "/c", "cargo", "test"], &["cargo"], 0, 0, 1),
            (&["git", "commit", "-m", "wip; gh pr create"], &["git"], 1, 0, 0),
            (&["git", "commit", "-m", "it's done && npm test"], &["git"], 1, 0, 0),
            (&["C:\\tools\\git\\cmd\\git.exe", "commit", "--amend"], &["git"], 1, 0, 0),
            (&["bash", "scripts/test.sh", "-c"], &["bash"], 0, 0, 0),
            (&["zsh", "-lc"], &["zsh"], 0, 0, 0),
        ];
        for &(argv, words, commits, prs, tests) in cases {
            let f = read(&argv_line(argv));
            assert_eq!(f.commands, words.iter().map(|w| w.to_string()).collect::<Vec<_>>(), "{argv:?}");
            assert_eq!((f.commits, f.pull_requests, f.test_runs), (commits, prs, tests), "{argv:?}");
        }
    }

    fn check(cases: &[(&str, &[&str], u32, u32, u32)]) {
        for &(cmd, words, commits, prs, tests) in cases {
            let f = read(cmd);
            let want: Vec<String> = words.iter().filter(|w| command_word(w).is_some()).map(|w| w.to_string()).collect();
            assert_eq!(f.commands, want, "{cmd}");
            assert_eq!((f.commits, f.pull_requests, f.test_runs), (commits, prs, tests), "{cmd}");
        }
    }
}
