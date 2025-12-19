const fs = require("fs");
const path = require("path");
const chalk = require("chalk");

const HttpProxyMiddleware = require("http-proxy-middleware");
const createProxyMiddleware =
  typeof HttpProxyMiddleware === "function"
    ? HttpProxyMiddleware
    : HttpProxyMiddleware.createProxyMiddleware;

/**
 * 查找项目根目录（从当前工作目录向上查找包含 package.json 的目录）
 * 用于找到安装此包的项目根目录
 */
function findProjectRoot() {
  let currentPath = process.cwd();
  const root = path.parse(currentPath).root;

  while (currentPath !== root) {
    const packageJsonPath = path.join(currentPath, "package.json");
    if (fs.existsSync(packageJsonPath)) {
      return currentPath;
    }
    currentPath = path.dirname(currentPath);
  }

  // 如果找不到 package.json，返回当前工作目录
  return process.cwd();
}

/**
 * 动态代理配置工具
 * 支持运行时修改代理配置，无需重启服务
 */
class ProxyUtil {
  proxyConfig = {};
  watchTimer = null;
  configPath = null;
  middlewareCache = new Map();
  enableLog = true; // 是否开启接口日志打印

  constructor(options = {}) {
    const { configPath = "proxy.config.js", enableLog = true } = options;
    const projectRoot = findProjectRoot();
    this.configPath = path.isAbsolute(configPath)
      ? configPath
      : path.resolve(projectRoot, configPath);
    this.enableLog = enableLog;
    this.loadConfig();
    this.watchConfigFile();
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

          // 根据 enableLog 控制是否打印日志
          if (self.enableLog) {
            console.log(chalk.gray(`[接口请求] ${req.method} `));
            console.log(chalk.cyan(`原始路径---------→ ${req.originalUrl}`));
            console.log(
              chalk.green(`实际路径---------→ ${target}${proxyReq.path}`)
            );
            console.log();
          }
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
          // 忽略 WebSocket 连接重置错误（这些通常是正常的连接关闭）
          if (
            err.code === "ECONNRESET" &&
            req.headers.upgrade === "websocket"
          ) {
            if (self.enableLog) {
              console.log(chalk.gray(`[WebSocket] 连接已关闭: ${req.url}`));
            }
            return;
          }

          console.error(chalk.red(`[Proxy Error] ${req.url}:`), err.message);
          if (res && !res.headersSent) {
            res.writeHead(500, { "Content-Type": "text/plain" });
            res.end("Proxy Error: " + err.message);
          }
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

      // 检测 WebSocket 升级请求
      const isWebSocket =
        req.headers.upgrade &&
        req.headers.upgrade.toLowerCase() === "websocket";

      const currentConfig = self.getConfig();
      let matched = false;

      for (const context of Object.keys(currentConfig)) {
        // 检查前缀是否匹配，不匹配则跳过当前配置项
        if (!req.url.startsWith(context)) {
          continue;
        }

        matched = true;
        const config = currentConfig[context];

        // 如果是 WebSocket 请求，但配置中禁用了 WebSocket，则跳过代理
        if (isWebSocket && config.ws === false) {
          if (self.enableLog) {
            console.log(
              chalk.yellow(
                `[WebSocket] 跳过代理: ${req.url} (配置中 ws: false)`
              )
            );
          }
          return next();
        }

        let proxyMiddleware = self.middlewareCache.get(context);

        if (!proxyMiddleware) {
          proxyMiddleware = createProxyMiddleware({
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

              // 根据 enableLog 控制是否打印日志
              if (self.enableLog) {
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
              }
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
              // 忽略 WebSocket 连接重置错误（这些通常是正常的连接关闭）
              if (
                err.code === "ECONNRESET" &&
                req.headers.upgrade === "websocket"
              ) {
                if (self.enableLog) {
                  console.log(chalk.gray(`[WebSocket] 连接已关闭: ${req.url}`));
                }
                return;
              }

              console.error(
                chalk.red(`[Dynamic Proxy Error] ${req.url}:`),
                err.message
              );
              if (res && !res.headersSent) {
                res.writeHead(500, { "Content-Type": "text/plain" });
                res.end("Proxy Error: " + err.message);
              }
            },

            // WebSocket 错误处理
            onProxyWsError: function (err, req, socket) {
              // 忽略常见的 WebSocket 连接重置错误
              if (err.code === "ECONNRESET" || err.code === "EPIPE") {
                if (self.enableLog) {
                  console.log(chalk.gray(`[WebSocket] 连接已关闭: ${req.url}`));
                }
                return;
              }

              // 其他 WebSocket 错误才打印
              if (self.enableLog) {
                console.error(
                  chalk.yellow(`[WebSocket Error] ${req.url}:`),
                  err.message
                );
              }
            },
          });

          self.middlewareCache.set(context, proxyMiddleware);
        }

        return proxyMiddleware(req, res, next);
      }

      // 如果没有匹配到代理配置，直接放行（WebSocket 和普通请求都放行）
      if (!matched) {
        if (self.enableLog && isWebSocket) {
          console.log(
            chalk.blue(`[WebSocket] 不在代理配置中，直接放行: ${req.url}`)
          );
        } else {
          console.log(
            chalk.blue(`[普通请求] 不在代理配置中，直接放行: ${req.url}`)
          );
        }
        return next();
      }
    };
  }
}

module.exports = ProxyUtil;
