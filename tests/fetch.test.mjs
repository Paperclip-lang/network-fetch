import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const compiler = resolve(process.env.PAPER_CLI ?? join(root, "../paper-compiler/bin/paper.mjs"));
const execute = promisify(execFile);
const manifest = JSON.parse(await readFile(join(root, "paperclip.json"), "utf8"));

async function fixture(t, handler) {
  const temp = await mkdtemp(join(tmpdir(), "paperclip-fetch-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  await cp(join(root, "src"), join(temp, "src"), { recursive: true });
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const url = "http://127.0.0.1:" + server.address().port;
  return { temp, url };
}

async function paper(temp, source) {
  const program = join(temp, "main.paper");
  const entry = manifest.exports["."].replace(/\.paper$/, "");
  await writeFile(program, source.replaceAll("./src/fetch", entry));
  const { stdout } = await execute(process.execPath, [compiler, "run", program], {
    cwd: temp,
    encoding: "utf8",
    timeout: 40_000,
  });
  return stdout.replaceAll("\r\n", "\n");
}

test("fetch exposes HTTP status, headers, text, bytes and JSON diagnostics", async t => {
  const { temp, url } = await fixture(t, (request, response) => {
    if (request.url === "/metadata") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end('{"version":"1.0.0"}');
    } else if (request.url === "/redirect") {
      response.writeHead(302, { Location: "/metadata" }).end();
    } else {
      response.writeHead(404).end("not found");
    }
  });
  const output = await paper(temp, `
    import { fetch, Response } from "./src/fetch";
    import { JSON } from "std:json";

    function main(): void {
      const response: Response = fetch("${url}/metadata");
      print(response.ok);
      print(response.status);
      print(response.header("content-type"));
      print(response.text());
      const parsed = response.json();
      print(parsed.ok);
      print(JSON.asString(JSON.get(parsed.value, "version")));
      const bytes = response.bytes();
      print(bytes[0] as i32);

      const missing = fetch("${url}/missing");
      print(missing.ok);
      print(missing.status);
      print(missing.error.length);
      const invalid = missing.json();
      print(invalid.ok);
      print(invalid.message.length > 0);

      const redirect = fetch("${url}/redirect");
      print(redirect.status);
      print(redirect.header("location"));

      const invalidUrl = fetch("ftp://unused.invalid");
      print(invalidUrl.status);
      print(invalidUrl.error.length > 0);
    }
  `);
  assert.equal(output, 'true\n200\napplication/json\n{"version":"1.0.0"}\ntrue\n1.0.0\n123\nfalse\n404\n0\nfalse\ntrue\n302\n/metadata\n0\ntrue\n');
});

test("fetchWith sends method, data and headers, and stream responses pipe binary bytes to disk", async t => {
  const data = Buffer.alloc(250_123);
  for (let i = 0; i < data.length; i++) data[i] = (i ^ (i >>> 8)) & 255;
  const observed = [];
  const { temp, url } = await fixture(t, (request, response) => {
    observed.push([request.method, request.url, request.headers["x-client"]]);
    if (request.method === "POST") {
      const chunks = [];
      request.on("data", chunk => chunks.push(chunk));
      request.on("end", () => {
        response.writeHead(201, { "X-Result": "echo" });
        response.end(Buffer.concat(chunks));
      });
    } else {
      response.writeHead(200, { "Content-Type": "application/octet-stream" });
      response.write(data.subarray(0, 1000));
      response.end(data.subarray(1000));
    }
  });
  const output = await paper(temp, String.raw`
    import { fetchWith, RequestInit, fetchStream, fetchStreamWith } from "./src/fetch";
    import { io, pipe } from "std:io";

    async function main(): void {
      const init = new RequestInit("POST", "a\0b", ["X-Client: Paperclip"]);
      const result = fetchWith("${url}/echo", init);
      print(result.status);
      print(result.header("x-result"));
      const preserved = result.bytes();
      print(preserved.length);
      print(preserved[1] as i32);

      const streamed = fetchStreamWith("${url}/download", ["X-Client: stream"]);
      print(streamed.status);
      print(streamed.error.length);
      const target = io.openWrite("download.bin");
      const received = await pipe(streamed.body, target, 4093);
      print(received);

      const plain = fetchStream("${url}/download");
      const memory = io.memory();
      const counted = await pipe(plain.body, memory);
      print(counted);
    }
  `);
  assert.equal(output, `201\necho\n3\n0\n200\n0\n${data.length}\n${data.length}\n`);
  assert.deepEqual(await readFile(join(temp, "download.bin")), data);
  assert.deepEqual(observed, [
    ["POST", "/echo", "Paperclip"],
    ["GET", "/download", "stream"],
    ["GET", "/download", undefined],
  ]);
});

test("async fetch makes progress while a request is waiting and can pipe its response",
  { skip: process.env.PAPER_FETCH_SYNC_ONLY === "1" }, async t => {
  let pending;
  let receivedPost;
  let streamed = false;
  function release() {
    if (pending && streamed) pending.end("unblocked");
  }
  const { temp, url } = await fixture(t, (request, response) => {
    if (request.url === "/pending") {
      pending = response;
      release();
    } else if (request.url === "/post") {
      const chunks = [];
      request.on("data", chunk => chunks.push(chunk));
      request.on("end", () => {
        receivedPost = Buffer.concat(chunks).toString();
        response.writeHead(201).end(receivedPost);
      });
    } else {
      streamed = true;
      assert.equal(request.headers["x-client"], "async");
      response.end("streamed");
      release();
    }
  });

  const output = await paper(temp, `
    import { fetchAsync, fetchWithAsync, fetchStreamWithAsync } from "./src/async";
    import { RequestInit } from "./src/fetch";
    import { io, pipe } from "std:io";
    import { bytes } from "std:bytes";

    async function main(): void {
      const pending = fetchAsync("${url}/pending");
      const init = new RequestInit("POST", "payload", []);
      const posted = await fetchWithAsync("${url}/post", move init);
      print(posted.status);
      print(posted.text());
      const download = await fetchStreamWithAsync("${url}/download", ["X-Client: async"]);
      const output = io.memory();
      const received = await pipe(download.body, output);
      print(received);
      print(bytes.toString(output.read()));
      const result = await pending;
      print(result.text());
    }
  `);
  assert.equal(receivedPost, "payload");
  assert.equal(output, "201\npayload\n8\nstreamed\nunblocked\n");
});
