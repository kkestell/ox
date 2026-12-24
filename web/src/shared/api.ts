/** Where the page reaches urd: one WebSocket per urd connection, one JSON line per frame. */
export const socketPath = "/api/ws";

/**
 * Resolves the folder whose absolute path is posted here to its real path, as
 * urd names a session's directory, or answers with why it cannot be one.
 */
export const folderPath = "/api/folder";

/** Has the file of each image of a message or a tool call, at its ID. */
export const imagePath = "/api/image";

/**
 * Answers with the `Sharing` as it is. An address posted here replaces the one
 * shared, and an empty body stops sharing.
 */
export const sharingPath = "/api/sharing";

/** A network this computer is on. */
export type Network = {
  /** This computer's address there. */
  address: string;
  vpn: boolean;
};

/** Where the user's other devices can open the page. */
export type Sharing = {
  /** The address the user chose, or null for none. */
  address: string | null;
  /** The page there, or null while this computer does not have the address. */
  url: string | null;
  networks: readonly Network[];
};
