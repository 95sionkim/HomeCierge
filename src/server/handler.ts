import { randomUUID } from 'node:crypto';
import { ApiError, isUuid, readJsonRequest, uuidPattern } from './http-input.js';
import { koreaDate } from './public-fields.js';
import { commuteRequest, readCommute, readCommuteOrigin } from './commute.js';
import { readLegalEvidence } from './legal-evidence.js';
import { readRegionalNews, readRegionalNewsPage } from './regional-news-request.js';
import { parseNoticeSearchConditions, evaluateNoticeSearch } from './notice-search.js';
import { evaluateNoticeDirectory, noticeRegionOptions, parseNoticeDirectoryQuery } from './notice-directory.js';
import { emptyRecommendations, evaluateHomeRecommendations, readRecommendationConditions } from './home-recommendations.js';
import { evaluateNoticeLookup, parseNoticeLookupQuery, serveChatHome } from './notice-lookup.js';
import type { ChatHomeOperation } from './notice-lookup.js';
import { readAnalysisRunOperation } from './analysis-runs.js';
import type { AnalysisRun, AnalysisRunOperation, ComparisonEvidenceDetail, ComparisonSnapshot } from './analysis-runs.js';
import { readConversation } from './analysis-conversation.js';
import type { ChatOperation } from './analysis-conversation.js';
import { calculateFundingPlan } from './funding-plan.js';
import { readFundingSelection } from './funding-request.js';
import type { FundingSelection } from './funding-request.js';
import { serveReport } from './report-request.js';
import type { ReportOperation } from './report-request.js';
import { serveDeletion, type DeletionOperation } from './data-deletion.js';
import { readUploadSupplementOperation } from './upload-supplement.js';
import type { UploadSupplementContext, UploadSupplementOperation, UploadSupplementRun } from './upload-supplement.js';

export type Environment = Record<string, string | undefined>;
export type Backend = {
  getUser: () => Promise<{ id: string; isAnonymous: boolean } | null>;
  getProfile: (id: string) => Promise<unknown>;
  getUploadContent: (target: {
    userId: string;
    analysisId: string;
    uploadId: string;
    signal: AbortSignal;
  }) => Promise<ReadableStream<Uint8Array> | null>;
  runAnalysis: (operation: AnalysisRunOperation, signal: AbortSignal) => Promise<AnalysisRun>;
  uploadSupplement?: (
    operation: UploadSupplementOperation,
    signal: AbortSignal,
  ) => Promise<UploadSupplementContext | UploadSupplementRun>;
  getNoticeSearchIndex: (signal: AbortSignal, purpose: 'directory' | 'search') => Promise<unknown>;
  readSearchProfile?: (signal: AbortSignal) => Promise<unknown>;
  getFundingInputs: (selection: FundingSelection, signal: AbortSignal) => Promise<unknown>;
  getLegalEvidence: (analysisId: string, snapshotId: string, signal: AbortSignal) => Promise<unknown>;
  readCommuteOrigin?: (analysisId: string, snapshotId: string, signal: AbortSignal) => Promise<unknown>;
  prepareCommute: (analysisId: string, snapshotId: string, signal: AbortSignal) => Promise<unknown>;
  prepareRegionalNews: (analysisId: string, snapshotId: string, signal: AbortSignal) => Promise<unknown>;
  getComparison: (analysisId: string, runId: string, signal: AbortSignal) => Promise<ComparisonSnapshot>;
  getComparisonEvidence: (analysisId: string, runId: string, signal: AbortSignal) => Promise<ComparisonEvidenceDetail>;
  analysisConversation: (operation: ChatOperation, signal: AbortSignal) => Promise<unknown>;
  savedReport: (operation: ReportOperation, signal: AbortSignal) => Promise<unknown>;
  dataDeletion: (operation: DeletionOperation, signal: AbortSignal) => Promise<unknown>;
  chatHome?: (operation: ChatHomeOperation, signal: AbortSignal) => Promise<unknown>;
};
export type BackendConfig = { url: string; key: string; token: string };

