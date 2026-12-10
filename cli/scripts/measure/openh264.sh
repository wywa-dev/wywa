#!/bin/sh
# Cisco's OpenH264 on Linux arm64, end to end in containers, from the published layout's two tarballs:
#  offline     --network none: stdout a pipe, then a terminal with and without --yes-download. No question,
#              nothing downloaded, the story and the cards, exit 0, and wywa's reason for no clip in one line;
#              --verbose adds the renderer's own.
#  no route    a network with an address but no way out: yes, then the download fails in one line.
#  yes         the question, the download from Cisco, the SHA-256 check, the clip with MP3 sound.
#  again       the cached copy is used with no question, in a terminal and, with no network, from a pipe.
#  switch      --openh264 status, off, on and remove: off keeps the copy and makes no clip and asks nothing, even
#              with a network and --yes-download; on uses the copy again; remove deletes it and stays off.
#  tampered    a changed byte in the cached copy: deleted, one line, no question, no clip.
#  no          after remove and on, the question again, no, nothing downloaded.
# Containers, the image and the network carry this run's name and are removed at the end.
# usage: openh264.sh <work-dir under $HOME>   (after cli/scripts/build.sh ... aarch64-unknown-linux-gnu.2.17)
set -u
here=$(cd "$(dirname "$0")" && pwd)
cli=$(cd "$here/../.." && pwd)
mkdir -p "$1"
work=$(cd "$1" && pwd)
case "$work" in "$HOME"/*) ;; *) echo "the work folder must be under $HOME: the container VM mounts the home folder, not the Mac's /tmp" >&2; exit 2 ;; esac
unset CLAUDE_CONFIG_DIR CODEX_HOME T3CODE_HOME PI_CODING_AGENT_DIR PI_CODING_AGENT_SESSION_DIR
run=wywo-oh264-$(date +%Y%m%d%H%M%S)
img=$run:test
net=$run-noroute
version=$(node -p "require('$cli/package.json').version")
lib=libopenh264-2.7.0-linux-arm64.8.so
want=9ac664b0154fd0868491c2a904397b8a05779874c0603b8b1f16ad15de1ffd82
fails=0
check() { if [ "$1" -eq 0 ]; then echo "PASS $2"; else echo "FAIL $2"; fails=1; fi; }
has() { grep -q -- "$2" "$1"; }

rm -rf "$work/pkg" "$work/home" "$work/out" "$work/logs" && mkdir -p "$work/pkg" "$work/out" "$work/logs"
cp "$cli/dist/wywa-$version.tgz" "$cli/dist/wywa-linux-arm64-$version.tgz" "$work/pkg/"
cp "$here/openh264-pty.py" "$work/pkg/"
bun "$here/gen-history.ts" --out "$work/home/.claude" >/dev/null && mkdir -p "$work/home/.codex/sessions"

# The image is node:22-bookworm-slim with python3 for the terminal driver, made by commit rather than docker build,
# so nothing is left in the VM's build cache; the base is untagged again when this run pulled it.
base=node:22-bookworm-slim
base_present=0
docker image inspect "$base" >/dev/null 2>&1 && base_present=1
timeout 600 docker pull -q --platform linux/arm64 "$base" >/dev/null &&
  timeout 600 docker run --name "$run-setup" "$base" sh -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends python3 >/dev/null && rm -rf /var/lib/apt/lists/*' &&
  docker commit "$run-setup" "$img" >/dev/null
made=$?
docker rm "$run-setup" >/dev/null 2>&1
[ $base_present -eq 0 ] && docker rmi "$base" >/dev/null 2>&1
[ $made -eq 0 ] || { echo "FAIL could not make the test image"; docker rmi "$img" >/dev/null 2>&1; exit 1; }
docker network create --internal "$net" >/dev/null

wywo_bin="npx --yes --offline --package=/work/pkg/wywa-$version.tgz --package=/work/pkg/wywa-linux-arm64-$version.tgz wywa"
wywo="$wywo_bin --only-dirs --claude-dir /work/home/.claude"
# box <step> <network> <shell command>: one container named for this run and step, with the work folder at /work
box() {
  step=$1 network=$2
  shift 2
  timeout 400 docker run --rm --name "$run-$step" --network "$network" -e HOME=/work/home -e npm_config_cache=/tmp/npm \
    -e WYWO_LINK_ENDPOINT=off -e WYWO_LINK_TEST=1 \
    -e npm_config_update_notifier=false -v "$work:/work" "$img" sh -c "$*"
}
pty() { echo "python3 /work/pkg/openh264-pty.py --answer $1 --log /work/logs/$2.log -- $wywo --out-dir /work/out/$2 $3"; }
cache="$work/home/.cache/wywo/openh264"
settings="$work/home/.config/wywo/settings.json"
notice="OpenH264 Video Codec provided by Cisco Systems, Inc."
off_line="Cisco's OpenH264 is off. Turn it on with npx wywa --openh264 on."
clips() { ls "$work/out/$1"/*.mp4 2>/dev/null | wc -l | tr -d ' '; }
sha() { shasum -a 256 "$cache/$lib" 2>/dev/null | cut -d' ' -f1; }
# switch <step> <action>: wywa --openh264 <action> with no network, its output in logs/<step>.txt
switch() { box "$1" none "$wywo_bin --openh264 $2 >/work/logs/$1.txt 2>&1"; }
said() { tr '\n' '|' < "$work/logs/$1.txt"; }

box offline-pipe none "WYWA_NO_PROGRESS=1 $wywo --out-dir /work/out/offline-pipe </dev/null >/work/logs/offline-pipe.stdout 2>/work/logs/offline-pipe.stderr"
code=$?
o=$work/logs/offline-pipe
[ $code -eq 0 ] && has "$o.stdout" "3 cards (PNG)" && has "$o.stdout" "story.html" && [ "$(clips offline-pipe)" -eq 0 ] && [ ! -e "$cache" ]
check $? "offline, stdout a pipe: exit $code, the story and three cards, no clip, nothing in the cache"
[ "$(wc -l < "$o.stderr" | tr -d ' ')" -eq 1 ] && has "$o.stderr" "^wywa: no clip: On Linux the clip needs Cisco's OpenH264, which wywa downloads only after you say yes in a terminal" && ! has "$o.stderr" "PATH"
check $? "offline, stdout a pipe: one line in wywa's words, no renderer flag: $(cat "$o.stderr")"
box offline-verbose none "WYWA_NO_PROGRESS=1 $wywo --verbose --out-dir /work/out/offline-verbose </dev/null >/dev/null 2>/work/logs/offline-verbose.stderr"
code=$?
o=$work/logs/offline-verbose
[ $code -eq 0 ] && has "$o.stderr" "^wywa: no clip: On Linux" && has "$o.stderr" "^wywa: the renderer said: .*--openh264 PATH"
check $? "offline, --verbose: the renderer's own reason on a line of its own: $(tail -1 "$o.stderr")"

for flags in "" "--yes-download"; do
  step=offline-tty${flags:+-yes}
  box "$step" none "$(pty none "$step" "$flags")"
  code=$?
  [ $code -eq 0 ] && has "$work/logs/$step.log" "this machine is offline" && ! has "$work/logs/$step.log" "Choose y, n or o." && [ "$(clips "$step")" -eq 0 ] && [ ! -e "$cache" ]
  check $? "offline, in a terminal ${flags:-without flags}: exit $code, no question, the offline line, no clip, nothing downloaded"
done

box noroute "$net" "$(pty y noroute "")"
code=$?
log=$work/logs/noroute.log
[ $code -eq 0 ] && has "$log" "Choose y, n or o." && has "$log" "Could not download it: " && [ "$(clips noroute)" -eq 0 ] && [ ! -e "$cache/$lib" ]
check $? "an address but no route out: yes, then one line: $(grep -o 'Could not download it: [^.]*' "$log" | head -1)"

box yes bridge "$(pty y yes "")"
code=$?
log=$work/logs/yes.log
[ $code -eq 0 ] && has "$log" "OpenH264, 0.6 MB" && has "$log" "ciscobinary.openh264.org" && has "$log" "$notice" && has "$log" "checked against its SHA-256" && has "$log" "npx wywa --openh264 on"
check $? "yes: exit $code, the question with the way to turn it off, the download and the check"
got=$(shasum -a 256 "$cache/$lib" 2>/dev/null | cut -d' ' -f1)
[ "$got" = "$want" ] && cmp -s "$cache/BINARY_LICENSE.txt" "$cli/OPENH264-LICENSE.txt"
check $? "yes: the cached library is Cisco's ($got), with Cisco's licence beside it"
clip_shapes=$(node --input-type=module -e '
  const { shareFiles } = await import(process.argv[1]);
  console.log(shareFiles(".", 2026).clips.map(({ shape }) => shape).join(" "));
' "$cli/lib/render.js") || exit 1
set -- $clip_shapes
clip_count=$#
for shape in $clip_shapes; do
  case $shape in
    feed) set -- "$work/out/yes"/while-you-were-away-[0-9][0-9][0-9][0-9].mp4 ;;
    vertical) set -- "$work/out/yes"/while-you-were-away-*-vertical.mp4 ;;
  esac
  probe=$(timeout 60 node "$cli/../scripts/probe-clip.mjs" "$1" --shape "$shape" --audio mp3 2>&1)
  check $? "yes: $shape clip, ffprobe:
$probe"
done

box again-tty bridge "$(pty none again-tty "")"
code=$?
[ $code -eq 0 ] && ! has "$work/logs/again-tty.log" "Choose y, n or o." && [ "$(clips again-tty)" -eq "$clip_count" ]
check $? "again, in a terminal: exit $code, no question, the clip from the cached copy"
box again-pipe none "WYWA_NO_PROGRESS=1 $wywo --out-dir /work/out/again-pipe </dev/null >/work/logs/again-pipe.stdout 2>/work/logs/again-pipe.stderr"
code=$?
[ $code -eq 0 ] && has "$work/logs/again-pipe.stdout" "$clip_count clips (MP4)" && [ "$(clips again-pipe)" -eq "$clip_count" ] && [ ! -s "$work/logs/again-pipe.stderr" ]
check $? "again, offline with stdout a pipe: exit $code, the clip from the cached copy, nothing on stderr"

switch status-on status
code=$?
l=$work/logs/status-on.txt
[ $code -eq 0 ] && has "$l" "^Cisco's OpenH264 is on (the default)\.$" && has "$l" "^Downloaded copy: ~/.cache/wywo/openh264/$lib, checked against Cisco's SHA-256\.$" && [ "$(tail -1 "$l")" = "$notice" ] && [ ! -e "$settings" ]
check $? "status: on by default, the checked copy, Cisco's text, nothing saved: $(said status-on)"

switch off off
code=$?
l=$work/logs/off.txt
[ $code -eq 0 ] && has "$l" "^Cisco's OpenH264 is off\. wywa will not use it or ask to download it" && has "$l" "npx wywa --openh264 remove deletes it" && has "$l" "npx wywa --openh264 on" && [ "$(tail -1 "$l")" = "$notice" ] && grep -q '"openh264": "off"' "$settings" && [ "$(sha)" = "$want" ]
check $? "off: saved in ~/.config/wywo/settings.json, the copy kept, how to delete it and turn it back on: $(said off)"

for flags in "" "--yes-download"; do
  step=off-tty${flags:+-yes}
  box "$step" bridge "$(pty none "$step" "$flags")"
  code=$?
  log=$work/logs/$step.log
  [ $code -eq 0 ] && has "$log" "$off_line" && [ "$(grep -c "OpenH264 is off" "$log")" -eq 1 ] && ! has "$log" "Choose y, n or o." && [ "$(clips "$step")" -eq 0 ] && [ "$(sha)" = "$want" ]
  check $? "off, in a terminal with a network and the checked copy there, ${flags:-without flags}: exit $code, no question, one line, no clip, the copy kept"
done
box off-pipe bridge "WYWA_NO_PROGRESS=1 $wywo --out-dir /work/out/off-pipe </dev/null >/work/logs/off-pipe.stdout 2>/work/logs/off-pipe.stderr"
code=$?
[ $code -eq 0 ] && [ "$(cat "$work/logs/off-pipe.stderr")" = "wywa: no clip: $off_line" ] && [ "$(clips off-pipe)" -eq 0 ] && has "$work/logs/off-pipe.stdout" "story.html"
check $? "off, stdout a pipe: exit $code, the story, no clip, one line on stderr: $(cat "$work/logs/off-pipe.stderr")"

switch status-off status
code=$?
[ $code -eq 0 ] && has "$work/logs/status-off.txt" "^Cisco's OpenH264 is off, saved in ~/.config/wywo/settings.json\.$" && has "$work/logs/status-off.txt" "checked against Cisco's SHA-256"
check $? "status: off, where it is saved, the copy still there: $(said status-off)"

switch on on
code=$?
l=$work/logs/on.txt
[ $code -eq 0 ] && has "$l" "^Cisco's OpenH264 is on\. wywa makes the clip with the checked copy in ~/.cache/wywo/openh264\.$" && [ "$(tail -1 "$l")" = "$notice" ] && grep -q '"openh264": "on"' "$settings"
check $? "on: saved, the kept copy named: $(said on)"
box on-pipe none "WYWA_NO_PROGRESS=1 $wywo --out-dir /work/out/on-pipe </dev/null >/work/logs/on-pipe.stdout 2>/work/logs/on-pipe.stderr"
code=$?
[ $code -eq 0 ] && has "$work/logs/on-pipe.stdout" "$clip_count clips (MP4)" && [ "$(clips on-pipe)" -eq "$clip_count" ] && [ ! -s "$work/logs/on-pipe.stderr" ]
check $? "on again, offline with stdout a pipe: exit $code, the clip from the kept copy, nothing on stderr"
cp "$cache/$lib" "$work/cisco.so"

python3 -c 'import sys; p = sys.argv[1]; b = bytearray(open(p, "rb").read()); b[4096] ^= 1; open(p, "wb").write(b)' "$cache/$lib"
box tampered bridge "$(pty none tampered "")"
code=$?
log=$work/logs/tampered.log
[ $code -eq 0 ] && has "$log" "was not Cisco's (its SHA-256 did not match), so it was deleted" && ! has "$log" "Choose y, n or o." && [ ! -e "$cache/$lib" ] && [ "$(clips tampered)" -eq 0 ]
check $? "tampered: exit $code, deleted, one line, no question, no clip"

mkdir -p "$cache" && cp "$work/cisco.so" "$cache/$lib" && rm "$work/cisco.so"
switch remove remove
code=$?
l=$work/logs/remove.txt
[ $code -eq 0 ] && has "$l" "^Cisco's OpenH264 is off, and its downloaded copy in ~/.cache/wywo/openh264 is deleted\.$" && [ "$(tail -1 "$l")" = "$notice" ] && [ ! -e "$cache" ] && grep -q '"openh264": "off"' "$settings"
check $? "remove: off, and the copy and its licence deleted: $(said remove)"
box removed-tty bridge "$(pty none removed-tty "")"
code=$?
[ $code -eq 0 ] && has "$work/logs/removed-tty.log" "$off_line" && ! has "$work/logs/removed-tty.log" "Choose y, n or o." && [ ! -e "$cache" ] && [ "$(clips removed-tty)" -eq 0 ]
check $? "after remove, in a terminal: exit $code, no question, the off line, nothing downloaded"
switch on-after-remove on
code=$?
[ $code -eq 0 ] && has "$work/logs/on-after-remove.txt" "^Cisco's OpenH264 is on\. wywa asks before downloading it from Cisco"
check $? "on after remove: $(said on-after-remove)"

box no bridge "$(pty n no "")"
code=$?
[ $code -eq 0 ] && has "$work/logs/no.log" "Choose y, n or o." && has "$work/logs/no.log" "Nothing downloaded" && [ ! -e "$cache/$lib" ] && [ "$(clips no)" -eq 0 ]
check $? "no, asked again after remove and on: exit $code, nothing downloaded, the story and cards, no clip"

docker network rm "$net" >/dev/null
docker rmi "$img" >/dev/null
left=$(docker ps -a --filter "name=$run" -q; docker images -q "$run"; docker network ls -q --filter "name=$run")
[ -z "$left" ]
check $? "nothing of $run left: no container, image or network"
exit $fails
