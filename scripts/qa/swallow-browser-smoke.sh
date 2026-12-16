#!/usr/bin/env bash
# One successful browser-menu capture is the goal. No API/worker injection.
set -Eeuo pipefail
out="$RUNNER_TEMP/swallow-web-evidence"
lab="$(mktemp -d "$RUNNER_TEMP/swallow-web.XXXXXXXX")"
mkdir -p "$out" "$lab"/{asset,home,config,data,cache,runtime,library/images}
chmod 700 "$lab/runtime"
export HOME="$lab/home" XDG_CONFIG_HOME="$lab/config" XDG_DATA_HOME="$lab/data" XDG_CACHE_HOME="$lab/cache" XDG_RUNTIME_DIR="$lab/runtime"
export LAB="$lab" OUT="$out"
export GDK_BACKEND=x11
app= browser= fixture= wm=
cleanup() {
  awk -F '\t' '{ stage[$1]=$2; detail[$1]=$3 } END { for (key in stage) if (stage[key]=="PENDING") print key "\tNOT_CHECKED\tPrior step stopped"; else print key "\t" stage[key] "\t" detail[key] }' "$out/stages.tsv" | sort > "$out/stages-final.tsv"
  for p in "$browser" "$app" "$fixture" "$wm"; do test -z "$p" || kill "$p" 2>/dev/null || true; done
}
trap cleanup EXIT
stage() { printf '%s\t%s\t%s\n' "$1" "$2" "$3" | tee -a "$out/stages.tsv"; }
blocked() { stage "$1" NOT_CHECKED "$2"; exit 1; }
for s in app_launch library_open browser_side_load menu_capture asset_verify restart offline_popup; do stage "$s" PENDING '-'; done
openbox >"$out/window-manager.log" 2>&1 & wm=$!
cd "$RUNNER_TEMP/swallow-candidate"
test "$(sed -n '1p' CANDIDATE.txt)" = "head: 561e5b266e6b9c9a0ac73aa8b4053b78c878d978"
test "$(sed -n '2p' CANDIDATE.txt)" = "base: 04af8cbf9730a6ff2e35b75c3d9c989eba635fb1"
tail -n +3 CANDIDATE.txt | sha256sum -c -
dpkg-deb -x Swallow_0.1.0_amd64.deb "$lab/app"
printf '{"name":"Swallow QA","version":1,"folders":[]}\n' > "$lab/library/metadata.json"
printf '{"tags":[],"groups":[]}\n' > "$lab/library/tags.json"
printf '{"folders":[]}\n' > "$lab/library/smart-folders.json"
cd "$lab/asset"
python3 - <<'PY'
from PIL import Image, ImageDraw
im = Image.new('RGB',(32,32),(9,207,177))
ImageDraw.Draw(im).rectangle((13,13,18,18), fill=(231,16,122))
im.save('synthetic.png')
open('page.html','w').write('<!doctype html><title>Swallow Fixture</title><body style="background:#293542"><img alt="fixture" style="margin:100px;width:32px;height:32px" src="/synthetic.png"></body>')
PY
python3 -u - <<'PY' >"$out/fixture.log" 2>&1 &
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
with ThreadingHTTPServer(("127.0.0.1", 0), SimpleHTTPRequestHandler) as s:
    with open(os.environ["LAB"]+"/port","w") as fp:
        fp.write(str(s.server_address[1]))
    s.serve_forever()
