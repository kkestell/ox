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
  changes: { branch: "ox/alpha", files: [{ path: "src/rate #1.ts", status: "modified", added: 7, removed: 3 }] },
};
