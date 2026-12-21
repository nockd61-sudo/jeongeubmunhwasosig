import { composeFromRow, cleanText } from '../_lib/news-article.js';

const cookieName = 'jeongeup_news_admin';
const encoder = new TextEncoder();
const CANDIDATE_WINDOW_MS = 3 * 86400000;

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function day() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function timeout(ms) {
  // AbortSignal.timeout은 최신 Cloudflare Workers 런타임에서 지원됩니다.
  // 지원되지 않는 환경에서도 요청 자체가 깨지지 않도록 방어합니다.
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;
}

async function sign(value, secret) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function equal(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

async function authorized(request, env) {
  const cookie = request.headers.get('Cookie')?.split(';').map(x => x.trim()).find(x => x.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  if (!cookie || !env.NEWS_ADMIN_PASSWORD) return false;
  const [expiry, signature] = cookie.split('.');
  if (!expiry || !signature || Number(expiry) < Date.now() || Number(expiry) > Date.now() + 86400000) return false;
  return equal(signature, await sign(expiry, env.NEWS_ADMIN_PASSWORD));
}

async function init(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS news_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    source TEXT NOT NULL,
    url TEXT NOT NULL UNIQUE,
    published_at TEXT NOT NULL,
    approved_day TEXT,
    featured_order INTEGER NOT NULL DEFAULT 99,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS news_login_attempts (
    ip TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0, first_attempt INTEGER NOT NULL
  )`).run();
  const columns = await db.prepare('PRAGMA table_info(news_items)').all();
  const names = new Set((columns.results || []).map(column => column.name));
  for (const [name, type] of [['article_title', 'TEXT'], ['article_summary', 'TEXT'], ['article_body', 'TEXT'], ['article_image', 'TEXT'], ['article_reviewed', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!names.has(name)) await db.prepare(`ALTER TABLE news_items ADD COLUMN ${name} ${type}`).run();
  }
}

// 같은 워커 인스턴스(isolate)에서는 스키마 확인을 한 번만 한다.
// 요청마다 CREATE TABLE/PRAGMA/ALTER를 반복하면 D1 서브리퀘스트가 쌓여
// 함수가 플랫폼 한도에 걸리고, JSON 대신 HTML 오류 페이지가 나가게 된다.
let schemaReady = null;
let schemaDb = null;
function ensureSchema(db) {
  if (schemaReady && schemaDb === db) return schemaReady;
  schemaDb = db;
  schemaReady = init(db).catch(error => {
    schemaReady = null;
    schemaDb = null;
    throw error;
  });
  return schemaReady;
}

function readableText(html) {
  const description = [...html.matchAll(/<meta\b[^>]*>/gi)].filter(match => /(?:name|property)=["'](?:description|og:description)["']/i.test(match[0]))
    .map(match => decodeXml(match[0].match(/\bcontent=["']([^"']+)["']/i)?.[1] || '')).filter(Boolean);
  const structured = [...html.matchAll(/"articleBody"\s*:\s*"((?:\\.|[^"\\])*)"/gi)]
    .map(match => { try { return JSON.parse('"' + match[1] + '"'); } catch { return ''; } })
    .map(value => value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()).filter(value => value.length >= 180);
  const article = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] || html;
  const paragraphs = [...article.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map(match => decodeXml(match[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()))
    .filter(value => value.length >= 35).slice(0, 24);
  return [...structured, ...paragraphs, ...description].filter((value, index, all) => all.indexOf(value) === index).join('\n').slice(0, 10000);
}

function publisherUrl(link) {
  try {
    const url = new URL(link);
    const target = url.hostname.endsWith('bing.com') ? url.searchParams.get('url') : link;
    const parsed = new URL(target);
    if (parsed.protocol !== 'https:' || /(^|\.)(google|bing)\.com$/i.test(parsed.hostname)) return '';
    return parsed.href;
  } catch { return ''; }
}

function comparable(value) {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

async function findOriginal(row) {
  const query = 'https://www.bing.com/news/search?format=rss&mkt=ko-KR&q=' + encodeURIComponent(row.title);
  const response = await fetch(query, { signal: timeout(9000) });
  if (!response.ok) return '';
  const xml = await response.text();
  const wanted = comparable(row.title);
  for (const match of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const title = comparable(tag(match[1], 'title').replace(/\s+-\s+[^-]+$/, ''));
    if (title.length < 12 || !wanted || !(title.includes(wanted) || wanted.includes(title))) continue;
    const url = publisherUrl(tag(match[1], 'link'));
    if (url) return url;
  }
  return '';
}

function ogImage(html, baseUrl = '') {
  for (const tag of String(html).matchAll(/<meta\b[^>]*>/gi)) {
    const text = tag[0];
    if (!/(?:property|name)=["'](?:og:image|og:image:url|og:image:secure_url|twitter:image)["']/i.test(text)) continue;
    const content = text.match(/\bcontent=["']([^"']+)["']/i)?.[1];
    if (!content) continue;
    try {
      const resolved = new URL(decodeXml(content).trim(), baseUrl || undefined);
      if (resolved.protocol === 'https:') return resolved.href;
    } catch { /* 다음 메타 태그를 본다 */ }
  }
  return '';
}

// 원문 페이지(또는 구글 뉴스 링크)에서 대표 이미지(og:image)만 가져온다. 실패하면 빈 값을 돌려준다.
async function ogImageFromUrl(link) {
  try {
    const url = publisherUrl(link) || link;
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !/^[a-z\d.-]+$/i.test(parsed.hostname)) return '';
    const response = await fetch(parsed.href, { signal: timeout(9000), redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JeongeupCultureNews/1.0)' } });
    if (!response.ok || !response.headers.get('content-type')?.includes('html')) return '';
    const html = (await response.text()).slice(0, 200000);
    return ogImage(html, response.url || parsed.href);
  } catch { return ''; }
}

async function sourceText(row) {
  const url = publisherUrl(row.url) || await findOriginal(row);
  if (!url) throw new Error('원문 주소를 자동으로 찾지 못했습니다. 아래 칸에 원문을 붙여 넣어 주세요.');
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !/^[a-z\d.-]+$/i.test(parsed.hostname)) throw new Error('원문 주소가 올바르지 않습니다.');
  const response = await fetch(url, { signal: timeout(12000), redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JeongeupCultureNews/1.0)' } });
  if (!response.ok || !response.headers.get('content-type')?.includes('html')) throw new Error('원문 내용을 읽을 수 없습니다. 아래 칸에 원문을 붙여 넣어 주세요.');
  const html = (await response.text()).slice(0, 300000);
  const content = readableText(html);
  if (content.length < 240) throw new Error('원문에서 확인할 정보가 부족합니다. 아래 칸에 원문을 붙여 넣어 주세요.');
  return { content, url, image: ogImage(html, response.url || url) };
}

async function draft(row, ai, suppliedText = '') {
  if (!ai) throw new Error('Cloudflare Workers AI 바인딩 AI를 먼저 연결해 주세요.');
  const source = suppliedText ? { content: suppliedText, url: publisherUrl(row.url) || row.url, image: '' } : await sourceText(row);
  const content = source.content;
  const result = await ai.run('@cf/meta/llama-3.1-8b-instruct-fp8', {
    messages: [
      { role: 'system', content: '당신은 정읍문화소식 편집자입니다. 제공된 원문 텍스트에 명시된 사실만 사용하여 한국어 지역 뉴스를 새 문장으로 작성하세요. 추측, 인용문 창작, 원문 문장 복사를 금지합니다. 내용이 부족하면 ERROR만 출력하세요. 제목 1줄, 요약 1줄, 본문 2~3문단을 아래 JSON만으로 출력하세요: {"title":"...","summary":"...","body":"..."}. 출처 표시는 별도로 처리합니다.' },
      { role: 'user', content: `원문 제목: ${row.title}\n언론사: ${row.source}\n원문 게시: ${row.published_at}\n확인된 원문 텍스트:\n${content}` }
    ], max_tokens: 700, temperature: 0.2
  });
  const raw = String(result.response || '');
  let article;
  try { article = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] || ''); }
  catch { throw new Error('AI 초안 작성에 실패했습니다. 다시 시도해 주세요.'); }
  const title = String(article.title || '').trim().slice(0, 130);
  const summary = String(article.summary || '').trim().slice(0, 300);
  const body = String(article.body || '').trim().slice(0, 3000);
  if (title.length < 8 || summary.length < 20 || body.length < 80) throw new Error('AI 초안의 내용이 부족합니다. 다른 기사를 선택해 주세요.');
  const image = source.image || await ogImageFromUrl(row.url);
  return { title, summary, body, sourceUrl: source.url, image };
}

function decodeXml(value) {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(x[\da-f]+|\d+);/gi, (entity, n) => {
      const codepoint = parseInt(n[0]?.toLowerCase() === 'x' ? n.slice(1) : n, n[0]?.toLowerCase() === 'x' ? 16 : 10);
      return codepoint > 0 && codepoint <= 0x10ffff && !(codepoint >= 0xd800 && codepoint <= 0xdfff)
        ? String.fromCodePoint(codepoint) : entity;
    })
    .replace(/&nbsp;/g, ' ').replace(/&middot;/g, '·').replace(/&hellip;/g, '…')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

function tag(xml, name) {
  return decodeXml(xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i'))?.[1] || '').trim();
}

const FEEDS = [
  {
    name: 'Google News',
    url: keyword => 'https://news.google.com/rss/search?q=' + encodeURIComponent(keyword + ' when:2d') + '&hl=ko&gl=KR&ceid=KR:ko'
  },
  {
    name: 'Bing News',
    url: keyword => 'https://www.bing.com/news/search?format=rss&mkt=ko-KR&q=' + encodeURIComponent(keyword)
  }
];

function parseFeed(xml) {
  const items = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].slice(0, 80).map(match => {
    const body = match[1];
    const fullTitle = tag(body, 'title');
    const link = tag(body, 'link');
    const url = publisherUrl(link) || (/^https:\/\//.test(link) ? link : '');
    let source = tag(body, 'source');
    let title = fullTitle;
    if (source && title.endsWith(' - ' + source)) title = title.slice(0, -source.length - 3);
    // 언론사 표기가 없는 피드는 제목 끝의 " - 언론사"에서 가져오고,
    // 그것도 없으면 원문 주소의 도메인을 쓴다. (제목 전체를 언론사로 쓰지 않도록)
    if (!source) {
      const parts = fullTitle.split(/\s+-\s+/);
      if (parts.length > 1 && parts[parts.length - 1].length <= 20) {
        source = parts.pop();
        title = parts.join(' - ');
      }
    }
    if (!source && url) {
      try { source = new URL(url).hostname.replace(/^www\./, ''); } catch { source = ''; }
    }
    const published = new Date(tag(body, 'pubDate'));
    return {
      title: title.trim(),
      source: source.trim() || '언론사',
      url,
      published_at: Number.isNaN(published.valueOf()) ? '' : published.toISOString()
    };
  });
  return items.filter(item => item.title.includes('정읍') && item.published_at && item.url);
}

async function fetchCandidates() {
  const errors = [];
  for (const feed of FEEDS) {
    try {
      const response = await fetch(feed.url('정읍'), {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JeongeupCultureNews/1.0)', 'Accept': 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8' },
        signal: timeout(10000)
      });
      if (!response.ok) { errors.push(`${feed.name} HTTP ${response.status}`); continue; }
      const xml = await response.text();
      if (!/<(?:rss|feed|rdf:RDF)\b/i.test(xml)) { errors.push(`${feed.name} 응답이 XML이 아님`); continue; }
      const items = parseFeed(xml);
      if (items.length) return { items, errors, feed: feed.name };
      errors.push(`${feed.name} 기사 없음`);
    } catch (error) {
      errors.push(`${feed.name} ${String(error?.name === 'TimeoutError' ? '응답 시간 초과' : error?.message || error)}`);
    }
  }
  throw new Error('기사 검색에 실패했습니다.' + (errors.length ? ` (${errors.join(', ')})` : ''));
}

async function refresh(db, ai) {
  const { items, errors, feed } = await fetchCandidates();

  // 최근 3일 이내, 같은 주소는 한 번만 남긴다.
  const since = Date.now() - CANDIDATE_WINDOW_MS;
  const seen = new Set();
  const candidates = [];
  for (const item of items) {
    if (new Date(item.published_at).valueOf() < since) continue;
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    candidates.push(item);
    if (candidates.length >= 40) break;
  }
  if (!candidates.length) throw new Error('최근 3일 안의 정읍 기사를 찾지 못했습니다. 잠시 후 다시 시도해 주세요.');

  let ranked = candidates;
  let usedAi = false;
  if (ai) {
    try {
      const result = await ai.run('@cf/meta/llama-3.1-8b-instruct-fp8', {
        messages: [
          { role: 'system', content: '정읍 지역 뉴스 편집자입니다. 제공된 제목만 보고 지역 주민의 관심도가 높고 서로 다른 이슈의 기사 3개를 고르세요. 사실을 만들지 말고 번호 3개만 쉼표로 출력하세요.' },
          { role: 'user', content: candidates.map((item, index) => `${index + 1}. ${item.title} (${item.source})`).join('\n') }
        ], max_tokens: 50
      });
      const numbers = (String(result.response || '').match(/\d+/g) || []).map(Number).filter(n => n >= 1 && n <= candidates.length);
      if (new Set(numbers).size >= 3) {
        ranked = [...new Set(numbers)].map(n => candidates[n - 1]).concat(candidates.filter((_, index) => !numbers.includes(index + 1)));
        usedAi = true;
      }
    } catch (error) {
      console.error('AI 추천 실패', error);
      errors.push('AI 추천 건너뜀');
    }
  }

  // 후보는 한 번의 D1 batch로 넣는다. (후보마다 await하면 서브리퀘스트·CPU 한도를 넘겨
  // 500 HTML 오류 페이지가 나가던 원인 중 하나였다.)
  const statements = ranked.map(item => db.prepare('INSERT OR IGNORE INTO news_items (title, source, url, published_at) VALUES (?, ?, ?, ?)')
    .bind(item.title, item.source, item.url, item.published_at));
  let added = 0;
  for (let index = 0; index < statements.length; index += 20) {
    const results = await db.batch(statements.slice(index, index + 20));
    for (const result of results || []) added += Number(result?.meta?.changes || 0);
  }

  return { count: ranked.length, added, usedAi, feed, warnings: errors };
}

async function handle({ request, env }) {
  if (!env.ds || !env.NEWS_ADMIN_PASSWORD || env.NEWS_ADMIN_PASSWORD.length < 16) return json({ error: '서버 설정이 필요합니다.' }, 503);
  await ensureSchema(env.ds);
  const currentDay = day();
  if (request.method === 'GET') {
    if (!await authorized(request, env)) return json({ authenticated: false }, 401);
    const detailId = Number(new URL(request.url).searchParams.get('id'));
    if (Number.isSafeInteger(detailId) && detailId > 0) {
      const row = await env.ds.prepare('SELECT * FROM news_items WHERE id = ?').bind(detailId).first();
      if (!row) return json({ error: '기사를 찾을 수 없습니다.' }, 404);
      return json({ article: {
        id: row.id,
        title: cleanText(row.article_title) || cleanText(row.title) || '',
        originalTitle: cleanText(row.title) || '',
        summary: cleanText(row.article_summary) || '',
        body: row.article_body || '',
        image: cleanText(row.article_image) || '',
        reviewed: Number(row.article_reviewed || 0) === 1,
        hasBody: Boolean(String(row.article_body ?? '').trim()),
        source: row.source || '',
        url: row.url || '',
        published_at: row.published_at || '',
        approved_day: row.approved_day || null
      } });
    }
    const active = await env.ds.prepare('SELECT MAX(approved_day) AS day FROM news_items WHERE approved_day IS NOT NULL').first();
    const activeDay = active?.day || null;
    const { results = [] } = await env.ds.prepare(`SELECT id, title, source, url, published_at, approved_day, featured_order,
        article_title, article_summary, article_image, article_reviewed,
        CASE WHEN article_body IS NOT NULL AND trim(article_body) <> '' THEN 1 ELSE 0 END AS has_body
      FROM news_items WHERE published_at >= ? OR approved_day IS NOT NULL
      ORDER BY CASE WHEN approved_day = ? THEN 0 ELSE 1 END, featured_order, published_at DESC LIMIT 120`)
      .bind(new Date(Date.now() - CANDIDATE_WINDOW_MS).toISOString(), activeDay).all();
    return json({ authenticated: true, day: currentDay, activeDay, news: results });
  }
  if (request.method !== 'POST') return json({ error: '허용되지 않은 요청' }, 405);
  const origin = request.headers.get('Origin');
  if (!origin || origin !== new URL(request.url).origin) return json({ error: '요청 출처가 올바르지 않습니다.' }, 403);
  let data;
  try { data = await request.json(); } catch { return json({ error: '요청 형식 오류' }, 400); }
  if (data.action === 'login') {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const previous = await env.ds.prepare('SELECT attempts, first_attempt FROM news_login_attempts WHERE ip = ?').bind(ip).first();
    if (previous?.attempts >= 5 && Date.now() - previous.first_attempt < 900000) return json({ error: '15분 후 다시 시도해 주세요.' }, 429);
    const password = String(data.password || '');
    if (!equal(password, env.NEWS_ADMIN_PASSWORD)) {
      const attempts = previous && Date.now() - previous.first_attempt < 900000 ? previous.attempts + 1 : 1;
      const first = attempts === 1 ? Date.now() : previous.first_attempt;
      await env.ds.prepare('INSERT INTO news_login_attempts (ip, attempts, first_attempt) VALUES (?, ?, ?) ON CONFLICT(ip) DO UPDATE SET attempts = excluded.attempts, first_attempt = excluded.first_attempt').bind(ip, attempts, first).run();
      return json({ error: '비밀번호가 올바르지 않습니다.' }, 401);
    }
    await env.ds.prepare('DELETE FROM news_login_attempts WHERE ip = ?').bind(ip).run();
    const expiry = String(Date.now() + 8 * 3600000);
    return json({ ok: true }, 200, { 'Set-Cookie': `${cookieName}=${expiry}.${await sign(expiry, password)}; Path=/api/news-admin; HttpOnly; Secure; SameSite=Strict; Max-Age=28800` });
  }
  if (!await authorized(request, env)) return json({ error: '관리자 로그인이 필요합니다.' }, 401);
  if (data.action === 'logout') return json({ ok: true }, 200, { 'Set-Cookie': `${cookieName}=; Path=/api/news-admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });
  if (data.action === 'refresh') {
    try { return json({ ok: true, ...await refresh(env.ds, env.AI) }); }
    catch (error) { console.error('후보 갱신 실패', error); return json({ error: String(error?.message || error) }, 502); }
  }
  if (data.action === 'draft') {
    const id = Number(data.id);
    if (!Number.isSafeInteger(id) || id < 1) return json({ error: '기사를 선택해 주세요.' }, 400);
    const suppliedText = String(data.sourceText || '').trim();
    if (suppliedText && (suppliedText.length < 250 || suppliedText.length > 10000)) return json({ error: '원문 내용을 250~10,000자로 입력해 주세요.' }, 400);
    // 최근 후보뿐 아니라 이미 게시된 기사의 본문도 다시 초안으로 만들 수 있다.
    const row = await env.ds.prepare('SELECT * FROM news_items WHERE id = ?').bind(id).first();
    const recent = row && row.published_at >= new Date(Date.now() - CANDIDATE_WINDOW_MS).toISOString();
    if (!row || (!recent && !row.approved_day)) return json({ error: '기사 후보를 다시 선택해 주세요.' }, 404);
    try {
      const article = await draft(row, env.AI, suppliedText);
      await env.ds.prepare('UPDATE news_items SET article_title = ?, article_summary = ?, article_body = ?, article_image = COALESCE(NULLIF(?, \'\'), article_image), article_reviewed = 0, url = ? WHERE id = ?')
        .bind(article.title, article.summary, article.body, article.image || '', article.sourceUrl, id).run();
      return json({ ok: true, article });
    } catch (error) { return json({ error: String(error?.message || error) }, 422); }
  }
  if (data.action === 'compose') {
    // AI 없이도 기존 행의 메타(제목·언론사·게재일·출처)만으로 기본 본문을 채운다. 없는 사실은 넣지 않는다.
    const id = Number(data.id);
    if (!Number.isSafeInteger(id) || id < 1) return json({ error: '기사를 선택해 주세요.' }, 400);
    const row = await env.ds.prepare('SELECT * FROM news_items WHERE id = ?').bind(id).first();
    if (!row) return json({ error: '기사를 찾을 수 없습니다.' }, 404);
    if (String(row.article_body ?? '').trim() && Number(row.article_reviewed || 0) === 1) {
      return json({ error: '이미 검토해 저장한 본문이 있습니다. 본문을 직접 고쳐 저장해 주세요.' }, 409);
    }
    const composed = composeFromRow({ ...row, article_body: '' });
    const image = cleanText(row.article_image) || await ogImageFromUrl(row.url);
    await env.ds.prepare('UPDATE news_items SET article_title = ?, article_summary = ?, article_body = ?, article_image = COALESCE(NULLIF(?, \'\'), article_image), article_reviewed = 0 WHERE id = ?')
      .bind(composed.title, composed.summary, composed.body, image || '', id).run();
    return json({ ok: true, article: { ...composed, image: image || '', hasBody: true, reviewed: false } });
  }
  if (data.action === 'save') {
    const id = Number(data.id);
    const title = String(data.title || '').trim().slice(0, 130);
    const summary = String(data.summary || '').trim().slice(0, 300);
    const body = String(data.body || '').trim().slice(0, 3000);
    if (!Number.isSafeInteger(id) || title.length < 8 || summary.length < 20 || body.length < 80) return json({ error: '제목·요약·본문 내용을 확인해 주세요.' }, 400);
    const existing = await env.ds.prepare('SELECT id FROM news_items WHERE id = ?').bind(id).first();
    if (!existing) return json({ error: '기사를 찾을 수 없습니다.' }, 404);
    await env.ds.prepare('UPDATE news_items SET article_title = ?, article_summary = ?, article_body = ?, article_reviewed = 1 WHERE id = ?')
      .bind(title, summary, body, id).run();
    return json({ ok: true });
  }
  if (data.action === 'publish') {
    const ids = data.ids;
    if (!Array.isArray(ids) || ids.length !== 3 || new Set(ids).size !== 3 || ids.some(id => !Number.isSafeInteger(id) || id < 1)) return json({ error: '서로 다른 기사 3개를 선택하세요.' }, 400);
    const since = new Date(Date.now() - CANDIDATE_WINDOW_MS).toISOString();
    const rows = await env.ds.prepare('SELECT * FROM news_items WHERE id IN (?, ?, ?) AND (published_at >= ? OR approved_day IS NOT NULL)').bind(...ids, since).all();
    if (rows.results?.length !== 3) return json({ error: '최근 기사 후보 3개를 다시 선택해 주세요.' }, 400);
    const byId = new Map(rows.results.map(row => [Number(row.id), row]));
    await env.ds.batch([
      env.ds.prepare('UPDATE news_items SET approved_day = NULL, featured_order = 99 WHERE approved_day IS NOT NULL'),
      ...ids.map((id, index) => {
        // 본문 초안이 없는 기사는 기존 메타데이터만으로 기본 본문을 함께 채워
        // 게시 직후 기사 상세 페이지가 비지 않게 한다(관리자가 나중에 고쳐 저장 가능).
        const composed = composeFromRow({ ...byId.get(id), article_body: '', approved_day: currentDay });
        return env.ds.prepare(`UPDATE news_items SET approved_day = ?, featured_order = ?,
            article_title = COALESCE(NULLIF(trim(article_title), ''), ?),
            article_summary = COALESCE(NULLIF(trim(article_summary), ''), ?),
            article_body = COALESCE(NULLIF(trim(article_body), ''), ?)
          WHERE id = ?`)
          .bind(currentDay, index + 1, composed.title, composed.summary, composed.body, id);
      })
    ]);
    return json({ ok: true, day: currentDay });
  }
  return json({ error: '알 수 없는 작업' }, 400);
}

export async function onRequest(context) {
  // 마지막 안전망: 어떤 예외가 나도 HTML 오류 페이지 대신 JSON을 돌려준다.
  // (예전에는 이 바깥에서 난 오류가 Cloudflare의 HTML 500 페이지로 나가
  //  관리자 화면에서 "Unexpected token '<'"로 보였다.)
  try {
    return await handle(context);
  } catch (error) {
    console.error('news-admin 처리 실패', error);
    return json({ error: '서버가 요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 500);
  }
}
