#![cfg(unix)]

use serde_json::Value;
use std::fs;
use std::path::Path;
use std::process::Command;

fn play(name: &str, env: &[(&str, &str)], pty: &[&str], args: &[&str]) -> (Value, String) {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let dir = std::env::temp_dir().join(format!("wywo-pty-{}-{name}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let transcript = dir.join("transcript");
    let output = Command::new("python3")
        .arg(repo.join("cli/scripts/measure/pty-term.py"))
        .args(["--timeout", "25", "--transcript"])
        .arg(&transcript)
        .args(pty)
        .args(["--", env!("CARGO_BIN_EXE_wywo-render"), "play"])
        .arg(repo.join("fixtures/recap.sample.json"))
        .args(args)
        .env_remove("WYWO_HERE_MAX_PX")
        .env("TMPDIR", &dir)
        .envs(env.iter().copied())
        .output()
        .unwrap();
    let text = fs::read_to_string(&transcript).unwrap_or_default();
    let leftover: Vec<_> = fs::read_dir(&dir)
        .unwrap()
        .map(|file| file.unwrap().file_name())
        .filter(|name| {
            name.to_string_lossy()
                .starts_with("tty-graphics-protocol-wywo-")
        })
        .collect();
    fs::remove_dir_all(dir).unwrap();
    assert!(leftover.is_empty(), "{name}: {leftover:?}");
    assert!(
        output.status.success(),
        "{text}\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stats: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(stats["errors"], serde_json::json!([]));
    (stats, text)
}

#[test]
fn ctrl_c_restores_the_terminal_and_exits_130() {
    for (key, medium, code) in [
        ("ctrl-c", "kitty", 130),
        ("sigint", "kitty-direct", 130),
        ("sigterm", "kitty", 143),
        ("sighup", "kitty", 129),
    ] {
        let (stats, text) = play(
            key,
            &[],
            &[
                "--mode",
                medium,
                "--cols",
                "35",
                "--rows",
                "12",
                "--cell",
                "8x16",
                "--send-after-frame",
                "3",
                key,
            ],
            &["--fps", "8"],
        );
        assert_eq!(stats["exit"], code, "{key}");
        assert_eq!(stats["canonicalInput"], true, "{key}");
        assert!(
            text.contains("\x1b[?1049h\x1b[?25l"),
            "{key}: use alternate screen"
        );
        assert!(
            text.contains("\x1b_Ga=d,d=I,i=1,q=2\x1b\\"),
            "{key}: delete image"
        );
        assert!(
            text.contains("\x1b[?25h\x1b[?1049l"),
            "{key}: restore cursor and screen"
        );
    }
}

#[test]
fn a_split_and_a_font_resize_refit_the_picture_and_prompt() {
    let (stats, text) = play(
        "resize",
        &[],
        &[
            "--cols",
            "160",
            "--rows",
            "50",
            "--cell",
            "16x32",
            "--resize-after",
            "3",
            "80",
            "24",
            "8x16",
            "--resize-after",
            "3+30",
            "35",
            "12",
            "8x16",
            "--resize-after",
            "20",
            "35",
            "12",
            "12x24",
            "--send-on",
            "any key to close",
            "q",
        ],
        &[],
    );
    assert_eq!(stats["exit"], 0);
    let resizes = stats["resizesMs"].as_array().unwrap();
    let gap = resizes[1].as_f64().unwrap() - resizes[0].as_f64().unwrap();
    assert!((20.0..70.0).contains(&gap), "{gap:.1} ms between resizes");
    assert_eq!(
        stats["placements"],
        serde_json::json!([
            [896, 1568, 56, 49, 1, 53],
            [104, 176, 13, 11, 1, 12],
            [156, 264, 13, 11, 1, 12],
        ]),
    );
    assert!(text.contains("\x1b[12;1H\x1b[2K"));
    assert!(!text.contains("\x1b[50;1H\x1b[2K"));
    assert_eq!(text.matches("\x1b_Ga=d,d=I,i=1,q=2\x1b\\").count(), 3);
}

#[test]
fn the_close_prompt_ignores_terminal_replies_and_accepts_escape() {
    let (stats, _) = play(
        "late-replies",
        &[],
        &[
            "--cols",
            "35",
            "--rows",
            "12",
            "--cell",
            "8x16",
            "--send-on",
            "any key to close",
            "device-attributes,kitty-ack@40,version@80,escape@180",
        ],
        &["--fps", "8"],
    );
    assert_eq!(stats["exit"], 0);
    assert_eq!(stats["inputs"], 4, "a terminal reply closed the prompt");
    assert!(stats["lastInputToExitMs"].as_f64().unwrap() < 1200.0);

    let (stats, _) = play(
        "arrow",
        &[],
        &[
            "--cols",
            "35",
            "--rows",
            "12",
            "--cell",
            "8x16",
            "--send-after-frame",
            "3",
            "arrow-up,q@40",
        ],
        &["--fps", "8"],
    );
    assert_eq!(stats["exit"], 0);
    assert!(stats["lastInputToExitMs"].as_f64().unwrap() < 1200.0);
}

#[test]
fn a_frame_panic_keeps_stdout_free_of_terminal_control_sequences() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_wywo-render"))
        .arg("frame")
        .arg(repo.join("fixtures/recap.sample.json"))
        .args(["--height", "0"])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("panicked"));
    assert!(output.stdout.is_empty(), "{:?}", output.stdout);
}

#[test]
fn the_opt_in_kitty_cap_scales_pixels_but_keeps_the_cell_rectangle() {
    let tall = [
        "--cols",
        "160",
        "--rows",
        "50",
        "--cell",
        "16x32",
        "--send-after-frame",
        "2",
        "q",
    ];
    let small = [
        "--cols",
        "35",
        "--rows",
        "12",
        "--cell",
        "8x16",
        "--send-after-frame",
        "2",
        "q",
    ];
    for (name, env, pane, expected) in [
        ("native", &[][..], &tall, [896, 1568, 56, 49, 1, 53]),
        (
            "capped",
            &[("WYWO_HERE_MAX_PX", "960")][..],
            &tall,
            [549, 960, 56, 49, 1, 53],
        ),
        (
            "small",
            &[("WYWO_HERE_MAX_PX", "960")][..],
            &small,
            [104, 176, 13, 11, 1, 12],
        ),
    ] {
        let (stats, _) = play(name, env, pane, &["--fps", "2"]);
        assert_eq!(stats["exit"], 0);
        assert_eq!(stats["placements"], serde_json::json!([expected]), "{name}");
    }
}
