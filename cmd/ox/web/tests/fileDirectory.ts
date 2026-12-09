// The stand-in resolves this directory by session ID, including for a worktree.
export const fileDirectory = {
  files: {
    "": [
      ["src", true],
      ["README.md", false],
      ["empty", true],
      ["missing", true],
    ],
    src: [
      ["rate #1.ts", false],
      ["second.ts", false],
    ],
    empty: [],
  },
  file_contents: {
    "README.md": "Root notes",
    "docs/README.md": "Linked notes",
    "src/rate #1.ts": "const firstRate = 1;\n",
    "src/second.ts": `const secondRate = 2;\n${"// Rate notes\n".repeat(100)}"Last rate note";\n`,
  },
  changes: { branch: "ox/alpha", files: [{ path: "src/rate #1.ts", status: "modified", added: 7, removed: 3 }] },
};
