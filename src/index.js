const fs = require("fs");
const path = require("path");
const chalk = require("chalk");

const HttpProxyMiddleware = require("http-proxy-middleware");
const createProxyMiddleware =
  typeof HttpProxyMiddleware === "function"
    ? HttpProxyMiddleware
    : HttpProxyMiddleware.createProxyMiddleware;

/**
 * 动态代理配置工具
 * 支持运行时修改代理配置，无需重启服务
 */
class ProxyUtil {
  proxyConfig = {};
  watchTimer = null;
  watchRetryTimer = null;
  watcher = null;
  configPath = null;
  middlewareCache = new Map();

  constructor() {
    this.configPath = this.resolveProjectProxyConfig();
    this.loadConfig();
    this.watchConfigFile();
  }

  /**
   * 仅使用当前工作区根目录下的 proxy.config.js。
   */
  resolveProjectProxyConfig() {
    const candidate = path.join(process.cwd(), "proxy.config.js");
    if (fs.existsSync(candidate)) {
      return candidate;
    }

    throw new Error(`当前工作区未找到 proxy.config.js 文件: ${candidate}`);
  }

  isPlainObject(value) {
    return Object.prototype.toString.call(value) === "[object Object]";
  }

  validateProxyConfig(config) {
    if (!this.isPlainObject(config)) {
      throw new Error("proxy.config.js 必须导出对象");
    }

    Object.keys(config).forEach((context) => {
      const rule = config[context];

      if (!this.isPlainObject(rule)) {
        throw new Error(`代理配置 ${context} 必须是对象`);
      }

      if (typeof rule.target !== "string" || !rule.target.trim()) {
        throw new Error(`代理配置 ${context} 缺少有效的 target`);
      }

      if (
        rule.pathRewrite !== undefined &&
        !this.isPlainObject(rule.pathRewrite)
      ) {
        throw new Error(`代理配置 ${context} 的 pathRewrite 必须是对象`);
      }
    });
  }

  scheduleWatchRetry() {
    if (this.watchRetryTimer) {
      return;
    }

    this.watchRetryTimer = setTimeout(() => {
      this.watchRetryTimer = null;
      this.watchConfigFile();
    }, 200);
  }

  includesHeaderToken(headerValue, token) {
    if (Array.isArray(headerValue)) {
      return headerValue.some((value) => this.includesHeaderToken(value, token));
    }

    if (typeof headerValue !== "string") {
      return false;
    }

    return headerValue
      .toLowerCase()
      .split(",")
      .some((value) => value.trim() === token);
  }

  isWebSocketUpgradeRequest(req) {
    return (
      this.includesHeaderToken(req.headers.upgrade, "websocket") ||
      this.includesHeaderToken(req.headers.connection, "upgrade")
    );
  }

  isHmrRequest(requestUrl) {
    return (
      requestUrl.includes("sockjs-node") ||
      requestUrl.includes(".hot-update.") ||
      this.matchesContext(requestUrl, "/__webpack_hmr")
    );
  }

  sendProxyError(res, message) {
    if (
      !res ||
      typeof res.writeHead !== "function" ||
      typeof res.end !== "function" ||
      res.headersSent
    ) {
      return;
    }

    res.writeHead(500, { "Content-Type": "text/plain" });
    res.end("Proxy Error: " + message);
  }

  loadConfig() {
    try {
      if (fs.existsSync(this.configPath)) {
        delete require.cache[require.resolve(this.configPath)];
        const nextConfig = require(this.configPath);
        this.validateProxyConfig(nextConfig);
        this.proxyConfig = nextConfig;

        if (this.middlewareCache) {
          this.middlewareCache.clear();
        }

        console.log(chalk.green("✓ 代理配置加载成功"));
        console.log(chalk.cyan("当前代理配置:"), this.proxyConfig);
        return true;
      } else {
        throw new Error(this.configPath + "如果不配置文件不存在");
      }
    } catch (error) {
      console.error(chalk.red("✗ 加载代理配置失败:"), error.message);
      return false;
    }
  }

  watchConfigFile() {
    try {
      clearTimeout(this.watchRetryTimer);
      this.watchRetryTimer = null;

      if (this.watcher) {
        this.watcher.close();
        this.watcher = null;
      }

      this.watcher = fs.watch(this.configPath, (eventType) => {
        if (eventType === "change" || eventType === "rename") {
          clearTimeout(this.watchTimer);
          this.watchTimer = setTimeout(() => {
            console.log(
              chalk.yellow("\n⚡ 检测到代理配置文件变化，正在重新加载...")
            );
            const isReloaded = this.loadConfig();
            this.watchConfigFile();

            if (isReloaded) {
              console.log(chalk.green("✓ 代理配置已更新，无需重启服务!\n"));
            }
          }, 100);
        }
      });
      console.log(chalk.blue("👀 正在监听代理配置文件变化..."));
    } catch (error) {
      console.error(chalk.red("✗ 监听配置文件失败:"), error.message);
      this.scheduleWatchRetry();
    }
  }

  getConfig() {
    return this.proxyConfig;
  }

  getSortedContexts(config = this.proxyConfig) {
    return Object.keys(config).sort((left, right) => right.length - left.length);
  }

  getRequestUrl(req) {
    return req.originalUrl || req.url || "/";
  }

  logProxyRequest(req, actualUrl) {
    console.log(chalk.gray(`[接口请求] ${req.method} `));
    console.log(chalk.cyan(`原始路径---------→ ${this.getRequestUrl(req)}`));
    console.log(chalk.green(`实际路径---------→ ${actualUrl}`));

    console.log();
  }

