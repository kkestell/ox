import { startServer, stateDirectory } from "./server";
import page from "./web/index.html";

const server = startServer({ state: stateDirectory(process.env), page });
console.log(`Ox running at ${server.url}`);
