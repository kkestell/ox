#!/usr/bin/env python3
"""Build the app in Release and install it on the paired iPhone."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile

APPLE = Path(__file__).resolve().parents[1] / "apple"
BUILD = APPLE / "build"


def paired_iphones():
    with tempfile.NamedTemporaryFile(suffix=".json") as output:
        subprocess.run(
            ["xcrun", "devicectl", "list", "devices", "--json-output", output.name],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        devices = json.load(output)["result"]["devices"]
    return [
        device["hardwareProperties"]["udid"]
        for device in devices
        if device["hardwareProperties"].get("reality") == "physical"
        and device["hardwareProperties"].get("deviceType") == "iPhone"
        and device["connectionProperties"].get("pairingState") == "paired"
    ]


def main():
    iphones = paired_iphones()
    if len(iphones) != 1:
        sys.exit(f"expected one iPhone paired with this Mac, not {len(iphones)}")
    udid = iphones[0]
    subprocess.run(
        [
            "xcodebuild",
            "-project", APPLE / "Ur.xcodeproj",
            "-scheme", "Ur",
            "-configuration", "Release",
            "-destination", f"platform=iOS,id={udid}",
            "-derivedDataPath", BUILD,
            "-allowProvisioningUpdates",
            "-quiet",
            "build",
        ],
        check=True,
    )
    app = BUILD / "Build" / "Products" / "Release-iphoneos" / "Ur.app"
    subprocess.run(
        ["xcrun", "devicectl", "device", "install", "app", "--device", udid, app],
        check=True,
    )


if __name__ == "__main__":
    main()
