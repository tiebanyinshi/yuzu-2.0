// download@8 需要一个 CommonJS 函数，维护版的解压库只提供 ESM 默认导出。
module.exports = (...args) => import('@xhmikosr/decompress').then(({ default: decompress }) => decompress(...args));
