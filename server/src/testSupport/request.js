import http from "node:http";
import supertest from "supertest";

// Drop-in replacement for `import request from "supertest"` in the server suites:
// `request(app).post(path).set(...).send(...)` works unchanged.
//
// WHY THIS EXISTS. Given an Express app, supertest wraps it in a fresh http.Server per
// request, calls `listen(0)` with NO host, and sends the request to
// `http://127.0.0.1:<port>`. A listen with no host binds the wildcard address (`::`). On
// macOS (BSD sockets, plus the SO_REUSEADDR that Node sets on every listener), a wildcard
// bind is allowed on a port that another process already holds on 127.0.0.1 specifically.
// The more specific binding wins, so the request goes to that other process instead of
// the app under test.
//
// The kernel rarely hands out such a port, but a developer machine usually has several
// loopback-only listeners in the ephemeral range (editor helpers, MCP servers, dev
// servers), and one suite run makes hundreds of requests. In a probe on 2026-12-14
// (listen(0), then GET 127.0.0.1:<port>), 1 in 5,000 wildcard listens collided. The stray
// reply was another program's `404 not found`. That is the intermittent 404 on a create
// POST in loadoutLists.test.js, and the same collision explains `Parse Error: Expected
// HTTP/` and response bodies of the wrong shape in the other suites. No route, test or
// shared data file was at fault, and vitest.config.js already runs the server files one at
// a time.
//
// THE FIX. Bind to 127.0.0.1, the address the request is sent to. A specific bind on a
// port that is already in use on that address fails rather than sharing it, so the kernel
// only hands out a free port. The same probe with a 127.0.0.1 bind produced 0 wrong
// responses out of 5,000.
//
// HOW. With a host, `listen` resolves the address asynchronously, but supertest reads
// `server.address()` synchronously while it builds the request. So each request gets its
// own server, bound here before the request is sent: the Test is built against a
// placeholder base URL, and `end()` (which `await`/`.then()` also go through) waits for
// the bind, points the request at the real port, and closes the server once the response
// arrives. That is the same one-server-per-request lifecycle supertest has without this.
const PLACEHOLDER = "http://127.0.0.1";

export default function request(app) {
  const obj = {};
  for (const method of http.METHODS.map((m) => m.toLowerCase())) {
    obj[method] = (path) => {
      const server = http.createServer(app);
      const test = supertest(PLACEHOLDER)[method](path);
      const end = test.end.bind(test);
      test.end = (fn = () => {}) => {
        server.once("error", (err) => fn(err));
        server.listen(0, "127.0.0.1", () => {
          test.url = `${PLACEHOLDER}:${server.address().port}${path}`;
          end((err, res) => server.close(() => fn(err, res)));
        });
        return test;
      };
      return test;
    };
  }
  obj.del = obj.delete;
  return obj;
}
