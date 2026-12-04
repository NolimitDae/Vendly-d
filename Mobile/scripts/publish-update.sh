#!/usr/bin/env bash
# Publishes one over-the-air update to every installed app at once, so iPhone and iPad builds, test app
# and App Store app all get the same code:
#   App Store / TestFlight 1.2.1 (production), and while older apps are still around,
#   1.2.0 (production) and the 1.2.0 test app (preview).
# app.json's version is swapped for the 1.2.0 publishes and always put back, even if one fails.
# Usage: scripts/publish-update.sh "What changed"
set -euo pipefail
cd "$(dirname "$0")/.."
MESSAGE="${1:?Say what changed, e.g. scripts/publish-update.sh \"Fix the booking button\"}"
CURRENT=$(node -p "require('./app.json').expo.version")
# runtimes still on devices besides the current one (drop one once no device uses it: eas update:insights)
OLDER=("1.2.0")

restore() { node -e "const f='app.json',j=require('./'+f);j.expo.version='$CURRENT';require('fs').writeFileSync(f,JSON.stringify(j,null,2)+'\n')"; }
trap restore EXIT

publish() { npx eas-cli@latest update --channel "$1" --platform ios --environment "$2" --message "$MESSAGE" --non-interactive; }

echo "== $CURRENT: App Store / TestFlight"
publish production production
for v in "${OLDER[@]}"; do
  node -e "const f='app.json',j=require('./'+f);j.expo.version='$v';require('fs').writeFileSync(f,JSON.stringify(j,null,2)+'\n')"
  echo "== $v: App Store / TestFlight"
  publish production production
  echo "== $v: test app"
  publish preview development
done
restore
echo "Published to $CURRENT and ${OLDER[*]}."
