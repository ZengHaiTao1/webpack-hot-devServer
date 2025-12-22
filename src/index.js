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
  configPath = null;
  middlewareCache = new Map();

  constructor() {
    this.configPath = this.resolveProjectProxyConfig();
    this.loadConfig();
    this.watchConfigFile();
  }

  /**
   * 寻找项目根目录下的 proxy.config.js。
   * 会从当前工作目录一路向上查找，返回层级最高的那一个。
   */
  resolveProjectProxyConfig() {
    let currentDir = process.cwd();
    let topMostConfig = null;

    while (true) {
      const candidate = path.join(currentDir, "proxy.config.js");
      if (fs.existsSync(candidate)) {
        topMostConfig = candidate;
      }

      const parentDir = path.dirname(currentDir);
      if (parentDir === currentDir) {
        break;
      }
      currentDir = parentDir;
    }

    if (topMostConfig) {
      return topMostConfig;
    }

    // 保持与原有行为一致，抛出明确错误提示
    throw new Error("未找到项目根目录的 proxy.config.js 文件");
  }

  loadConfig() {
    try {
      if (fs.existsSync(this.configPath)) {
        delete require.cache[require.resolve(this.configPath)];
        this.proxyConfig = require(this.configPath);

        if (this.middlewareCache) {
          this.middlewareCache.clear();
        }

        console.log(chalk.green("✓ 代理配置加载成功"));
        console.log(chalk.cyan("当前代理配置:"), this.proxyConfig);
      } else {
        throw new Error(this.configPath + "如果不配置文件不存在");
      }
    } catch (error) {
      console.error(chalk.red("✗ 加载代理配置失败:"), error.message);
    }
  }

  watchConfigFile() {
    try {
      fs.watch(this.configPath, (eventType) => {
        if (eventType === "change") {
          clearTimeout(this.watchTimer);
          this.watchTimer = setTimeout(() => {
            console.log(
              chalk.yellow("\n⚡ 检测到代理配置文件变化，正在重新加载...")
            );
            this.loadConfig();
            console.log(chalk.green("✓ 代理配置已更新，无需重启服务!\n"));
          }, 100);
        }
      });
      console.log(chalk.blue("👀 正在监听代理配置文件变化..."));
    } catch (error) {
      console.error(chalk.red("✗ 监听配置文件失败:"), error.message);
    }
  }

  getConfig() {
    return this.proxyConfig;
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

          console.log(chalk.gray(`[接口请求] ${req.method} `));
          console.log(chalk.cyan(`原始路径---------→ ${req.originalUrl}`));
          console.log(
            chalk.green(`实际路径---------→ ${target}${proxyReq.path}`)
          );
          console.log();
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
      if (
        req.url.includes("sockjs-node") ||
        req.url.includes(".hot-update.") ||
        req.url === "/__webpack_hmr"
      ) {
        return next();
      }

      // 检查是否是 WebSocket 升级请求
      const isWebSocketUpgrade =
        req.headers.upgrade === "websocket" ||
        req.headers.connection?.toLowerCase().includes("upgrade");

      const currentConfig = self.getConfig();
      let matched = false;

      // 对于 WebSocket 请求，如果不在代理配置中，直接放行（让 webpack-dev-server 处理）
      if (isWebSocketUpgrade) {
        for (const context of Object.keys(currentConfig)) {
          if (req.url.startsWith(context)) {
            matched = true;
            break;
          }
        }

        // 如果 WebSocket 请求不在代理配置中，直接放行
        if (!matched) {
          return next();
        }
      }

      for (const context of Object.keys(currentConfig)) {
        if (req.url.startsWith(context)) {
          matched = true;
          const config = currentConfig[context];

          let proxyMiddleware = self.middlewareCache.get(context);

          if (!proxyMiddleware) {
            // 创建路径过滤器，确保只匹配当前 context 的请求
            const filter = (pathname, req) => {
              return pathname.startsWith(context);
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

                console.log(chalk.gray(`[接口请求] ${req.method} `));
                console.log(
                  chalk.cyan(`原始路径---------→ ${req.originalUrl}`)
                );
                console.log(
                  chalk.green(
                    `实际路径---------→ ${config.target}${proxyReq.path}`
                  )
                );
                console.log();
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
                res.writeHead(500, { "Content-Type": "text/plain" });
                res.end("Proxy Error: " + err.message);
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
