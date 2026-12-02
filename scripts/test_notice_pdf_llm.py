"""합성 PDF로 외부 판독 요청의 입력 범위·재시도·상태 기록을 검사한다."""
import base64
from unittest import TestCase, mock

import notice_pdf_llm as adapter
from agent_llm import DEFAULT_MODEL, LLMAuthError, build_usage_record


class NoticePdfTransportTests(TestCase):
    def test_only_pdf_enters_single_stateless_request(self):
        pdf = b'%PDF-1.4 synthetic official fixture'
        schema = {'type': 'object'}
        events = []
        with mock.patch.object(adapter, 'OpenAIResponsesProvider') as factory:
            provider = factory.return_value
            provider.generate.return_value = {
                'parsed': {'synthetic': True}, 'usage': build_usage_record(
                    'openai', DEFAULT_MODEL, input_tokens=100, output_tokens=20),
            }
            result = adapter.request_pdf_fields(pdf, instructions='합성 항목', response_schema=schema,
                                                timeout=40, observe=events.append, api_key=lambda: 'synthetic')
        self.assertEqual(result, {'synthetic': True})
        factory.assert_called_once_with(model=DEFAULT_MODEL, api_key='synthetic', timeout_seconds=40, max_retries=0)
        options = provider.generate.call_args.kwargs
        self.assertNotIn('tools', options)
        self.assertEqual(options['response_schema'], schema)
        file_input, prompt = options['input_items'][0]['content']
        self.assertEqual(file_input, {'type': 'input_file', 'filename': 'notice.pdf',
                         'file_data': 'data:application/pdf;base64,' + base64.b64encode(pdf).decode()})
        self.assertEqual(prompt['type'], 'input_text')
        self.assertEqual(events[0]['status'], 'response_received')
        self.assertEqual(events[0]['estimatedCostUsd'], '0.00040000')
        self.assertNotIn('synthetic', str(events))

    def test_missing_key_size_limit_and_provider_error_preserve_local_fields(self):
        events = []
        with mock.patch.object(adapter, 'FILE_LIMIT_BYTES', 8), mock.patch.object(adapter, 'OpenAIResponsesProvider') as factory:
            options = dict(instructions='합성', response_schema={}, timeout=5, observe=events.append)
            self.assertIsNone(adapter.request_pdf_fields(b'12345678', **options))
            self.assertIsNone(adapter.request_pdf_fields(b'%PDF', api_key=lambda: None, **options))
            factory.assert_not_called()
            factory.return_value.generate.side_effect = LLMAuthError()
            self.assertIsNone(adapter.request_pdf_fields(b'%PDF', api_key=lambda: 'synthetic', **options))
        self.assertEqual([e['status'] for e in events], ['file_too_large', 'llm_unavailable', 'llm_auth_error'])
        self.assertTrue(all(set(e) == {'status', 'model'} for e in events))
