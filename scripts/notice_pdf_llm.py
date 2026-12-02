"""허용된 청약홈 공식 PDF 한 판본을 Responses API로 보내고 후보와 사용량만 꺼낸다."""
import base64

from agent_llm import AgentLLMError, DEFAULT_MODEL, OpenAIResponsesProvider


# Responses API는 50 MB 미만 파일을 받는다. 파일 업로드 API나 공유 URL은 사용하지 않는다.
FILE_LIMIT_BYTES = 50_000_000
OUTPUT_TOKEN_LIMIT = 12_000
TIMEOUT_SECONDS = 110


def request_pdf_fields(pdf_bytes, *, instructions, response_schema, timeout, api_key=None, observe=None):
    """콜백의 호출자는 전송 직전에 공식 첨부의 출처 권한과 분석 임대를 확인한다."""
    def report(status, usage=None):
        if observe is not None:
            summary = {'status': status, 'model': DEFAULT_MODEL}
            if usage is not None:
                summary.update({key: usage[key] for key in (
                    'inputTokens', 'outputTokens', 'estimatedCostUsd', 'latencyMs', 'pricingAsOf')})
            observe(summary)

    if len(pdf_bytes) >= FILE_LIMIT_BYTES:
        report('file_too_large')
        return None
    try:
        # 기본 서비스 키는 실제 자료 전송이 허용된 시점에만 읽는다.
        key = api_key() if api_key is not None else None
        if api_key is not None and not key:
            report('llm_unavailable')
            return None
        provider = OpenAIResponsesProvider(model=DEFAULT_MODEL, api_key=key,
                                           timeout_seconds=min(timeout, TIMEOUT_SECONDS), max_retries=0)
        data = base64.b64encode(pdf_bytes).decode('ascii')
        response = provider.generate(
            instructions=instructions,
            input_items=[{'role': 'user', 'content': [
                {'type': 'input_file', 'filename': 'notice.pdf', 'file_data': 'data:application/pdf;base64,' + data},
                {'type': 'input_text', 'text': '이 공식 공고문의 쪽별 원문을 읽고 요청한 항목과 근거를 반환하세요.'},
            ]}],
            response_schema=response_schema, schema_name='official_notice_fields',
            max_output_tokens=OUTPUT_TOKEN_LIMIT,
        )
    except AgentLLMError as exc:
        report(exc.code)
        return None
    except (OSError, ValueError):
        report('llm_unavailable')
        return None
    report('response_received', response['usage'])
    return response['parsed']
