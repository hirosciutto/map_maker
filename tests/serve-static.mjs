// テスト用の最小スタティックサーバ(Node組み込み http のみ)。
// 以前は `python3 -m http.server` を子プロセスで起動していたが、環境によっては
// python3 のループバック待受がブロックされることがあるため、依存を減らす目的で
// Node 内蔵サーバへ置き換えた(挙動は同じ: REPO_ROOT 配下を静的配信するだけ)。
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

/**
 * rootDir 配下を静的配信する http サーバを起動する。
 * @returns {Promise<{port: number, close: () => Promise<void>}>}
 */
export function startStaticServer(rootDir, port) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      let pathname = decodeURIComponent(url.pathname);
      if (pathname === "/") pathname = "/index.html";
      const filePath = path.join(rootDir, pathname);
      if (!filePath.startsWith(rootDir)) {
        res.writeHead(403);
        res.end();
        return;
      }
      const body = await readFile(filePath);
      const type = CONTENT_TYPES[path.extname(filePath)] || "application/octet-stream";
      // テスト/プレビュー用サーバなのでブラウザキャッシュを無効化する(ファイル編集後の
      // 再読込で古い内容を見てしまう混乱を避けるため)。
      res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(body);
    } catch (error) {
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      resolve({
        port,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
