/**
 * 기사 상세 페이지/공개 API가 함께 쓰는 기사 가공 도우미.
 *
 * news_items 행에는 원문 메타(제목 title·언론사 source·주소 url·게재 시각 published_at)와
 * 관리자가 승인한 날짜(approved_day), 그리고 AI 초안/관리자 저장으로 채워지는
 * article_title·article_summary·article_body·article_image·article_reviewed 컬럼이 있다.
 *
 * article_* 컬럼이 비어 있어도(예: 후보를 고르자마자 게시한 기사) 페이지가 비지 않도록,
 * 제목·요약·본문을 기존 행에 들어 있는 사실만으로 안전하게 대신 채운다.
 * 없는 사실이나 추측은 넣지 않는다.
 *
 * 본문 출처 구분: 저장된 본문이 '기본 문구로 채우기'(compose)가 만든 문구와 같거나
 * 본문 컬럼이 비어 있으면 AI가 쓴 글이 아니라 원문 메타로 정리한 글이다.
 * article_reviewed=1 이어도(=관리자가 저장했어도) 기본 문구와 같은 본문에는
 * AI 작성 문구를 쓰지 않는다. 별도 출처 컬럼 없이 본문 내용으로 구분한다.
 */

export const SITE_ORIGIN = 'https://www.jeongeup-art.com';
export const SITE_NAME = '정읍문화소식';
export const DEFAULT_OG_IMAGE = `${SITE_ORIGIN}/og-image.jpg`;
export const AI_REVIEWED_NOTICE = 'AI가 원문을 바탕으로 작성하고 관리자가 검토한 글입니다.';
export const BASIC_INFO_NOTICE = '원문 보도의 제목·언론사·게재일 등 기본 정보를 정리한 글입니다.';
export const ADSENSE_CLIENT = 'ca-pub-7580844551436092';
// 실제 본문 글이 이 정도 글자 수 이상일 때만 광고 게재를 허용한다.
export const ADSENSE_MIN_BODY_CHARS = 200;

export function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function truncate(value, max) {
  const text = String(value ?? '');
  if (!max || text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

/** 날짜/시각 값을 한국 시간 기준 'YYYY-MM-DD'로 바꾼다. 이미 날짜만 있으면 그대로 둔다. */
export function kstDay(value) {
  const raw = cleanText(value);
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const date = new Date(raw);
  if (!Number.isNaN(date.valueOf())) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(date);
    const pick = (type) => parts.find((part) => part.type === type)?.value || '';
    const year = pick('year');
    const month = pick('month');
    const day = pick('day');
    if (year && month && day) return `${year}-${month}-${day}`;
  }
  return raw.match(/^(\d{4}-\d{2}-\d{2})/)?.[1] || '';
}

export function koreanDate(day) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!match) return '';
  return `${Number(match[1])}년 ${Number(match[2])}월 ${Number(match[3])}일`;
}

export function articleTitle(row) {
  return cleanText(row.article_title) || cleanText(row.title) || '정읍 뉴스';
}

export function articleSource(row) {
  return cleanText(row.source) || '원문';
}

export function articleSourceUrl(row) {
  const raw = cleanText(row.source_url ?? row.url);
  return /^https:\/\//i.test(raw) ? raw : '';
}

export function articleImage(row) {
  const raw = cleanText(row.article_image);
  return /^https:\/\//i.test(raw) ? raw : '';
}

/** 요약 컬럼이 비어 있으면 기존 메타(언론사·게재일)만으로 한 줄 요약을 만든다. */
export function articleSummary(row) {
  const existing = cleanText(row.article_summary);
  if (existing) return existing;
  const source = articleSource(row);
  const date = koreanDate(kstDay(row.published_at) || kstDay(row.approved_day));
  return date
    ? `${source}에서 ${date} 보도한 정읍 지역 소식입니다.`
    : `${source}에서 보도한 정읍 지역 소식입니다.`;
}

