/**
 * 정읍문화소식 SEO 미들웨어 (Cloudflare Pages Functions)
 *
 * 1) GET/HEAD /sitemap.xml          → D1의 승인된 기사까지 포함한 동적 사이트맵
 * 2) GET/HEAD /news-article?id=...  → 기사 제목·요약·본문을 서버에서 채운 HTML
 * 3) GET/HEAD /                     → 홈 첫 응답 HTML에 최신 문화소식·오늘의 정읍 뉴스 목록을
 *                                      서버에서 미리 채워 넣는다(JS를 실행하지 않는 크롤러·독자에게도
 *                                      실제 내용이 보이도록).
 *
 * 그 밖의 요청은 모두 그대로 통과시킨다(context.next()).
 * 어떤 단계에서 실패하더라도 원래 문서를 그대로 내려보내 사이트가 깨지지 않게 한다.
 */

import {
  SITE_ORIGIN,
  SITE_NAME,
  DEFAULT_OG_IMAGE,
  ADSENSE_CLIENT,
  normalizeArticle,
  adsenseAllowed,
  cleanText,
  escapeHtml,
  truncate,
  kstDay
} from './_lib/news-article.js';

const SEO_META_TOKEN = '<!--SEO_META-->';
const ADSENSE_TOKEN = '<!--ADSENSE_LOADER-->';
const ADSENSE_LOADER = `<script async data-adsense-loader="1" src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}" crossorigin="anonymous"></script>`;
const ARTICLE_PATHS = new Set(['/news-article', '/news-article.html']);
const HOME_PATHS = new Set(['/', '/index.html']);

// 홈 정적 목록 자리(<!--SSR_EVENTS_START--> … <!--SSR_EVENTS_END-->, 뉴스도 같은 형식)
const SSR_EVENTS_PATTERN = /<!--SSR_EVENTS_START-->[\s\S]*?<!--SSR_EVENTS_END-->/;
const SSR_NEWS_PATTERN = /<!--SSR_NEWS_START-->[\s\S]*?<!--SSR_NEWS_END-->/;
const HOME_EVENT_COUNT = 8;

const HOME_POSTS_SQL = `SELECT id, title, content, mediaType, mediaUrl, imageUrl,
    startDate, endDate, place, author, createdAt, created_at
  FROM posts
  ORDER BY COALESCE(createdAt, created_at, startDate) DESC`;

const HOME_NEWS_SQL = `SELECT id, title, source, url, published_at, approved_day
  FROM news_items
  WHERE approved_day IS NOT NULL
  ORDER BY approved_day DESC, featured_order ASC
  LIMIT 3`;

// article_body(본문)가 비어 있어도 기사 상세 페이지를 보여 준다.
// 예전에는 article_body IS NOT NULL을 요구해, 본문 초안을 만들지 않은 게시 기사가 모두 404였다.
const ARTICLE_SQL = `SELECT * FROM news_items
  WHERE id = ? AND approved_day IS NOT NULL`;

const SITEMAP_SQL = `SELECT id, published_at, approved_day
  FROM news_items
  WHERE approved_day IS NOT NULL
  ORDER BY featured_order ASC, approved_day DESC, published_at DESC`;

export async function onRequest(context) {
  const { request } = context;
  if (request.method !== 'GET' && request.method !== 'HEAD') return context.next();

  let pathname = '';
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return context.next();
  }

  if (pathname === '/sitemap.xml') {
    try {
      return await sitemapResponse(context);
    } catch (error) {
      console.error('사이트맵 생성 실패', error);
      return minimalSitemapResponse(request.method);
    }
  }

  if (ARTICLE_PATHS.has(pathname)) {
    try {
      return await articleResponse(context);
    } catch (error) {
      console.error('기사 페이지 생성 실패', error);
    }
  }

  if (HOME_PATHS.has(pathname)) {
    try {
      return await homeResponse(context);
    } catch (error) {
      console.error('홈 정적 목록 생성 실패', error);
    }
  }

  return context.next();
}

/* ------------------------------------------------------------------ *
 * 사이트맵
 * ------------------------------------------------------------------ */