const uploadContentPath = new RegExp(`^/api/v1/analyses/(${uuidPattern})/uploads/(${uuidPattern})/content$`);
const analysisRunPath = /^\/api\/v1\/analyses\/([^/]+)\/runs(?:\/([^/]+)(?:\/(cancel|result|evidence))?)?$/;
const uploadSupplementBasePath = /^\/api\/v1\/analyses\/([^/]+)\/runs\/([^/]+)\/upload-supplement$/;
const uploadSupplementRunPath = /^\/api\/v1\/analyses\/([^/]+)\/upload-supplements\/([^/]+)$/;
const conversationPath = /^\/api\/v1\/analyses\/([^/]+)\/runs\/([^/]+)\/conversation(?:\/([^/]+)\/decision)?$/;
const saveReportPath = /^\/api\/v1\/analyses\/([^/]+)\/runs\/([^/]+)\/reports$/;
const savedReportPath = /^\/api\/v1\/reports(?:\/([^/]+)(?:\/(pdf))?)?$/;
const fundingPlanPath = /^\/api\/v1\/analyses\/([^/]+)\/funding-plan$/;
const snapshotServicePath = /^\/api\/v1\/analyses\/([^/]+)\/snapshots\/([^/]+)\/(legal-evidence|regional-news|commute)$/;
const chatHomePath = /^\/api\/v1\/chats(?:\/([^/]+)(?:\/(messages|analyses)|\/replies\/([^/]+)\/(decision|stop))?)?$/;

function readConfig(env: Environment, token: string): BackendConfig {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key || !/^sb_publishable_[\w-]+$/.test(key) || !['development','preview','production'].includes(env.APP_ENV ?? '')) {
    throw new Error('configuration_unavailable');
  }
  // 개발 DB 연결이 Production에 재사용되면 인증 API를 열지 않는다.
  if (env.VERCEL_ENV === 'production' && env.APP_ENV !== 'production') {
    throw new Error('configuration_unavailable');
  }
  const parsed = new URL(url);
  const local = env.APP_ENV === 'development' && ['localhost','127.0.0.1'].includes(parsed.hostname);
  if ((parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:'))
    || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
    throw new Error('configuration_unavailable');
  }
  return { url: parsed.origin, key, token };
}