/** 본문 컬럼이 비어 있을 때 쓰는 기본 본문. 행에 들어 있는 사실만 나열한다. */
export function defaultArticleBody(row) {
  const source = articleSource(row);
  const title = articleTitle(row);
  const published = koreanDate(kstDay(row.published_at));
  const approved = koreanDate(kstDay(row.approved_day));
  const paragraphs = [
    published
      ? `${source}에서 ${published} 「${title}」 기사를 보도했습니다.`
      : `${source}에서 「${title}」 기사를 보도했습니다.`
  ];
  paragraphs.push(approved
    ? `정읍문화소식은 ${approved} 이 기사를 '오늘의 정읍 뉴스'로 소개했습니다. 기사의 전문과 자세한 내용은 아래 출처 링크에서 ${source} 원문으로 확인할 수 있습니다.`
    : `기사의 전문과 자세한 내용은 아래 출처 링크에서 ${source} 원문으로 확인할 수 있습니다.`);
  return paragraphs.join('\n\n');
}

export function articleBody(row) {
  return String(row.article_body ?? '').trim() || defaultArticleBody(row);
}

/** 줄바꿈 형식과 줄 끝 공백만 맞춰 본문을 비교한다. */
function comparableBody(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/g, ''))
    .join('\n')
    .trim();
}

/**
 * 저장된 본문이 없거나, '기본 문구로 채우기'가 만든 문구와 같으면 true.
 * 원문 메타만으로 자동 생성된 기본 문구라는 뜻이다.
 */
export function usesDefaultBody(row) {
  const stored = comparableBody(row.article_body);
  if (!stored) return true;
  return stored === comparableBody(defaultArticleBody(row));
}

/**
 * 관리자 '기본 문구로 채우기'에서 저장할 제목·요약·본문.
 * 이미 들어 있는 article_* 값은 그대로 두고, 빈 칸만 기존 메타로 채운다.
 */
export function composeFromRow(row) {
  return {
    title: articleTitle(row).slice(0, 130),
    summary: articleSummary(row).slice(0, 300),
    body: articleBody(row).slice(0, 3000)
  };
}

/** 공개 API 응답과 서버 렌더링에 공통으로 쓰는 기사 모양. */
export function normalizeArticle(row) {
  const rawBody = String(row.article_body ?? '').trim();
  const reviewed = Number(row.article_reviewed || 0) === 1;
  const composed = usesDefaultBody(row);
  // AI 초안을 바탕으로 관리자가 검토해 저장한 본문에만 AI 작성 문구를 쓴다.
  const aiReviewed = reviewed && Boolean(rawBody) && !composed;
  let notice = '';
  if (aiReviewed) notice = AI_REVIEWED_NOTICE;
  else if (composed) notice = BASIC_INFO_NOTICE;
  return {
    id: Number(row.id),
    title: articleTitle(row),
    summary: articleSummary(row),
    body: rawBody || defaultArticleBody(row),
    hasBody: Boolean(rawBody),
    reviewed,
    composed,
    ai_reviewed: aiReviewed,
    notice,
    source: articleSource(row),
    source_url: articleSourceUrl(row),
    published_at: cleanText(row.published_at),
    approved_day: kstDay(row.approved_day),
    source_day: kstDay(row.published_at),
    image: articleImage(row)
  };
}

/**
 * 기사 화면에 Google 광고 로더를 넣어도 되는지 판단한다.
 * 애드센스 정책 '게시자 콘텐츠가 없는 화면에 광고 금지 / 가치가 별로 없는 콘텐츠'에 맞춰,
 * 운영자가 검토해 저장한 실제 본문 글이 충분히 있는 기사에만 광고를 붙인다.
 *  - 404·오류 화면, 원문 메타만 정리한 기본 문구 기사, 검토 전 초안: 광고 없음
 */
export function adsenseAllowed(article) {
  if (!article) return false;
  if (!article.hasBody || !article.reviewed || article.composed) return false;
  return cleanText(article.body).length >= ADSENSE_MIN_BODY_CHARS;
}
