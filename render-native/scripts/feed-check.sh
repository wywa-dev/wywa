#!/bin/sh
# usage: feed-check.sh feed|vertical CLIP.mp4 OUT-DIR
set -eu
here=$(cd "$(dirname "$0")" && pwd)
shape=$1 src=$2 out=$3
case $shape in
  feed) height=900 ;;
  vertical) height=1280 ;;
  *) echo "usage: feed-check.sh feed|vertical CLIP.mp4 OUT-DIR" >&2; exit 2 ;;
esac
mkdir -p "$out"
timeout 180 ffmpeg -y -hide_banner -loglevel error -i "$src" -vf "fps=30,scale=720:$height:flags=bicubic,format=yuv420p" \
  -c:v libx264 -preset medium -profile:v high -b:v 2048k -maxrate 3072k -bufsize 4096k -g 60 -threads 4 -an -movflags +faststart "$out/feed-2048.mp4"
timeout 300 bun "$here/../../surface/feed-check/stars.ts" "$src" "$out/feed-2048.mp4" \
  --size "720x$height" --require-majority --at 0.5,1.5,3.0,4.6,6.0,6.9,8.2,9.5,10.0,11.5,13.0 --thumbs "$out/thumbs"
