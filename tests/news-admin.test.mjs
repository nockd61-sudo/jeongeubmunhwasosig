// news-admin.js 로컬 검증:  node --test tests/
// - RSS 응답 파싱과 후보 저장(batch)
// - 검색 피드가 HTML/오류를 돌려줄 때 JSON 오류로 응답하는지
// - 처리 중 예외가 나도 HTML이 아닌 JSON을 돌려주는지
import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/news-admin.js';

const PASSWORD = 'test-password-0123456789';
const encoder = new TextEncoder();

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <item>
    <title>정읍시, 겨울 문화축제 다음 달 개최 - 전북일보</title>
    <link>https://news.google.com/rss/articles/aaa</link>
    <pubDate>${new Date(Date.now() - 3600000).toUTCString()}</pubDate>
    <source url="https://www.jjan.kr">전북일보</source>
  </item>
  <item>
    <title>정읍 농특산물 판매 확대 &amp; 직거래 장터 - 연합뉴스</title>
    <link>https://news.google.com/rss/articles/bbb</link>
    <pubDate>${new Date(Date.now() - 7200000).toUTCString()}</pubDate>
    <source url="https://www.yna.co.kr">연합뉴스</source>
  </item>
  <item>
    <title>전주시 겨울 축제 안내 - 뉴시스</title>
    <link>https://news.google.com/rss/articles/ccc</link>
    <pubDate>${new Date(Date.now() - 3600000).toUTCString()}</pubDate>
    <source url="https://www.newsis.com">뉴시스</source>
  </item>
  <item>
    <title>정읍 오래된 기사 - 전북일보</title>
    <link>https://news.google.com/rss/articles/ddd</link>
    <pubDate>${new Date(Date.now() - 10 * 86400000).toUTCString()}</pubDate>
    <source url="https://www.jjan.kr">전북일보</source>
  </item>
