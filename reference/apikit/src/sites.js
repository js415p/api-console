// 사이트별 설정. 새 사이트를 추가하려면 같은 모양의 객체를 만들면 됩니다.
export const dataGoKr = {
  name: '공공데이터포털',
  protocol: 'https:',
  // 에이전트가 조작할 수 있는 호스트. 그 외 호스트(네이버/카카오 로그인 등)에서는 사람만 조작합니다.
  hosts: ['www.data.go.kr'],
  loginUrl: /auth\.data\.go\.kr|\/uim\/login\//,
  // 키 테스트 호출을 보낼 수 있는 호스트
  apiHosts: ['apis.data.go.kr'],
  keyParam: 'serviceKey',
  // 공공데이터포털 인증키 형식: base64(==로 끝남), 그 URL 인코딩본, 64자리 16진수
  keyPatterns: [
    /(?<![A-Za-z0-9+/%])[A-Za-z0-9+/]{80,120}={1,2}(?!=)/g,
    /(?<![A-Za-z0-9+/%])(?:[A-Za-z0-9]|%2B|%2F){60,130}(?:%3D){1,2}/gi,
    /(?<![A-Za-z0-9+/%])[a-f0-9]{64}(?![A-Za-z0-9+/=%])/gi,
  ],
  startUrl: (query) =>
    `https://www.data.go.kr/tcs/dss/selectDataSetList.do?dType=API&keyword=${encodeURIComponent(query)}`,
  guide: `- 검색 결과에서 요청에 맞는 오픈API를 고르고 상세 페이지를 엽니다. 제공기관이 공식 기관인지, 무료인지, 자동승인인지 확인합니다.
- 상세 페이지의 "요청주소"와 요청변수를 기억해 두면 나중에 test_key에 쓸 수 있습니다.
- "활용신청" 버튼으로 신청서를 엽니다. 이미 신청한 API라면 다시 신청하지 말고 마이페이지에서 인증키를 찾습니다.
- 인증키는 보통 마이페이지의 활용신청 현황이나 인증키 관련 화면에 있습니다.
- 발급 직후에는 키가 아직 등록되지 않았다는 오류가 날 수 있습니다. 이때는 반복하지 말고 finish로 안내합니다.`,
};
