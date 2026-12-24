/** 사용자에게 문구를 그대로 보여줘도 되는 오류. 화면 내용, 입력값, 키를 넣지 않는다. */
export class UserError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, code = 'invalid', status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
