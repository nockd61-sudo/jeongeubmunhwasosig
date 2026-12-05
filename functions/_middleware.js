/**
 * 정읍문화소식 SEO 미들웨어 (Cloudflare Pages Functions)
 *
 * 1) GET/HEAD /sitemap.xml          → D1의 승인된 기사까지 포함한 동적 사이트맵
 * 2) GET/HEAD /news-article?id=...  → 기사 제목·요약·본문을 서버에서 채운 HTML
 *
 * 그 밖의 요청은 모두 그대로 통과시킨다(context.next()).
 * 어떤 단계에서 실패하더라도 원래 문서를 그대로 내려보내 사이트가 깨지지 않게 한다.
 */

const SITE_ORIGIN = 'https://www.jeongeup-art.com';
const SITE_NAME = '정읍문화소식';
const DEFAULT_OG_IMAGE = `${SITE_ORIGIN}/og-image.jpg`;
const SEO_META_TOKEN = '<!--SEO_META-->';
const ARTICLE_PATHS = new Set(['/news-article', '/news-article.html']);

const ARTICLE_SQL = `SELECT id, article_title AS title, article_summary AS summary, article_body AS body,
  source, url AS source_url, published_at, approved_day
  FROM news_items
  WHERE id = ? AND approved_day IS NOT NULL AND article_body IS NOT NULL`;

const SITEMAP_SQL = `SELECT id, published_at, approved_day
  FROM news_items
  WHERE approved_day IS NOT NULL AND article_body IS NOT NULL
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
      const lastmod = isoDateOnly(row.published_at) || isoDateOnly(row.approved_day);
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

  let article = null;
  let lookupFailed = false;
  try {
    if (!env || !env.ds) throw new Error('D1 바인딩 ds가 없습니다.');
    article = await env.ds.prepare(ARTICLE_SQL).bind(id).first();
  } catch (error) {
    lookupFailed = true;
    console.error('기사 SEO 조회 실패', error);
  }

  // DB가 잠시 응답하지 않을 때는 원래 문서를 그대로 둔다(검색엔진에 잘못된 404를 남기지 않기 위해).
  if (lookupFailed) {
    return htmlResponse(html, 200, pageHeaders, 'public, max-age=0, must-revalidate');
  }

  if (!article || !article.title) {
    return htmlResponse(renderNotFound(html), 404, pageHeaders, 'no-store');
  }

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

  const meta = buildMeta({
    title: truncate(title, 110),
    description,
    canonical,
    image: DEFAULT_OG_IMAGE,
    published
  });
  const jsonLd = buildJsonLd({ title, description, canonical, image: DEFAULT_OG_IMAGE, published });

  let output = html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(pageTitle)}</title>`)
    .replace(/<article id="article">[\s\S]*?<\/article>/i, `<article id="article">${buildArticleHtml(article)}</article>`);

  output = insertMeta(output, `${meta}\n  ${jsonLd}`);
  return output;
}

function renderNotFound(html) {
  const pageTitle = `기사를 찾을 수 없습니다 | ${SITE_NAME}`;
  let output = html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(pageTitle)}</title>`)
    .replace(/<article id="article">[\s\S]*?<\/article>/i, '<article id="article"><p role="status">기사를 찾을 수 없습니다.</p></article>');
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
  if (day) parts.push(`<p class="meta">${escapeHtml(SITE_NAME)} · ${escapeHtml(day)}</p>`);
  if (summary) parts.push(`<p class="summary">${escapeHtml(summary)}</p>`);
  if (paragraphs.length) {
    parts.push(`<div id="body">${paragraphs.map((part) => `<p>${escapeHtml(part).replace(/\n/g, '<br>')}</p>`).join('')}</div>`);
  }

  const footer = ['AI가 원문을 바탕으로 작성하고 관리자가 검토한 글입니다. 출처: '];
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

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function truncate(value, max) {
  const text = String(value ?? '');
  if (!max || text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

function isoDateOnly(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const direct = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (direct) return direct[1];
  const date = new Date(raw);
  if (Number.isNaN(date.valueOf())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

function isoDateTime(value, fallbackDay) {
  const raw = String(value ?? '').trim();
  if (raw) {
    const date = new Date(raw);
    if (!Number.isNaN(date.valueOf())) return date.toISOString();
  }
  const day = isoDateOnly(fallbackDay);
  return day ? `${day}T00:00:00+09:00` : '';
}
