#!/usr/bin/env python3
"""Check that macOS takes the next build of each installed program for the same program.

If it doesn't, each install notifies the user that "ox" can run in the background, and can keep Ox
from starting. Nothing else fails, which is how rewrites of the installer have lost this before.
"""

from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import install


def build(directory, version):
    """Build a stand-in for each program, signed by the linker alone as the real ones are."""
    directory.mkdir()
    for name in install.PROGRAMS:
        source = f"int main(void) {{ return {version}; }}"
        subprocess.run(
            ["cc", "-x", "c", "-", "-o", directory / name], input=source, text=True, check=True
        )
    return directory


@unittest.skipUnless(sys.platform == "darwin", "only macOS signs programs")
class InstallTests(unittest.TestCase):
    def setUp(self):
        if not install.has_certificate():
            self.skipTest("no Apple Development certificate")
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        self.bin = self.directory / "bin"

    def test_each_program_stays_the_same_to_macos_across_builds(self):
        installed = []
        for version in (1, 2):
            install.install(build(self.directory / str(version), version), self.bin)
            installed.append([install.requirement(self.bin / name) for name in install.PROGRAMS])
        self.assertEqual(*installed)
        self.assertEqual(len(set(installed[0])), len(install.PROGRAMS))

    def test_nothing_is_installed_unless_every_program_is_signed(self):
        sign = install.sign
        for unsigned in install.PROGRAMS:
            programs = build(self.directory / unsigned, 1)
            skip = lambda program: None if program.name == unsigned else sign(program)
            with mock.patch.object(install, "sign", skip):
                with self.assertRaisesRegex(SystemExit, f"signed {unsigned}$"):
                    install.install(programs, self.bin)
            self.assertFalse(self.bin.exists())

    def test_launchd_runs_only_what_is_installed(self):
        for label in install.SERVICES:
            self.assertIn(label.removeprefix("com.kkestell."), install.PROGRAMS)


if __name__ == "__main__":
    unittest.main()
