// 홈 정적 콘텐츠·광고 로더 정책 검증:  node --test tests/*.test.mjs
// - 애드센스 '게시자 콘텐츠가 없는 화면에 광고' 대응: 404·오류·기본 문구 기사 화면에는 광고 로더를 넣지 않는다
// - 애드센스 '가치가 별로 없는 콘텐츠' 대응: 홈 첫 응답 HTML에 소개·안내 정적 섹션과 최신 목록을 채운다
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { onRequest } from '../functions/_middleware.js';
import { adsenseAllowed, normalizeArticle, composeFromRow, ADSENSE_CLIENT } from '../functions/_lib/news-article.js';

const INDEX = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const ARTICLE_SHELL = readFileSync(new URL('../news-article.html', import.meta.url), 'utf8');
const ROBOTS = readFileSync(new URL('../robots.txt', import.meta.url), 'utf8');
const ADS_SRC = 'pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
// 실제로 광고 로더를 실행하는 <script> 태그만 센다(클라이언트 JS 안의 문자열·주석과 구분).
const ADS_TAG = /<script\b[^>]*\bsrc="https:\/\/pagead2\.googlesyndication\.com\/pagead\/js\/adsbygoogle\.js\?client=ca-pub-7580844551436092"/g;

const POST_ROWS = [
  { id: '111', title: '고부천·들녘 화합 한마당 <12/29>', content: '행사 안내', mediaType: 'image', mediaUrl: 'https://img.example.com/a.jpg', startDate: '2026-12-29', endDate: '2026-12-29', place: '영원면 풍월리종점', author: '정읍문화소식' },
  { id: '112', title: '지난 전시', content: '전시 안내', mediaType: 'image', mediaUrl: 'https://img.example.com/b.jpg', startDate: '2026-12-10', endDate: '2026-12-20', place: '정읍시립미술관', author: '정읍문화소식' },
  { id: '113', title: '참가사진 글', content: '[참가사진] 소감', mediaType: 'image', mediaUrl: 'https://img.example.com/c.jpg', startDate: '2026-12-28', endDate: '2026-12-28', place: '행사참가사진', author: '시민' },
  { id: '114', title: '내년 행사', content: '안내', mediaType: 'image', mediaUrl: 'https://img.example.com/d.jpg', startDate: '2027-01-05', endDate: '2027-01-05', place: '연지아트홀', author: '정읍문화소식' },
  { id: '115', title: '이미지 없는 글', content: '안내', mediaType: 'image', mediaUrl: '', startDate: '2026-12-30', endDate: '2026-12-30', place: '어딘가', author: '시민' }
];

const NEWS_ROWS = [
  { id: 2430, title: '86년 전 새긴 바위글씨', source: 'domin.co.kr', url: 'https://www.domin.co.kr/x', published_at: '2026-12-27T03:19:00.000Z', approved_day: '2026-12-29' },
  { id: 2438, title: '하모니카 공연', source: 'domin.co.kr', url: 'https://www.domin.co.kr/y', published_at: '2026-12-28T05:22:00.000Z', approved_day: '2026-12-29' }
];

function homeDb({ posts = POST_ROWS, news = NEWS_ROWS, postsThrow = false } = {}) {
  return {
    prepare(sql) {
      return {
        async all() {
          if (/FROM posts/i.test(sql)) {
            if (postsThrow) throw new Error('D1 오류');
            return { results: posts };
          }
          if (/FROM news_items/i.test(sql)) return { results: news };
          throw new Error('예상하지 못한 SQL: ' + sql);
        },
        bind() { throw new Error('bind를 쓰지 않는 쿼리여야 한다: ' + sql); },
        async first() { throw new Error('first를 쓰지 않는 쿼리여야 한다: ' + sql); }
      };
    }
  };
}

