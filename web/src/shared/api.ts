/** Where the page reaches urd: one WebSocket per urd connection, one JSON line per frame. */
export const socketPath = "/api/ws";

/**
 * Resolves the folder whose absolute path is posted here to its real path, as
 * urd names a session's directory, or answers with why it cannot be one.
 */
export const folderPath = "/api/folder";

/** Has the file of each image of a message, at its ID. */
export const imagePath = "/api/image";