async function sitemapResponse(context) {
  const { request, env } = context;
  const entries = [{ loc: `${SITE_ORIGIN}/`, changefreq: 'daily', priority: '1.0', lastmod: '' }];

  try {
    if (!env || !env.ds) throw new Error('D1 바인딩 ds가 없습니다.');
    const { results = [] } = await env.ds.prepare(SITEMAP_SQL).all();
    for (const row of results) {
      const id = Number(row?.id);
      if (!Number.isSafeInteger(id) || id < 1) continue;
      const lastmod = kstDay(row.published_at) || kstDay(row.approved_day);
      entries.push({
        loc: `${SITE_ORIGIN}/news-article?id=${id}`,
        lastmod,
        changefreq: 'daily',
        priority: '0.7'
      });
      if (lastmod && lastmod > entries[0].lastmod) entries[0].lastmod = lastmod;
    }
  } catch (error) {
    console.error('사이트맵 기사 조회 실패', error);
  }

  const body = buildSitemap(entries);
  return new Response(request.method === 'HEAD' ? null : body, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=300, s-maxage=300',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

function minimalSitemapResponse(method) {
  const body = buildSitemap([{ loc: `${SITE_ORIGIN}/`, changefreq: 'daily', priority: '1.0', lastmod: '' }]);
  return new Response(method === 'HEAD' ? null : body, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=300, s-maxage=300',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

function buildSitemap(entries) {
  const urls = entries.map((entry) => {
    const lines = [`    <loc>${xmlEscape(entry.loc)}</loc>`];
    if (entry.lastmod) lines.push(`    <lastmod>${xmlEscape(entry.lastmod)}</lastmod>`);
    if (entry.changefreq) lines.push(`    <changefreq>${entry.changefreq}</changefreq>`);
    if (entry.priority) lines.push(`    <priority>${entry.priority}</priority>`);
    return `  <url>\n${lines.join('\n')}\n  </url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

/* ------------------------------------------------------------------ *
 * 기사 페이지
 * ------------------------------------------------------------------ */

async function articleResponse(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const shell = await loadShell(context, url);

  const textHeaders = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' };
  if (!shell) return new Response('기사 페이지를 불러오지 못했습니다.', { status: 500, headers: textHeaders });
  if (!shell.ok) return shell;

  let html;
  try {
    html = await shell.text();
  } catch (error) {
    console.error('기사 원본 문서 읽기 실패', error);
    return new Response('기사 페이지를 불러오지 못했습니다.', { status: 500, headers: textHeaders });
  }

  const pageHeaders = { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff' };
  const id = Number(url.searchParams.get('id'));

  if (!Number.isSafeInteger(id) || id < 1) {
    return htmlResponse(renderNotFound(html), 404, pageHeaders, 'no-store');
  }

  let row = null;
  let lookupFailed = false;
  try {
    if (!env || !env.ds) throw new Error('D1 바인딩 ds가 없습니다.');
    row = await env.ds.prepare(ARTICLE_SQL).bind(id).first();
  } catch (error) {
    lookupFailed = true;
    console.error('기사 SEO 조회 실패', error);
  }

  // DB가 잠시 응답하지 않을 때는 원래 문서를 그대로 둔다(검색엔진에 잘못된 404를 남기지 않기 위해).
  // 이때는 기사 내용이 확인되지 않았으므로 광고 로더를 넣지 않는다.
  if (lookupFailed) {
    return htmlResponse(html.replace(ADSENSE_TOKEN, ''), 200, pageHeaders, 'public, max-age=0, must-revalidate');
  }

  if (!row || (!cleanText(row.title) && !cleanText(row.article_title))) {
    return htmlResponse(renderNotFound(html), 404, pageHeaders, 'no-store');
  }

  const article = normalizeArticle({ ...row, id });
  return htmlResponse(renderArticle(html, article, id), 200, pageHeaders, 'public, max-age=60, s-maxage=300');
}

async function loadShell(context, url) {
  let response = null;
  try {
    response = await context.next();
  } catch (error) {
    console.error('기사 원본 문서 조회 실패', error);
  }
  if (response && response.ok) return response;

  const assets = context.env && context.env.ASSETS;
  if (assets && typeof assets.fetch === 'function') {
    try {
      const fallback = await assets.fetch(new URL('/news-article.html', url.origin));
      if (fallback && fallback.ok) return fallback;
      if (!response && fallback) response = fallback;
    } catch (error) {
      console.error('기사 원본 문서 대체 조회 실패', error);
    }
  }
  return response;
}

function renderArticle(html, article, id) {
  const title = cleanText(article.title) || '정읍 뉴스';
  const summary = cleanText(article.summary);
  const description = truncate(summary || cleanText(article.body), 160)
    || `${SITE_NAME}에서 전하는 정읍 지역 소식입니다.`;
  const canonical = `${SITE_ORIGIN}/news-article?id=${id}`;
  const pageTitle = `${title} | ${SITE_NAME}`;
  const published = isoDateTime(article.published_at, article.approved_day);
  const image = article.image || DEFAULT_OG_IMAGE;

  const meta = buildMeta({
    title: truncate(title, 110),
    description,
    canonical,
    image,
    published
  });
  const jsonLd = buildJsonLd({ title, description, canonical, image, published });

  let output = html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(pageTitle)}</title>`)
    .replace(/<article id="article">[\s\S]*?<\/article>/i, `<article id="article">${buildArticleHtml({ ...article, title, summary })}</article>`);

  // 광고 로더는 실제 본문이 있는 검토 기사에만 넣는다(기본 문구 글·오류 화면에는 광고 없음).
  output = output.replace(ADSENSE_TOKEN, adsenseAllowed(article) ? ADSENSE_LOADER : '');

  output = insertMeta(output, `${meta}\n  ${jsonLd}`);
  return output;
}

function renderNotFound(html) {
  const pageTitle = `기사를 찾을 수 없습니다 | ${SITE_NAME}`;
  let output = html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(pageTitle)}</title>`)
    .replace(/<article id="article">[\s\S]*?<\/article>/i, '<article id="article"><h1>기사를 찾을 수 없습니다</h1><p role="status">주소가 바뀌었거나 게시가 내려간 기사입니다. 정읍문화소식 홈에서 오늘의 정읍 뉴스를 확인해 주세요.</p><p><a href="/#todayNewsTitle">정읍문화소식 홈으로 돌아가기</a></p></article>')
    .replace(ADSENSE_TOKEN, '');
  output = insertMeta(output, '<meta name="robots" content="noindex, follow">');
  return output;
}

function buildArticleHtml(article) {
  const title = cleanText(article.title);
  const summary = cleanText(article.summary);
  const day = cleanText(article.approved_day);
  const body = String(article.body || '').trim();
  const paragraphs = body.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  const sourceUrl = String(article.source_url || '').trim();
  const sourceName = cleanText(article.source) || '원문';

  const parts = [`<h1>${escapeHtml(title)}</h1>`];

  const metaBits = [SITE_NAME];
  if (day) metaBits.push(day);
  if (article.source_day) metaBits.push(`${sourceName} 원문 게재 ${article.source_day}`);
  parts.push(`<p class="meta">${escapeHtml(metaBits.join(' · '))}</p>`);

  if (article.image) {
    parts.push(`<figure class="article-image"><img src="${escapeHtml(article.image)}" alt="${escapeHtml(title)}" loading="lazy" referrerpolicy="no-referrer"></figure>`);
  }
  if (summary) parts.push(`<p class="summary">${escapeHtml(summary)}</p>`);
  if (paragraphs.length) {
    parts.push(`<div id="body">${paragraphs.map((part) => `<p>${escapeHtml(part).replace(/\n/g, '<br>')}</p>`).join('')}</div>`);
  }

  const footer = [];
  if (article.notice) {
    footer.push(`${article.notice} `);
  }
  footer.push('출처: ');
  if (/^https:\/\//i.test(sourceUrl)) {
    footer.push(`<a href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(sourceName)} 원문 보기</a>`);
  } else {
    footer.push(escapeHtml(sourceName));
  }
  parts.push(`<footer>${footer.join('')}</footer>`);

  return parts.join('');
}

function buildMeta({ title, description, canonical, image, published }) {
  const tags = [
    `<meta name="description" content="${escapeHtml(description)}">`,
    `<link rel="canonical" href="${escapeHtml(canonical)}">`,
    '<meta property="og:type" content="article">',
    `<meta property="og:site_name" content="${escapeHtml(SITE_NAME)}">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    `<meta property="og:url" content="${escapeHtml(canonical)}">`,
    `<meta property="og:image" content="${escapeHtml(image)}">`,
    '<meta property="og:locale" content="ko_KR">',
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${escapeHtml(title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(description)}">`,
    `<meta name="twitter:image" content="${escapeHtml(image)}">`
  ];
  if (published) tags.push(`<meta property="article:published_time" content="${escapeHtml(published)}">`);
  return tags.join('\n  ');
}

function buildJsonLd({ title, description, canonical, image, published }) {
  const data = {
    '@context': 'https://schema.org',
    '@type': 'NewsArticle',
    headline: title,
    description,
    url: canonical,
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonical },
    inLanguage: 'ko-KR',
    image: [image],
    author: { '@type': 'Organization', name: SITE_NAME, url: `${SITE_ORIGIN}/` },
    publisher: { '@type': 'Organization', name: SITE_NAME, url: `${SITE_ORIGIN}/` }
  };
  if (published) {
    data.datePublished = published;
    data.dateModified = published;
  }
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return `<script type="application/ld+json">${json}</script>`;
}

function insertMeta(html, block) {
  if (html.includes(SEO_META_TOKEN)) return html.replace(SEO_META_TOKEN, block);
  return html.replace(/<\/head>/i, `  ${block}\n</head>`);
}

function htmlResponse(body, status, baseHeaders, cacheControl) {
  return new Response(body, {
    status,
    headers: { ...baseHeaders, 'Cache-Control': cacheControl }
  });
}

/* ------------------------------------------------------------------ *
 * 공용 도우미
 * ------------------------------------------------------------------ */

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function isoDateTime(value, fallbackDay) {
  const raw = String(value ?? '').trim();
  if (raw) {
    const date = new Date(raw);
    if (!Number.isNaN(date.valueOf())) return date.toISOString();
  }
  const day = kstDay(fallbackDay);
  return day ? `${day}T00:00:00+09:00` : '';
}

/* ------------------------------------------------------------------ *
 * 홈: 최신 문화소식·오늘의 정읍 뉴스 정적 목록
 * ------------------------------------------------------------------ */

async function homeResponse(context) {
  const { request, env } = context;
  const response = await context.next();
  if (!response) return response;

  const contentType = response.headers.get('content-type') || '';
  if (!response.ok || !contentType.includes('text/html')) return response;

  let html = await response.text();
  if (!SSR_EVENTS_PATTERN.test(html) && !SSR_NEWS_PATTERN.test(html)) return response;

  const headers = new Headers(response.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Cache-Control', 'public, max-age=60, must-revalidate');

  let posts = [];
  let news = [];
  try {
    if (!env || !env.ds) throw new Error('D1 바인딩 ds가 없습니다.');
    const today = kstDay(new Date().toISOString());
    const [postRows, newsRows] = await Promise.all([
      env.ds.prepare(HOME_POSTS_SQL).all(),
      env.ds.prepare(HOME_NEWS_SQL).all()
    ]);
    posts = pickHomePosts(postRows?.results || [], today).slice(0, HOME_EVENT_COUNT);
    news = (newsRows?.results || []).filter((row) => row && cleanText(row.title));
  } catch (error) {
    console.error('홈 정적 목록 조회 실패', error);
    // 목록을 못 채워도 원래 문서의 안내 문구를 그대로 내려보낸다.
  }

  if (posts.length) html = html.replace(SSR_EVENTS_PATTERN, renderHomeEvents(posts));
  if (news.length) html = html.replace(SSR_NEWS_PATTERN, renderHomeNews(news));

  return new Response(request.method === 'HEAD' ? null : html, {
    status: response.status,
    headers
  });
}

/** index.html의 '가까운 날짜순 문화소식'(currentFilteredPosts·sortPosts)과 같은 규칙으로 고른다. */
function pickHomePosts(rows, today) {
  const items = [];
  for (const row of rows) {
    if (!row) continue;
    const id = String(row.id ?? '').trim();
    const title = cleanText(row.title);
    if (!id || !title) continue;
    const place = cleanText(row.place);
    const content = String(row.content ?? '');
    const mediaType = cleanText(row.mediaType) || 'image';
    if (mediaType === '문화이야기' || mediaType === '참가사진' || mediaType === 'text') continue;
    if (place === '시민 문화이야기' || place === '행사참가사진') continue;
    if (content.trimStart().startsWith('[참가사진]')) continue;
    const mediaUrl = cleanText(row.mediaUrl || row.imageUrl);
    if (mediaType === 'video') {
      // 영상은 유튜브 링크가 따로 있을 때만 쓰는데 목록 SQL에는 없으므로 건너뛴다.
      continue;
    }
    if (!/^https?:\/\//i.test(mediaUrl)) continue;
    const date = kstDay(row.startDate);
    if (!date) continue;
    const endDate = kstDay(row.endDate) || date;
    items.push({ id, title, place, date, endDate, mediaUrl });
  }
  // 오늘 이후 행사를 날짜 오름차순으로 먼저, 지난 행사는 그 뒤에(화면 JS와 같은 순서).
  items.sort((a, b) => {
    const aFuture = a.date >= today ? 0 : 1;
    const bFuture = b.date >= today ? 0 : 1;
    if (aFuture !== bFuture) return aFuture - bFuture;
    return a.date.localeCompare(b.date);
  });
  return items;
}

function renderHomeEvents(posts) {
  const cards = posts.map((post) => {
    const link = `/?post=${encodeURIComponent(post.id)}`;
    const parts = [
      `<article class="card ssr-card" id="post-${escapeHtml(post.id)}">`,
      `<div class="thumb"><div class="type-badge">이미지</div><img src="${escapeHtml(post.mediaUrl)}" alt="${escapeHtml(post.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer"></div>`,
      '<div class="meta">',
      `<div class="date">${escapeHtml(formatHomeDate(post.date))}${post.endDate && post.endDate !== post.date ? ' ~ ' + escapeHtml(formatHomeDate(post.endDate)) : ''}</div>`,
      `<div class="title"><a href="${escapeHtml(link)}">${escapeHtml(post.title)}</a></div>`
    ];
    if (post.place) parts.push(`<div class="place">${escapeHtml(post.place)}</div>`);
    parts.push('</div></article>');
    return parts.join('');
  });
  return `<!--SSR_EVENTS_START-->${cards.join('')}<!--SSR_EVENTS_END-->`;
}

function renderHomeNews(news) {
  const cards = news.map((item) => {
    const id = Number(item.id);
    const href = Number.isSafeInteger(id) && id > 0 ? `/news-article?id=${id}` : null;
    const body = [
      `<h3>${escapeHtml(cleanText(item.title))}</h3>`,
      '<div class="today-news-card-meta">',
      `<span>${escapeHtml(cleanText(item.source) || '정읍 소식')}</span>`,
      `<span>${escapeHtml(kstDay(item.published_at) || kstDay(item.approved_day) || '')}</span>`,
      '</div>'
    ].join('');
    if (!href) return `<div class="today-news-card">${body}</div>`;
    return `<a class="today-news-card" href="${escapeHtml(href)}">${body}</a>`;
  });
  return `<!--SSR_NEWS_START-->${cards.join('')}<!--SSR_NEWS_END-->`;
}

function formatHomeDate(day) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day || ''));
  if (!match) return cleanText(day);
  const date = new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`);
  const weekday = ['일', '월', '화', '수', '목', '금', '토'][date.getUTCDay()] || '';
  return `${match[1]}.${match[2]}.${match[3]}(${weekday})`;
}
