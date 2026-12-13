export const fileDirectory = {
  files: {
    "": [
      ["empty", true],
      ["missing", true],
    ],
  },
  file_contents: {
    "README.md": "Root notes",
    "docs/README.md": "Linked notes",
    "src/rate #1.ts": "const firstRate = 1;\n",
    "src/second.ts": `const secondRate = 2;\n${"// Rate notes\n".repeat(100)}"Last rate note";\n`,
  },
  changes: { branch: "ox/alpha", files: [{ path: "src/rate #1.ts", status: "modified", added: 1, removed: 3 }] },
};
