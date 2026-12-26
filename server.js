// 保留 npm 和 PM2 的原入口，运行 npm run build 编译后端，不在生产环境加载 TS 编译器。
require('./dist-server/server/main.js')
