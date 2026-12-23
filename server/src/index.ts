import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveWebDistDir(): string | undefined {
  const candidates = [
    process.env.WEB_DIST_DIR,
    path.resolve(__dirname, '../../../../web/dist'), // compiled dist/server/src/index.js
    path.resolve(__dirname, '../../../web/dist'),    // dev tsx server/src/index.ts
    path.resolve(process.cwd(), 'web/dist'),
  ].filter(Boolean) as string[];

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return undefined;
}

async function main() {
  const config = loadConfig();
  const webDistDir = resolveWebDistDir();

  if (!config.authPassword) {
    console.warn('[TFRead] 警告: 未设置 AUTH_PASSWORD 环境变量，当前将以无密码模式运行！');
  }

  const { app } = await buildApp(config, {
    webDistDir,
    logger: process.env.LOG_LEVEL ? true : false,
  });

  const shutdown = async (signal: string) => {
    console.log(`[TFRead] 收到 ${signal}，正在安全关闭服务与数据库...`);
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  console.log(
    `[TFRead] 服务已启动: http://${config.host}:${config.port} (DATA_DIR=${config.dataDir}${webDistDir ? `, WEB=${webDistDir}` : ''})`,
  );
}

main().catch((err) => {
  console.error('[TFRead] 启动失败:', err);
  process.exit(1);
});
