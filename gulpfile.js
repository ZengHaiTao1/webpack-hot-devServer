const gulp = require("gulp");
const babel = require("gulp-babel");
const uglify = require("gulp-uglify");
const rename = require("gulp-rename");
const clean = require("gulp-clean");
const plumber = require("gulp-plumber");
const fs = require("fs");
const os = require("os");
const path = require("path");

const paths = {
  src: "src/**/*.js",
  dist: "dist",
};

function createBundledEntry() {
  const entryPath = path.resolve(__dirname, "src/index.js");
  const tempDir = path.join(os.tmpdir(), "webpack-hot-devserver-build");
  const tempEntryPath = path.join(tempDir, "build-entry.js");

  let entrySource = fs.readFileSync(entryPath, "utf8");

  fs.mkdirSync(tempDir, { recursive: true });
  fs.writeFileSync(tempEntryPath, entrySource);

  return tempEntryPath;
}

// 清理构建目录
function cleanDist() {
  return gulp.src(paths.dist, { read: false, allowEmpty: true }).pipe(clean());
}

// 构建生产版本（压缩）
function buildProd() {
  return gulp
    .src(createBundledEntry())
    .pipe(plumber())
    .pipe(babel())
    .pipe(
      uglify({
        compress: {
          // 压缩选项
          drop_console: false, // 保留 console
          drop_debugger: true, // 移除 debugger
          pure_funcs: [], // 纯函数列表
          passes: 2, // 压缩次数，多次压缩可以获得更好的压缩效果
        },
        mangle: {
          // 变量名和函数名压缩
          toplevel: false, // 不压缩顶级作用域的变量名（避免破坏 exports）
          eval: false, // 不压缩 eval 中的变量名
          keep_fnames: false, // 压缩函数名
          reserved: [
            // 保留的变量名（不压缩）
            "ProxyUtil",
            "module",
            "exports",
            "require",
            "__dirname",
            "__filename",
            "console",
            "process",
            "global",
            "Buffer",
            "Map",
            "Set",
            "Promise",
          ],
          properties: {
            // 属性名压缩
            regex: /^_/, // 以下划线开头的属性名不压缩
          },
        },
        output: {
          // 输出选项
          comments: false, // 移除注释
          beautify: false, // 不美化代码
          ascii_only: false, // 允许 Unicode 字符
        },
      })
    )
    .pipe(rename("index.js"))
    .pipe(gulp.dest(paths.dist));
}

// 构建开发版本（不压缩）
function buildDev() {
  return gulp
    .src(createBundledEntry())
    .pipe(plumber())
    .pipe(babel())
    .pipe(rename("index.js"))
    .pipe(gulp.dest(paths.dist));
}

// 监听文件变化
function watch() {
  gulp.watch(paths.src, buildDev);
}

// 导出任务
exports.clean = cleanDist;
exports.build = gulp.series(cleanDist, buildProd);
exports["build:dev"] = gulp.series(cleanDist, buildDev);
exports.watch = gulp.series(cleanDist, buildDev, watch);
exports.default = exports.build;
