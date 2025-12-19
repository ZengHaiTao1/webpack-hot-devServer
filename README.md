# webpack-hot-devserver

一个支持动态代理配置的工具包，可以在运行时修改代理配置而无需重启服务。

## 功能特性

- ✅ **动态代理配置** - 支持运行时修改代理配置，无需重启服务
- ✅ **配置文件监听** - 自动监听配置文件变化并重新加载
- ✅ **代理中间件缓存** - 智能缓存代理中间件，提升性能
- ✅ **详细日志输出** - 使用彩色日志清晰显示代理请求信息
- ✅ **热更新支持** - 自动忽略 webpack 热更新请求
- ✅ **路径重写** - 支持灵活的路径重写规则
- ✅ **WebSocket 支持** - 支持 WebSocket 代理

## 安装

```bash
npm install webpack-hot-devserver
```

## 使用方法

### 1. 创建代理配置文件

在项目根目录创建 `proxy.config.js` 文件：

```javascript
module.exports = {
  // 代理路径前缀
  "/api": {
    // 目标服务器地址
    target: "http://localhost:3000",
    // 是否改变请求头中的 origin
    changeOrigin: true,
    // 是否支持 WebSocket
    ws: true,
    // 是否验证 SSL 证书
    secure: false,
    // 路径重写规则
    pathRewrite: {
      "^/api": "", // 将 /api 前缀移除
    },
  },
  "/upload": {
    target: "http://localhost:4000",
    changeOrigin: true,
    pathRewrite: {
      "^/upload": "/files", // 将 /upload 重写为 /files
    },
  },
};
```

### 2. 在 webpack-dev-server 中使用

```javascript
const webpack = require("webpack");
const WebpackDevServer = require("webpack-dev-server");
const ProxyUtil = require("webpack-hot-devserver");
const webpackConfig = require("./webpack.config.js");

// 创建代理工具实例（单例模式，多次 new 返回同一个实例）
// options.configPath - 配置文件路径，默认 "proxy.config.js"
// options.enableLog - 是否开启接口日志打印，默认 true
const proxyUtil = new ProxyUtil({
  configPath: "./proxy.config.js",
  enableLog: true,
});

// 创建 webpack 编译器
const compiler = webpack(webpackConfig);

// 创建开发服务器
const server = new WebpackDevServer(
  {
    //vue-cli 4.5
    before: function (app) {
      app.use(new ProxyUtil().createDynamicProxyMiddleware());
    },
    //vue-cli 5
    onBeforeSetupMiddleware: function ({ app }) {
      app.use(new ProxyUtil().createDynamicProxyMiddleware());
    },
  },
  compiler
);

// 启动服务器
server.startCallback(() => {
  console.log("开发服务器已启动");
});
```

### 3. 在 Express 中使用

```javascript
const express = require("express");
const ProxyUtil = require("webpack-hot-devserver");

const app = express();

// 创建代理工具实例（单例模式，多次 new 返回同一个实例）
// options.configPath - 配置文件路径，默认 "proxy.config.js"
// options.enableLog - 是否开启接口日志打印，默认 true
const proxyUtil = new ProxyUtil({
  configPath: "./proxy.config.js",
  enableLog: true,
});

// 使用动态代理中间件
app.use(proxyUtil.createDynamicProxyMiddleware());

// 其他路由...
app.get("/", (req, res) => {
  res.send("Hello World");
});

app.listen(8080, () => {
  console.log("服务器运行在 http://localhost:8080");
});
```

### 4. 单例模式使用

```javascript
const ProxyUtil = require("webpack-hot-devserver");

// 使用单例模式，无论 new 多少次，都返回同一个实例
const proxyUtil1 = new ProxyUtil({
  configPath: "./proxy.config.js",
  enableLog: true,
}); // 开启日志
const proxyUtil2 = new ProxyUtil(); // 返回同一个实例，使用默认配置
const proxyUtil3 = new ProxyUtil({
  configPath: "./custom.config.js",
  enableLog: false,
}); // 返回同一个实例，但配置只在首次 new 时生效

console.log(proxyUtil1 === proxyUtil2); // true，同一个实例

// 获取当前代理配置
const config = proxyUtil1.getConfig();
console.log("当前代理配置:", config);
```

