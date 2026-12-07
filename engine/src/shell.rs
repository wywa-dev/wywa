//! Reads shell command lines the agents ran: the command word of each
//! segment, and whether a segment commits, opens a pull request or runs
//! tests. Never keeps arguments.

use crate::project::Stack;
use std::borrow::Cow;
use std::collections::VecDeque;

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

#[derive(Clone, Copy, PartialEq, Eq)]
enum Sep {
    Start,
    Semi,
    And,
    Or,
    Pipe,
}

/// Parses an unquoted heredoc delimiter after `<<` at `bytes[pos..]`, returning `(delimiter, strip_tabs, new_pos)`.
fn parse_heredoc_delim(cmd: &str, pos: usize) -> Option<(String, bool, usize)> {
    let b = cmd.as_bytes();
    let mut i = pos;
    let strip_tabs = if b.get(i) == Some(&b'-') {
        i += 1;
        true
    } else {
        false
    };
    while i < b.len() && matches!(b[i], b' ' | b'\t') {
        i += 1;
    }
    let mut delim = String::new();
    let mut quote = 0u8;
    let mut started = false;
    while i < b.len() {
        let c = b[i];
        if quote != 0 {
            if c == quote {
                quote = 0;
                i += 1;
                continue;
            }
            let ch = cmd[i..].chars().next()?;
            delim.push(ch);
            i += ch.len_utf8();
            continue;
        }
        if matches!(c, b' ' | b'\t' | b'\r' | b'\n' | b';' | b'&' | b'|' | b'<' | b'>' | b'(' | b')' | b'#') {
            break;
        }
        started = true;
        if c == b'\'' || c == b'"' {
            quote = c;
            i += 1;
        } else if c == b'\\' && i + 1 < b.len() && !matches!(b[i + 1], b'\n' | b'\r') {
            i += 1;
            let ch = cmd[i..].chars().next()?;
            delim.push(ch);
            i += ch.len_utf8();
        } else {
            let ch = cmd[i..].chars().next()?;
            delim.push(ch);
            i += ch.len_utf8();
        }
    }
    (started && !delim.is_empty()).then_some((delim, strip_tabs, i))
}

