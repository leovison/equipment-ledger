#!/usr/bin/env python3
"""Configure release signing for Expo prebuild output.

Reads keystore from env (KEYSTORE_BASE64) and patches app/build.gradle so the
release buildType uses the EAS-compatible keystore instead of the debug one.
Run inside client/ after `expo prebuild`.
"""
import base64
import os
import re
import sys

KEYS = ["KEYSTORE_BASE64", "KEYSTORE_PASSWORD", "KEYSTORE_ALIAS", "KEY_PASSWORD"]
for k in KEYS:
    if not os.environ.get(k):
        print(f"[signing] missing env {k}", file=sys.stderr)
        sys.exit(1)

# 1. write keystore file
ks_dir = os.path.join(os.getcwd(), "android", "app")
ks_path = os.path.join(ks_dir, "keystore.jks")
with open(ks_path, "wb") as f:
    f.write(base64.b64decode(os.environ["KEYSTORE_BASE64"]))
print(f"[signing] keystore written: {ks_path}")

# 2. patch build.gradle
gradle = os.path.join(ks_dir, "build.gradle")
with open(gradle, "r", encoding="utf-8") as f:
    src = f.read()

# 2a. add release signingConfig inside existing signingConfigs block
release_cfg = """    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
        release {
            storeFile file('keystore.jks')
            storePassword System.getenv('KEYSTORE_PASSWORD')
            keyAlias System.getenv('KEYSTORE_ALIAS')
            keyPassword System.getenv('KEY_PASSWORD')
        }
    }"""
old_cfg = """    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }"""
if old_cfg in src:
    src = src.replace(old_cfg, release_cfg, 1)
    print("[signing] signingConfigs.release added")
else:
    print("[signing] WARN: expected signingConfigs block not found", file=sys.stderr)

# 2b. point release buildType at the release signing config
# release block is uniquely followed by the Caution comment + shrinkResources
old_release_line = """            signingConfig signingConfigs.debug
            def enableShrinkResources"""
new_release_line = """            signingConfig signingConfigs.release
            def enableShrinkResources"""
if old_release_line in src:
    src = src.replace(old_release_line, new_release_line, 1)
    print("[signing] release buildType -> signingConfigs.release")
else:
    print("[signing] WARN: release signingConfig replacement failed", file=sys.stderr)

with open(gradle, "w", encoding="utf-8") as f:
    f.write(src)
print("[signing] build.gradle patched")