function homeContext(db) {
  return {
    request: new Request('https://www.jeongeup-art.com/'),
    env: { ds: db },
    next: async () => new Response(INDEX, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  };
}

// 홈 목록 정렬은 '오늘' 날짜를 기준으로 하므로, 실행하는 날에 따라 결과가 흘러가지 않게 날짜를 고정한다.
async function withFixedNow(iso, fn) {
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(iso);
      else super(...args);
    }
    static now() { return new RealDate(iso).getTime(); }
  }
  globalThis.Date = FixedDate;
  try {
    return await fn();
  } finally {
    globalThis.Date = RealDate;
  }
}

test('홈 정적 HTML: 소개·이용 안내·문화공간·FAQ·운영원칙·noscript와 기본 시맨틱 구조가 있다', () => {
  assert.match(INDEX, /<h1>정읍문화소식<\/h1>/);
  assert.match(INDEX, /<meta name="description" content="[^"]{40,}"/);
  assert.match(INDEX, /<main id="top">/);
  assert.match(INDEX, /<footer>/);
  assert.match(INDEX, /<noscript>[\s\S]*소개[\s\S]*<\/noscript>/);
  for (const id of ['about', 'guide', 'venues', 'faq', 'editorial']) {
    assert.match(INDEX, new RegExp(`<section id="${id}"`), `정적 섹션 #${id}가 있어야 한다`);
  }
  assert.doesNotMatch(INDEX, /준비 중/);
  assert.match(INDEX, /href="\/privacy"/);
  assert.match(INDEX, /href="\/terms"/);
  assert.match(INDEX, /nockd61@gmail\.com/);
});

