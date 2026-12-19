#!/usr/bin/env python3
"""Build Ox in Release and install it on a paired iPhone."""

import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile

APPLE = Path(__file__).resolve().parents[2] / "apple"
BUILD = APPLE / "build" / "iphone"
APP = BUILD / "Build" / "Products" / "Release-iphoneos" / "Ox.app"


def paired_iphones():
    with tempfile.NamedTemporaryFile(suffix=".json") as output:
        subprocess.run(
            ["xcrun", "devicectl", "list", "devices", "--json-output", output.name],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        devices = json.load(output)["result"]["devices"]
    return [
        device
        for device in devices
        if device["hardwareProperties"].get("reality") == "physical"
        and device["hardwareProperties"].get("deviceType") == "iPhone"
        and device["connectionProperties"].get("pairingState") == "paired"
    ]


def choose_iphone():
    iphones = paired_iphones()
    if len(iphones) == 1:
        return iphones[0]["hardwareProperties"]["udid"]
    if not iphones:
        sys.exit("no paired iPhone found; connect one and trust this Mac")
    names = "\n".join(
        f"  {phone['hardwareProperties']['udid']}  {phone['deviceProperties']['name']}"
        for phone in iphones
    )
    sys.exit(f"several iPhones are paired; pass IPHONE=<udid>:\n{names}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("udid", nargs="?", help="the iPhone's UDID")
    udid = parser.parse_args().udid or choose_iphone()

    subprocess.run(
        [
            "xcodebuild",
            "-project", APPLE / "Ox.xcodeproj",
            "-scheme", "Ox",
            "-configuration", "Release",
            "-destination", f"platform=iOS,id={udid}",
            "-derivedDataPath", BUILD,
            "-allowProvisioningUpdates",
            "-quiet",
            "build",
        ],
        check=True,
    )
    subprocess.run(
        ["xcrun", "devicectl", "device", "install", "app", "--device", udid, APP],
        check=True,
    )


if __name__ == "__main__":
    main()
