const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const SOURCE_PATH = path.resolve(__dirname, "../src/index.js");

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createIdentityChalk() {
  const passthrough = (value) => value;
  return {
    green: passthrough,
    cyan: passthrough,
    red: passthrough,
    yellow: passthrough,
    blue: passthrough,
    gray: passthrough,
  };
}

function withMockedEnvironment(options = {}) {
  const originalLoad = Module._load;
  const realFs = require("fs");
  const restoreFns = [];

  if (options.captureConsole) {
    const originalLog = console.log;
    const originalError = console.error;
    const logs = [];
    const errors = [];

    console.log = (...args) => logs.push(args.join(" "));
    console.error = (...args) => errors.push(args.join(" "));

    restoreFns.push(() => {
      console.log = originalLog;
      console.error = originalError;
    });

    options.captureConsole.logs = logs;
    options.captureConsole.errors = errors;
  }

  Module._load = function (request, parent, isMain) {
    if (request === "chalk") {
      return createIdentityChalk();
    }

    if (request === "http-proxy-middleware") {
      return options.httpProxyMiddleware;
    }

    if (request === "fs" && options.watchImpl) {
      return Object.assign({}, realFs, {
        watch: options.watchImpl,
      });
    }

    return originalLoad.apply(this, arguments);
  };

  return function restore() {
    Module._load = originalLoad;
    restoreFns.reverse().forEach((restoreFn) => restoreFn());
    delete require.cache[SOURCE_PATH];
  };
}

function createTempConfig(content) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "whds-test-"));
  const configPath = path.join(tempDir, "proxy.config.js");
  fs.writeFileSync(configPath, content);
  return { tempDir, configPath };
}

async function runTest(name, testFn) {
  try {
    await testFn();
    console.log("✓ " + name);
  } catch (error) {
    console.error("✗ " + name);
    console.error(error.stack || error.message);
    process.exitCode = 1;
  }
}

