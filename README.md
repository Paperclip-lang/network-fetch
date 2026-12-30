# network-fetch

`@network/fetch` is an experimental Paperclip package for HTTP and HTTPS. It uses Paper's `std:http`, `std:json`, `std:bytes` and `std:io` modules.

## Install with Paperclip

Run `paperclip add @network/fetch` in your project. A Paper compiler with [package resolution](https://github.com/nedobylskiy/paper-compiler/commit/74d37a4ee2633c76bc5aa522bcf6cb52de6b3034) finds the installed package in `paper_modules/`. To use the synchronous API on the Paper `v0.1.0` release, import from `./paper_modules/@network/fetch/src/fetch`. When running the examples in this repository, imports are relative to the checkout.

```typescript
import { fetch } from "@network/fetch";
import { JSON } from "std:json";

function main(): void {
    const response = fetch("https://registry.npmjs.org/is-number/latest");
    if (response.ok) {
        const document = response.json();
        if (document.ok) print(JSON.asString(JSON.get(document.value, "version")));
        else print(document.message);
    } else if (response.error.length > 0) {
        print(response.error);
    } else {
        print(response.status);
    }
}
```

- `fetch(url)` sends a buffered GET. `fetchWith(url, init)` takes `new RequestInit(method, body, headers)`, where headers are lines such as `"Content-Type: application/json"`.
- `Response` exposes `status`, `ok` and `error` along with `text()`, `bytes()`, `json()` and `header(name)`. The `ok` flag is true for 2xx responses. A redirect comes back as a 3xx response with a `Location` header. The `json()` method returns a `JsonParseResult` with parse diagnostics on malformed input.
- `fetchStream(url)` and `fetchStreamWith(url, headers)` return a `HttpStreamResponse`. Check its status and error before passing its `body` to `await pipe(response.body, io.openWrite(path))` in an async function. The transfer uses bounded chunks.
- Request setup and buffered calls are synchronous, matching `std:http`. A reported HTTP or TLS setup error uses `status == 0` and the error string. Native socket I/O failures follow the compiler runtime's diagnostic behavior.

Run the [JSON example](examples/fetch-json.paper) with `paper run examples/fetch-json.paper -- https://registry.npmjs.org/is-number/latest`.

## Async client

Import `fetchAsync`, `fetchWithAsync`, `fetchStreamAsync` and `fetchStreamWithAsync` from `@network/fetch/async`. This entry point requires a Paper compiler with `std:http.getAsync`, `requestAsync` and `getStreamAsync`. The synchronous entry point also works on the Paper 0.1.0 release.

```typescript
import { fetchStreamAsync } from "@network/fetch/async";
import { io, pipe } from "std:io";

async function main(): void {
    const response = await fetchStreamAsync("https://example.org/archive.tgz");
    if (response.status == 200 && response.error.length == 0) {
        const output = io.openWrite("archive.tgz");
        const downloaded = await pipe(response.body, output);
        print(downloaded);
    }
}
```

The async calls run network I/O on a worker. For a streamed response, awaiting the request gives you its headers and body stream. Use `await pipe(...)` to transfer the body on a worker as well. Async wrappers take ownership of their managed arguments. Pass string literals directly, or use `move` or `copy` for existing variables.

## Paperclip manifest

[`paperclip.json`](paperclip.json) is a draft package format. Version ranges use SemVer. The current compiler reads the Paper source directly.

| Field | Role |
| --- | --- |
| `manifestVersion` | Version of the Paperclip manifest format |
| `name`, `version`, `description`, `keywords` | Package identity and discoverability |
| `repository`, `homepage`, `bugs` | Links to code, documentation and issues |
| `main`, `exports` | Default Paper file and public import paths |
| `files` | Files to include in a package, alongside its manifest |
| `engines.paper` | Supported versions of the Paper compiler |
| `dependencies`, `devDependencies` | Packages required by consumers or during development |
| `peerDependencies` | Compatible package versions provided by the consuming project |
| `optionalDependencies` | Dependencies whose installation is optional |
| `scripts` | Named project commands |

## Tests

Use Node.js 20+ and a Paper compiler with async HTTP for the full suite. By default the tests use a sibling `paper-compiler` checkout. Set `PAPER_CLI` to select another compiler. Use `PAPER_FETCH_SYNC_ONLY=1` to run the synchronous tests against the [Paper 0.1.0 release](https://github.com/nedobylskiy/paper-compiler/releases/tag/v0.1.0).

```sh
PAPER_CLI=/path/to/paper/bin/paper.mjs node --test tests/fetch.test.mjs
```

The tests use a loopback HTTP server to verify metadata, POST requests, redirects, JSON diagnostics and byte-for-byte streaming into a file.

## License

This package is licensed under the [Apache License 2.0](LICENSE).