test('안내 5개 섹션은 기본이 접힌 <details> 아코디언이고 클릭 안내·해시 열기 스크립트가 있다', () => {
  const ids = ['about', 'guide', 'venues', 'faq', 'editorial'];
  // #noticePreview 바로 다음에 안내 5개 섹션이 순서대로 놓여 있다.
  const order = [...INDEX.matchAll(/<section id="(noticePreview|about|guide|venues|faq|editorial)" class="wrap /g)].map((m) => m[1]);
  assert.deepEqual(order, ['noticePreview', ...ids]);
  for (const id of ids) {
    const start = INDEX.indexOf(`<section id="${id}" class="wrap site-info"`);
    assert.ok(start >= 0, `#${id} 섹션이 있어야 한다`);
    const block = INDEX.slice(start, INDEX.indexOf('</section>', start));
    assert.match(block, /<details class="info-collapse">/, `#${id}는 <details> 아코디언이어야 한다`);
    assert.doesNotMatch(block, /<details[^>]*\bopen\b/, `#${id}는 기본이 접힘 상태여야 한다`);
    assert.match(block, /<summary>\s*<h2 id="[A-Za-z]+Title" class="section-title">[^<]+<\/h2>\s*<span class="info-toggle"/, `#${id} 제목 줄이 <summary>`);
    assert.match(block, /펼치기 ▾/);
    assert.match(block, /접기 ▴/);
    assert.match(block, /<div class="info-body">\s*<\S/, `#${id} 본문은 접힌 상태에서도 DOM에 남는다`);
  }
  // 해시(#about 등)로 들어오거나 해시가 바뀌면 해당 <details>를 펼친다.
  assert.match(INDEX, /addEventListener\('hashchange', openInfoSectionFromHash\)/);
  assert.match(INDEX, /addEventListener\('DOMContentLoaded', openInfoSectionFromHash\)/);
  assert.match(INDEX, /if \(!found\.details\.open\) found\.details\.open = true;/);
});

test('홈에는 광고 로더가 1개, 기사 껍데기에는 광고 로더가 없고 토큰만 있다', () => {
  assert.equal((INDEX.match(ADS_TAG) || []).length, 1);
  assert.match(INDEX, new RegExp(ADSENSE_CLIENT));
  assert.equal((ARTICLE_SHELL.match(ADS_TAG) || []).length, 0, '기사 껍데기에는 광고 로더 스크립트 태그가 없어야 한다');
  assert.match(ARTICLE_SHELL, /<!--ADSENSE_LOADER-->/);
});

test('404.html은 광고 없이 noindex와 홈 링크를 제공한다', () => {
  assert.ok(existsSync(new URL('../404.html', import.meta.url)), '404.html이 있어야 임의 주소가 홈 HTML(광고 포함)로 200 응답하지 않는다');
  const notFound = readFileSync(new URL('../404.html', import.meta.url), 'utf8');
  assert.doesNotMatch(notFound, /googlesyndication|adsbygoogle|ca-pub-/);
  assert.match(notFound, /<meta name="robots" content="noindex, follow">/);
  assert.match(notFound, /<h1>[^<]+<\/h1>/);
  assert.match(notFound, /href="\/"/);
});

test('robots.txt는 관리자 화면과 API를 막는다', () => {
  assert.match(ROBOTS, /^Disallow: \/news-admin$/m);
  assert.match(ROBOTS, /^Disallow: \/news-admin\.html$/m);
  assert.match(ROBOTS, /^Disallow: \/api\/$/m);
  assert.match(ROBOTS, /Sitemap: https:\/\/www\.jeongeup-art\.com\/sitemap\.xml/);
});

test('홈 첫 응답 HTML에 최신 문화소식과 오늘의 정읍 뉴스가 서버에서 채워진다', async () => {
  // 2026-12-29에 작성한 기대 순서(다가오는 행사 111·114 → 지난 행사 112)를 그날 기준으로 검증한다.
  const response = await withFixedNow('2026-12-29T01:00:00.000Z', () => onRequest(homeContext(homeDb())));
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<!--SSR_EVENTS_START-->/);
  // 다가오는 행사(가까운 날짜순)가 먼저, 지난 행사는 뒤로. 참가사진·이미지 없는 글은 빠진다.
  const cards = html.match(/<article class="card ssr-card" id="post-[^"]+">/g) || [];
  assert.deepEqual(cards.map((c) => c.match(/post-(\d+)/)[1]), ['111', '114', '112']);
  assert.match(html, /href="\/\?post=111"/);
  assert.match(html, /고부천·들녘 화합 한마당 &lt;12\/29&gt;/, '제목은 HTML 이스케이프해서 넣는다');
  assert.match(html, /2026\.12\.29\(화\)/);
  assert.doesNotMatch(html, /id="post-113"|id="post-115"/);
  // 뉴스 카드는 우리 사이트 기사 페이지로 연결한다.
  assert.match(html, /<a class="today-news-card" href="\/news-article\?id=2430">/);
  assert.match(html, /<a class="today-news-card" href="\/news-article\?id=2438">/);
  assert.match(html, /86년 전 새긴 바위글씨/);
  assert.doesNotMatch(html, /오늘의 뉴스가 준비 중/);
});

test('홈 목록 조회가 실패해도 원래 문서를 200으로 그대로 내려보낸다', async () => {
  const response = await onRequest(homeContext(homeDb({ postsThrow: true })));
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<!--SSR_EVENTS_START-->\s*<div class="ssr-empty">/);
  assert.match(html, /<!--SSR_NEWS_START-->/);
  assert.match(html, /id="about"/);
});