/// Single-pass lexical splitter over a full command script:
/// preserves multiline quotes, skips unquoted `#` comments, PowerShell `@"..."@` / `@'...'@` here-strings,
/// and multiple/hyphenated heredoc bodies, joins `\\\n` continuations, and honours `^` escapes in `cmd` mode.
fn extract_segments(cmd: &str, cmd_mode: bool) -> Vec<(Sep, String)> {
    let b = cmd.as_bytes();
    let mut out: Vec<(Sep, String)> = Vec::new();
    let mut cur = String::new();
    let mut pending_sep = Sep::Start;
    let mut heredocs: VecDeque<(String, bool)> = VecDeque::new();
    let (mut quote, mut depth, mut i) = (0u8, 0i32, 0usize);

    let flush = |out: &mut Vec<(Sep, String)>, cur: &mut String, sep: &mut Sep, next_sep: Sep| {
        if !cur.trim().is_empty() {
            out.push((*sep, std::mem::take(cur)));
        } else {
            cur.clear();
        }
        *sep = next_sep;
    };

    while i < b.len() {
        let c = b[i];
        if quote != 0 {
            if !cmd_mode && quote == b'"' && c == b'\\' {
                if b.get(i + 1) == Some(&b'\n') {
                    i += 2;
                    continue;
                }
                if b.get(i + 1) == Some(&b'\r') && b.get(i + 2) == Some(&b'\n') {
                    i += 3;
                    continue;
                }
                if i + 1 < b.len() {
                    let ch = cmd[i + 1..].chars().next().unwrap();
                    cur.push('\\');
                    cur.push(ch);
                    i += 1 + ch.len_utf8();
                    continue;
                }
            }
            let ch = cmd[i..].chars().next().unwrap();
            cur.push(ch);
            if c == quote {
                quote = 0;
            }
            i += ch.len_utf8();
            continue;
        }

        // Backslash line continuation outside quotes in POSIX/PowerShell.
        if !cmd_mode && c == b'\\' {
            if b.get(i + 1) == Some(&b'\n') {
                i += 2;
                continue;
            }
            if b.get(i + 1) == Some(&b'\r') && b.get(i + 2) == Some(&b'\n') {
                i += 3;
                continue;
            }
            if i + 1 < b.len() {
                let ch = cmd[i + 1..].chars().next().unwrap();
                cur.push('\\');
                cur.push(ch);
                i += 1 + ch.len_utf8();
                continue;
            }
        }

        // Windows cmd.exe caret escape (`^&`, `^|`, etc.): keep next byte literal, never split.
        let in_cmd_seg = cmd_mode
            || cur
                .split_whitespace()
                .next()
                .and_then(command_word)
                .is_some_and(|w| w == "cmd");
        if in_cmd_seg && c == b'^' && i + 1 < b.len() {
            let next = b[i + 1];
            if next == b'\n' {
                i += 2;
                continue;
            }
            if next == b'\r' && b.get(i + 2) == Some(&b'\n') {
                i += 3;
                continue;
            }
            let ch = cmd[i + 1..].chars().next().unwrap();
            if !cmd_mode {
                cur.push('^');
            }
            cur.push(ch);
            i += 1 + ch.len_utf8();
            continue;
        }

        // PowerShell here-strings: `@"\n...\n"@` or `@'\n...\n'@`.
        if !cmd_mode && c == b'@' && matches!(b.get(i + 1), Some(b'"' | b'\'')) {
            let hq = b[i + 1];
            let after_open = match (b.get(i + 2), b.get(i + 3)) {
                (Some(b'\n'), _) => Some(i + 3),
                (Some(b'\r'), Some(b'\n')) => Some(i + 4),
                _ => None,
            };
            if let Some(mut j) = after_open {
                while j < b.len() {
                    let line_end = b[j..].iter().position(|&x| x == b'\n').map_or(b.len(), |k| j + k);
                    let line = &b[j..line_end];
                    let trimmed = line.strip_suffix(b"\r").unwrap_or(line);
                    j = (line_end + 1).min(b.len());
                    if trimmed.len() >= 2 && trimmed[0] == hq && trimmed[1] == b'@' {
                        break;
                    }
                }
                cur.push(' ');
                i = j;
                continue;
            }
        }

        // Unquoted `#` comment at token boundary (start of segment or preceded by whitespace).
        if !cmd_mode && c == b'#' && (cur.is_empty() || cur.as_bytes().last().is_some_and(u8::is_ascii_whitespace)) {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // Unquoted heredoc `<<` / `<<-` (excluding `<<<` here-string).
        if !cmd_mode && c == b'<' && b.get(i + 1) == Some(&b'<') && b.get(i + 2) != Some(&b'<') {
            if let Some((delim, strip_tabs, next_i)) = parse_heredoc_delim(cmd, i + 2) {
                heredocs.push_back((delim, strip_tabs));
                cur.push(' ');
                i = next_i;
                continue;
            }
        }

        // End of physical line outside quotes: flush segment and consume any queued heredoc bodies.
        if c == b'\n' {
            if depth == 0 {
                flush(&mut out, &mut cur, &mut pending_sep, Sep::Semi);
            } else {
                cur.push('\n');
            }
            i += 1;
            while let Some((delim, strip_tabs)) = heredocs.pop_front() {
                while i < b.len() {
                    let line_end = b[i..].iter().position(|&x| x == b'\n').map_or(b.len(), |k| i + k);
                    let raw = &cmd[i..line_end];
                    let line = raw.strip_suffix('\r').unwrap_or(raw);
                    let cmp = if strip_tabs { line.trim_start_matches('\t') } else { line };
                    i = (line_end + 1).min(b.len());
                    if cmp == delim {
                        break;
                    }
                }
            }
            continue;
        }

        match c {
            b'\'' | b'"' | b'`' => {
                quote = c;
                cur.push(c as char);
                i += 1;
            }
            b'(' if i > 0 && b[i - 1] == b'$' => {
                depth += 1;
                cur.push('(');
                i += 1;
            }
            b')' if depth > 0 => {
                depth -= 1;
                cur.push(')');
                i += 1;
            }
            b'&' if depth == 0 && b.get(i + 1) == Some(&b'&') => {
                flush(&mut out, &mut cur, &mut pending_sep, Sep::And);
                i += 2;
            }
            b'|' if depth == 0 && b.get(i + 1) == Some(&b'|') => {
                flush(&mut out, &mut cur, &mut pending_sep, Sep::Or);
                i += 2;
            }
            b'&' if (i > 0 && matches!(b[i - 1], b'>' | b'<')) || b.get(i + 1) == Some(&b'>') => {
                cur.push('&');
                i += 1;
            }
            b'|' if depth == 0 => {
                flush(&mut out, &mut cur, &mut pending_sep, Sep::Pipe);
                i += 1;
            }
            b'&' | b';' | b'(' | b')' if depth == 0 => {
                flush(&mut out, &mut cur, &mut pending_sep, Sep::Semi);
                i += 1;
            }
            _ => {
                let ch = cmd[i..].chars().next().unwrap();
                cur.push(ch);
                i += ch.len_utf8();
            }
        }
    }
    if !cur.trim().is_empty() {
        out.push((pending_sep, cur));
    }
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

fn runner_at(t: &[&str], idx: usize) -> bool {
    let Some(&name) = t.get(idx) else { return false };
    let rest = &t[idx + 1..];
    if rest.iter().any(|&a| {
        matches!(
            a,
            "--help"
                | "-h"
                | "--version"
                | "-V"
                | "--list"
                | "--listTests"
                | "--list-tests"
                | "--collect-only"
                | "--co"
                | "--dry-run"
                | "--showConfig"
                | "--fixtures"
                | "--markers"
        )
    }) {
        return false;
    }
    match name {
        "playwright" => rest.iter().any(|&a| a == "test"),
        "vitest" => rest.first().copied() != Some("list"),
        "jest" | "pytest" | "rspec" | "mocha" | "ava" | "phpunit" => true,
        _ => false,
    }
}

fn is_test_script(name: &str) -> bool {
    matches!(name, "test" | "tests" | "check" | "e2e" | "vitest" | "jest" | "pytest")
        || name.starts_with("test:")
        || name.ends_with(":test")
}

fn is_non_test_check_target(target: &str) -> bool {
    matches!(
        target,
        "check-format"
            | "check-fmt"
            | "check-lint"
            | "check-style"
            | "check-types"
            | "check-type"
            | "check-spelling"
            | "check-docs"
            | "check-deps"
            | "check-unused"
            | "check-imports"
            | "check-prettier"
            | "check-eslint"
            | "check-clippy"
    )
}

fn make_has_dry_run_flag(args: &[&str]) -> bool {
    let mut i = 0;
    while i < args.len() {
        let a = args[i];
        if matches!(a, "-C" | "-f" | "-I" | "-o" | "-W" | "--directory" | "--file" | "--makefile" | "--justfile") {
            i += 2;
            continue;
        }
        if matches!(
            a,
            "--dry-run"
                | "--just-print"
                | "--recon"
                | "--question"
                | "--list"
                | "--summary"
                | "--dump"
                | "--help"
                | "-h"
                | "--version"
        ) {
            return true;
        }
        if a.starts_with('-') && !a.starts_with("--") && a.len() > 1 {
            if a[1..].bytes().any(|b| b == b'n' || b == b'q') {
                return true;
            }
        }
        i += 1;
    }
    false
}

fn is_test(t: &[&str]) -> bool {
    let at = |i: usize| t.get(i).copied().unwrap_or("");
    match at(0) {
        "cargo" => {
            let mut j = 1;
            while j < t.len() && (t[j].starts_with('-') || t[j].starts_with('+')) {
                j += if matches!(t[j], "--manifest-path" | "--target-dir" | "-Z") { 2 } else { 1 };
            }
            match at(j) {
                "test" | "t" => !t[j + 1..].iter().any(|&a| matches!(a, "--help" | "-h" | "--no-run" | "--list")),
                "nextest" => {
                    let mut k = j + 1;
                    while k < t.len() && t[k].starts_with('-') {
                        k += 1;
                    }
                    at(k) == "run" && !t[k + 1..].iter().any(|&a| matches!(a, "--help" | "-h" | "--no-run"))
                }
                _ => false,
            }
        }
        "npm" | "pnpm" | "yarn" | "bun" => {
            let mut j = 1;
            while j < t.len() && t[j].starts_with('-') {
                let flag = t[j].to_ascii_lowercase();
                let takes_val = !flag.contains('=')
                    && matches!(
                        flag.as_str(),
                        "--filter" | "-f" | "--dir" | "-c" | "--cwd" | "--prefix" | "--workspace" | "-w"
                    );
                j += if takes_val { 2 } else { 1 };
            }
            let a1 = at(j);
            let a2 = at(j + 1);
            let rest = &t[(j + 1).min(t.len())..];
            if rest.iter().any(|&a| matches!(a, "--help" | "-h" | "--dry-run")) {
                return false;
            }
            a1 == "test"
                || a1 == "t"
                || (a1 == "run" && is_test_script(a2))
                || a1.starts_with("test:")
                || (matches!(a1, "x" | "exec") && runner_at(t, j + 1))
                || runner_at(t, j)
        }
        "npx" | "bunx" | "pnpx" => {
            let mut j = 1;
            while j < t.len() && t[j].starts_with('-') {
                j += if matches!(t[j], "-p" | "--package") { 2 } else { 1 };
            }
            runner_at(t, j)
        }
        "make" | "just" => {
            if make_has_dry_run_flag(&t[1..]) {
                return false;
            }
            let mut j = 1;
            while j < t.len() && (t[j].starts_with('-') || t[j].contains('=')) {
                j += if matches!(t[j], "-C" | "-f" | "-I" | "-o" | "-W" | "--directory" | "--file" | "--makefile" | "--justfile") { 2 } else { 1 };
            }
            let target = at(j);
            target == "test"
                || target == "check"
                || (target.starts_with("check-") && !is_non_test_check_target(target))
        }
        "go" => at(1) == "test" && !t[2..].iter().any(|&a| matches!(a, "-list" | "-c" | "-h" | "--help") || a.starts_with("-list=")),
        "swift" => at(1) == "test" && !t[2..].iter().any(|&a| matches!(a, "list" | "--list-tests" | "-h" | "--help")),
        "dotnet" => at(1) == "test" && !t[2..].iter().any(|&a| matches!(a, "-t" | "--list-tests" | "-h" | "--help")),
        "deno" | "mix" | "gradle" | "mvn" => at(1) == "test" && !t[2..].iter().any(|&a| matches!(a, "-h" | "--help")),
        "node" => at(1) == "--test" && !t[2..].iter().any(|&a| matches!(a, "-h" | "--help")),
        "uv" | "poetry" => at(1) == "run" && runner_at(t, 2),
        "python" | "python3" => at(1) == "-m" && runner_at(t, 2),
        "xcodebuild" => t.contains(&"test") || t.contains(&"test-without-building"),
        _ => runner_at(t, 0),
    }
}

/// Quote-aware shell word tokenizer preserving single/double-quoted arguments as one token,
/// returning `(byte_offset_in_seg, unquoted_text)` for each token.
fn tokenize(seg: &str) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut tok_start: Option<usize> = None;
    let mut quote: Option<char> = None;
    let mut chars = seg.char_indices().peekable();
    while let Some((idx, c)) = chars.next() {
        match quote {
            Some('\'') => {
                if c == '\'' {
                    quote = None;
                } else {
                    cur.push(c);
                }
            }
            Some('"') => {
                if c == '"' {
                    quote = None;
                } else if c == '\\' {
                    if let Some((_, next)) = chars.next() {
                        if matches!(next, '"' | '\\' | '$' | '`') {
                            cur.push(next);
                        } else {
                            cur.push('\\');
                            cur.push(next);
                        }
                    }
                } else {
                    cur.push(c);
                }
            }
            None => {
                if c.is_whitespace() {
                    if let Some(start) = tok_start.take() {
                        out.push((start, std::mem::take(&mut cur)));
                    }
                } else if c == '\'' || c == '"' {
                    tok_start.get_or_insert(idx);
                    quote = Some(c);
                } else if c == '\\' {
                    tok_start.get_or_insert(idx);
                    if let Some(&(_, next)) = chars.peek() {
                        if next.is_whitespace() || next == '\'' || next == '"' {
                            chars.next();
                            cur.push(next);
                        } else {
                            cur.push('\\');
                        }
                    } else {
                        cur.push('\\');
                    }
                } else {
                    tok_start.get_or_insert(idx);
                    cur.push(c);
                }
            }
            Some(_) => unreachable!(),
        }
    }
    if let Some(start) = tok_start {
        out.push((start, cur));
    }
    out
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
            s => return s == "commit" && !t[i + 1..].iter().any(|&a| matches!(a, "--dry-run" | "--help" | "-h")),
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

/// The script a shell in a segment runs: `sh`/`bash`/`zsh`/`dash -c SCRIPT`, `cmd /c SCRIPT`, and `powershell`/`pwsh -Command SCRIPT`.
/// Returns `(script, cmd_mode)`.
fn shell_script<'a>(seg: &'a str, toks: &[&str], offsets: &[usize], word: &str) -> Option<(&'a str, bool)> {
    if !matches!(word, "sh" | "bash" | "zsh" | "dash" | "cmd" | "powershell" | "pwsh") {
        return None;
    }
    let i = script_start(word, &toks[1..])? + 1;
    let start = *offsets.get(i)?;
    let rest = seg[start..].trim_end();
    if word == "cmd" {
        let inner = if rest.len() >= 2 && rest.starts_with('"') && rest.ends_with('"') {
            &rest[1..rest.len() - 1]
        } else if rest.starts_with("\"\"") {
            if let Some(last_q) = rest.rfind('"').filter(|&idx| idx > 1) {
                &rest[1..last_q]
            } else {
                unquote(rest)
            }
        } else {
            unquote(rest)
        };
        return Some((inner, true));
    }
    Some((unquote(rest), false))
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
    read_into(cmd, &mut f, 0, false);
    f
}

fn read_into(cmd: &str, f: &mut ShellFacts, depth: u8, cmd_mode: bool) {
    let mut dead_and = false;
    let mut dead_or = false;
    for (sep, seg) in extract_segments(cmd, cmd_mode) {
        match sep {
            Sep::And if dead_and => continue,
            Sep::Or if dead_or => continue,
            Sep::And => dead_or = false,
            Sep::Or => dead_and = false,
            Sep::Start | Sep::Semi | Sep::Pipe => {
                dead_and = false;
                dead_or = false;
            }
        }
        let owned = tokenize(&seg);
        let mut toks: Vec<&str> = owned.iter().map(|(_, s)| s.as_str()).collect();
        let mut offsets: Vec<usize> = owned.iter().map(|(o, _)| *o).collect();
        let mut negated = false;
        let mut i = 0;
        while i < toks.len() {
            let t = toks[i];
            if t.contains('=') && !t.starts_with('=') && !t.starts_with('-') && t.split('=').next().is_some_and(|k| k.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')) {
                i += 1;
            } else if WRAPPERS.contains(&t.rsplit('/').next().unwrap_or(t)) {
                if t == "!" {
                    negated = !negated;
                }
                i += 1;
            } else if t == "timeout" || t == "gtimeout" {
                i += 2;
            } else {
                break;
            }
        }
        let drop_n = i.min(toks.len());
        toks.drain(..drop_n);
        offsets.drain(..drop_n);
        let Some(&first) = toks.first() else { continue };
        if first == "false" {
            if negated {
                dead_or = true;
            } else {
                dead_and = true;
            }
            continue;
        }
        if first == "true" {
            if negated {
                dead_and = true;
            } else {
                dead_or = true;
            }
            continue;
        }
        if NOT_COMMANDS.contains(&first) {
            continue;
        }
        let Some(word) = command_word(first) else { continue };
        if let Some((script, inner_cmd)) = shell_script(&seg, &toks, &offsets, &word).filter(|_| depth < 8) {
            read_into(script, f, depth + 1, inner_cmd);
            continue;
        }
        let mut norm: Vec<&str> = toks.clone();
        norm[0] = word.as_str();
        if is_commit(&norm) {
            f.commits += 1;
        }
        if norm.len() >= 3 && norm[0] == "gh" && norm[1] == "pr" && norm[2] == "create" && !norm[3..].iter().any(|&a| matches!(a, "--help" | "-h")) {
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
            ("make check-engine && node --test a.test.mjs", &["make", "node"], 0, 0, 2),
            ("uv run pytest -q && git commit --dry-run -m test && gh pr create --help", &["uv", "git", "gh"], 0, 0, 1),
            ("pnpm vitest run && pnpm --filter web test && pnpm --dir app exec vitest", &["pnpm", "pnpm", "pnpm"], 0, 0, 3),
            ("npx -y vitest run && cargo --manifest-path a/Cargo.toml test && bash -lc 'make -C sub check-engine'", &["npx", "cargo", "make"], 0, 0, 3),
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

    #[test]
    fn distinguishes_test_runs_from_setup_lint_and_quoted_filters() {
        let non_tests = [
            "npx playwright install chromium",
            "make check-format",
            "npm run test-server",
            "cargo nextest list",
            "cargo test --no-run",
            "make check-lint",
        ];
        for cmd in non_tests {
            assert_eq!(read(cmd).test_runs, 0, "must not count as test run: {cmd}");
        }
        let tests = [
            "pnpm --filter 'app with spaces' test",
            "npx playwright test --project=chromium",
            "cargo nextest run",
            "npm run test:unit",
            "make check-engine",
        ];
        for cmd in tests {
            assert_eq!(read(cmd).test_runs, 1, "must count as test run: {cmd}");
        }
    }

    #[test]
    fn round2_blocker4_rejects_dry_runs_comments_quoted_lines_heredocs_and_cmd_escapes() {
        let non_tests = [
            "make -n test",
            "make --dry-run check-engine",
            "make -qn test",
            "just --dry-run test",
            "npx vitest list",
            "npx vitest --list",
            "npx jest --listTests",
            "pytest --collect-only",
            "python3 -m pytest --collect-only",
            "npx playwright test --list",
            "false && cargo test",
            "false && echo hi && cargo test",
            "true || cargo test",
            "echo hi # ; cargo test",
            "echo \"hello\ncargo test\"",
            "git commit -m \"wip\ncargo test\"",
            "pwsh -Command '@\"\ncargo test\n\"@'",
            "pwsh -Command \"@'\ncargo test\n'@\"",
            "@\"\ncargo test\n\"@",
            "@'\ncargo test\n'@",
            "cat <<END-DATA\ncargo test\nEND-DATA",
            "cat <<EOF1; cat <<EOF2\nbody1\nEOF1\ncargo test\nEOF2",
            "cmd /c echo a ^& cargo test",
            "cmd.exe /c \"echo a ^& cargo test\"",
        ];
        for cmd in non_tests {
            assert_eq!(read(cmd).test_runs, 0, "must not count phantom test run: {cmd}");
        }
        let real_tests = [
            "echo \"<<EOF\" && cargo test",
            "cargo \\\n test",
            "cargo \\\r\n test --release",
            "cmd /c \"\"C:\\Program Files\\node\\npx.cmd\" vitest run\"",
            "cmd.exe /d /s /c \"\"C:\\Program Files\\node\\npx.cmd\" vitest run\"",
            "! false && cargo test",
            "false && echo skip; cargo test",
        ];
        for cmd in real_tests {
            assert_eq!(read(cmd).test_runs, 1, "must count real test run: {cmd}");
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
