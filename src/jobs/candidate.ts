import { checkAddress } from '../browser/address.ts';
import { UserError } from '../shared/errors.ts';
import { candidateSchema } from '../shared/schemas.ts';
import type { Candidate } from '../shared/types.ts';

// API를 찾아 주는 단계(M5)가 생기기 전까지, 사용자가 적은 공식 문서 주소로 후보를 만든다.

export function candidateFrom(input: { request: string; docsUrl: string; site?: string | undefined; testOrigins?: readonly string[] | undefined }): Candidate {
  const docsUrl = input.docsUrl.trim();
  for (const url of [docsUrl, input.site ?? docsUrl]) {
    const checked = checkAddress(url, { testOrigins: input.testOrigins });
    if (!checked.ok) throw new UserError(`공식 문서 주소: ${checked.reason}`);
  }
  const { origin, hostname } = new URL(input.site ?? docsUrl);
  return candidateSchema.parse({
    name: input.request, provider: hostname, docsUrl, issueSite: { name: hostname, origins: [origin] },
    cost: 'unknown', quota: null, approval: null, reason: '직접 지정한 공식 문서', evidenceUrls: [docsUrl],
  });
}

/** https://www.data.go.kr/... → DATA_GO_KR_API_KEY */
export const defaultEnvName = (docsUrl: string): string =>
  `${new URL(docsUrl).hostname.replace(/^www\./, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^(?=\d)/, '_').toUpperCase()}_API_KEY`;
