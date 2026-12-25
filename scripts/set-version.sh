#!/usr/bin/env bash
# Sets the app version everywhere it is declared, so a release is one command:
#
#   scripts/set-version.sh 0.3.0
#
# Files touched:
#   internal/services/system.go      AppVersion (Settings → About, User-Agent, events.log)
#   frontend/package.json             npm package version
#   build/config.yml                  Wails app info version
#   build/darwin/Info.plist           CFBundleVersion + CFBundleShortVersionString
#   build/darwin/Info.dev.plist       the same two keys
#   build/windows/info.json           file_version + ProductVersion
#   build/linux/nfpm/nfpm.yaml        deb/rpm package version
set -euo pipefail
cd "$(dirname "$0")/.."

V="${1:?usage: set-version.sh X.Y.Z}"
if ! printf '%s' "$V" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'; then
  echo "error: '$V' is not a X.Y.Z version" >&2
  exit 1
fi
# The version goes into perl as an environment variable, never spliced into the program text.
export APP_VERSION="$V"

# Go: const AppVersion = "x.y.z"
perl -pi -e 's/(const AppVersion = ")[^"]*(")/${1}$ENV{APP_VERSION}${2}/' internal/services/system.go
# frontend/package.json: only its first "version" key
perl -0pi -e 's/"version": "[^"]*"/"version": "$ENV{APP_VERSION}"/ if !defined $seen; $seen = 1' frontend/package.json
# build/config.yml: the 2-space-indented info.version (the file's own "version: '3'" stays)
perl -pi -e 's/^(  version: )"[^"]*"/${1}"$ENV{APP_VERSION}"/' build/config.yml
# macOS plists: the two bundle-version keys, whichever value they hold now
for plist in build/darwin/Info.plist build/darwin/Info.dev.plist; do
  perl -0pi -e 's{(CFBundle(?:Version|ShortVersionString)</key>\s*<string>)[^<]*(</string>)}{${1}$ENV{APP_VERSION}${2}}g' "$plist"
done
# Windows: file_version + ProductVersion
perl -pi -e 's/("(?:file_version|ProductVersion)": )"[^"]*"/${1}"$ENV{APP_VERSION}"/g' build/windows/info.json
# Linux packages
perl -pi -e 's/^(version: )"[^"]*"/${1}"$ENV{APP_VERSION}"/' build/linux/nfpm/nfpm.yaml

# Verify: every declaration must now read the new version.
fail=0
check() { # check <file> <extended regex that must match>
  if ! grep -Eq "$2" "$1"; then
    echo "MISMATCH: $1 does not contain $2" >&2
    fail=1
  fi
}
check internal/services/system.go "const AppVersion = \"$V\""
check frontend/package.json       "\"version\": \"$V\""
check build/config.yml            "^  version: \"$V\""
check build/darwin/Info.plist     "<string>$V</string>"
check build/darwin/Info.dev.plist "<string>$V</string>"
check build/windows/info.json     "\"file_version\": \"$V\""
check build/windows/info.json     "\"ProductVersion\": \"$V\""
check build/linux/nfpm/nfpm.yaml  "^version: \"$V\""
# The plists hold two version keys each; make sure both were rewritten.
for plist in build/darwin/Info.plist build/darwin/Info.dev.plist; do
  n=$(grep -c "<string>$V</string>" "$plist")
  if [ "$n" != 2 ]; then
    echo "MISMATCH: $plist has $n occurrences of $V, expected 2" >&2
    fail=1
  fi
done
if [ "$fail" != 0 ]; then
  echo "version set to $V but some file did not update; check it by hand" >&2
  exit 1
fi

echo "version set to $V in all 7 places"