  matchesContext(requestUrl, context) {
    if (context === "/") {
      return requestUrl.startsWith("/");
    }

    if (!requestUrl.startsWith(context)) {
      return false;
    }

    if (requestUrl.length === context.length) {
      return true;
    }

    const nextChar = requestUrl.charAt(context.length);
    return nextChar === "/" || nextChar === "?" || nextChar === "#";
  }

  close() {
    clearTimeout(this.watchTimer);
    clearTimeout(this.watchRetryTimer);

    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }

    this.watchRetryTimer = null;
  }
  createProxyConfig() {
    const proxyConfig = {};
    const self = this;

    Object.keys(this.proxyConfig).forEach((context) => {
      const config = this.proxyConfig[context];

      proxyConfig[context] = {
        target: () => {
          const currentConfig = self.getConfig()[context];
          return currentConfig ? currentConfig.target : config.target;
        },
        changeOrigin: config.changeOrigin !== false,
        ws: config.ws !== false,
        secure: config.secure !== false,

        router: function () {
          const currentConfig = self.getConfig()[context];
          const target = currentConfig ? currentConfig.target : config.target;
          return target;
        },

        pathRewrite: function (path) {
          const currentConfig = self.getConfig()[context];
          const pathRewriteRules = currentConfig
            ? currentConfig.pathRewrite
            : config.pathRewrite;

          if (!pathRewriteRules) {
            return path;
          }

          let rewrittenPath = path;
          Object.keys(pathRewriteRules).forEach((pattern) => {
            const regex = new RegExp(pattern);
            if (regex.test(rewrittenPath)) {
              rewrittenPath = rewrittenPath.replace(
                regex,
                pathRewriteRules[pattern]
              );
            }
          });

          return rewrittenPath;
        },

        onProxyReq: function (proxyReq, req) {
          const currentConfig = self.getConfig()[context];
          const target = currentConfig ? currentConfig.target : config.target;

          proxyReq.setHeader(
            "Cache-Control",
            "no-cache, no-store, must-revalidate"
          );
          proxyReq.setHeader("Pragma", "no-cache");
          proxyReq.setHeader("Expires", "0");
          self.logProxyRequest(req, `${target}${proxyReq.path}`);
        },

        onProxyRes: function (proxyRes, req, res) {
          proxyRes.headers["Cache-Control"] =
            "no-cache, no-store, must-revalidate, proxy-revalidate";
          proxyRes.headers["Pragma"] = "no-cache";
          proxyRes.headers["Expires"] = "0";
          proxyRes.headers["Surrogate-Control"] = "no-store";

          proxyRes.headers["X-Proxy-Time"] = Date.now().toString();
        },

        onError: function (err, req, res) {
          console.error(chalk.red(`[Proxy Error] ${req.url}:`), err.message);
          self.sendProxyError(res, err.message);
        },
      };
    });

    return proxyConfig;
  }

  /**
   * 创建动态代理中间件（支持运行时新增/删除代理规则）
   */
  createDynamicProxyMiddleware() {
    const self = this;

    return function (req, res, next) {
      // 忽略热更新请求
      if (self.isHmrRequest(req.url)) {
        return next();
      }

      // 检查是否是 WebSocket 升级请求
      const isWebSocketUpgrade = self.isWebSocketUpgradeRequest(req);

      const currentConfig = self.getConfig();
      let matched = false;
      const contexts = self.getSortedContexts(currentConfig);

      // 对于 WebSocket 请求，如果不在代理配置中，直接放行（让 webpack-dev-server 处理）
      if (isWebSocketUpgrade) {
        for (const context of contexts) {
          if (self.matchesContext(req.url, context)) {
            matched = true;
            break;
          }
        }

        // 如果 WebSocket 请求不在代理配置中，直接放行
        if (!matched) {
          return next();
        }
      }

      for (const context of contexts) {
        if (self.matchesContext(req.url, context)) {
          matched = true;
          const config = currentConfig[context];

          let proxyMiddleware = self.middlewareCache.get(context);

          if (!proxyMiddleware) {
            // 创建路径过滤器，确保只匹配当前 context 的请求
            const filter = (pathname) => {
              return self.matchesContext(pathname, context);
            };

            proxyMiddleware = createProxyMiddleware(filter, {
              target: config.target,
              changeOrigin: config.changeOrigin !== false,
              ws: config.ws !== false,
              secure: config.secure !== false,
              pathRewrite: config.pathRewrite,

              onProxyReq: function (proxyReq, req) {
                proxyReq.setHeader(
                  "Cache-Control",
                  "no-cache, no-store, must-revalidate"
                );
                proxyReq.setHeader("Pragma", "no-cache");
                proxyReq.setHeader("Expires", "0");
                self.logProxyRequest(req, `${config.target}${proxyReq.path}`);
              },

              onProxyRes: function (proxyRes) {
                proxyRes.headers["Cache-Control"] =
                  "no-cache, no-store, must-revalidate, proxy-revalidate";
                proxyRes.headers["Pragma"] = "no-cache";
                proxyRes.headers["Expires"] = "0";
                proxyRes.headers["Surrogate-Control"] = "no-store";
                proxyRes.headers["X-Proxy-Time"] = Date.now().toString();
              },

              onError: function (err, req, res) {
                console.error(
                  chalk.red(`[Dynamic Proxy Error] ${req.url}:`),
                  err.message
                );
                self.sendProxyError(res, err.message);
              },
            });

            self.middlewareCache.set(context, proxyMiddleware);
          }

          return proxyMiddleware(req, res, next);
        }
      }

      if (!matched) {
        next();
      }
    };
  }
}

module.exports = ProxyUtil;
