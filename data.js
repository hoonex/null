const samples = [
  { question: 'Git에서 변경된 파일만 짧게 보려면?', command: 'git status -s', info: '파일 상태와 경로만 표시해요.' },
  { question: '현재 브랜치 이름만 보려면?', command: 'git branch --show-current', info: '현재 브랜치 이름을 출력해요.' },
  { question: '최근 커밋 5개를 보려면?', command: 'git log --oneline -5', info: '최근 커밋 5개를 한 줄씩 보여 줘요.' },
  { question: '스테이징한 변경 내용을 보려면?', command: 'git diff --cached', info: '다음 커밋에 들어갈 변경을 보여 줘요.' },
  { question: '원격 저장소 주소를 확인하려면?', command: 'git remote -v', info: '원격 저장소 이름과 주소를 표시해요.' }
];
