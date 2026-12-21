// 기사 상세 페이지·공개 뉴스 API 검증:  node --test tests/*.test.mjs
// - article_body/article_title/article_summary가 비어 있어도 게시된 기사는 200으로 렌더된다
// - 없는 기사·잘못된 번호는 404 + noindex
// - 사이트맵에 본문이 없는 게시 기사도 들어간다
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { onRequest } from '../functions/_middleware.js';
import { onRequestGet as newsApi } from '../functions/api/news.js';
import { composeFromRow, normalizeArticle, AI_REVIEWED_NOTICE, BASIC_INFO_NOTICE } from '../functions/_lib/news-article.js';

const SHELL = readFileSync(new URL('../news-article.html', import.meta.url), 'utf8');

const BASE_ROW = {
  id: 2229,
  title: "정읍시, 2027년 마을기업 지정 참여기업 모집… '지역경제 활성화' 나선다 !",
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

function fakeDb({ article = null, sitemap = [], articleThrows = false, sitemapThrows = false } = {}) {
  return {
    prepare(sql) {
      const isSitemap = /SELECT id, published_at, approved_day/.test(sql) && /ORDER BY featured_order/.test(sql);
      const isArticle = /WHERE id = \? AND approved_day IS NOT NULL/.test(sql);
      return {
        bind(id) {
          return {
            async first() {
              if (isArticle) {
                if (articleThrows) throw new Error('D1 오류');
                return typeof article === 'function' ? article(id) : article;
              }
              throw new Error('예상하지 못한 first 호출: ' + sql);
            }
          };
        },
        async all() {
          if (isSitemap) {
            if (sitemapThrows) throw new Error('D1 오류');
            return { results: sitemap };
          }
          throw new Error('예상하지 못한 all 호출: ' + sql);
        }
      };
    }
  };
}

function context(url, db) {
  return {
    request: new Request(url),
    env: { ds: db },
    next: async () => new Response(SHELL, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  };
}

test('본문 컬럼이 모두 비어 있어도 게시된 기사 페이지는 200으로 렌더된다', async () => {
  const db = fakeDb({ article: BASE_ROW });
  const response = await onRequest(context('https://www.jeongeup-art.com/news-article?id=2229', db));
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<title>정읍시, 2027년 마을기업 지정 참여기업 모집… &#39;지역경제 활성화&#39; 나선다 ! \| 정읍문화소식<\/title>/);
  assert.match(html, /<h1>정읍시, 2027년 마을기업 지정 참여기업 모집… &#39;지역경제 활성화&#39; 나선다 !<\/h1>/);
  assert.match(html, /정읍문화소식 · 2026-12-21 · 아시아통신 원문 게재 2026-12-19/);
  assert.match(html, /아시아통신에서 2026년 12월 19일 보도한 정읍 지역 소식입니다\./);
  assert.match(html, /아시아통신에서 2026년 12월 19일 「정읍시, 2027년 마을기업 지정 참여기업 모집… &#39;지역경제 활성화&#39; 나선다 !」 기사를 보도했습니다\./);
  assert.match(html, /<a href="https:\/\/news\.google\.com\/rss\/articles\/abc\?oc=5" target="_blank" rel="noopener noreferrer">아시아통신 원문 보기<\/a>/);
  assert.doesNotMatch(html, /noindex/);
  assert.doesNotMatch(html, />null</, '컬럼이 비었다고 null을 출력하면 안 된다');
  const articleHtml = html.match(/<article id="article">([\s\S]*?)<\/article>/)[1];
  assert.doesNotMatch(articleHtml, /AI가 원문을 바탕으로/, '본문 초안이 없는데 AI 검토 문구를 쓰면 안 된다');
  assert.ok(articleHtml.includes(`<footer>${BASIC_INFO_NOTICE} 출처: `), '원문 메타로 정리한 글에는 기본 정보 안내를 보여 준다');
});

test('원문 이미지가 있으면 본문 위에 보여 주고 og:image에도 쓴다', async () => {
  const db = fakeDb({ article: { ...BASE_ROW, article_image: 'https://img.example.com/news.jpg' } });
  const html = await (await onRequest(context('https://www.jeongeup-art.com/news-article?id=2229', db))).text();
  assert.match(html, /<figure class="article-image"><img src="https:\/\/img\.example\.com\/news\.jpg"/);
  assert.match(html, /<meta property="og:image" content="https:\/\/img\.example\.com\/news\.jpg">/);
});

test('관리자가 검토해 저장한 본문이 있으면 그 본문과 AI 검토 안내를 보여 준다', async () => {
  const db = fakeDb({ article: {
    ...BASE_ROW,
    article_title: '정읍, 내년 마을기업 참여기업 모집',
    article_summary: '정읍시가 2027년 마을기업 참여기업을 모집한다.',
    article_body: '정읍시가 2027년 마을기업 지정에 참여할 기업을 모집한다.\n\n신청은 정읍시청에서 받는다.',
    article_reviewed: 1,
    article_image: ''
  } });
  const html = await (await onRequest(context('https://www.jeongeup-art.com/news-article?id=2229', db))).text();
  assert.match(html, /<h1>정읍, 내년 마을기업 참여기업 모집<\/h1>/);
  assert.match(html, /<div id="body"><p>정읍시가 2027년 마을기업 지정에 참여할 기업을 모집한다\.<\/p><p>신청은 정읍시청에서 받는다\.<\/p><\/div>/);
  assert.match(html, /AI가 원문을 바탕으로 작성하고 관리자가 검토한 글입니다\./);
  assert.doesNotMatch(html, /<figure class="article-image"/);
});

test('기본 문구로 채워 저장한 본문(article_reviewed=1)에는 AI 문구 대신 기본 정보 안내를 보여 준다', async () => {
  const composed = composeFromRow({ ...BASE_ROW, article_body: '' });
  const row = {
    ...BASE_ROW,
    article_title: composed.title,
    article_summary: composed.summary,
    article_body: composed.body,
    article_image: '',
    article_reviewed: 1
  };
  const html = await (await onRequest(context('https://www.jeongeup-art.com/news-article?id=2229', fakeDb({ article: row })))).text();
  assert.ok(html.includes(`<footer>${BASIC_INFO_NOTICE} 출처: `));
  assert.doesNotMatch(html, /AI가 원문을 바탕으로/, '기본 문구는 AI가 쓴 글이 아니다');
});

test('관리자 검토 전 초안(article_reviewed=0)에는 AI 작성 문구를 내지 않는다', async () => {
  const db = fakeDb({ article: {
    ...BASE_ROW,
    article_title: '정읍, 내년 마을기업 참여기업 모집',
    article_summary: '정읍시가 2027년 마을기업 참여기업을 모집한다.',
    article_body: '정읍시가 2027년 마을기업 지정에 참여할 기업을 모집한다.\n\n신청은 정읍시청에서 받는다.',
    article_reviewed: 0
  } });
  const html = await (await onRequest(context('https://www.jeongeup-art.com/news-article?id=2229', db))).text();
  assert.doesNotMatch(html, /AI가 원문을 바탕으로/);
  assert.ok(html.includes('<footer>출처: '), '초안에는 안내 문구 없이 출처만 보여 준다');
});

test('없는 기사 번호는 404와 noindex를 돌려준다', async () => {
  const db = fakeDb({ article: null });
  const response = await onRequest(context('https://www.jeongeup-art.com/news-article?id=999999', db));
  assert.equal(response.status, 404);
  const html = await response.text();
  assert.match(html, /noindex/);
  assert.match(html, /기사를 찾을 수 없습니다/);
});

test('기사 번호가 없거나 잘못되면 404', async () => {
  const db = fakeDb();
  for (const query of ['', '?id=abc', '?id=0', '?id=-3']) {
    const response = await onRequest(context('https://www.jeongeup-art.com/news-article' + query, db));
    assert.equal(response.status, 404, query);
  }
});

test('D1 조회가 실패하면 404 대신 원래 문서를 200으로 돌려준다', async () => {
  const db = fakeDb({ articleThrows: true });
  const response = await onRequest(context('https://www.jeongeup-art.com/news-article?id=2229', db));
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /기사를 불러오는 중입니다/);
  assert.doesNotMatch(html, /noindex/);
});

test('사이트맵은 본문이 비어 있는 게시 기사도 포함한다', async () => {
  const db = fakeDb({ sitemap: [{ id: 2229, published_at: '2026-12-19T00:51:00.000Z', approved_day: '2026-12-21' }] });
  const response = await onRequest(context('https://www.jeongeup-art.com/sitemap.xml', db));
  assert.equal(response.status, 200);
  const xml = await response.text();
  assert.match(xml, /<loc>https:\/\/www\.jeongeup-art\.com\/news-article\?id=2229<\/loc>/);
  assert.match(xml, /<lastmod>2026-12-19<\/lastmod>/);
  assert.equal((xml.match(/<url>/g) || []).length, 2);
});

test('공개 뉴스 API: 본문이 없어도 게시된 기사 상세를 200으로 돌려준다', async () => {
  const db = {
    prepare() {
      return {
        bind() { return { async first() { return BASE_ROW; } }; }
      };
    }
  };
  const response = await newsApi({ env: { ds: db }, request: new Request('https://www.jeongeup-art.com/api/news?id=2229') });
  assert.equal(response.status, 200);
  const { article } = await response.json();
  assert.equal(article.id, 2229);
  assert.match(article.title, /마을기업/);
  assert.match(article.summary, /아시아통신에서 2026년 12월 19일/);
  assert.match(article.body, /아시아통신에서 2026년 12월 19일/);
  assert.equal(article.hasBody, false);
  assert.equal(article.reviewed, false);
  assert.equal(article.composed, true);
  assert.equal(article.ai_reviewed, false);
  assert.equal(article.notice, BASIC_INFO_NOTICE);
  assert.equal(article.source_url, BASE_ROW.url);
  assert.equal(article.approved_day, '2026-12-21');
  assert.equal(article.image, '');
});

test('공개 뉴스 API: 기본 문구로 저장한 본문은 AI 작성이 아닌 기본 정보 글로 구분한다', async () => {
  const composed = composeFromRow({ ...BASE_ROW, article_body: '' });
  const row = {
    ...BASE_ROW,
    article_title: composed.title,
    article_summary: composed.summary,
    article_body: composed.body,
    article_reviewed: 1
  };
  const db = {
    prepare() {
      return { bind() { return { async first() { return row; } }; } };
    }
  };
  const response = await newsApi({ env: { ds: db }, request: new Request('https://www.jeongeup-art.com/api/news?id=2229') });
  assert.equal(response.status, 200);
  const { article } = await response.json();
  assert.equal(article.reviewed, true);
  assert.equal(article.hasBody, true);
  assert.equal(article.composed, true);
  assert.equal(article.ai_reviewed, false);
  assert.equal(article.notice, BASIC_INFO_NOTICE);
  assert.notEqual(article.notice, AI_REVIEWED_NOTICE);
});

test('공개 뉴스 API: 없는 기사는 404', async () => {
  const db = {
    prepare() {
      return { bind() { return { async first() { return null; } }; } };
    }
  };
  const response = await newsApi({ env: { ds: db }, request: new Request('https://www.jeongeup-art.com/api/news?id=999999') });
  assert.equal(response.status, 404);
});

test('기본 본문은 행에 있는 제목·언론사·날짜만 사용한다', () => {
  const composed = composeFromRow(BASE_ROW);
  assert.equal(composed.title, BASE_ROW.title);
  assert.match(composed.summary, /아시아통신/);
  assert.match(composed.body, /2026년 12월 19일/);
  assert.match(composed.body, /2026년 12월 21일/);
  const empty = { ...BASE_ROW, approved_day: null, published_at: '' };
  const fallback = composeFromRow(empty);
  assert.doesNotMatch(fallback.summary, /undefined|null|Invalid/);
  assert.doesNotMatch(fallback.body, /undefined|null|Invalid/);
  const normalized = normalizeArticle({ ...BASE_ROW, source: '', article_image: 'javascript:alert(1)' });
  assert.equal(normalized.source, '원문');
  assert.equal(normalized.image, '');
});
