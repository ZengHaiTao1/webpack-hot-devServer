# webpack-hot-devserver

GitHub repo: <https://github.com/ZengHaiTao1/webpack-hot-devServer>  
中文说明: [README.md](./README.md)

Lightweight helper that lets you change proxy config at runtime without restarting servers. Works with webpack-dev-server and Express.

## Features

- ✅ **Hot-reload config**: watches and reloads `proxy.config.js`
- ✅ **Upward config discovery**: finds the top-most `proxy.config.js` from current working directory
- ✅ **Middleware cache**: caches proxy middleware per prefix to avoid recreation
- ✅ **Logging & debugging**: colored logs showing original vs proxied paths
- ✅ **HMR friendly**: skips HMR requests (`sockjs-node`, `.hot-update.`, `/__webpack_hmr`)
- ✅ **WebSocket support**: proxies only when matched; otherwise lets dev server handle

## Install

```bash
npm install webpack-hot-devserver
```

## Quick Start

1. Create `proxy.config.js` (can live in project root or any ancestor directory):

```javascript
module.exports = {
  "/api": {
    target: "http://localhost:3000",
    changeOrigin: true,
    ws: true,
    secure: false,
    pathRewrite: { "^/api": "" },
  },
  "/upload": {
    target: "http://localhost:4000",
    changeOrigin: true,
    pathRewrite: { "^/upload": "/files" },
  },
};
```

2. Use with webpack-dev-server

```javascript
const webpack = require("webpack");
const WebpackDevServer = require("webpack-dev-server");
const ProxyUtil = require("webpack-hot-devserver");
const config = require("./webpack.config.js");

const compiler = webpack(config);
const proxyUtil = new ProxyUtil();

const server = new WebpackDevServer(
  {
    // Vue CLI 4.5
    before(app) {
      app.use(proxyUtil.createDynamicProxyMiddleware());
    },
    // Vue CLI 5 / native
    onBeforeSetupMiddleware({ app }) {
      app.use(proxyUtil.createDynamicProxyMiddleware());
    },
  },
  compiler
);

server.startCallback(() => console.log("Dev server started"));
```

3. Use with Express

```javascript
const express = require("express");
const ProxyUtil = require("webpack-hot-devserver");

const app = express();
const proxyUtil = new ProxyUtil();

app.use(proxyUtil.createDynamicProxyMiddleware());

app.get("/", (req, res) => res.send("Hello World"));

app.listen(8080, () => {
  console.log("Server running at http://localhost:8080");
});
```

## API

- `new ProxyUtil()`
  - Automatically looks upward for the highest-level `proxy.config.js` from `process.cwd()`
  - Loads config and starts watching on creation
- `proxyUtil.getConfig()`
  - Returns the current in-memory proxy config
- `proxyUtil.createDynamicProxyMiddleware()`
  - Express / webpack-dev-server middleware
  - Lazily creates and caches proxy middleware per matched prefix

> Note: The current version no longer accepts constructor options (e.g., `configPath`, `enableLog`); config path is resolved internally.

## Config options

| Option         | Type     | Default | Description                                          |
| -------------- | -------- | ------- | ---------------------------------------------------- |
| `target`       | `string` | —       | Target server URL (required)                         |
| `changeOrigin` | `boolean`| `true`  | Change the origin header                             |
| `ws`           | `boolean`| `true`  | Enable WebSocket proxy                               |
| `secure`       | `boolean`| `true`  | Verify SSL cert                                      |
| `pathRewrite`  | `object` | `{}`    | Rewrite rules: key as regex, value as replacement    |

### pathRewrite examples

```javascript
pathRewrite: {
  "^/api/v1": "/api",  // /api/v1/users -> /api/users
  "^/old": "/new",     // /old/path -> /new/path
  "^/remove": "",      // /remove/prefix -> /prefix
}
```

## How it works

1. Watches `proxy.config.js` with `fs.watch`; clears require cache and reloads on change
2. Matches request prefixes, creates and caches proxy middleware dynamically
3. Proxies WebSocket requests only when configured; otherwise lets dev server handle
4. Adds no-cache headers and timestamps; prints colored debug logs

## Notes

- `proxy.config.js` must exist (CommonJS export), otherwise an error is thrown
- Recommend Node.js 12+; ensure `chalk` and `http-proxy-middleware` are installed
- Logging is on by default; wrap with custom logging if you need silence

## Development

```bash
npm install
npm run build       # production (minified)
npm run build:dev   # development (with sourcemap)
npm run watch       # watch & rebuild
npm run clean       # clean dist
```

## License

MIT

