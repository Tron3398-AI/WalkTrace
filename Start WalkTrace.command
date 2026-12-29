#!/bin/zsh
set -e
cd -- "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
url=http://127.0.0.1:4199/
dashboard_running() {
  curl --silent --fail --max-time 2 "${url}route" | grep -q '"stage"'
}
if dashboard_running; then
  open "$url"
  exit 0
fi
if ! command -v node >/dev/null || ! node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" ; then
  echo 'WalkTrace needs Node.js version 22 or later.'
  exit 1
fi
if [[ ! -d node_modules/@techstark/opencv-js ]]; then npm ci; fi
if [[ ! -d phone/node_modules/expo-image-manipulator ]]; then npm ci --prefix phone; fi
if [[ "${1:-}" == "--expo" ]] && ! (cd phone && node node_modules/expo/bin/cli whoami >/dev/null 2>&1); then
  npm run login --prefix phone
fi
(
  for i in {1..50}; do
    if dashboard_running; then open "$url"; exit 0; fi
    sleep 1
  done
) &
echo 'Keep this terminal open during your walk. To stop sharing, press Control+C.'
if [[ "${1:-}" == "--expo" ]]; then
  exec npm run iphone
fi
exec npm run native
