import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

export function createTournamentSource({
  filename = path.resolve("tournament.json"),
  token = process.env.API_TOKEN || "",
} = {}) {
  const read = () => {
    const bytes = fs.readFileSync(filename);
    if (bytes.length > 8 * 1024 ** 2)
      throw new Error("Tournament file exceeds 8 MiB");
    const value = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
    if (
      value.format !== "fluent-tournament-data" ||
      value.version !== 1 ||
      typeof value.tournamentId !== "string"
    )
      throw new Error("Invalid tournament file");
    return value;
  };
  return http.createServer(async (req, res) => {
    const send = (status, value) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(value));
    };
    try {
      if (token && req.headers.authorization !== "Bearer " + token)
        return send(401, { error: "Unauthorized" });
      const url = new URL(req.url, "http://localhost"),
        route = /^\/api\/tournaments\/([^/]+)(\/selection)?$/.exec(
          url.pathname,
        );
      if (!route) return send(404, { error: "Not found" });
      const tournament = read();
      if (decodeURIComponent(route[1]) !== tournament.tournamentId)
        return send(404, { error: "Tournament not found" });
      if (req.method === "GET" && !route[2]) return send(200, tournament);
      if (req.method !== "POST" || !route[2])
        return send(405, { error: "Method not allowed" });
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) {
          send(413, { error: "Request too large" });
          req.resume();
          return;
        }
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input) ||
        Object.keys(input).some(
          (key) => !["broadcastMatchId", "nextMatchId"].includes(key),
        )
      )
        return send(400, {
          error: "Expected broadcastMatchId and/or nextMatchId",
        });
      for (const key of ["broadcastMatchId", "nextMatchId"])
        if (Object.hasOwn(input, key)) {
          if (
            typeof input[key] !== "string" ||
            (input[key] &&
              !(tournament.matches || []).some(
                (match) => match.id === input[key],
              ))
          )
            return send(400, { error: "Unknown match ID" });
          tournament[key] = input[key];
        }
      tournament.updatedAt = new Date().toISOString();
      const temporary = filename + "." + randomUUID() + ".tmp";
      try {
        fs.writeFileSync(
          temporary,
          JSON.stringify(tournament, null, 2) + "\n",
          { flag: "wx", mode: 0o600 },
        );
        fs.renameSync(temporary, filename);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
      send(200, {
        ok: true,
        tournamentId: tournament.tournamentId,
        broadcastMatchId: tournament.broadcastMatchId || "",
        nextMatchId: tournament.nextMatchId || "",
      });
    } catch {
      if (!res.headersSent)
        send(400, {
          error: "Unable to read the tournament or invalid request JSON",
        });
    }
  });
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const server = createTournamentSource({
    filename: path.resolve(process.env.TOURNAMENT_FILE || "tournament.json"),
  });
  const port = Number(process.env.PORT || 32212),
    host = process.env.HOST || "127.0.0.1";
  server.listen(port, host, () =>
    console.log(`Tournament source listening on http://${host}:${port}`),
  );
}
