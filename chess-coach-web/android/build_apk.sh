#!/bin/bash
# Builds dist/ChessCoach.apk. On Ubuntu/Debian first:
#   sudo apt install default-jdk-headless aapt apksigner zipalign dalvik-exchange libandroid-23-java
#   pip install cairosvg
# Every update must be signed with the same chesscoach.keystore (and chesscoach.password), otherwise Android refuses it.
set -e
cd "$(dirname "$0")"
JAR=/usr/lib/android-sdk/platforms/android-23/android.jar
OUT=build; rm -rf $OUT; mkdir -p $OUT/gen $OUT/classes ../dist

(cd .. && python3 build.py)
python3 - <<'PY'
import json, cairosvg
# The page: the same single file
open('assets/index.html', 'w', encoding='utf-8').write(open('../dist/Chess coach.html', encoding='utf-8').read())
# The icon: white knight on green
knight = json.load(open('../src/pieces.json'))['wN']
def icon(path, size, scale, bg):
    o = (100 - 100 * scale) / 2   # the piece drawing fills the whole canvas by itself
    back = '<rect width="100" height="100" rx="20" fill="#1f4a37"/>' if bg else ''
    svg = ('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100">%s'
           '<g transform="translate(%s %s) scale(%s)">%s</g></svg>' % (back, o, o, scale, knight))
    cairosvg.svg2png(bytestring=svg.encode(), write_to=path, output_width=size, output_height=size)
icon('res/drawable-nodpi/icon_foreground.png', 432, 0.52, False)
icon('res/mipmap-xxxhdpi/ic_launcher.png', 192, 0.8, True)
icon('res/mipmap-xhdpi/ic_launcher.png', 96, 0.8, True)
PY

aapt package -f -m -J $OUT/gen -M AndroidManifest.xml -S res -I $JAR
javac -nowarn -source 8 -target 8 -bootclasspath $JAR -d $OUT/classes $(find java $OUT/gen -name '*.java')
dalvik-exchange --dex --min-sdk-version=26 --output=$OUT/classes.dex $OUT/classes
aapt package -f -0 arsc -M AndroidManifest.xml -S res -A assets -I $JAR -F $OUT/raw.apk
(cd $OUT && aapt add raw.apk classes.dex)
zipalign -f -p 4 $OUT/raw.apk $OUT/aligned.apk

# The key and its password stay on your own computer, never put them in the repository
if [ ! -f chesscoach.keystore ]; then
  openssl rand -hex 16 > chesscoach.password
  keytool -genkeypair -keystore chesscoach.keystore -storepass:file chesscoach.password -alias chesscoach \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Chess coach"
fi
apksigner sign --ks chesscoach.keystore --ks-pass file:chesscoach.password --out ../dist/ChessCoach.apk $OUT/aligned.apk
rm -f ../dist/ChessCoach.apk.idsig
apksigner verify --verbose --min-sdk-version 26 ../dist/ChessCoach.apk