async function main() {
  await runTest("当前工作区缺少 proxy.config.js 时会直接抛错", async () => {
    const restore = withMockedEnvironment({
      httpProxyMiddleware() {
        return function (req, res, next) {
          next();
        };
      },
      watchImpl() {
        return { close() {} };
      },
    });

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "whds-missing-"));
    const originalCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const ProxyUtil = require(SOURCE_PATH);

      assert.throws(
        () => new ProxyUtil(),
        /当前工作区未找到 proxy\.config\.js 文件:/
      );
    } finally {
      process.chdir(originalCwd);
      restore();
    }
  });

  await runTest("只使用当前工作区根目录下的 proxy.config.js", async () => {
    const restore = withMockedEnvironment({
      httpProxyMiddleware() {
        return function (req, res, next) {
          next();
        };
      },
      watchImpl() {
        return { close() {} };
      },
    });

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "whds-root-"));
    const childDir = path.join(tempDir, "child-project");
    fs.mkdirSync(childDir);

    const parentConfigPath = path.join(tempDir, "proxy.config.js");
    const childConfigPath = path.join(childDir, "proxy.config.js");
    fs.writeFileSync(
      parentConfigPath,
      'module.exports = { "/api": { target: "http://parent" } };'
    );
    fs.writeFileSync(
      childConfigPath,
      'module.exports = { "/api": { target: "http://child" } };'
    );

    const originalCwd = process.cwd();
    process.chdir(childDir);

    try {
      const ProxyUtil = require(SOURCE_PATH);
      const proxyUtil = new ProxyUtil();

      assert.strictEqual(
        fs.realpathSync(proxyUtil.configPath),
        fs.realpathSync(childConfigPath)
      );
      assert.strictEqual(proxyUtil.getConfig()["/api"].target, "http://child");
      proxyUtil.close();
    } finally {
      process.chdir(originalCwd);
      restore();
    }
  });

  await runTest("只匹配完整路径边界，不误伤相似前缀", async () => {
    const captures = [];
    const restore = withMockedEnvironment({
      httpProxyMiddleware(filter, options) {
        return function (req, res, next) {
          captures.push({
            url: req.url,
            target: options.target,
            matched: filter(req.url, req),
          });
          next();
        };
      },
      watchImpl() {
        return { close() {} };
      },
    });

    const { tempDir } = createTempConfig(
      'module.exports = { "/api": { target: "http://backend" } };'
    );

    const originalCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const ProxyUtil = require(SOURCE_PATH);
      const proxyUtil = new ProxyUtil();
      const middleware = proxyUtil.createDynamicProxyMiddleware();
      let nextCalled = 0;

      middleware({ url: "/api/users", headers: {} }, {}, () => {
        nextCalled += 1;
      });
      middleware({ url: "/api?x=1", headers: {} }, {}, () => {
        nextCalled += 1;
      });
      middleware({ url: "/api2/users", headers: {} }, {}, () => {
        nextCalled += 1;
      });

      assert.strictEqual(captures.length, 2);
      assert.deepStrictEqual(
        captures.map((item) => item.url),
        ["/api/users", "/api?x=1"]
      );
      assert.strictEqual(nextCalled, 3);
      proxyUtil.close();
    } finally {
      process.chdir(originalCwd);
      restore();
    }
  });

  await runTest("多级前缀优先匹配更具体的规则", async () => {
    let matchedTarget = null;
    const restore = withMockedEnvironment({
      httpProxyMiddleware(filter, options) {
        return function (req, res, next) {
          if (filter(req.url, req)) {
            matchedTarget = options.target;
          }
          next();
        };
      },
      watchImpl() {
        return { close() {} };
      },
    });

    const { tempDir } = createTempConfig(
      'module.exports = { "/api": { target: "http://a" }, "/api/admin": { target: "http://b" } };'
    );

    const originalCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const ProxyUtil = require(SOURCE_PATH);
      const proxyUtil = new ProxyUtil();
      const middleware = proxyUtil.createDynamicProxyMiddleware();

      middleware({ url: "/api/admin/users", headers: {} }, {}, () => {});

      assert.strictEqual(matchedTarget, "http://b");
      proxyUtil.close();
    } finally {
      process.chdir(originalCwd);
      restore();
    }
  });

  await runTest("rename 事件会重新加载配置并重建监听", async () => {
    let watchCallback = null;
    let watchCount = 0;
    let closeCount = 0;
    const restore = withMockedEnvironment({
      httpProxyMiddleware() {
        return function (req, res, next) {
          next();
        };
      },
      watchImpl(filePath, callback) {
        watchCallback = callback;
        watchCount += 1;
        return {
          close() {
            closeCount += 1;
          },
        };
      },
    });

    const { tempDir, configPath } = createTempConfig(
      'module.exports = { "/api": { target: "http://a" } };'
    );

    const originalCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const ProxyUtil = require(SOURCE_PATH);
      const proxyUtil = new ProxyUtil();

      fs.writeFileSync(
        configPath,
        'module.exports = { "/api": { target: "http://b" } };'
      );
      watchCallback("rename");
      await wait(180);

      assert.strictEqual(proxyUtil.getConfig()["/api"].target, "http://b");
      assert.strictEqual(watchCount, 2);
      assert.strictEqual(closeCount, 1);
      proxyUtil.close();
    } finally {
      process.chdir(originalCwd);
      restore();
    }
  });

  await runTest("监听重绑失败时会自动重试", async () => {
    let watchCount = 0;
    const restore = withMockedEnvironment({
      httpProxyMiddleware() {
        return function (req, res, next) {
          next();
        };
      },
      watchImpl() {
        watchCount += 1;
        if (watchCount === 1) {
          const error = new Error("ENOENT: watch missing file");
          error.code = "ENOENT";
          throw error;
        }

        return { close() {} };
      },
    });

    const { tempDir } = createTempConfig(
      'module.exports = { "/api": { target: "http://a" } };'
    );

    const originalCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const ProxyUtil = require(SOURCE_PATH);
      const proxyUtil = new ProxyUtil();

      await wait(260);

      assert.strictEqual(watchCount, 2);
      proxyUtil.close();
    } finally {
      process.chdir(originalCwd);
      restore();
    }
  });

  await runTest("配置重载失败时保留旧配置且不打印成功日志", async () => {
    let watchCallback = null;
    const consoleCapture = {};
    const restore = withMockedEnvironment({
      httpProxyMiddleware() {
        return function (req, res, next) {
          next();
        };
      },
      watchImpl(filePath, callback) {
        watchCallback = callback;
        return { close() {} };
      },
      captureConsole: consoleCapture,
    });

    const { tempDir, configPath } = createTempConfig(
      'module.exports = { "/api": { target: "http://a" } };'
    );

    const originalCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const ProxyUtil = require(SOURCE_PATH);
      const proxyUtil = new ProxyUtil();

      fs.writeFileSync(configPath, "module.exports = { broken ");
      watchCallback("change");
      await wait(180);

      assert.strictEqual(proxyUtil.getConfig()["/api"].target, "http://a");
      assert(
        consoleCapture.errors.some((line) =>
          line.includes("✗ 加载代理配置失败:")
        )
      );
      assert(
        !consoleCapture.logs.some((line) =>
          line.includes("✓ 代理配置已更新，无需重启服务!")
        )
      );
      proxyUtil.close();
    } finally {
      process.chdir(originalCwd);
      restore();
    }
  });

  await runTest("配置热更新后会清空中间件缓存并使用新的 target", async () => {
    let watchCallback = null;
    const captures = [];
    const restore = withMockedEnvironment({
      httpProxyMiddleware(filter, options) {
        return function (req, res, next) {
          captures.push({
            url: req.url,
            target: options.target,
            matched: filter(req.url, req),
          });
          next();
        };
      },
      watchImpl(filePath, callback) {
        watchCallback = callback;
        return { close() {} };
      },
    });

    const { tempDir, configPath } = createTempConfig(
      'module.exports = { "/api": { target: "http://a" } };'
    );

    const originalCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const ProxyUtil = require(SOURCE_PATH);
      const proxyUtil = new ProxyUtil();
      const middleware = proxyUtil.createDynamicProxyMiddleware();

      middleware({ url: "/api/users", headers: {} }, {}, () => {});

      fs.writeFileSync(
        configPath,
        'module.exports = { "/api": { target: "http://b" } };'
      );
      watchCallback("change");
      await wait(180);

      middleware({ url: "/api/orders", headers: {} }, {}, () => {});

      assert.deepStrictEqual(
        captures.map((item) => item.target),
        ["http://a", "http://b"]
      );
      proxyUtil.close();
    } finally {
      process.chdir(originalCwd);
      restore();
    }
  });

  await runTest("请求日志只输出原始路径和实际路径", async () => {
    const consoleCapture = {};
    const restore = withMockedEnvironment({
      httpProxyMiddleware(filter, options) {
        return function (req, res, next) {
          if (filter(req.url, req)) {
            options.onProxyReq(
              {
                path: "/users",
                setHeader() {},
              },
              req
            );
          }
          next();
        };
      },
      watchImpl() {
        return { close() {} };
      },
      captureConsole: consoleCapture,
    });

    const { tempDir } = createTempConfig(`module.exports = {
  "/api": { target: "http://a" },
  "/api/admin": { target: "http://b" }
};`);
    const originalCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const ProxyUtil = require(SOURCE_PATH);
      const proxyUtil = new ProxyUtil();
      const middleware = proxyUtil.createDynamicProxyMiddleware();

      middleware(
        {
          method: "GET",
          url: "/api/admin/users",
          originalUrl: "/api/admin/users",
          headers: {},
        },
        {},
        () => {}
      );

      assert(
        consoleCapture.logs.some((line) =>
          line.includes("原始路径---------→ /api/admin/users")
        )
      );
      assert(
        consoleCapture.logs.some((line) =>
          line.includes("实际路径---------→ http://b/users")
        )
      );
      assert(
        consoleCapture.logs.every((line) => !line.includes("代码位置---------→"))
      );
      proxyUtil.close();
    } finally {
      process.chdir(originalCwd);
      restore();
    }
  });

  await runTest("HMR 请求带 query 时也不会被代理", async () => {
    const captures = [];
    const restore = withMockedEnvironment({
      httpProxyMiddleware(filter, options) {
        return function (req, res, next) {
          captures.push({
            url: req.url,
            target: options.target,
            matched: filter(req.url, req),
          });
          next();
        };
      },
      watchImpl() {
        return { close() {} };
      },
    });

    const { tempDir } = createTempConfig(
      'module.exports = { "/": { target: "http://backend" } };'
    );

    const originalCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const ProxyUtil = require(SOURCE_PATH);
      const proxyUtil = new ProxyUtil();
      const middleware = proxyUtil.createDynamicProxyMiddleware();
      let nextCalled = 0;

      middleware({ url: "/__webpack_hmr?client=1", headers: {} }, {}, () => {
        nextCalled += 1;
      });

      assert.strictEqual(captures.length, 0);
      assert.strictEqual(nextCalled, 1);
      proxyUtil.close();
    } finally {
      process.chdir(originalCwd);
      restore();
    }
  });

  await runTest("WebSocket 头为大小写混合或数组时不会误判或抛错", async () => {
    const restore = withMockedEnvironment({
      httpProxyMiddleware() {
        return function (req, res, next) {
          next();
        };
      },
      watchImpl() {
        return { close() {} };
      },
    });

    const { tempDir } = createTempConfig(
      'module.exports = { "/api": { target: "http://backend" } };'
    );

    const originalCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const ProxyUtil = require(SOURCE_PATH);
      const proxyUtil = new ProxyUtil();
      const middleware = proxyUtil.createDynamicProxyMiddleware();
      let nextCalled = 0;

      middleware(
        {
          url: "/socket",
          headers: {
            connection: ["keep-alive", "Upgrade"],
            upgrade: "WebSocket",
          },
        },
        {},
        () => {
          nextCalled += 1;
        }
      );

      assert.strictEqual(nextCalled, 1);
      proxyUtil.close();
    } finally {
      process.chdir(originalCwd);
      restore();
    }
  });

  await runTest("无效配置会被显式拒绝并保留旧配置", async () => {
    let watchCallback = null;
    const consoleCapture = {};
    const restore = withMockedEnvironment({
      httpProxyMiddleware() {
        return function (req, res, next) {
          next();
        };
      },
      watchImpl(filePath, callback) {
        watchCallback = callback;
        return { close() {} };
      },
      captureConsole: consoleCapture,
    });

    const { tempDir, configPath } = createTempConfig(
      'module.exports = { "/api": { target: "http://a" } };'
    );

    const originalCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const ProxyUtil = require(SOURCE_PATH);
      const proxyUtil = new ProxyUtil();

      fs.writeFileSync(configPath, "module.exports = null;");
      watchCallback("change");
      await wait(180);

      assert.strictEqual(proxyUtil.getConfig()["/api"].target, "http://a");
      assert(
        consoleCapture.errors.some((line) =>
          line.includes("proxy.config.js 必须导出对象")
        )
      );
      proxyUtil.close();
    } finally {
      process.chdir(originalCwd);
      restore();
    }
  });

  await runTest("createProxyConfig 的错误处理会返回 500", async () => {
    const restore = withMockedEnvironment({
      httpProxyMiddleware() {
        return function (req, res, next) {
          next();
        };
      },
      watchImpl() {
        return { close() {} };
      },
    });

    const { tempDir } = createTempConfig(
      'module.exports = { "/api": { target: "http://a" } };'
    );

    const originalCwd = process.cwd();
    process.chdir(tempDir);

    try {
      const ProxyUtil = require(SOURCE_PATH);
      const proxyUtil = new ProxyUtil();
      const config = proxyUtil.createProxyConfig();
      let statusCode = null;
      let body = null;

      config["/api"].onError(
        new Error("connect ECONNREFUSED"),
        { url: "/api/users" },
        {
          headersSent: false,
          writeHead(code) {
            statusCode = code;
          },
          end(content) {
            body = content;
          },
        }
      );

      assert.strictEqual(statusCode, 500);
      assert.strictEqual(body, "Proxy Error: connect ECONNREFUSED");
      proxyUtil.close();
    } finally {
      process.chdir(originalCwd);
      restore();
    }
  });
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
