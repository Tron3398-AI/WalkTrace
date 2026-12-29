#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
sdkjar=${WALKTRACE_ANDROID_JAR:-$sdk/platforms/android-35/android.jar}
bt=${WALKTRACE_BUILD_TOOLS:-$sdk/build-tools/35.0.0}
: "${JAVA_HOME:?Set JAVA_HOME to JDK 17}"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
mkdir -p "$out/classes" "$out/assets" .local
npm run build
cp dist/index.html "$out/assets/"
"$JAVA_HOME/bin/javac" --release 11 -cp "$sdkjar" -d "$out/classes" android/src/app/walktrace/Main.java
"$JAVA_HOME/bin/jar" cf "$out/code.jar" -C "$out/classes" .
"$bt/d8" --lib "$sdkjar" --min-api 29 --output "$out" "$out/code.jar"
"$bt/aapt2" link -I "$sdkjar" --manifest android/AndroidManifest.xml -A "$out/assets" -o "$out/base.apk"
zip -qj "$out/base.apk" "$out/classes.dex"
"$bt/zipalign" -f 4 "$out/base.apk" "$out/aligned.apk"
if [ ! -f .local/debug.keystore ]
then
  "$JAVA_HOME/bin/keytool" -genkeypair -alias walktrace -keyalg RSA -keysize 2048 -validity 3650 -keystore .local/debug.keystore -storepass android -keypass android -dname "CN=WalkTrace Debug"
fi
"$bt/apksigner" sign --ks .local/debug.keystore --ks-pass pass:android --out dist/WalkTrace-debug.apk "$out/aligned.apk"
"$bt/apksigner" verify --verbose dist/WalkTrace-debug.apk