PY
fixture=$!
for i in $(seq 1 20); do test ! -s "$lab/port" || break; sleep .2; done
export PAGE_URL="http://127.0.0.1:$(cat "$lab/port")/page.html"
snap() { import -window root "$out/$1.png"; }
wait_window() { timeout 22 xdotool search --sync --onlyvisible --name "$1" | tail -1; }
locate_label() {
  local file="$1" label="$2"
  tesseract "$file" stdout -l jpn+eng --psm 11 tsv 2>/dev/null |
    python3 "$GITHUB_WORKSPACE/scripts/qa/swallow-smoke-ocr.py" "$label"
}
open_library() {
  local w coords x y
  w="$(wait_window '^Swallow$')" || return 1
  test -n "$w" || return 1
  xdotool windowactivate --sync "$w"
  sleep 2
  snap library-entry
  coords="$(locate_label "$out/library-entry.png" 'ライブラリを開く')" || return 1
  read -r x y <<<"$coords"
  xdotool mousemove "$x" "$y" click 1
  w="$(wait_window '^ライブラリを開く$')" || return 1
  test -n "$w" || return 1
  xdotool windowactivate --sync "$w" key ctrl+l
  sleep 1
  xdotool type --clearmodifiers "$lab/library/"
  xdotool key Return
  sleep 2
  snap library-picker
  # Stock GTK chooser sometimes needs a second Return after path navigation.
  if xdotool search --onlyvisible --name '^ライブラリを開く$' >/dev/null; then
    xdotool key Return
    sleep 2
  fi
  ! xdotool search --onlyvisible --name '^ライブラリを開く$' >/dev/null
}
"$lab/app/usr/bin/swallow" >"$out/app.log" 2>&1 & app=$!
w="$(wait_window '^Swallow$')" || blocked app_launch 'No visible Swallow window'
test -n "$w" || blocked app_launch 'No visible Swallow window'
stage app_launch PASS 'Native window seen from extracted candidate'
open_library || blocked library_open 'Could not identify/open stock GTK synthetic library picker'
stage library_open PASS 'Native chooser submitted; selected library to be confirmed by nonempty import'
node "$RUNNER_TEMP/browser-tools/browser.mjs" >"$out/browser.log" 2>&1 & browser=$!
for i in $(seq 1 30); do
  test ! -s "$lab/browser-ready" || break
  kill -0 "$browser" 2>/dev/null || blocked browser_side_load 'Stock browser startup or extension load failed; see browser.log'
  sleep 1
done
test -s "$lab/browser-ready" || blocked browser_side_load 'Expected extension service-worker identity / fixture image not reached'
stage browser_side_load PASS 'Expected installed extension ID and real fixture tab'
w="$(wait_window 'Swallow Fixture')" || blocked menu_capture 'Native Chrome fixture window not found'
xdotool windowactivate --sync "$w"
sleep 1
snap browser-fixture
coords="$(python3 - "$out/browser-fixture.png" <<'PY'
import sys
from PIL import Image
im=Image.open(sys.argv[1]).convert('RGB')
ps=[(i%im.width,i//im.width) for i,v in enumerate(im.getdata()) if v==(9,207,177)]
if not 980 <= len(ps) <= 1020: sys.exit(1)
xs,ys=zip(*ps)
if max(xs)-min(xs)!=31 or max(ys)-min(ys)!=31: sys.exit(1)
print((min(xs)+max(xs))//2,(min(ys)+max(ys))//2)
PY
)" || blocked menu_capture 'Fixture image not uniquely identifiable on desktop'
read -r x y <<<"$coords"
xdotool mousemove "$x" "$y" click 3
sleep 1
snap browser-menu
coords="$(locate_label "$out/browser-menu.png" 'Swallow に保存')" || blocked menu_capture 'Native menu label not uniquely identified; not clicked'
read -r x y <<<"$coords"
xdotool mousemove "$x" "$y" click 1
stage menu_capture PASS 'Clicked matching native menu label (verify resulting asset separately)'
for i in $(seq 1 30); do
  if find "$lab/library/images" -type f -name metadata.json | grep -q .; then break; fi
  sleep 1
done
if ! python3 - <<'PY' > "$out/saved-asset.json"
import json, os, pathlib, hashlib
lab=pathlib.Path(os.environ["LAB"])
entries=list((lab/"library"/"images").glob("*.info/metadata.json"))
assert len(entries)==1, entries
m=json.loads(entries[0].read_text())
assert m["url"]==os.environ["PAGE_URL"], m
assert m["folders"]==[], m
digest=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert any(digest(p)==digest(lab/"asset"/"synthetic.png") for p in entries[0].parent.glob("*.png")), "original bytes absent"
print(json.dumps({"item_json":m,"source_sha256":digest(lab/"asset"/"synthetic.png")}, ensure_ascii=False))
PY
then
  stage asset_verify FAIL 'Expected independent one-item metadata or source hash did not match'; exit 1
fi
stage asset_verify PASS 'One saved asset; exact source PAGE URL, root destination and PNG bytes verified'
xdotool windowactivate --sync "$(wait_window '^Swallow$')"
snap post-capture-desktop
stage restart NOT_CHECKED 'Not included in this smallest positive smoke'
stage offline_popup NOT_CHECKED 'Not included in this smallest positive smoke'
