// 아직 내용이 없는 명령의 안내. 해당 마일스톤에서 실제 명령으로 바꾼다.
const plan = {
  dev: ['서버와 콘솔', 'M7'],
  agent: ['실제 모델로 에이전트 실행', 'M3'],
  eval: ['L2 모델 평가', 'M3'],
};
const name = process.argv[2] ?? '';
const [what, milestone] = plan[name] ?? ['이 명령', '이후 단계'];
console.log(`[준비 중] npm run ${name}: ${what} 기능은 ${milestone}에서 만듭니다. 실행된 내용이 없습니다. (docs/PLAN.md 참고)`);
