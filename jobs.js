/* 정읍 구인구직 — 고용24 정읍 지역 채용공고 안내 목록
 *
 * 원칙 (매일 갱신 시 지킬 것)
 *  - 공고 본문을 옮겨 적지 않는다. 회사명·공고명·급여·마감일까지만 짧게 보여 주고,
 *    자세한 내용과 지원은 고용24 원문 공고로 보낸다(사이트는 목록·안내만 한다).
 *  - 마감일이 지난 공고는 화면에서 자동으로 빠진다.
 *  - 확인한 날짜(updated)를 화면에 표시한다.
 *  - 화면에는 오늘의 정읍 뉴스와 맞춰 최대 3건만 노출한다(전체 목록은 하단 고용24 버튼으로 안내).
 *
 * 마지막 갱신: 2026-12-24
 */

window.JEONGEUP_JOBS = {
  updated: '2026-12-24',
  maxVisible: 3,
  listUrl: 'https://www.work24.go.kr/wk/a/b/1200/retriveDtlEmpSrchList.do?region=52180&webIsOut=region',
  items: [
    {
      company: '정읍새마을금고',
      title: '직원(계약직) 채용',
      pay: '월급 270만 원 이상',
      deadline: '2026-12-29',
      url: 'https://www.work24.go.kr/wk/a/b/1500/empDetailAuthView.do?wantedAuthNo=K161122612240010&infoTypeCd=VALIDATION&infoTypeGroup=tb_workinfoworknet'
    },
    {
      company: '전북과학대학교 산학협력단',
      title: '지역성장 인재양성체계(앵커) 특임교수 채용',
      pay: '연봉 3,500만 원 이상',
      deadline: '2027-01-06',
      url: 'https://www.work24.go.kr/wk/a/b/1500/empDetailAuthView.do?wantedAuthNo=KJPN002612240001&infoTypeCd=VALIDATION&infoTypeGroup=tb_workinfoworknet'
    },
    {
      company: '늘푸른실버홈 노인복지센터',
      title: '요양보호사 채용',
      pay: '월급 250만 원 이상',
      deadline: '2027-02-23',
      url: 'https://www.work24.go.kr/wk/a/b/1500/empDetailAuthView.do?wantedAuthNo=KF10442612240004&infoTypeCd=VALIDATION&infoTypeGroup=tb_workinfoworknet'
    },
    {
      company: '한국전기안전공사 전기안전인재개발원',
      title: '전기안전기술교육원 조리사',
      pay: '시급 11,000원 이상',
      deadline: '2027-01-07',
      url: 'https://www.work24.go.kr/wk/a/b/1500/empDetailAuthView.do?wantedAuthNo=KF10442612240003&infoTypeCd=VALIDATION&infoTypeGroup=tb_workinfoworknet'
    },
    {
      company: '농업회사법인(유)정주가축약품',
      title: '창고관리 및 배송 담당',
      pay: '월급 250만 원 이상',
      deadline: '2027-01-23',
      url: 'https://www.work24.go.kr/wk/a/b/1500/empDetailAuthView.do?wantedAuthNo=K161122612240009&infoTypeCd=VALIDATION&infoTypeGroup=tb_workinfoworknet'
    },
    {
      company: '사회복지법인 현정어린이집',
      title: '운전자 차량선생님 모집',
      pay: '월급 215만 원 이상',
      deadline: '2026-12-31',
      url: 'https://www.work24.go.kr/wk/a/b/1500/empDetailAuthView.do?wantedAuthNo=K161122612240008&infoTypeCd=VALIDATION&infoTypeGroup=tb_workinfoworknet'
    },
    {
      company: '유한회사 대성에너지솔루션',
      title: '2027년도 상반기 사원 모집(총무·회계·사무)',
      pay: '월급 230만 원 이상',
      deadline: '2027-01-31',
      url: 'https://www.work24.go.kr/wk/a/b/1500/empDetailAuthView.do?wantedAuthNo=K161122612240007&infoTypeCd=VALIDATION&infoTypeGroup=tb_workinfoworknet'
    },
    {
      company: '(주)국일방적',
      title: '제품창고(단순직) 정규직 사원 모집',
      pay: '연봉 3,500만 원 이상',
      deadline: '2027-01-08',
      url: 'https://www.work24.go.kr/wk/a/b/1500/empDetailAuthView.do?wantedAuthNo=K161122612240006&infoTypeCd=VALIDATION&infoTypeGroup=tb_workinfoworknet'
    },
    {
      company: '하루하루노인복지센터',
      title: '노인주간보호센터 요양보호사',
      pay: '월급 223만 원 이상',
      deadline: '2027-02-23',
      url: 'https://www.work24.go.kr/wk/a/b/1500/empDetailAuthView.do?wantedAuthNo=KF10442612240001&infoTypeCd=VALIDATION&infoTypeGroup=tb_workinfoworknet'
    },
    {
      company: '근로복지공단 정읍어린이집',
      title: '보육교사 채용',
      pay: '월급 231만 원 이상',
      deadline: '2027-01-15',
      url: 'https://www.work24.go.kr/wk/a/b/1500/empDetailAuthView.do?wantedAuthNo=K161122612240005&infoTypeCd=VALIDATION&infoTypeGroup=tb_workinfoworknet'
    }
  ]
};

(function () {
  function render() {
    var grid = document.getElementById('jobsGrid');
    var meta = document.getElementById('jobsUpdated');
    var data = window.JEONGEUP_JOBS || { items: [] };
    if (!grid) return;

    if (meta && data.updated) meta.textContent = data.updated + ' 기준 · 고용24';

    var today = new Date();
    today.setHours(0, 0, 0, 0);

    var alive = (data.items || []).filter(function (item) {
      var parts = (item.deadline || '').split('-');
      if (parts.length !== 3) return true;
      var end = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
      return isNaN(end.getTime()) ? true : end >= today;
    });

    alive.sort(function (a, b) {
      return String(a.deadline).localeCompare(String(b.deadline));
    });

    var maxVisible = Number(data.maxVisible) > 0 ? Number(data.maxVisible) : 3;
    alive = alive.slice(0, maxVisible);

    grid.innerHTML = '';
    if (!alive.length) {
      var empty = document.createElement('div');
      empty.className = 'jobs-empty';
      empty.textContent = '지금은 새로 올라온 정읍 채용공고가 없습니다. 아래에서 고용24 최신 목록을 확인해 주세요.';
      grid.appendChild(empty);
      return;
    }

    alive.forEach(function (item) {
      var card = document.createElement('a');
      card.className = 'jobs-card';
      card.href = item.url;
      card.target = '_blank';
      card.rel = 'noopener noreferrer nofollow';

      var head = document.createElement('div');
      head.className = 'jobs-card-head';
      var company = document.createElement('p');
      company.className = 'jobs-company';
      company.textContent = item.company;
      head.appendChild(company);

      var title = document.createElement('h3');
      title.textContent = item.title;
      head.appendChild(title);
      card.appendChild(head);

      var foot = document.createElement('div');
      foot.className = 'jobs-card-meta';
      var pay = document.createElement('span');
      pay.textContent = item.pay || '급여 정보 없음';
      var due = document.createElement('span');
      due.className = 'jobs-due';
      due.textContent = '~' + String(item.deadline).slice(5).replace('-', '.') + ' 마감';
      foot.appendChild(pay);
      foot.appendChild(due);
      card.appendChild(foot);

      grid.appendChild(card);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', render);
  } else {
    render();
  }
})();
