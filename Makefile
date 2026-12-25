# Task runner for the macOS build, like npm scripts or Maven goals: a bare `make`
# runs the whole chain, or run a single phase by name. Dependencies wire the
# phases together (dmg → app → go → frontend → bindings), Maven-style.
#
#   make            the full build into bin/: bindings → frontend → go → app → dmg
#   make bindings   regenerate the Wails TypeScript bindings from the Go services
#   make frontend   Angular production build into frontend/dist
#   make go         compile the Go binary into bin/sing-box-client
#   make app        bundle bin/sing-box-client.app and ad-hoc sign it
#   make dmg        package bin/sing-box-client.dmg
#   make clean      remove bin/ and frontend/dist
#   make help       show this list
#
# Variables: GOARCH=arm64|amd64 (default: this Mac's), NODE_BIN=/path/to/node.

SHELL := /bin/bash
APP := sing-box-client
BIN := bin
MIN_MACOS := 12.0
GO_BUILD_FLAGS := -tags production -trimpath -buildvcs=false -ldflags="-w -s"

# A Node new enough for the Angular build (the shell default may be older):
# NODE_BIN, Homebrew, nvm versions (any, newest first), then whatever is on PATH.
NODE := $(shell for cand in "$$NODE_BIN" /opt/homebrew/bin/node $$(ls -d $$HOME/.nvm/versions/node/*/bin/node 2>/dev/null | sort -Vr) $$(command -v node); do \
	[ -x "$$cand" ] || continue; \
	if [ "$$($$cand -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 24 ]; then echo "$$cand"; break; fi; \
	done)

WAILS := $(shell command -v wails3 2>/dev/null || echo $$HOME/go/bin/wails3)

.PHONY: all bindings frontend go app dmg clean set-version help
.DEFAULT_GOAL := all

all: dmg

bindings:
	$(WAILS) generate bindings -ts

frontend: bindings
	@[ -n "$(NODE)" ] || { echo "error: no Node.js 22+ found (set NODE_BIN=/path/to/node)" >&2; exit 1; }
	@[ -d frontend/node_modules ] || (cd frontend && PATH="$(patsubst %/,%,$(dir $(NODE))):$$PATH" npm install)
	cd frontend && PATH="$(patsubst %/,%,$(dir $(NODE))):$$PATH" npm run build

go: frontend
	CGO_ENABLED=1 GOOS=darwin GOARCH=$(or $(GOARCH),$(shell uname -m)) \
	CGO_CFLAGS="-mmacosx-version-min=$(MIN_MACOS)" CGO_LDFLAGS="-mmacosx-version-min=$(MIN_MACOS)" \
	MACOSX_DEPLOYMENT_TARGET=$(MIN_MACOS) \
	go build $(GO_BUILD_FLAGS) -o $(BIN)/$(APP)

app: go
	rm -rf $(BIN)/$(APP).app
	mkdir -p $(BIN)/$(APP).app/Contents/MacOS $(BIN)/$(APP).app/Contents/Resources
	cp build/darwin/icons.icns $(BIN)/$(APP).app/Contents/Resources/
	@[ ! -f build/darwin/Assets.car ] || cp build/darwin/Assets.car $(BIN)/$(APP).app/Contents/Resources/
	cp $(BIN)/$(APP) $(BIN)/$(APP).app/Contents/MacOS/
	cp build/darwin/Info.plist $(BIN)/$(APP).app/Contents/
	xattr -cr $(BIN)/$(APP).app
	codesign --force --deep --sign - $(BIN)/$(APP).app
	codesign --verify --deep --strict $(BIN)/$(APP).app

dmg: app
	@[ -x "$(WAILS)" ] || { echo "error: the .dmg step needs the Wails CLI (go install github.com/wailsapp/wails/v3/cmd/wails3@latest)" >&2; exit 1; }
	$(WAILS) tool package --format dmg --name $(APP) --out $(BIN) \
		--background build/darwin/dmg-background.png \
		--volume-icon build/darwin/icons.icns \
		--file-icon build/darwin/icons.icns \
		--window-width 540 --window-height 380

clean:
	rm -rf $(BIN) frontend/dist

set-version:
	@[ -n "$(V)" ] || { echo "usage: make set-version V=X.Y.Z" >&2; exit 1; }
	./scripts/set-version.sh "$(V)"

help:
	@awk '/^\#/{sub(/^\# ?/,"");print;next} {exit}' Makefile