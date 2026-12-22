import { startServer, urdSocket } from "./server";
import page from "./web/index.html";

const urd = urdSocket(process.env);
const server = startServer({ urd, page });
console.log(`Ur running at ${server.url}, with urd at ${urd}`);
