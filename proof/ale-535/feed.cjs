// node feed.cjs DIR PORT: serves DIR/current.json as /release.json and DIR's files by name. Logs every request.
const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
const [dir, port] = process.argv.slice(2);
http.createServer((req, res) => {
  const name = req.url === "/release.json" ? "current.json" : path.basename(req.url);
  const file = path.join(dir, name);
  let version = "";
  if (name === "current.json") try { version = " (version " + JSON.parse(fs.readFileSync(file, "utf8")).version + ")"; } catch {}
  let who = "";
  try { who = require("node:child_process").execSync(`lsof -nP -iTCP@127.0.0.1:${req.socket.remotePort} -sTCP:ESTABLISHED -Fpc`, { encoding: "utf8" }).split("\n").filter((l) => /^[pc]/.test(l)).join(" "); } catch {}
  console.log(`${new Date().toISOString()} feed: GET ${req.url}${version} from ${who}`);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-length": fs.statSync(file).size });
  fs.createReadStream(file).pipe(res);
}).listen(Number(port), "127.0.0.1");
