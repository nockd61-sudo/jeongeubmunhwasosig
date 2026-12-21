import { normalizeArticle, cleanText } from '../_lib/news-article.js';

export async function onRequestGet({ env, request }) {
  if (!env.ds) return Response.json({ error: '뉴스 저장소를 사용할 수 없습니다.' }, { status: 503 });
  try {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const id = Number(new URL(request.url).searchParams.get('id'));
    if (Number.isSafeInteger(id) && id > 0) {
      // 본문(article_body)이 비어 있어도 게시된 기사면 기존 메타로 채워 돌려준다.
      const row = await env.ds.prepare('SELECT * FROM news_items WHERE id = ? AND approved_day IS NOT NULL').bind(id).first();
      if (!row || (!cleanText(row.title) && !cleanText(row.article_title))) {
        return Response.json({ error: '기사를 찾을 수 없습니다.' }, { status: 404 });
      }
      return Response.json({ article: normalizeArticle(row) }, { headers: { 'Cache-Control': 'public, max-age=60' } });
    }
    const { results = [] } = await env.ds.prepare('SELECT id, title, source, url, published_at, approved_day FROM news_items WHERE approved_day IS NOT NULL ORDER BY approved_day DESC, featured_order ASC LIMIT 3').all();
    return Response.json({ news: results, today }, { headers: { 'Cache-Control': 'public, max-age=60' } });
  } catch (error) {
    console.error('뉴스 조회 실패', error);
    return Response.json({ error: '뉴스를 불러오지 못했습니다.' }, { status: 503 });
  }
}
