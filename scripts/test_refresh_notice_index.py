"""정기 공고 갱신은 합성 청약홈 응답과 전송 대역으로 검수한다."""
import hashlib
import io
import json
import os
import tempfile
import unittest
import zipfile
from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.parse import parse_qs

import refresh_notice_index as refresh
from build_notice_search_index import build_notice_search_index, read_region_codes_bytes
from ingestion_pages import ReplayTransport
from test_build_notice_search_index import APT, REMAINDER, endpoint_row, model, page
from worker_rpc import WorkerRpcError

OBSERVED = datetime.fromisoformat('2026-10-31T15:01:00+00:00')
END = '2026-11-01'
WINDOW = {'start': '2026-10-05', 'end': END}
SCOPE = {'cond[RCRIT_PBLANC_DE::LTE]': END}
SCOPE_60 = {**SCOPE, 'cond[RCRIT_PBLANC_DE::GTE]': '2026-09-03'}
SCOPE_30 = {**SCOPE, 'cond[RCRIT_PBLANC_DE::GTE]': '2026-10-03'}
REGION_TSV = '법정동코드\t법정동명\t폐지여부\n1199100000\t서울특별시 합성구\t존재\n'.encode('cp949')
DEV_ENV = {
    'APP_ENV': 'development',
    'SUPABASE_URL': 'https://jcaelooqogosbzrfyrhe.supabase.co', 'SUPABASE_WORKER_KEY': 'sb_secret_' + 'synthetic',
}


def listing(source, rows=(), *, size=100, scope=SCOPE, **kwargs):
    return page(source, list(rows), scope=scope, size=size, **kwargs)


def model_feed(source, rows=(), *, size=100, scope=None, **kwargs):
    return page(source + '_model', list(rows), scope=scope or {}, size=size, **kwargs)


def region_archive():
    data = io.BytesIO()
    with zipfile.ZipFile(data, 'w') as archive:
        archive.writestr('법정동코드 전체자료.txt', REGION_TSV)
    return data.getvalue()