### 5. 构造函数参数说明

```javascript
const ProxyUtil = require("webpack-hot-devserver");

// 方式1: 使用默认配置（configPath: "proxy.config.js", enableLog: true）
const proxyUtil1 = new ProxyUtil();

// 方式2: 只指定配置文件路径
const proxyUtil2 = new ProxyUtil({ configPath: "./custom.config.js" });

// 方式3: 指定配置文件路径和是否开启日志
const proxyUtil3 = new ProxyUtil({
  configPath: "./custom.config.js",
  enableLog: false,
}); // 关闭接口日志打印

// 方式4: 只指定是否开启日志（使用默认配置文件路径）
const proxyUtil4 = new ProxyUtil({ enableLog: false }); // 关闭日志，使用默认配置文件
```

## 配置说明

### 代理配置选项

| 选项           | 类型      | 默认值 | 说明                                         |
| -------------- | --------- | ------ | -------------------------------------------- |
| `target`       | `string`  | 必填   | 目标服务器地址                               |
| `changeOrigin` | `boolean` | `true` | 是否改变请求头中的 origin                    |
| `ws`           | `boolean` | `true` | 是否支持 WebSocket 代理                      |
| `secure`       | `boolean` | `true` | 是否验证 SSL 证书                            |
| `pathRewrite`  | `object`  | `{}`   | 路径重写规则，键为正则表达式，值为替换字符串 |

### 路径重写示例

```javascript
pathRewrite: {
  "^/api/v1": "/api",        // /api/v1/users -> /api/users
  "^/old": "/new",           // /old/path -> /new/path
  "^/remove": "",            // /remove/prefix -> /prefix
}
```

## 开发

### 安装依赖

```bash
npm install
```

### 构建命令

```bash
# 构建生产版本（压缩）
npm run build

# 构建开发版本（不压缩，包含 sourcemap）
npm run build:dev

# 监听文件变化自动构建
npm run watch

# 清理构建目录
npm run clean
```

### 项目结构

```
webpack-hot-devserver/
├── src/              # 源代码目录
│   └── index.js      # 主入口文件
├── dist/             # 构建输出目录
├── gulpfile.js       # Gulp 构建配置
├── package.json      # 项目配置
└── README.md         # 使用说明
```

## 工作原理

1. **配置文件监听**: 使用 Node.js 的 `fs.watch` API 监听配置文件变化
2. **动态加载配置**: 当配置文件变化时，清除 require 缓存并重新加载配置
3. **中间件缓存**: 使用 Map 缓存已创建的代理中间件，提升性能
4. **请求匹配**: 根据请求路径前缀匹配对应的代理规则
5. **热更新过滤**: 自动过滤 webpack 热更新相关请求，避免代理干扰

## 注意事项

1. **配置文件路径**: 确保配置文件路径正确，支持相对路径和绝对路径
2. **配置文件格式**: 配置文件必须使用 CommonJS 格式（`module.exports`）
3. **Node.js 版本**: 建议使用 Node.js 12 或更高版本
4. **依赖安装**: 确保已安装 `chalk` 和 `http-proxy-middleware` 依赖

## 常见问题

### Q: 修改配置文件后没有生效？

A: 确保配置文件路径正确，并且文件保存成功。可以查看控制台是否有配置加载成功的提示。

### Q: 如何调试代理请求？

A: 工具会自动输出详细的请求日志，包括原始路径和实际代理路径，方便调试。

### Q: 支持多个代理配置吗？

A: 支持，可以在配置文件中定义多个代理路径前缀，每个前缀对应一个代理规则。

## License

MIT