</channel></rss>`;

class MockDb {
  constructor(options = {}) {
    this.options = options;
    this.prepared = [];
    this.batches = 0;
  }
  prepare(sql) {
    const options = this.options;
    if (options.failPrepare && options.failPrepare.test(sql)) throw new Error('D1 인스턴스를 사용할 수 없습니다.');
    const record = { sql, args: [] };
    this.prepared.push(record);
    const statement = {
      sql,
      bind(...args) { record.args = args; statement.args = args; return statement; },
      async run() { return { meta: { changes: 1 } }; },
      async all() {
        if (/PRAGMA table_info/i.test(sql)) {
          return { results: ['id', 'title', 'source', 'url', 'published_at', 'approved_day', 'featured_order', 'created_at', 'article_title', 'article_summary', 'article_body', 'article_image', 'article_reviewed'].map(name => ({ name })) };
        }
        if (options.selectRows && options.selectRows.test(sql)) return { results: options.rows || [] };
        return { results: [] };
      },
      async first() {
        if (options.rowById && record.args.length && record.args[0] in options.rowById) return options.rowById[record.args[0]];
        if (options.row) return options.row;
        return null;
      }
    };
    return statement;
  }
  async batch(statements) {
    this.batches += 1;
    this.batchStatements = (this.batchStatements || []).concat(statements);
    return statements.map(() => ({ meta: { changes: 1 } }));
  }
}

async function adminCookie() {
  const expiry = String(Date.now() + 3600000);
  const key = await crypto.subtle.importKey('raw', encoder.encode(PASSWORD), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(expiry))), b => b.toString(16).padStart(2, '0')).join('');
  return `jeongeup_news_admin=${expiry}.${signature}`;
}

async function post(action, db, extraHeaders = { cad: 1 }) {
  return postData({ action }, db, extraHeaders);
}

async function postData(body, db, extraHeaders = { cad: 1 }) {
  const request = new Request('https://www.jeongeup-art.com/api/news-admin', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Origin': 'https://www.jeongeup-art.com',
      'Cookie': await adminCookie(),
      ...extraHeaders
    },
    body: JSON.stringify(body)
  });
  return onRequest({ request, env: { ds: db, NEWS_ADMIN_PASSWORD: PASSWORD } });
}

test('refresh: RSS를 파싱해 정읍 기사만 저장하고 JSON을 돌려준다', async () => {
  const db = new MockDb();
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response(RSS, { status: 200, headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
  };
  try {
    const response = await post('refresh', db);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') || '', /application\/json/);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.count, 2, '정읍 기사 + 3일 이내만 남아야 한다');
    assert.equal(body.added, 2);
    assert.equal(calls.length, 1);

    const inserts = db.prepared.filter(record => /INSERT OR IGNORE INTO news_items/i.test(record.sql));
    assert.equal(inserts.length, 2);
    assert.ok(inserts.every(record => record.args[0].includes('정읍')));
    assert.ok(db.batches >= 1, 'D1 batch로 묶어 저장해야 한다');
    assert.equal(db.prepared.filter(record => /CREATE TABLE/i.test(record.sql)).length, 2, '스키마 확인은 첫 요청에서 한 번만');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('refresh: 모든 피드가 HTML/오류를 돌려주면 502 JSON 오류로 응답한다', async () => {
  const db = new MockDb();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<!DOCTYPE html><html><body>동의가 필요합니다</body></html>', {
    status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }
  });
  try {
    const response = await post('refresh', db);
    assert.equal(response.status, 502);
    assert.match(response.headers.get('content-type') || '', /application\/json/);
    const body = await response.json();
    assert.match(body.error, /기사 검색에 실패했습니다/);
    assert.doesNotMatch(JSON.stringify(body), /<!DOCTYPE/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('refresh: 네트워크 예외도 JSON 502로 돌려준다', async () => {
  const db = new MockDb();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('network down'); };
  try {
    const response = await post('refresh', db);
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.match(body.error, /기사 검색에 실패했습니다/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('refresh: Google 뉴스가 HTML을 주면 Bing 피드로 대체한다', async () => {
  const bing = `<?xml version="1.0" encoding="utf-8" ?><rss version="2.0"><channel>
    <item>
      <title>[정읍소식]시, 다산목민대상 본상 수상</title>
      <link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=abc&amp;url=https%3a%2f%2fwww.newsis.com%2fview%2fNISX20261204&amp;c=1&amp;mkt=ko-kr</link>
      <pubDate>${new Date(Date.now() - 1800000).toUTCString()}</pubDate>
    </item>
  </channel></rss>`;
  const db = new MockDb();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes('news.google.com')) {
      return new Response('<!DOCTYPE html><html><body>차단</body></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    }
    return new Response(bing, { status: 200, headers: { 'Content-Type': 'application/rss+xml' } });
  };
  try {
    const response = await post('refresh', db);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.feed, 'Bing News');
    assert.equal(body.count, 1);
    const insert = db.prepared.find(record => /INSERT OR IGNORE INTO news_items/i.test(record.sql));
    assert.equal(insert.args[2], 'https://www.newsis.com/view/NISX20261204', '빙 링크에서 원문 주소를 뽑아야 한다');
    assert.equal(insert.args[1], 'newsis.com', '언론사 표기가 없으면 도메인을 쓴다');
    assert.equal(insert.args[0], '[정읍소식]시, 다산목민대상 본상 수상', '제목을 그대로 언론사로 쓰면 안 된다');
    assert.ok(calls.some(url => url.includes('bing.com')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('처리 중 예외(D1 오류)가 나도 HTML이 아닌 JSON 500을 돌려준다', async () => {
  const db = new MockDb({ failPrepare: /CREATE TABLE/ });
  const response = await post('refresh', db);
  assert.equal(response.status, 500);
  assert.match(response.headers.get('content-type') || '', /application\/json/);
  const body = await response.json();
  assert.match(body.error, /서버가 요청을 처리하지 못했습니다/);
});

test('로그인 쿠키가 없으면 401 JSON', async () => {
  const db = new MockDb();
  const request = new Request('https://www.jeongeup-art.com/api/news-admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Origin': 'https://www.jeongeup-art.com' },
    body: JSON.stringify({ action: 'refresh' })
  });
  const response = await onRequest({ request, env: { ds: db, NEWS_ADMIN_PASSWORD: PASSWORD } });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, '관리자 로그인이 필요합니다.');
});

test('허용되지 않은 메서드는 405 JSON', async () => {
  const db = new MockDb();
  const request = new Request('https://www.jeongeup-art.com/api/news-admin', { method: 'PUT' });
  const response = await onRequest({ request, env: { ds: db, NEWS_ADMIN_PASSWORD: PASSWORD } });
  assert.equal(response.status, 405);
  assert.match(response.headers.get('content-type') || '', /application\/json/);
});

const APPROVED_ROW = {
  id: 500,
  title: '정읍시, 2027년 마을기업 지정 참여기업 모집',
  source: '아시아통신',
  url: 'https://news.google.com/rss/articles/abc?oc=5',
  published_at: '2026-12-19T00:51:00.000Z',
  approved_day: '2026-12-21',
  featured_order: 1,
  article_title: null,
  article_summary: null,
  article_body: null,
  article_image: null,
  article_reviewed: 0
};

test('compose: 본문이 비어 있는 게시 기사를 기존 메타만으로 채운다', async () => {
  const db = new MockDb({ rowById: { 500: { ...APPROVED_ROW } } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<html><head><meta property="og:image" content="https://img.example.com/news.jpg"></head></html>', {
    status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }
  });
  try {
    const response = await postData({ action: 'compose', id: 500 }, db);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.match(body.article.title, /마을기업/);
    assert.match(body.article.summary, /아시아통신/);
    assert.match(body.article.summary, /2026년 12월 19일/);
    assert.match(body.article.body, /아시아통신/);
    assert.match(body.article.body, /마을기업/);
    assert.equal(body.article.image, 'https://img.example.com/news.jpg');
    const update = db.prepared.find(record => /UPDATE news_items SET article_title = \?, article_summary = \?, article_body = \?, article_image/i.test(record.sql));
    assert.ok(update, '본문·이미지를 저장해야 한다');
    assert.equal(update.args[4], 500);
    assert.equal(update.args[3], 'https://img.example.com/news.jpg');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('compose: 관리자가 검토해 저장한 본문은 덮어쓰지 않는다', async () => {
  const db = new MockDb({ rowById: { 500: { ...APPROVED_ROW, article_body: '이미 검토한 본문입니다.', article_reviewed: 1 } } });
  const response = await postData({ action: 'compose', id: 500 }, db);
  assert.equal(response.status, 409);
});

test('save: 먼저 AI 초안을 만들지 않아도 직접 쓴 본문을 저장할 수 있다', async () => {
  const db = new MockDb({ rowById: { 500: { id: 500 } } });
  const response = await postData({
    action: 'save', id: 500,
    title: '정읍시, 겨울 문화축제 다음 달 개최',
    summary: '정읍시가 다음 달 겨울 문화축제를 연다고 밝혔다.',
    body: '정읍시가 다음 달 겨울 문화축제를 연다. 시민 누구나 참여할 수 있으며 자세한 일정은 정읍시 공고에서 확인할 수 있다.'.repeat(2)
  }, db);
  assert.equal(response.status, 200);
  const update = db.prepared.find(record => /UPDATE news_items SET article_title = \?, article_summary = \?, article_body = \?, article_reviewed = 1/i.test(record.sql));
  assert.ok(update);
});

test('publish: 본문이 없는 기사 3개는 게시하면서 기존 메타로 기본 본문을 채운다', async () => {
  const now = new Date(Date.now() - 3600000).toISOString();
  const rows = [500, 501, 502].map((id, index) => ({
    ...APPROVED_ROW, id, title: `정읍 소식 ${id}번 기사 제목`, approved_day: null, featured_order: 99,
    published_at: now, url: `https://news.google.com/rss/articles/${id}`
  }));
  const db = new MockDb({ selectRows: /WHERE id IN/, rows });
  const response = await postData({ action: 'publish', ids: [500, 501, 502] }, db);
  assert.equal(response.status, 200);
  const fills = (db.batchStatements || []).filter(statement => /article_body = COALESCE\(NULLIF\(trim\(article_body\), ''\), \?\)/.test(statement.sql));
  assert.equal(fills.length, 3);
  assert.match(fills[0].args[4], /정읍 소식 500번 기사 제목/);
  assert.equal(fills[0].args[0], (await response.json()).day);
});

test('GET ?id=: 관리자 편집칸에 채울 기사 본문을 돌려준다', async () => {
  const db = new MockDb({ rowById: { 500: { ...APPROVED_ROW, article_title: '저장된 제목', article_summary: '저장된 요약', article_body: '저장된 본문', article_reviewed: 1 } } });
  const request = new Request('https://www.jeongeup-art.com/api/news-admin?id=500', {
    method: 'GET', headers: { 'Cookie': await adminCookie() }
  });
  const response = await onRequest({ request, env: { ds: db, NEWS_ADMIN_PASSWORD: PASSWORD } });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.article.title, '저장된 제목');
  assert.equal(body.article.body, '저장된 본문');
  assert.equal(body.article.reviewed, true);
  assert.equal(body.article.hasBody, true);
});
