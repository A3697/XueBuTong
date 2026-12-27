"""Media completion and restart boundaries; synthetic reports, no network."""
from pathlib import Path
from types import SimpleNamespace as NS
import copy,json,sys,unittest
sys.path[:0]=[str(Path(__file__).resolve().parent),str(Path(__file__).resolve().parents[1]/'src/fusion')]
from media_progress import MediaCheckpoint,accepted_report,report_position,STORE_KEY
from test_integration_progress import Store,Task,adapter

def url(position,duration=300,job='job',obj='object'):
    return f'https://fixture.invalid/report?playingTime={position}&duration={duration}&jobid={job}&objectId={obj}'
def groups(times=(0,60,120,180,240,300),duration=300):
    return [[url(t,duration),'4' if t==duration else '0'] for t in times]
def checkpoint(store=None,play_time=None,context=None,**kwargs):
    return MediaCheckpoint(store or Store(),Task(extra={'objectId':'object','job_id':'job','playTime':play_time}),
                           context or {'uid':'account','clazz_id':'class'},**kwargs)
def saved(cp,position=120,duration=300,completed=False):
    cp.save(dict(report_position(url(position,duration)),completed=completed))

class MediaProgressTests(unittest.TestCase):
    def test_media_id_layouts_share_legacy_key_and_resume_without_rewriting_task(self):
        original=checkpoint();saved(original)
        for fields in ({'objectId':'object'}, {'property':{'objectid':'object'}},
                       {'objectId':'','property':{'objectid':'object'}},
                       {'objectId':'object','property':{'objectid':'object'}}):
            with self.subTest(fields=fields):
                task=Task(extra=dict(fields,job_id='job'))
                before=copy.deepcopy(task.extra)
                cp=MediaCheckpoint(original.store,task,{'uid':'account','clazz_id':'class'})
                self.assertEqual(cp.key,original.key)
                self.assertEqual(cp.resume_urls(groups(),300)[1],120)
                self.assertEqual(task.extra,before)

    def test_missing_invalid_or_conflicting_ids_cannot_resume_consume_or_erase_progress(self):
        original=checkpoint();saved(original)
        before=original.store.get(STORE_KEY)
        for fields in ({}, {'objectId':'object'}, {'job_id':'job'},
                       {'job_id':True,'property':{'objectid':'object'}},
                       {'job_id':'job','property':'invalid'},
                       {'job_id':'job','property':{'objectid':[]}},
                       {'job_id':'job','property':{'objectid':'object','jobid':'other'}},
                       {'job_id':'job','property':{'objectid':'object','_jobid':'other'}},
                       {'job_id':'job','objectId':' ','property':{'objectid':'object'}},
                       {'job_id':'job','objectId':'object','property':{'objectid':'other'}}):
            with self.subTest(fields=fields):
                task=Task(extra=dict(fields,playTime=120000))
                for ignore in (False, True):
                    cp=MediaCheckpoint(original.store,task,{'uid':'account','clazz_id':'class'},ignore_progress=ignore)
                    self.assertIsNone(cp.key)
                    self.assertIsNone(cp.resume_urls(groups(),300)[1])
                    self.assertFalse(cp.matches(report_position(url(60))))
                    self.assertFalse(cp.matches(report_position(url(60,obj='other'))))
                    saved(cp,60,completed=True)
                    self.assertEqual(original.store.get(STORE_KEY),before)

    def test_missing_storage_context_never_uses_or_persists_another_checkpoint(self):
        for context in ({'uid':'account'}, {'clazz_id':'class'}):
            with self.subTest(context=context):
                state=adapter([]);saved(checkpoint(state.store),60)
                before=state.store.get(STORE_KEY)
                state._media_checkpoint=cp=checkpoint(state.store,context=context)
                self.assertIsNone(cp.key)
                self.assertFalse(cp.saved)
                for obj,flag in (('other',True),('object','false'),('object',True)):
                    state._report(NS(url=url(120,obj=obj)),NS(status_code=200,json=lambda:{'isPassed':flag}))
                    self.assertIs(cp.passed_this_run,obj=='object' and flag is True)
                self.assertEqual(before,state.store.get(STORE_KEY))

    def test_nested_id_report_matches_object_and_job_and_remains_isolated(self):
        state=adapter([])
        context={'uid':'account','clazz_id':'class'}
        def nested(job='job',obj='object',chapter='c',**kwargs):
            task=Task(chapter_id=chapter,extra={'property':{'objectid':obj},'job_id':job})
            return MediaCheckpoint(state.store,task,context,**kwargs)
        state._media_checkpoint=cp=nested()
        for foreign in (url(180,obj='other'),url(180,job='other')):
            state._report(NS(url=foreign),NS(status_code=200,json=lambda:{'isPassed':True}))
        self.assertIsNone(state.monitor_progress()['video']['current_seconds'])
        self.assertIsNone(state.store.get(STORE_KEY))
        state._report(NS(url=url(60)),NS(status_code=200,json=lambda:{'isPassed':False}))
        self.assertEqual(state.monitor_progress()['video']['current_seconds'],60)
        self.assertEqual(checkpoint(state.store).resume_urls(groups(),300)[1],60)
        for other in (nested(job='other'),nested(obj='other'),nested(chapter='other')):
            self.assertNotEqual(other.key,cp.key)
            self.assertEqual(other.saved,{})
        nested(job='other',ignore_progress=True)
        self.assertEqual(nested().resume_urls(groups(),300)[1],60)
        nested(ignore_progress=True)
        self.assertEqual(state.store.get(STORE_KEY),{})

    def test_smaller_completion_logs_diagnostic_without_replacing_actual_report_time(self):
        state=adapter([]);state._media_checkpoint=cp=checkpoint(state.store)
        saved(cp,540,628)
        with self.assertLogs('media_progress',level='INFO') as records:
            state._report(NS(url=url(60,628)),NS(status_code=200,json=lambda:{'isPassed':True}))
        message=records.records[0].getMessage()
        for value in ('540','60','628'):self.assertIn(value,message)
        for value in ('account','class','object','job','fixture.invalid',cp.key):self.assertNotIn(value,message)
        self.assertEqual(state.monitor_progress()['video']['current_seconds'],60)
        self.assertEqual(state.monitor_progress()['video']['furthest_seconds'],540)
        self.assertEqual(cp.saved['current_seconds'],60)
        self.assertEqual(cp.saved['furthest_seconds'],540)
        self.assertTrue(cp.saved['completed'])
        self.assertIsNone(cp.resume_urls(groups((0,60,120,628),628),628)[1])
        with self.assertNoLogs('media_progress',level='INFO'):
            saved(cp,0,300)

    def test_real_card_milliseconds_and_native_report_seconds_are_distinct(self):
        for ms,expected in [(120000,120),(60000,60),(120,0),(None,0)]:
            with self.subTest(ms=ms):
                output,offset=checkpoint(play_time=ms).resume_urls(groups(),300)
                self.assertEqual(report_position(output[0][0])['current_seconds'],expected)

    def test_checkpoint_survives_new_instance_with_fresh_card_missing_progress(self):
        cp=checkpoint();saved(cp)
        fresh=checkpoint(cp.store)
        original=groups();output,offset=fresh.resume_urls(original,300)
        self.assertEqual(offset,120);self.assertIs(output[0],original[2])
        self.assertEqual(original,groups())

    def test_bad_platform_value_does_not_discard_valid_local_checkpoint(self):
        cp=checkpoint(play_time=999999999);saved(cp)
        self.assertEqual(cp.resume_urls(groups(),300)[1],120)

    def test_changed_speed_uses_earlier_signed_position_without_skipping_ahead(self):
        cp=checkpoint();saved(cp,180)
        output,offset=cp.resume_urls(groups((0,120,240,300)),300)
        self.assertEqual(offset,120);self.assertEqual(output,groups((120,240,300)))

    def test_earlier_ack_and_duplicates_keep_the_best_confirmed_resume_position(self):
        state=adapter([]);state._media_checkpoint=cp=checkpoint(state.store)
        for last,furthest in [(180,180),(120,180),(120,180),(0,180),(60,180),(240,240)]:
            state._report(NS(url=url(last)),NS(status_code=200,json=lambda:{'isPassed':False}))
            video=state.monitor_progress()['video']
            self.assertEqual((video['current_seconds'],video['furthest_seconds']),(last,furthest))
            self.assertEqual(cp.saved['current_seconds'],last)
            self.assertFalse(cp.saved['completed'])
            restored=checkpoint(state.store)
            self.assertEqual(restored.resume_urls(groups(),300)[1],furthest)
            self.assertIsNone(restored.resume_urls(groups(),301)[1])
        reset=checkpoint(state.store,ignore_progress=True)
        saved(reset,60)
        self.assertEqual(checkpoint(state.store).resume_urls(groups(),300)[1],60)

    def test_repeated_pass_preserves_history_but_does_not_mark_a_new_attempt_done(self):
        cp=checkpoint();saved(cp,240,completed=True)
        replay=checkpoint(cp.store,play_time=60000)
        self.assertEqual(replay.resume_urls(groups(),300)[1],60)
        saved(replay,60,completed=True)
        self.assertEqual(replay.saved['furthest_seconds'],240)
        self.assertEqual(replay.saved['current_seconds'],60)
        self.assertIsNone(checkpoint(cp.store).resume_urls(groups(),300)[1])
        new=checkpoint(cp.store);saved(new,60)
        self.assertFalse(new.saved['completed'])
        self.assertEqual(new.resume_urls(groups(),300)[1],60)

    def test_late_unfinished_receipt_in_same_execution_cannot_cancel_pass(self):
        state=adapter([]);state._media_checkpoint=cp=checkpoint(state.store)
        state._report(NS(url=url(240)),NS(status_code=200,json=lambda:{'isPassed':True}))
        state._report(NS(url=url(60)),NS(status_code=200,json=lambda:{'isPassed':False}))
        video=state.monitor_progress()['video']
        self.assertTrue(video['completed'] and cp.saved['completed'])
        self.assertEqual((video['percent'],video['current_seconds'],video['furthest_seconds']),(100,60,240))
        self.assertIsNone(checkpoint(state.store).resume_urls(groups(),300)[1])

    def test_terminal_position_without_pass_never_selects_final_report(self):
        cp=checkpoint();saved(cp,300)
        self.assertFalse(cp.saved['completed'])
        self.assertIsNone(checkpoint(cp.store).resume_urls(groups(),300)[1])
        saved(cp,120)
        self.assertEqual(cp.saved['furthest_seconds'],300)
        self.assertFalse(cp.saved['completed'])
        self.assertEqual(checkpoint(cp.store).resume_urls(groups(),300)[1],120)

    def test_unpassed_tail_and_retry_keep_last_usable_receipt_after_restart(self):
        cp=checkpoint()
        grid=groups((0,120,240,360,480,600,720,840,854),854)
        for position in (480,600,720,840):
            saved(cp,position,854)
        for position in (854,854,0,120,840,854):
            saved(cp,position,854)
            cp=checkpoint(cp.store)
            self.assertFalse(cp.saved['completed'])
            self.assertEqual(cp.saved['current_seconds'],position)
            self.assertEqual(cp.saved.get('furthest_seconds',position),854)
            self.assertEqual(cp.saved['resume_seconds'],840)
            selection,offset=cp.resume_urls(grid,854)
            self.assertEqual(offset,840)
            self.assertIs(selection[0],grid[-2])
        # A changed grid may only move back to an existing earlier report.
        self.assertEqual(cp.resume_urls(groups((0,360,720,854),854),854)[1],720)
        saved(cp,854,854,True)
        self.assertNotIn('resume_seconds',cp.saved)
        self.assertIsNone(checkpoint(cp.store).resume_urls(grid,854)[1])
        saved(cp,120,854)
        self.assertEqual(checkpoint(cp.store).resume_urls(grid,854)[1],120)

    def test_unpassed_tail_never_guesses_a_missing_receipt_or_hides_a_card_offset(self):
        cp=checkpoint();saved(cp,300)
        for current in (300,0,60):
            row=dict(cp.saved,current_seconds=current,furthest_seconds=300)
            for bad in (None,True,'inf','NaN',-1,300,301,{},[]):
                with self.subTest(current=current,invalid=bad):
                    cp.store.set(STORE_KEY,{cp.key:dict(row,resume_seconds=bad)})
                    self.assertEqual(checkpoint(cp.store).resume_urls(groups(),300)[1],60 if current==60 else None)
                    self.assertEqual(checkpoint(cp.store,play_time=120000).resume_urls(groups(),300)[1],120)
        # Legacy records have no extra field. Only an actual earlier receipt can seed it.
        cp.store.set(STORE_KEY,{cp.key:row})
        saved(cp,0)
        self.assertEqual(checkpoint(cp.store).resume_urls(groups(),300)[1],60)

    def test_unpassed_tail_uses_the_best_receipt_only_in_the_same_unfinished_run(self):
        cp=checkpoint();saved(cp,180);saved(cp,120);saved(cp,300)
        self.assertEqual(checkpoint(cp.store).resume_urls(groups(),300)[1],180)
        saved(cp,240);saved(cp,300)
        self.assertEqual(checkpoint(cp.store).resume_urls(groups(),300)[1],240)
        other=checkpoint(cp.store,context={'uid':'other','clazz_id':'class'})
        self.assertIsNone(other.resume_urls(groups(),300)[1])
        self.assertIsNone(cp.resume_urls(groups((0,120,240,360),360),360)[1])
        saved(cp,360,360)
        self.assertNotIn('resume_seconds',cp.saved)
        saved(cp,180,360);saved(cp,360,360)
        reset=checkpoint(cp.store,play_time=240000,ignore_progress=True)
        self.assertIsNone(reset.resume_urls(groups((0,120,240,360),360),360)[1])
        self.assertEqual(reset.saved,{})

    def test_prior_accepted_time_never_transfers_to_new_duration_or_another_account(self):
        cp=checkpoint();saved(cp,180);saved(cp,120)
        self.assertEqual(cp.saved['furthest_seconds'],180)
        other=checkpoint(cp.store,context={'uid':'other','clazz_id':'class'})
        self.assertIsNone(other.resume_urls(groups(),300)[1])
        saved(cp,60,360)
        self.assertEqual(checkpoint(cp.store).resume_urls(groups((0,60,120,180,360),360),360)[1],60)

    def test_invalid_furthest_value_falls_back_to_the_legacy_position(self):
        cp=checkpoint();saved(cp,120)
        row=dict(cp.saved)
        for bad in (None,True,'NaN','inf',-1,60,301,{},[]):
            with self.subTest(value=bad):
                cp.store.set(STORE_KEY,{cp.key:dict(row,furthest_seconds=bad)})
                self.assertEqual(checkpoint(cp.store).resume_urls(groups(),300)[1],120)

    def test_duration_change_and_completed_checkpoint_do_not_resume(self):
        cp=checkpoint();saved(cp,duration=301)
        self.assertIsNone(cp.resume_urls(groups(),300)[1])
        saved(cp,completed=True)
        self.assertIsNone(cp.resume_urls(groups(),300)[1])

    def test_account_class_chapter_object_and_job_cannot_share_progress(self):
        cp=checkpoint();saved(cp)
        for context in [{'uid':'other','clazz_id':'class'},{'uid':'account','clazz_id':'other'}]:
            self.assertIsNone(checkpoint(cp.store,context=context).resume_urls(groups(),300)[1])
        for change in ['chapter','object','job']:
            task=Task(chapter_id='other' if change=='chapter' else 'c',extra={'objectId':'other' if change=='object' else 'object','job_id':'other' if change=='job' else 'job'})
            other=MediaCheckpoint(cp.store,task,{'uid':'account','clazz_id':'class'})
            self.assertNotEqual(other.key,cp.key)

    def test_ignore_progress_clears_only_this_task_and_ignores_card_offset(self):
        cp=checkpoint();saved(cp);rows=cp.store.get(STORE_KEY);rows['unrelated']={'keep':True};cp.store.set(STORE_KEY,rows)
        fresh=checkpoint(cp.store,play_time=120000,ignore_progress=True)
        self.assertIsNone(fresh.resume_urls(groups(),300)[1]);self.assertEqual(cp.store.get(STORE_KEY),{'unrelated':{'keep':True}})

    def test_malformed_grid_or_foreign_report_falls_back_without_rewriting(self):
        cp=checkpoint();saved(cp)
        cases=[groups((0,180,120,300)),[['bad','0']],[[url(120,job='other'),'0']],[[url(120),'0','unexpected']]]
        for original in cases:
            output,offset=cp.resume_urls(original,300);self.assertIs(output,original);self.assertIsNone(offset)

    def test_redirected_invalid_report_explains_error_without_accepting_progress(self):
        cp=checkpoint()
        for body in ([], 'true', 1, True):
            with self.subTest(body=body):
                response=NS(status_code=200,url='https://fixture.invalid/other',json=lambda:body)
                self.assertIsNone(accepted_report(NS(url=url(120)),response,checkpoint=cp))
                self.assertIs(cp.invalid_body_type,type(body))
                self.assertIsNone(accepted_report(NS(url=url(120,job='other')),response,checkpoint=cp))
                self.assertIsNone(cp.invalid_body_type)
        response=NS(status_code=200,url=url(180),json=lambda:{'isPassed':True})
        self.assertIsNone(accepted_report(NS(url=url(120)),response,checkpoint=cp))
        self.assertIsNone(cp.invalid_body_type)
        self.assertFalse(cp.passed_this_run)

    def test_http_success_is_not_itself_progress_acknowledgement(self):
        request=NS(url=url(120))
        for status,body in [(403,{'isPassed':True}),(200,{}),(200,{'isPassed':'true'}),(None,{'isPassed':True}),(200,[]),(200,{'error':'expired'})]:
            self.assertIsNone(accepted_report(request,NS(status_code=status,json=lambda b=body:b)))
        for passed in [False,True]:
            result=accepted_report(request,NS(status_code=200,json=lambda:{'isPassed':passed}))
            self.assertIs(result['completed'],passed)

    def test_card_summary_and_restore_require_boolean_pass(self):
        from integration_state import _row_complete, _summary_rows, _task_row
        for flag in (True,False,'false','0','true','1',0,1,None,{},[True]):
            with self.subTest(flag=flag):
                task=Task(extra={'is_job':False,'isPassed':flag})
                raw={'task_type':'video','isPassed':flag}
                self.assertIs(_row_complete(raw),flag is True)
                for name in ('finished','server_done','local_done','done'):
                    self.assertIs(_row_complete({name:flag}),flag is True)
                for row in (_task_row(task),_summary_rows([raw])[0]):
                    self.assertIs(row['finished'],flag is True)
                    self.assertIs(row['server_done'],flag is True)
                    self.assertIs(_row_complete(row),flag is True)

    def test_pending_media_job_with_stale_pass_matches_parser_on_reload(self):
        from integration_state import _row_complete, _summary_rows, _task_row
        for kind in ('audio','video'):
            flags={'is_job':True,'isPassed':True}
            task=Task(task_type=kind,finished=False,extra=flags)
            raw={'task_type':kind,'finished':False,**flags}
            self.assertFalse(_row_complete(raw))
            for row in (_task_row(task),_summary_rows([raw])[0]):
                self.assertFalse(row['finished'])
                self.assertFalse(row['server_done'])
                self.assertFalse(_row_complete(row))
            task.finished=True
            self.assertTrue(_row_complete(_task_row(task)))

    def test_bad_receipts_do_not_confirm_or_replace_an_earlier_checkpoint(self):
        state=adapter([]);saved(checkpoint(state.store),60,completed=True)
        state._media_checkpoint=cp=checkpoint(state.store)
        before=state.store.get(STORE_KEY)
        state._duration(300)
        for flag in ('false','0','true','1',0,1,None,{},[True]):
            with self.subTest(flag=flag):
                state._report(NS(url=url(120)),NS(status_code=200,json=lambda:{'isPassed':flag}))
                saved(cp,120,completed=flag)
        for request_url,body in [(url(120),{'status':False,'isPassed':True}),
                                 (url(120,360),{'isPassed':True}),
                                 (url(120,job='foreign'),{'isPassed':True})]:
            state._report(NS(url=request_url),NS(status_code=200,json=lambda:body))
        state._report(NS(url=url(120)),NS(status_code=200,url=url(120,obj='foreign'),
                                          json=lambda:{'isPassed':True}))
        self.assertFalse(cp.passed_this_run)
        self.assertFalse(state.monitor_progress()['video']['completed'])
        self.assertEqual(state.store.get(STORE_KEY),before)

    def test_invalid_or_duplicate_position_is_rejected(self):
        for bad in [url('NaN'),url(-1),url(301),url(1,0),url(120)+'&playingTime=240',url(120)+'&jobid=']:
            self.assertIsNone(report_position(bad))

    def test_platform_completion_at_869_percent_finishes_bar_without_faking_played_time(self):
        state=adapter([]);state._media_checkpoint=checkpoint(state.store)
        state._report(NS(url=url(4380,5038)),NS(status_code=200,json=lambda:{'isPassed':True}))
        video=state.monitor_progress()['video']
        self.assertEqual(video['percent'],100);self.assertTrue(video['completed']);self.assertEqual(video['current_seconds'],4380)

    def test_stop_or_queue_end_does_not_promote_unfinished_media(self):
        state=adapter([]);state._media_checkpoint=checkpoint(state.store)
        state._report(NS(url=url(120)),NS(status_code=200,json=lambda:{'isPassed':False}))
        state.observe({'type':'run.done','payload':{}})
        self.assertEqual(state.monitor_progress()['video']['percent'],40)
        self.assertFalse(state.monitor_progress()['video']['completed'])

    def test_foreign_and_invalid_reports_never_overwrite_checkpoint(self):
        state=adapter([]);state._media_checkpoint=checkpoint(state.store);saved(state._media_checkpoint)
        before=state.store.get(STORE_KEY)
        state._report(NS(url=url(240,job='foreign')),NS(status_code=200,json=lambda:{'isPassed':True}))
        self.assertEqual(state.store.get(STORE_KEY),before)

if __name__=='__main__':unittest.main()
