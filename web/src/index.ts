import { startServer, urdSocket } from "./server";
import page from "./web/index.html";

const urd = urdSocket(process.env);
const server = startServer({ urd, page });
console.log(`Ur running at ${server.url}, with urd at ${urd}`);

// Another name or address of this computer to serve the page at, as on a VPN.
const hostname = process.env["UR_WEB_HOST"];
if (hostname) {
  const { url } = startServer({ urd, page, hostname, port: server.port });
  console.log(`Also at ${url}, for whoever can reach it`);
}
