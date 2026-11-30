import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost } from '../functions/api/parse.js';

function submit(url, key = 'test-only') {
  const request = new Request('https://example.com/api/parse', {
    method: 'POST', headers: { Origin: 'https://example.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  return onRequestPost({ request, env: { REDFOX_API_KEY: key } });
}

test('五个平台采用对应接口，只返回有效且去重的媒体链接', async (t) => {
  for (const [host, endpoint] of Object.entries({
    'v.douyin.com': 'douyin', 'kuaishou.com': 'kuaishou', 'xhslink.com': 'xhs',
    'b23.tv': 'bilibili', 'youtu.be': 'youtube',
  })) {
    const url = 'https://' + host + '/abc';
    const media = 'https://cdn.example/a';
    const mock = t.mock.method(globalThis, 'fetch', async (target, options) => {
      assert.equal(target, 'https://redfox.hk/story/api/parseWork/videoDownload/' + endpoint);
      assert.equal(options.headers.REDFOX_API_KEY, 'test-only');
      assert.equal(JSON.parse(options.body).url, url);
      return Response.json({ code: 2000, data: { resources: [
        { type: 'audio', downloadUrl: media }, { url: media }, { url: 'javascript:void(0)' },
      ] } });
    });
    const response = await submit(url);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).items, [{ label: '音频', url: media }]);
    assert.equal(mock.mock.callCount(), 1);
    mock.mock.restore();
  }
});

test('跳转站、未知域名或缺少密钥时不调用上游', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => { throw new Error(); });
  for (const host of ['tiktok.com', 'weibo.com', 'douyin.com.example.org']) {
    assert.equal((await submit('https://' + host)).status, 400);
  }
  assert.equal((await submit('https://b23.tv/example', '')).status, 503);
  assert.equal(mock.mock.callCount(), 0);
});

test('上游返回空结果、鉴权失败或限流时给出失败状态', async (t) => {
  for (const [status, expected] of [[200, 422], [401, 502], [429, 429]]) {
    const mock = t.mock.method(globalThis, 'fetch', () => Response.json({ data: {} }, { status }));
    assert.equal((await submit('https://b23.tv/example')).status, expected);
    mock.mock.restore();
  }
});

test('使用 Pages 支持的手动重定向模式，不携带密钥跟随上游跳转', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async (_target, options) => {
    assert.equal(options.redirect, 'manual');
    return Response.redirect('https://example.org/elsewhere', 307);
  });
  const response = await submit('https://b23.tv/example');
  assert.equal(response.status, 502);
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(mock.mock.calls[0].arguments[1].redirect, 'manual');
});
