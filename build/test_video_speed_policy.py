"""Raw and hydrated public player markup; synthetic IDs, no network or engine."""
from pathlib import Path
from types import SimpleNamespace
import html, json, sys, tempfile, unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/fusion'))
import video_speed_policy as policy

class RawCardPermissionTests(unittest.TestCase):
    def test_raw_audio_before_official_hydration_and_lazy_src(self):
        data={'objectid':'synthetic-object','_jobid':'synthetic-job'}
        for src,expected in [('', 'allowed'),(' _src="/ananas/modules/audio/index_new.html"','allowed'),(' src="/ananas/modules/audio/future.html"','unknown')]:
            text='<iframe module="insertaudio" class="ans-module ans-insertaudio-retract"'+src+' data="'+html.escape(json.dumps(data),quote=True)+'"></iframe>'
            point=SimpleNamespace(extra={'property':data,'job_id':'synthetic-job','is_job':True})
            point.extra[policy.POLICY_KEY]=policy._metadata({'defaults':{},'control':True,policy.CARD_KEY:policy._frames(text)},point)
            self.assertEqual(policy.permission(point)[0],expected)
        data['doublespeed']=0
        text='<iframe module="insertaudio" data="'+html.escape(json.dumps(data),quote=True)+'"></iframe>'
        point.extra[policy.POLICY_KEY]=policy._metadata({'defaults':{},'control':True,policy.CARD_KEY:policy._frames(text)},point)
        self.assertEqual(policy.permission(point)[0],'disallowed')
    def audio(self, flag='missing', player='index_new.html', control=True, job=True):
        prop={'objectid':'synthetic-object','name':'fixture.mp3'}
        attrs='' if flag=='missing' else ' doublespeed="'+str(flag)+'"'
        markup='<iframe module="insertaudio" src="/ananas/modules/audio/'+player+'" objectid="synthetic-object" jobid="synthetic-job"'+attrs+'></iframe>'
        point=SimpleNamespace(extra={'property':prop,'is_job':job,'job_id':'synthetic-job'})
        data={'defaults':{'cFid':'259036','schooldoublespeed':0},'control':control,policy.CARD_KEY:policy._frames(markup)}
        point.extra[policy.POLICY_KEY]=policy._metadata(data,point)
        return point

    def test_audio_uses_its_own_menu_and_permissions_not_video_school_flags(self):
        for flag in ('missing','true','1'):
            self.assertEqual(policy.permission(self.audio(flag))[0],'allowed')
        for flag in ('false','0'):
            self.assertEqual(policy.permission(self.audio(flag))[0],'disallowed')
        self.assertEqual(policy.permission(self.audio('invalid'))[0],'unknown')
        self.assertEqual(policy.permission(self.audio(control=None))[0],'unknown')
        self.assertEqual(policy.permission(self.audio('false',control=False))[0],'allowed')
        self.assertEqual(policy.permission(self.audio('false',job=False))[0],'allowed')
        self.assertEqual(policy.permission(self.audio(player='index.html'))[0],'disallowed')
        self.assertEqual(policy.permission(self.audio(player='future.html'))[0],'unknown')

    def test_audio_highest_permitted_rate_is_used_without_rewriting_manual_preference(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent) as directory:
            prefs=Path(directory)/'preferences.json';prefs.write_text('{"autoVideo2x":true}')
            selected=policy.select_speed(self.audio(),8,prefs)
            self.assertEqual(selected['beisu'],2)
            self.assertEqual(selected['media_kind'],'audio')
            self.assertIn('最高倍速',policy.log_message(selected))
            self.assertEqual(policy.select_speed(self.audio('false'),8,prefs)['beisu'],1)
            prefs.write_text('{"autoVideo2x":false}')
            self.assertEqual(policy.select_speed(self.audio(),1.5,prefs)['beisu'],1.5)

    def test_official_non_job_override_is_applied_after_school_and_video_prohibition(self):
        task=self.task({'objectid':'synthetic-object','jobid':'synthetic-job','doublespeed':1},
                       defaults={'cFid':'2644','schooldoublespeed':0})
        meta=task.extra[policy.POLICY_KEY]
        meta.update(property_doublespeed=0,is_job=False)
        self.assertEqual(policy.permission(task),('allowed','non_job_video_allowed'))
        meta['is_job']=True
        self.assertEqual(policy.permission(task),('disallowed','school_disallowed'))
        for unknown in (None,'false',0):
            meta['is_job']=unknown
            self.assertEqual(policy.permission(task),('disallowed','school_disallowed'))
        meta.update(is_job=False,cFid='259036')
        self.assertEqual(policy.permission(task),('disallowed','institution_below_2x'))
        meta['cFid']=None
        self.assertEqual(policy.permission(task)[0],'unknown')

    def test_parser_metadata_preserves_only_boolean_job_identity(self):
        for value,expected in [(False,False),(True,True),(None,None),('false',None)]:
            point=SimpleNamespace(extra={'is_job':value,'property':{'objectid':'synthetic-object'}})
            self.assertIs(policy._metadata({'defaults':{'cFid':'2644','schooldoublespeed':0}},point)['is_job'],expected)

    def task(self, data, attrs='', defaults=None):
        text='<iframe module="insertvideo" '+attrs+' data="'+html.escape(json.dumps(data),quote=True)+'"></iframe>'
        point=SimpleNamespace(extra={'property':{'objectid':'synthetic-object','doublespeed':1},'job_id':'synthetic-job'})
        point.extra[policy.POLICY_KEY]=policy._metadata({'defaults':defaults or {'cFid':'12345'},policy.CARD_KEY:policy._frames(text)},point)
        return point
    def test_raw_data_only_ids_enable_the_explicit_video_permission(self):
        task=self.task({'objectid':'synthetic-object','_jobid':'synthetic-job','jobid':'synthetic-job','doublespeed':1})
        self.assertEqual(policy.permission(task),('allowed','video_allowed'))
        with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent) as directory:
            prefs=Path(directory)/'preferences.json';prefs.write_text('{"autoVideo2x":true}')
            self.assertEqual(policy.select_speed(task,5,prefs)['beisu'],2)
    def test_original_attributes_and_matching_json_ids_remain_supported(self):
        task=self.task({'doublespeed':1},'objectid="synthetic-object" jobid="synthetic-job"')
        self.assertEqual(policy.permission(task)[0],'allowed')
        task=self.task({'objectid':'synthetic-object','jobid':'synthetic-job','doublespeed':1},'objectid="synthetic-object" jobid="synthetic-job"')
        self.assertEqual(policy.permission(task)[0],'allowed')
    def test_prohibition_and_missing_or_conflicting_identity_do_not_enable_two(self):
        for data,attrs,expected in [
            ({'objectid':'synthetic-object','jobid':'synthetic-job','doublespeed':0},'','disallowed'),
            ({'objectid':'synthetic-object','jobid':'different-job','doublespeed':1},'','unknown'),
            ({'objectid':'synthetic-object','_jobid':'different-job','jobid':'synthetic-job','doublespeed':1},'','unknown'),
            ({'objectid':'synthetic-object','jobid':'synthetic-job','doublespeed':1},'objectid="different-object"','unknown'),
            ({'objectid':'synthetic-object','jobid':'synthetic-job'},'','unknown')]:
            with self.subTest(data=data):self.assertEqual(policy.permission(self.task(data,attrs))[0],expected)

    def test_top_and_nested_ids_have_the_same_explicit_permission(self):
        for school,expected in [(0,1),(1,2),(2,2)]:
            for layout in ('top','nested','both','conflict','missing'):
                with self.subTest(layout=layout,school=school):
                    extra={'job_id':'job','property':{'doublespeed':1},'is_job':True}
                    if layout in ('top','both','conflict'):extra['objectId']='object'
                    if layout in ('nested','both','conflict'):
                        extra['property']['objectid']='foreign' if layout=='conflict' else 'object'
                    task=SimpleNamespace(extra=extra)
                    data={'defaults':{'cFid':'12345','schooldoublespeed':school},
                          policy.CARD_KEY:policy._frames('<iframe module="video" objectid="object" jobid="job" data="{&quot;doublespeed&quot;:1}"></iframe>')}
                    extra[policy.POLICY_KEY]=policy._metadata(data,task)
                    with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent) as directory:
                        prefs=Path(directory)/'preferences.json'
                        prefs.write_text('{"autoVideo2x":true}')
                        speed=policy.select_speed(task,6,prefs)
                    self.assertEqual(speed['beisu'],1 if layout in ('missing','conflict') else expected)

    def test_explicit_school_permission_does_not_require_a_player_frame(self):
        for layout in ('top','nested'):
            extra={'job_id':'job','property':{},'is_job':True}
            if layout=='top':extra['objectId']='object'
            else:extra['property']['objectid']='object'
            task=SimpleNamespace(extra=extra)
            for school in [1,0,2]:
                data={'defaults':{'cFid':'12345','schooldoublespeed':school}}
                extra[policy.POLICY_KEY]=policy._metadata(data,task)
                self.assertEqual(policy.permission(task)[0],{1:'allowed',0:'disallowed',2:'unknown'}[school])

    def test_nested_player_job_cannot_override_the_executed_job(self):
        data={'defaults':{'cFid':'12345','schooldoublespeed':1}}
        for key in ('jobid','_jobid'):
            for nested,expected in [('job','allowed'),('other','unknown')]:
                with self.subTest(key=key,nested=nested):
                    task=SimpleNamespace(extra={'job_id':'job','property':{'objectid':'object',key:nested}})
                    task.extra[policy.POLICY_KEY]=policy._metadata(data,task)
                    self.assertEqual(policy.permission(task)[0],expected)
                    task.extra['property'][key]='changed'
                    self.assertEqual(policy.permission(task)[0],'unknown')

    def test_stale_unbound_or_incomplete_permission_falls_back(self):
        for edit in ('object','job','both','removed','old','blank'):
            with self.subTest(edit=edit):
                task=self.task({'objectid':'synthetic-object','jobid':'synthetic-job','doublespeed':1})
                self.assertEqual(policy.permission(task)[0],'allowed')
                if edit=='object':task.extra['property']['objectid']='different'
                if edit=='job':task.extra['job_id']='different'
                if edit=='both':task.extra['objectId']='different'
                if edit=='removed':del task.extra['job_id']
                if edit=='old':task.extra[policy.POLICY_KEY].pop('object_id',None)
                if edit=='blank':task.extra['job_id']=' '
                self.assertEqual(policy.permission(task)[0],'unknown')

    def test_conflicting_or_missing_identifiers_never_select_two(self):
        for job,frame in [('job','<iframe module="video" objectid="object" jobid="other"></iframe>'),
                          ('job','<iframe module="video" objectid="other" jobid="job"></iframe>'),
                          ('job','<iframe module="video" objectid="object" jobid="job"></iframe>'*2),
                          ('',''),(None,''),(' job','')]:
            with self.subTest(job=job,frame=frame):
                task=SimpleNamespace(extra={'job_id':job,'property':{'objectid':'object'},'is_job':True})
                data={'defaults':{'cFid':'12345','schooldoublespeed':1},policy.CARD_KEY:policy._frames(frame)}
                task.extra[policy.POLICY_KEY]=policy._metadata(data,task)
                self.assertEqual(policy.permission(task)[0],'unknown')

if __name__=='__main__':unittest.main()