test('기본 문구 기사(가치 낮은 글) 화면에는 광고 로더가 들어가지 않는다', async () => {
  const baseRow = {
    id: 2430, title: '바위글씨 기사', source: 'domin.co.kr', url: 'https://www.domin.co.kr/x',
    published_at: '2026-12-27T03:19:00.000Z', approved_day: '2026-12-29', featured_order: 1,
    article_title: null, article_summary: null, article_body: null, article_image: null, article_reviewed: 0
  };
  const composed = composeFromRow(baseRow);
  const rows = [
    baseRow,
    { ...baseRow, article_title: composed.title, article_summary: composed.summary, article_body: composed.body, article_reviewed: 1 }
  ];
  for (const row of rows) {
    const db = {
      prepare() { return { bind() { return { async first() { return row; } }; } }; }
    };
    const context = {
      request: new Request('https://www.jeongeup-art.com/news-article?id=2430'),
      env: { ds: db },
      next: async () => new Response(ARTICLE_SHELL, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    };
    const response = await onRequest(context);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.doesNotMatch(html, ADS_TAG, '기본 문구 기사에는 광고 로더가 없어야 한다');
    assert.doesNotMatch(html, /ADSENSE_LOADER/);
  }
});

test('운영자가 검토해 저장한 실제 본문 기사에는 광고 로더가 1개 들어간다', async () => {
  const body = '정읍시가 2027년 마을기업 지정에 참여할 기업을 모집한다. '.repeat(8).trim()
    + '\n\n신청은 정읍시청 일자리경제과에서 받는다.';
  const row = {
    id: 2430, title: '바위글씨 기사', source: 'domin.co.kr', url: 'https://www.domin.co.kr/x',
    published_at: '2026-12-27T03:19:00.000Z', approved_day: '2026-12-29', featured_order: 1,
    article_title: '정읍, 2027 마을기업 참여기업 모집', article_summary: '정읍시가 참여기업을 모집한다.',
    article_body: body, article_image: null, article_reviewed: 1
  };
  const db = { prepare() { return { bind() { return { async first() { return row; } }; } }; } };
  const context = {
    request: new Request('https://www.jeongeup-art.com/news-article?id=2430'),
    env: { ds: db },
    next: async () => new Response(ARTICLE_SHELL, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  };
  const html = await (await onRequest(context)).text();
  assert.equal((html.match(ADS_TAG) || []).length, 1);
  assert.match(html, /<script async data-adsense-loader="1" src="https:\/\/pagead2\.googlesyndication\.com\/pagead\/js\/adsbygoogle\.js\?client=ca-pub-7580844551436092"/);
  assert.doesNotMatch(html, /ADSENSE_LOADER/);
});

test('404 기사·D1 오류 화면에는 광고 로더가 없다', async () => {
  const missingDb = { prepare() { return { bind() { return { async first() { return null; } }; } }; } };
  const notFound = await onRequest({
    request: new Request('https://www.jeongeup-art.com/news-article?id=1'),
    env: { ds: missingDb },
    next: async () => new Response(ARTICLE_SHELL, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  });
  assert.equal(notFound.status, 404);
  const notFoundHtml = await notFound.text();
  assert.doesNotMatch(notFoundHtml, ADS_TAG);
  assert.doesNotMatch(notFoundHtml, /ADSENSE_LOADER/);
  assert.match(notFoundHtml, /noindex/);
  assert.match(notFoundHtml, /href="\/#todayNewsTitle"/);

  const errorDb = { prepare() { return { bind() { return { async first() { throw new Error('D1 오류'); } }; } }; } };
  const failed = await onRequest({
    request: new Request('https://www.jeongeup-art.com/news-article?id=1'),
    env: { ds: errorDb },
    next: async () => new Response(ARTICLE_SHELL, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  });
  assert.equal(failed.status, 200);
  const failedHtml = await failed.text();
  assert.doesNotMatch(failedHtml, ADS_TAG);
  assert.doesNotMatch(failedHtml, /ADSENSE_LOADER/);
});

test('adsenseAllowed: 검토된 실제 본문이 충분히 길 때만 허용한다', () => {
  const baseRow = {
    id: 1, title: '제목', source: 'domin.co.kr', url: 'https://www.domin.co.kr/x',
    published_at: '2026-12-27T03:19:00.000Z', approved_day: '2026-12-29',
    article_title: '제목', article_summary: '요약', article_body: '짧은 본문', article_reviewed: 1
  };
  assert.equal(adsenseAllowed(normalizeArticle(baseRow)), false, '200자 미만이면 광고 없음');
  assert.equal(adsenseAllowed(normalizeArticle({ ...baseRow, article_body: '가'.repeat(250), article_reviewed: 0 })), false, '검토 전 초안이면 광고 없음');
  assert.equal(adsenseAllowed(normalizeArticle({ ...baseRow, article_body: null, article_reviewed: 1 })), false, '본문이 없으면 광고 없음');
  assert.equal(adsenseAllowed(normalizeArticle({ ...baseRow, article_body: '가'.repeat(250) })), true);
  assert.equal(adsenseAllowed(null), false);
});
