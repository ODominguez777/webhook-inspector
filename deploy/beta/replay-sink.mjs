import { createServer } from "node:http";

createServer((request, response) => {
    // Drain the body to acknowledge delivery without persisting the payload or headers.
    request.resume();
    request.on("end", () => response.writeHead(204).end());
}).listen(8080, "0.0.0.0");