class NoticeRefreshTests(unittest.TestCase):
    def setUp(self):
        self.regions = read_region_codes_bytes(REGION_TSV)

    def execute(self, entries, *, env=DEV_ENV, rpc_effect=None, transport=None, times=None, timer=None, measure=False):
        replay = ReplayTransport({'dataOrigin': 'synthetic', 'pages': entries})
        with (patch.dict(os.environ, env, clear=True), patch.object(refresh, 'datetime', wraps=datetime) as clock,
              patch.object(refresh, 'load_regions', return_value=self.regions) as load,
              patch.object(refresh, 'live_api_transport', return_value=transport or replay) as api,
              patch.object(refresh, 'monotonic', side_effect=timer or refresh.monotonic),
              patch.object(refresh, 'sleep') as wait,
              patch('worker_rpc.WorkerRpc.post', return_value=None, side_effect=rpc_effect) as rpc,
              redirect_stdout(io.StringIO()) as out):
            clock.now.return_value = OBSERVED
            clock.now.side_effect = times
            exit_code = refresh.main(['--live', '--measure' if measure else '--publish'])
        return exit_code, json.loads(out.getvalue()), rpc, replay, load, api, wait

    def test_korean_today_fixed_and_models_are_independent_of_application_status(self):
        opened = endpoint_row(RCRIT_PBLANC_DE='2026-10-29', RCEPT_BGNDE='2026-11-01', RCEPT_ENDDE='2026-11-02')
        upcoming = endpoint_row(REMAINDER, PBLANC_NO='9900000043', RCRIT_PBLANC_DE='2026-10-30',
                                SUBSCRPT_RCEPT_BGNDE='2026-11-03', SUBSCRPT_RCEPT_ENDDE='2026-11-03')
        unknown = endpoint_row(PBLANC_NO='9900000041', RCRIT_PBLANC_DE='2026-10-31', RCEPT_BGNDE=None)
        closed = endpoint_row(PBLANC_NO='9900000040')
        entries = [listing(APT, [closed, unknown, opened]), listing(REMAINDER, [upcoming]),
                   model_feed(APT, [model(), model(PBLANC_NO='9900000040', HOUSE_TY='066.8113'),
                                    model(PBLANC_NO='9900000040', MODEL_NO='02', HOUSE_TY='068.9883'),
                                    model(PBLANC_NO='9900000041', HOUSE_TY='059.0000A')]),
                   model_feed(REMAINDER, [model(PBLANC_NO='9900000043')])]
        with patch('build_notice_search_index.review_catalog_documents') as pdf:
            status, report, rpc, replay, *_ = self.execute(entries)
        self.assertEqual(status, 0)
        self.assertEqual(report['publicationWindow'], WINDOW)
        self.assertEqual(report['publicationScope'], 'all_available')
        self.assertEqual(report['status'], 'published')
        self.assertEqual(report['budget']['pdfGets'], 0)
        pdf.assert_not_called()
        rpc.assert_called_once()
        rpc_name, arguments = rpc.call_args.args
        self.assertEqual(rpc_name, 'publish_notice_directory')
        self.assertEqual(arguments['p_regions'], {'11991': '서울특별시 합성구'})
        rows = {item['noticeNo']: item for item in arguments['p_index']['notices']}
        self.assertEqual(rows['9900000042']['models'], [{'modelNo': '01', 'houseType': '084.0000A',
                                                        'supplyAreaM2': None, 'areaEvidence': [], 'rooms': [],
                                                        'apiTopPriceWon': '750000000'}])
        self.assertEqual(rows['9900000043']['sourceIds'], [REMAINDER, REMAINDER + '_model'])
        self.assertIn('document_budget_exhausted', rows['9900000042']['reasonCodes'])
        self.assertEqual(rows['9900000042']['edition'], '2026-10-29')
        self.assertEqual([model['houseType'] for model in rows['9900000040']['models']], ['066.8113', '068.9883'])
        self.assertEqual(rows['9900000041']['models'][0]['houseType'], '059.0000A')
        self.assertIsNone(rows['9900000041']['application'])
        self.assertCountEqual([json.loads(item)[:2] for item in replay.requests],
                              [[APT, SCOPE], [REMAINDER, SCOPE], [APT + '_model', {}], [REMAINDER + '_model', {}]])

    def test_all_current_synthetic_notices_receive_api_model_prices_beyond_the_old_cap(self):
        notices = [
            endpoint_row(PBLANC_NO=str(9900000100 + i), RCRIT_PBLANC_DE='2026-10-29',
                         RCEPT_BGNDE='2026-11-01', RCEPT_ENDDE='2026-11-02')
            for i in range(41)
        ]
        entries = [listing(APT, notices), listing(REMAINDER),
                   model_feed(APT, [model(PBLANC_NO=notice['PBLANC_NO']) for notice in notices]),
                   model_feed(REMAINDER)]
        status, report, rpc, *_ = self.execute(entries)
        self.assertEqual(status, 0)
        self.assertEqual(report['budget']['pdfGets'], 0)
        _, arguments = rpc.call_args.args
        verified = arguments['p_index']['notices']
        self.assertEqual(len(verified), len(notices))
        self.assertTrue(all(item['models'][0]['apiTopPriceWon'] == '750000000' for item in verified))
        public_log = json.dumps(report, ensure_ascii=False)
        for value in ('가람 아파트', '9900000042', '084.0000A', '750000000', 'synthetic'):
            self.assertNotIn(value, public_log)

    def test_full_range_reads_more_than_ten_pages_without_a_lower_bound(self):
        notices = [
            endpoint_row(PBLANC_NO=str(9900000100 + i), RCRIT_PBLANC_DE='2020-03-08',
                         RCEPT_BGNDE='2020-04-01', RCEPT_ENDDE='2020-04-02')
            for i in range(1001)
        ]
        entries = [listing(APT, notices[i:i + 100], number=i // 100 + 1, count=len(notices))
                   for i in range(0, len(notices), 100)]
        status, report, rpc, replay, *_ = self.execute(
            [*entries, listing(REMAINDER), model_feed(APT), model_feed(REMAINDER)])
        self.assertEqual(status, 0)
        self.assertEqual(report['publicationWindow'], {'start': '2020-03-08', 'end': END})
        self.assertEqual(len(rpc.call_args.args[1]['p_index']['notices']), 1001)
        self.assertEqual(len(replay.requests), 14)
        self.assertTrue(all(json.loads(query)[1] == SCOPE for query in replay.requests[:12]))
        self.assertTrue(all(json.loads(query)[1] == {} for query in replay.requests[12:]))

    def test_sixty_seconds_falls_back_to_sixty_days_without_mixing_attempts(self):
        current = [0.0]
        scopes = []

        def fetch(source, scope, number, size):
            scopes.append(scope)
            if scope == SCOPE:
                current[0] += 60
            return listing(source, scope=scope, size=size)

        status, report, rpc, *_ = self.execute([], transport=fetch, timer=lambda: current[0])
        self.assertEqual(status, 0)
        self.assertEqual(scopes, [SCOPE, SCOPE_60, SCOPE_60])
        self.assertEqual(report['publicationScope'], 'recent_60_days')
        self.assertEqual(report['publicationWindow'], {'start': '2026-09-03', 'end': END})
        self.assertEqual([a['status'] for a in report['collectionAttempts']], ['deadline_exceeded', 'complete'])
        self.assertEqual(rpc.call_args.args[1]['p_index']['coverage']['status'], 'complete')

    def test_thirty_days_is_final_and_can_complete_after_sixty_seconds(self):
        current = [0.0]

        def fetch(source, scope, number, size):
            current[0] += 60 if scope in (SCOPE, SCOPE_60) else 38 if scope == SCOPE_30 else 0
            return listing(source, scope=scope, size=size)

        status, report, rpc, *_ = self.execute([], transport=fetch, timer=lambda: current[0], measure=True, env={})
        self.assertEqual(status, 0)
        self.assertEqual(report['status'], 'measured')
        self.assertEqual(report['publicationScope'], 'recent_30_days')
        self.assertEqual(report['publicationWindow'], {'start': '2026-10-03', 'end': END})
        self.assertEqual([a['status'] for a in report['collectionAttempts']],
                         ['deadline_exceeded', 'deadline_exceeded', 'complete'])
        self.assertEqual(report['collectionAttempts'][-1]['elapsedSeconds'], 76)
        rpc.assert_not_called()

    def test_incomplete_thirty_day_collection_keeps_previous_publication(self):
        current = [0.0]

        def fetch(source, scope, number, size):
            current[0] += 60 if scope in (SCOPE, SCOPE_60) else 4
            response = listing(source, scope=scope, size=size)
            if scope == SCOPE_30 and source == REMAINDER:
                return dict(response, httpStatus=503)
            return response

        status, report, rpc, *_ = self.execute([], transport=fetch, timer=lambda: current[0])
        self.assertEqual(status, 2)
        self.assertEqual(report['status'], 'kept_previous')
        self.assertEqual(report['reason'], 'list_collection_incomplete')
        self.assertEqual([attempt['status'] for attempt in report['collectionAttempts']],
                         ['deadline_exceeded', 'deadline_exceeded', 'partial'])
        rpc.assert_not_called()

    def test_fast_failure_does_not_narrow_scope_or_publish_partial_results(self):
        scopes = []

        def fetch(source, scope, number, size):
            scopes.append(scope)
            response = listing(source, scope=scope, size=size)
            return dict(response, httpStatus=403) if source == REMAINDER else response

        status, report, rpc, *_ = self.execute([], transport=fetch, timer=lambda: 0.0)
        self.assertEqual(status, 2)
        self.assertEqual(scopes, [SCOPE, SCOPE])
        self.assertEqual(report['reason'], 'list_collection_incomplete')
        rpc.assert_not_called()

    def test_missing_feed_and_list_page_cap_leave_previous_publication_untouched(self):
        row = endpoint_row()
        cases = (
            ([listing(APT, [row], size=1)], REMAINDER, 'replay_response_not_provided'),
            ([listing(APT, [row], size=1, count=2), listing(REMAINDER, size=1)], APT, 'page_limit_reached'),
        )
        with patch.object(refresh, 'LIST_PAGE_LIMIT', 1), patch.object(refresh, 'PAGE_SIZE', 1):
            for entries, source, reason in cases:
                with self.subTest(reason=reason):
                    status, report, rpc, replay, *_ = self.execute(entries)
                    self.assertEqual(status, 2)
                    self.assertEqual(report['status'], 'kept_previous')
                    self.assertIn(reason, report['listDiagnostics'][source]['reasonCodes'])
                    self.assertEqual(len(replay.requests), 2)  # 두 목록만 읽고 상세 호출은 생략한다.
                    rpc.assert_not_called()

    def test_missing_model_is_an_unverified_detail_without_model_source(self):
        row = endpoint_row(RCEPT_BGNDE='2026-11-01', RCEPT_ENDDE='2026-11-02')
        entries = [listing(APT, [row]), listing(REMAINDER), model_feed(APT), model_feed(REMAINDER)]
        status, report, rpc, *_ = self.execute(entries)
        self.assertEqual(status, 0)
        (notice,) = rpc.call_args.args[1]['p_index']['notices']
        self.assertEqual(notice['models'], [])
        self.assertEqual(notice['sourceIds'], [APT])
        self.assertIn('model_unverified', notice['reasonCodes'])
        self.assertIn('source_unverified', notice['reasonCodes'])
        self.assertNotIn('document_budget_exhausted', notice['reasonCodes'])
        self.assertEqual(report['reasonCounts']['model_unverified'], 1)

    def test_nonpublic_model_label_is_unverified_for_the_directory(self):
        row = endpoint_row(RCEPT_BGNDE='2026-11-01', RCEPT_ENDDE='2026-11-02')
        entries = [listing(APT, [row]), listing(REMAINDER),
                   model_feed(APT, [model(HOUSE_TY='합성@표기')]), model_feed(REMAINDER)]
        status, _, rpc, *_ = self.execute(entries)
        self.assertEqual(status, 0)
        (notice,) = rpc.call_args.args[1]['p_index']['notices']
        self.assertIsNone(notice['models'][0]['houseType'])
        self.assertIn('model_unverified', notice['reasonCodes'])

    def test_model_feed_page_failure_keeps_previous_publication(self):
        row = endpoint_row(RCEPT_BGNDE='2026-11-01', RCEPT_ENDDE='2026-11-02')
        entries = [listing(APT, [row], size=1), listing(REMAINDER, size=1),
                   model_feed(APT, [model()], size=1, count=2), model_feed(REMAINDER, size=1)]
        with patch.object(refresh, 'PAGE_SIZE', 1):
            status, report, rpc, *_ = self.execute(entries)
        self.assertEqual(status, 2)
        self.assertEqual(report['reason'], 'model_feed_collection_incomplete')
        diagnostics = report['modelFeedDiagnostics'][APT + '_model']
        self.assertEqual(diagnostics['status'], 'partial')
        self.assertEqual(diagnostics['missingPageCount'], 1)
        self.assertIn('collection_page_missing', diagnostics['reasonCodes'])
        rpc.assert_not_called()

    def test_model_deadlines_follow_narrower_scopes_without_restarting_full_models(self):
        for deadline_in_sixty_days in (False, True):
            with self.subTest(deadline_in_sixty_days=deadline_in_sixty_days):
                current = [0.0]
                requested = []
                list_scope = [None]
                recent = endpoint_row()
                old = endpoint_row(PBLANC_NO='9900000044', RCRIT_PBLANC_DE='2026-09-20',
                                   RCEPT_BGNDE='2026-09-21', RCEPT_ENDDE='2026-09-22')
                exact_recent = {'cond[HOUSE_MANAGE_NO::EQ]': recent['HOUSE_MANAGE_NO'],
                                'cond[PBLANC_NO::EQ]': recent['PBLANC_NO']}
                exact_old = {**exact_recent, 'cond[PBLANC_NO::EQ]': old['PBLANC_NO']}

                def fetch(source, scope, number, size):
                    requested.append((source, list_scope[0], scope, number))
                    if not source.endswith('_model'):
                        list_scope[0] = scope
                        rows = ([recent] if scope == SCOPE_30 else [recent, old]) if source == APT else []
                        return listing(source, rows, scope=scope, size=size)
                    if source == REMAINDER + '_model':
                        return model_feed(REMAINDER, scope=scope, size=size)
                    if scope == {} or (scope == exact_old and deadline_in_sixty_days):
                        current[0] += 60
                    elif scope == exact_recent:
                        return model_feed(APT, [model()], scope=scope, size=size)
                    return model_feed(APT, scope=scope, size=size)

                status, report, rpc, *_ = self.execute([], transport=fetch, timer=lambda: current[0])
                days_scope = 'recent_30_days' if deadline_in_sixty_days else 'recent_60_days'
                self.assertEqual(status, 0)
                self.assertEqual(report['publicationScope'], days_scope)
                self.assertEqual([attempt['status'] for attempt in report['collectionAttempts']],
                                 ['model_deadline_exceeded'] * (1 + deadline_in_sixty_days) + ['complete'])
                self.assertEqual([(list_range, scope, number) for source, list_range, scope, number in requested
                                  if source == APT + '_model'],
                                 [(SCOPE, {}, 1), (SCOPE_60, exact_old, 1)] +
                                 ([(SCOPE_30, exact_recent, 1)] if deadline_in_sixty_days
                                  else [(SCOPE_60, exact_recent, 1)]))
                self.assertTrue(all(list_range == SCOPE for source, list_range, scope, _ in requested
                                    if source.endswith('_model') and scope == {}))
                rows = {row['noticeNo']: row for row in rpc.call_args.args[1]['p_index']['notices']}
                self.assertEqual([m['modelNo'] for m in rows[recent['PBLANC_NO']]['models']], ['01'])
                if deadline_in_sixty_days:
                    self.assertNotIn(old['PBLANC_NO'], rows)
                else:
                    self.assertIn('model_unverified', rows[old['PBLANC_NO']]['reasonCodes'])

    def test_narrow_model_response_with_wrong_notice_pair_keeps_previous(self):
        current = [0.0]

        def fetch(source, scope, number, size):
            if scope == SCOPE:
                current[0] += 60
            if source == APT + '_model':
                return model_feed(APT, [model(PBLANC_NO='9900000999')], scope=scope, size=size)
            return listing(source, [endpoint_row()] if source == APT else [], scope=scope, size=size)

        status, report, rpc, *_ = self.execute([], transport=fetch, timer=lambda: current[0])
        self.assertEqual(status, 2)
        self.assertEqual(report['publicationScope'], 'recent_60_days')
        self.assertEqual(report['reason'], 'model_feed_collection_incomplete')
        self.assertIn('model_notice_identity_mismatch', report['modelFeedDiagnostics'][APT + '_model']['reasonCodes'])
        rpc.assert_not_called()

    def test_bulk_join_isolated_by_source_and_both_notice_numbers(self):
        first = endpoint_row(RCRIT_PBLANC_DE='2021-08-11', HOUSE_NM='[합성] 첫 회차 이름')
        corrected = endpoint_row(PBLANC_NO='9900000043', RCRIT_PBLANC_DE='2026-10-31',
                                 HOUSE_NM='[합성] 다른 회차 이름')
        conflicting = endpoint_row(PBLANC_NO='9900000044')
        remainder = endpoint_row(REMAINDER, PBLANC_NO='9900000044')
        entries = [listing(APT, [first, corrected, conflicting]), listing(REMAINDER, [remainder]),
                   model_feed(APT, [model(HOUSE_TY='066.8113', HOUSE_NM='[합성] 모델의 다른 이름'),
                                    model(HOUSE_MANAGE_NO='9900000999', MODEL_NO='03'),
                                    model(PBLANC_NO='9900000043', HOUSE_TY='068.9883'),
                                    model(PBLANC_NO='9900000044')]),
                   model_feed(REMAINDER, [model(MODEL_NO='04'), model(PBLANC_NO='9900000044')])]
        status, _, rpc, *_ = self.execute(entries)
        self.assertEqual(status, 0)
        rows = {item['noticeNo']: item for item in rpc.call_args.args[1]['p_index']['notices']}
        self.assertEqual([rows[n]['edition'] for n in ('9900000042', '9900000043')], ['2021-08-11', '2026-10-31'])
        self.assertEqual(rows['9900000042']['title'], '[합성] 첫 회차 이름')
        self.assertEqual(rows['9900000043']['title'], '[합성] 다른 회차 이름')
        self.assertEqual([m['houseType'] for m in rows['9900000042']['models']], ['066.8113'])
        self.assertEqual([m['houseType'] for m in rows['9900000043']['models']], ['068.9883'])
        self.assertEqual(rows['9900000044']['models'], [])
        self.assertIn('notice_metadata_conflict', rows['9900000044']['reasonCodes'])

    def test_duplicate_exact_pair_with_different_edition_refuses_publication(self):
        status, report, rpc, replay, *_ = self.execute([
            listing(APT, [endpoint_row(), endpoint_row(RCRIT_PBLANC_DE='2026-10-31')]), listing(REMAINDER),
        ])
        self.assertEqual(status, 2)
        self.assertIn('notice_identity_repeated', report['listDiagnostics'][APT]['reasonCodes'])
        self.assertEqual(len(replay.requests), 2)
        rpc.assert_not_called()

    def test_duplicate_model_label_conflict_holds_the_model(self):
        entries = [listing(APT, [endpoint_row()]), listing(REMAINDER),
                   model_feed(APT, [model(), model(HOUSE_TY='068.9883'), model(MODEL_NO='02')]),
                   model_feed(REMAINDER)]
        status, _, rpc, *_ = self.execute(entries)
        self.assertEqual(status, 0)
        (notice,) = rpc.call_args.args[1]['p_index']['notices']
        self.assertIn('model_unverified', notice['reasonCodes'])
        self.assertEqual([entry['modelNo'] for entry in notice['models']], ['01', '02'])
        self.assertIsNone(notice['models'][0]['houseType'])
        self.assertNotIn('apiTopPriceWon', notice['models'][0])
        self.assertEqual(notice['models'][1]['apiTopPriceWon'], '750000000')

    def test_model_row_without_notice_identity_refuses_publication(self):
        status, report, rpc, *_ = self.execute([
            listing(APT, [endpoint_row()]), listing(REMAINDER),
            model_feed(APT, [model(PBLANC_NO=None)]), model_feed(REMAINDER),
        ])
        self.assertEqual(status, 2)
        self.assertEqual(report['reason'], 'model_feed_collection_incomplete')
        self.assertIn('model_notice_identity_missing', report['modelFeedDiagnostics'][APT + '_model']['reasonCodes'])
        rpc.assert_not_called()

    def test_reported_model_feed_count_change_refuses_publication(self):
        entries = [listing(APT, [endpoint_row()], size=1), listing(REMAINDER, size=1),
                   model_feed(APT, [model()], size=1, count=2),
                   model_feed(APT, [model(MODEL_NO='02')], size=1, number=2, count=3),
                   model_feed(REMAINDER, size=1)]
        with patch.object(refresh, 'PAGE_SIZE', 1):
            status, report, rpc, *_ = self.execute(entries)
        self.assertEqual(status, 2)
        self.assertEqual(report['reason'], 'model_feed_collection_incomplete')
        self.assertIn('collection_total_count_changed', report['modelFeedDiagnostics'][APT + '_model']['reasonCodes'])
        rpc.assert_not_called()

    def test_persistent_feed_timeout_never_replaces_previous_publication(self):
        def fetch(source, scope, number, size):
            response = listing(source, scope=scope, size=size)
            if source == REMAINDER:
                return dict(response, httpStatus=None, transportError='timeout', body=None)
            return response

        status, report, rpc, *_ = self.execute([], transport=fetch)
        self.assertEqual(status, 2)
        self.assertEqual(report['status'], 'kept_previous')
        self.assertEqual(report['apiAttempts'], {APT: 1, REMAINDER: 3})
        self.assertIn('upstream_timeout', report['listDiagnostics'][REMAINDER]['reasonCodes'])
        rpc.assert_not_called()

    def test_transient_http_is_retried_and_unknown_commit_reuses_the_same_payload(self):
        attempts = []

        def fetch(source, scope, number, size):
            attempts.append(source)
            response = listing(source, scope=scope, size=size)
            return dict(response, httpStatus=503, body='합성 실패 원문') if len(attempts) == 1 else response

        status, report, rpc, *_, wait = self.execute([], rpc_effect=[WorkerRpcError(), None], transport=fetch)
        self.assertEqual(status, 0)
        self.assertEqual(attempts[:3], [APT, APT, REMAINDER])
        self.assertCountEqual(attempts[3:], [APT + '_model', REMAINDER + '_model'])
        self.assertEqual(report['apiAttempts'], {APT: 2, REMAINDER: 1, APT + '_model': 1, REMAINDER + '_model': 1})
        self.assertEqual(len(rpc.call_args_list), 2)
        self.assertEqual(rpc.call_args_list[0], rpc.call_args_list[1])
        self.assertEqual(wait.call_count, 2)
        self.assertNotIn('합성 실패 원문', json.dumps(report, ensure_ascii=False))

    def test_exhausted_rpc_timeout_reports_commit_unknown(self):
        status, report, rpc, *_ = self.execute([listing(APT), listing(REMAINDER), model_feed(APT), model_feed(REMAINDER)],
                                              rpc_effect=[WorkerRpcError()] * 3)
        self.assertEqual(status, 2)
        self.assertEqual(report['status'], 'publication_unconfirmed')
        self.assertEqual((report['stage'], report['reason']), ('publish_directory', 'rpc_error'))
        self.assertEqual(rpc.call_count, 3)

    def test_missing_credentials_and_production_configuration_are_refused(self):
        for env in ({}, dict(DEV_ENV, APP_ENV='production'), dict(DEV_ENV, VERCEL_ENV='production'),
                    dict(DEV_ENV, SUPABASE_WORKER_KEY='sb_publishable_' + 'synthetic')):
            with self.subTest(mode=env.get('APP_ENV')):
                status, report, rpc, _, load, api, _ = self.execute([], env=env)
                self.assertEqual(status, 2)
                self.assertEqual((report['status'], report['stage'], report['reason']),
                                 ('refused', 'worker_configuration', 'worker_configuration'))
                load.assert_not_called()
                api.assert_not_called()
                rpc.assert_not_called()

    def test_flags_and_region_file_pin_are_checked_before_loading_sources(self):
        for args in ([], ['--live'], ['--publish'], ['--live', '--publish', '--fixture', 'synthetic.json'],
                     ['--live', '--publish', '--region-codes', 'synthetic.txt'],
                     ['--live', '--publish', '--region-codes-sha256', '0' * 64]):
            with (self.subTest(args=args), patch.object(refresh, 'live_api_transport') as api,
                  patch.object(refresh, 'load_regions') as load, redirect_stderr(io.StringIO()),
                  redirect_stdout(io.StringIO()), patch.dict(os.environ, DEV_ENV, clear=True),
                  self.assertRaises(SystemExit) as exit_):
                refresh.main(args)
            self.assertEqual(exit_.exception.code, 2)
            api.assert_not_called()
            load.assert_not_called()

    def test_collection_started_on_the_previous_korean_day_is_not_published(self):
        next_day = datetime.fromisoformat('2026-11-01T15:00:00+00:00')
        status, report, rpc, *_ = self.execute(
            [listing(APT), listing(REMAINDER), model_feed(APT), model_feed(REMAINDER)], times=[OBSERVED, next_day])
        self.assertEqual(status, 2)
        self.assertEqual(report['status'], 'kept_previous')
        self.assertEqual(report['publicationWindow'], {'start': END, 'end': END})
        self.assertEqual((report['reason'], report['stage']), ('observation_expired', 'collect'))
        rpc.assert_not_called()

    def test_collection_whose_wall_clock_span_reaches_thirty_minutes_is_not_published(self):
        # 수집 도중 Mac이 절전하면 단조 시계(마감·요청 제한)는 멈추지만 시계상 시각은 흐른다. 12-03 회차가 이 경로였을 수 있다.
        entries = [listing(APT), listing(REMAINDER), model_feed(APT), model_feed(REMAINDER)]
        for minutes, published in ((29, True), (30, False), (64, False)):
            with self.subTest(minutes=minutes):
                status, report, rpc, *_ = self.execute(entries, times=[OBSERVED, OBSERVED + timedelta(minutes=minutes)])
                self.assertEqual(status, 0 if published else 2)
                if published:
                    self.assertEqual(report['status'], 'published')
                else:
                    self.assertEqual((report['status'], report['reason']), ('kept_previous', 'observation_expired'))
                    rpc.assert_not_called()

    def test_unexpected_collection_error_reports_only_the_exception_class_as_reason(self):
        secret = 'sb_secret_synthetic_value'
        for exc, code in ((OSError('https://example.invalid/?key=' + secret), 'unexpected_os_error'),
                          (ValueError(secret), 'unexpected_value_error'), (TypeError(secret), 'unexpected_type_error')):
            with self.subTest(code=code), patch.object(refresh, 'build_notice_search_index', side_effect=exc):
                status, report, rpc, *_ = self.execute([])
                self.assertEqual(status, 2)
                self.assertEqual((report['status'], report['stage'], report['reason']), ('kept_previous', 'collect', code))
                self.assertNotIn(secret, json.dumps(report))
                rpc.assert_not_called()

    def test_publication_rpc_failure_reports_the_stage_and_reason(self):
        status, report, rpc, *_ = self.execute(
            [listing(APT), listing(REMAINDER), model_feed(APT), model_feed(REMAINDER)], rpc_effect=[WorkerRpcError(400, 'P0001')])
        self.assertEqual(status, 2)
        self.assertEqual((report['status'], report['stage'], report['reason']),
                         ('kept_previous', 'publish_directory', 'rpc_error'))
        self.assertEqual((report['rpcHttpStatus'], report['rpcCode']), (400, 'P0001'))

    def test_collected_publication_refuses_synthetic_index(self):
        replay = ReplayTransport({'dataOrigin': 'synthetic', 'pages': [listing(APT), listing(REMAINDER)]})
        index = build_notice_search_index(WINDOW['start'], WINDOW['end'], self.regions, replay)
        client = Mock()
        with self.assertRaises(ValueError):
            refresh.publish_directory(index, self.regions.names(), client, {})
        client.post.assert_not_called()

    def test_default_region_source_requests_the_official_zip_with_a_form_post(self):
        with patch('refresh_notice_index.request.build_opener') as opener:
            stream = io.BytesIO(region_archive())
            stream.status = 200
            opener.return_value.open.return_value = stream
            self.assertEqual(refresh.load_regions().names(), {'11991': '서울특별시 합성구'})
        (call,) = opener.return_value.open.call_args.args
        self.assertEqual(call.full_url, 'https://www.code.go.kr/etc/codeFullDown.do')
        self.assertEqual(call.get_method(), 'POST')
        self.assertEqual(call.get_header('Referer'), 'https://www.code.go.kr/stdcode/regCodeL.do')
        self.assertEqual(call.get_header('Content-type'), 'application/x-www-form-urlencoded')
        self.assertEqual(parse_qs(call.data.decode('ascii')), {'codeseId': ['법정동코드']})

    def test_local_region_input_accepts_pinned_zip_or_txt_without_downloading(self):
        with tempfile.TemporaryDirectory() as directory, patch('refresh_notice_index.request.build_opener') as opener:
            file = Path(directory) / 'synthetic-region-codes'
            for data in (REGION_TSV, region_archive()):
                file.write_bytes(data)
                with self.assertRaises(ValueError):
                    refresh.load_regions(file, '0' * 64)
                self.assertEqual(refresh.load_regions(file, hashlib.sha256(data).hexdigest()).names(),
                                 {'11991': '서울특별시 합성구'})
        opener.assert_not_called()