export function createHandler(deps: {
  env: Environment;
  createBackend: (config: BackendConfig) => Backend;
  now?: () => Date;
  commuteFetch?: typeof fetch;
  newsFetch?: typeof fetch;
  log?: (event: { requestId: string; code: string }) => void;
}) {
  return async (request: Request): Promise<Response> => {
    const requestId = randomUUID();
    const url = new URL(request.url);
    const path = url.pathname;
    const upload = path.match(uploadContentPath);
    const run = path.match(analysisRunPath);
    const supplementBase = path.match(uploadSupplementBasePath);
    const supplementRun = path.match(uploadSupplementRunPath);
    const conversation = path.match(conversationPath);
    const saveReport = path.match(saveReportPath);
    const savedReport = path.match(savedReportPath);
    const privacy = /^\/api\/v1\/privacy\/(items|impact|requests|receipt)$/.exec(path)?.[1];
    const funding = path.match(fundingPlanPath);
    const snapshotService = path.match(snapshotServicePath);
    const commute = snapshotService?.[3] === 'commute';
    const news = snapshotService?.[3] === 'regional-news';
    const search = path === '/api/v1/notices/search';
    const directory = path === '/api/v1/notices';
    const regions = path === '/api/v1/notices/regions';
    const lookup = path === '/api/v1/notices/lookup';
    const recommendations = path === '/api/v1/notices/recommendations';
    const chatHome = path.match(chatHomePath);
    const enqueues = (run !== null && !run[2]) || (supplementBase !== null && request.method === 'POST');
    const createsChat = chatHome !== null && !chatHome[1];
    const startsChatAnalysis = chatHome?.[2] === 'analyses';
    const methods = privacy ? [privacy === 'items' ? 'GET' : 'POST'] : saveReport ? ['POST'] : savedReport?.[1] && !savedReport[2] ? ['GET', 'DELETE']
      : supplementBase ? ['GET', 'POST']
      : chatHome ? (!chatHome[1] ? ['GET', 'POST'] : (!chatHome[2] && !chatHome[3]) ? ['GET', 'PATCH'] : ['POST'])
      : conversation && !conversation[3] ? ['GET', 'POST']
      : commute ? ['GET', 'POST']
      : search || funding || news || (run !== null && !run[2]) || run?.[3] === 'cancel' || conversation?.[3] ? ['POST'] : ['GET'];
    const allowedMethods = [...methods, 'OPTIONS'].join(', ');
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'Vary': 'Origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Request-Id': requestId,
    });
    if (privacy || search || directory || regions || lookup || recommendations || chatHome || funding || snapshotService || upload || supplementBase || supplementRun || run?.[3] === 'result' || run?.[3] === 'evidence' || conversation || saveReport || savedReport) {
      headers.set('Cache-Control', 'private, no-store');
      headers.set('Vary', 'Authorization, Origin');
      headers.set('Vercel-CDN-Cache-Control', 'no-store');
    }
    const respond = (body: unknown, status: number) => Response.json(body, { status, headers });
    const origin = request.headers.get('origin');
    const allowed = (deps.env.ALLOWED_ORIGINS ?? '').split(',').map(x => x.trim()).filter(Boolean);
    if (origin) {
      if (origin !== url.origin && !allowed.includes(origin)) return respond({ error: 'origin_not_allowed', requestId }, 403);
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Allow-Methods', allowedMethods);
      headers.set('Access-Control-Allow-Headers', enqueues || supplementBase ? 'Authorization, Content-Type, Idempotency-Key' : 'Authorization, Content-Type');
      if (enqueues || supplementBase || saveReport || createsChat || startsChatAnalysis) headers.set('Access-Control-Expose-Headers', 'Location');
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (!methods.includes(request.method)) {
      headers.set('Allow', allowedMethods);
      return respond({ error: 'method_not_allowed', requestId }, 405);
    }
    if (path === '/api/health') return respond({ status: 'ok', service: 'homecierge-api', version: '0.1.0' }, 200);
    if (path === '/api/v1/client-config') {
      // 브라우저 SDK는 현재 배포의 공개 주소와 publishable key만 받는다.
      try {
        const config = readConfig(deps.env, '');
        return respond({ supabaseUrl: config.url, publishableKey: config.key }, 200);
      } catch {
        return respond({ error: 'configuration_unavailable', requestId }, 503);
      }
    }
    if (!privacy && !upload && !run && !supplementBase && !supplementRun && !conversation && !saveReport && !savedReport && !search && !directory && !regions && !lookup && !recommendations && !chatHome && !funding && !snapshotService && !['/api/v1/me','/api/ready'].includes(path)) return respond({ error: 'not_found', requestId }, 404);

    const authorization = request.headers.get('authorization');
    const match = authorization?.match(/^Bearer ([^\s]+)$/i);
    if (privacy !== 'receipt' && !match) return respond({ error: 'authentication_required', requestId }, 401);
    let backend: Backend;
    try {
      backend = deps.createBackend(readConfig(deps.env, privacy === 'receipt' ? '' : match![1]!));
    } catch {
      return respond({ error: 'configuration_unavailable', requestId }, 503);
    }
    try {
      if (privacy === 'receipt') return await serveDeletion(request, headers, privacy, backend.dataDeletion);
      const user = await backend.getUser();
      if (!user || user.isAnonymous) return respond({ error: 'authentication_required', requestId }, 401);
      if (privacy) return await serveDeletion(request, headers, privacy, backend.dataDeletion);
      if (saveReport || savedReport) {
        return await serveReport(request, headers, { analysis: saveReport?.[1], run: saveReport?.[2],
          report: savedReport?.[1], pdf: savedReport?.[2] === 'pdf' }, backend.savedReport);
      }
      if (conversation) {
        return respond(await readConversation(request, backend, conversation[1], conversation[2], conversation[3]), 200);
      }
      if (snapshotService) {
        const [, analysis, snapshot] = snapshotService;
        if (!isUuid(analysis) || !isUuid(snapshot) || url.search) {
          throw new ApiError(commute ? 'invalid_commute_input' : news ? 'invalid_news_input' : 'invalid_legal_input');
        }
        const analysisId = analysis.toLowerCase();
        const snapshotId = snapshot.toLowerCase();
        if (commute) {
          if (request.method === 'GET') {
            if (!backend.readCommuteOrigin) throw new Error('backend_unavailable');
            const context = await backend.readCommuteOrigin(analysisId, snapshotId, request.signal);
            return respond(readCommuteOrigin(context, analysisId, snapshotId), 200);
          }
          const input = commuteRequest(await readJsonRequest(request, 'invalid_commute_input'));
          if (!input) throw new ApiError('invalid_commute_input');
          const context = await backend.prepareCommute(analysisId, snapshotId, request.signal);
          return respond(await readCommute(context, analysisId, snapshotId, input, {
            kakaoKey: deps.env.KAKAO_REST_API_KEY, odsayWebKey: deps.env.ODSAY_WEB_API_KEY,
            signal: request.signal, fetch: deps.commuteFetch, now: deps.now,
          }), 200);
        }
        if (news) {
          const page = await readRegionalNewsPage(request);
          const context = await backend.prepareRegionalNews(analysisId, snapshotId, request.signal);
          return respond(await readRegionalNews(context, analysisId, snapshotId, {
            page,
            clientId: deps.env.NAVER_API_CLIENT_ID, clientSecret: deps.env.NAVER_API_CLIENT_SECRET,
            signal: request.signal, fetch: deps.newsFetch, now: deps.now,
          }), 200);
        }
        const context = await backend.getLegalEvidence(analysisId, snapshotId, request.signal);
        return respond(readLegalEvidence(context, analysisId, snapshotId), 200);
      }
      if (funding) {
        const selection = await readFundingSelection(request, funding[1]!);
        const inputs = await backend.getFundingInputs(selection, request.signal);
        return respond(calculateFundingPlan(inputs), 200);
      }
      if (chatHome) {
        if (!backend.chatHome) throw new Error('backend_unavailable');
        const asOf = koreaDate.format(deps.now?.() ?? new Date());
        return await serveChatHome(
          request,
          headers,
          {
            chatId: chatHome[1],
            sub: chatHome[3] ? (chatHome[4] === 'stop' ? 'stopReply' : 'replyDecision') : (chatHome[2] as 'messages' | 'analyses' | undefined),
            replyId: chatHome[3],
          },
          { chatHome: backend.chatHome, getNoticeSearchIndex: backend.getNoticeSearchIndex, asOf },
        );
      }
      if (recommendations) {
        if (url.search) throw new ApiError('invalid_directory_input');
        if (!backend.readSearchProfile) throw new Error('backend_unavailable');
        const conditions = readRecommendationConditions(await backend.readSearchProfile(request.signal));
        if (!conditions) return respond(emptyRecommendations(), 200);
        const index = await backend.getNoticeSearchIndex(request.signal, 'directory');
        if (index === null) throw new ApiError('search_index_not_ready');
        return respond(evaluateHomeRecommendations(index, conditions, koreaDate.format(deps.now?.() ?? new Date())), 200);
      }
      if (directory || search || regions || lookup) {
        const readPublishedIndex = async () => {
          const index = await backend.getNoticeSearchIndex(request.signal, search ? 'search' : 'directory');
          if (index === null) throw new ApiError('search_index_not_ready');
          if (typeof index !== 'object' || !('dataOrigin' in index) || index.dataOrigin !== 'collected') {
            throw new Error('invalid_search_index');
          }
          return index;
        };
        const asOf = koreaDate.format(deps.now?.() ?? new Date());
        if (regions) {
          if (url.search) throw new ApiError('invalid_directory_input');
          return respond(noticeRegionOptions(await readPublishedIndex()), 200);
        }
        if (lookup) {
          const query = parseNoticeLookupQuery(url.searchParams);
          if (!query) throw new ApiError('invalid_lookup_input');
          return respond(evaluateNoticeLookup(await readPublishedIndex(), query, asOf), 200);
        }
        if (directory) {
          const options = parseNoticeDirectoryQuery(url.searchParams);
          if (!options) throw new ApiError('invalid_directory_input');
          return respond(evaluateNoticeDirectory(await readPublishedIndex(), options, asOf), 200);
        }
        const conditions = parseNoticeSearchConditions(await readJsonRequest(request, 'invalid_search_input'));
        if (!conditions) throw new ApiError('invalid_search_input');
        return respond(evaluateNoticeSearch(await readPublishedIndex(), conditions, asOf), 200);
      }
      if (supplementBase || supplementRun) {
        if (!backend.uploadSupplement) throw new Error('upload_supplement_unavailable');
        const operation = await readUploadSupplementOperation(
          request,
          supplementBase
            ? { kind: 'base', analysisId: supplementBase[1]!, runId: supplementBase[2]! }
            : { kind: 'run', analysisId: supplementRun![1]!, runId: supplementRun![2]! },
        );
        const result = await backend.uploadSupplement(operation, request.signal);
        if (operation.action === 'enqueue' && result.contractVersion === 'upload-supplement-run/v1') {
          headers.set('Location', `/api/v1/analyses/${result.analysisId}/upload-supplements/${result.runId}`);
          return respond(result, 202);
        }
        return respond(result, 200);
      }
      if (run) {
        if (run[3] === 'evidence' && url.search) throw new ApiError('invalid_run_input');
        const operation = await readAnalysisRunOperation(request, run[1], run[2], run[3] === 'cancel');
        if (run[3] === 'result' && operation.action === 'get') {
          return respond(await backend.getComparison(operation.analysisId, operation.runId, request.signal), 200);
        }
        if (run[3] === 'evidence' && operation.action === 'get') {
          return respond(await backend.getComparisonEvidence(operation.analysisId, operation.runId, request.signal), 200);
        }
        const result = await backend.runAnalysis(operation, request.signal);
        if (operation.action === 'enqueue') {
          headers.set('Location', `/api/v1/analyses/${result.analysisId}/runs/${result.runId}`);
          return respond(result, 202);
        }
        return respond(result, 200);
      }
      if (upload) {
        const content = await backend.getUploadContent({
          userId: user.id, analysisId: upload[1]!, uploadId: upload[2]!, signal: request.signal,
        });
        if (!content) return respond({ error: 'not_found', requestId }, 404);
        headers.set('Content-Type', 'application/pdf');
        headers.set('Content-Disposition', 'attachment; filename="analysis-upload.pdf"');
        return new Response(content, { headers });
      }
      const profile = await backend.getProfile(user.id);
      if (path === '/api/ready') return respond({ status: 'ready', database: 'reachable' }, 200);
      return respond({ user: { id: user.id }, profile }, 200);
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.code === 'run_rate_limited' || error.code === 'news_rate_limited' || error.code === 'commute_rate_limited') {
          headers.set('Retry-After', '60');
          if (origin) headers.set('Access-Control-Expose-Headers', 'Retry-After');
        }
        return respond({ error: error.code, requestId }, error.status);
      }
      // 외부 오류 원문에는 인증값·개인정보가 있을 수 있어 코드만 기록한다.
      (deps.log ?? console.error)({ requestId, code: 'backend_unavailable' });
      return respond({ error: 'backend_unavailable', requestId }, 503);
    }
  };
}
