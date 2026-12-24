import { startServer, stateDirectory } from "./server";
import page from "./web/index.html";

const server = startServer({ state: stateDirectory(process.env), page });
console.log(`Ur running at ${server.url}`);
