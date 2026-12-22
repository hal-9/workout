"""Reference contract for the Foundation profile. Python 3.10+ and jsonschema 4.x."""
import json,copy,sys
from pathlib import Path
from datetime import date,timedelta,datetime
from zoneinfo import ZoneInfo
from jsonschema import Draft202012Validator,FormatChecker
root=Path(__file__).parent
read=lambda name:json.loads((root/name).read_text(encoding="utf-8"))
schema=read('foundation.schema.json')
Draft202012Validator.check_schema(schema)
v=Draft202012Validator(schema,format_checker=FormatChecker())
def require(ok,why):
 if not ok: raise ValueError(why)
def validate(p):
 errors=list(v.iter_errors(p))
 if errors: raise ValueError(errors[0].json_path+' '+errors[0].message)
 ds=p['days']+[p['short_day']]
 es=[e for d in ds for e in d['exercises']]+p['alternatives']
 keys=[d['key'] for d in ds]+[e['id'] for e in es]
 require(len(set(keys))==len(keys),'duplicate id/key')
 wd=[d['weekday'] for d in p['days']]
 require(None not in wd and len(set(wd))==len(wd) and ds[-1]['weekday']==None,'weekday')
 require(date.fromisoformat(p['start_date']).weekday()==0,'Monday start')
 require(sorted(p['dumbbells_kg'])==p['dumbbells_kg'],'weight order')
 for d in ds:
  c=[e for e in d['exercises'] if e['phase']=='cooldown']
  require(len(c)<=4 and all(e['sets']==1 for e in c),'cooldown')
  require(d['minutes'][0]<=d['minutes'][1],'minutes')
 weeks=p['weeks']
 last=0
 for b in p['blocks']:
  require(b['first']==last+1 and b['last']>=b['first'] and b['rir'][0]<=b['rir'][1],'blocks')
  last=b['last']
 require(last==weeks and all(c<=weeks for c in p['checkpoints']),'coverage')
 for stages in p['intervals'].values():
  last=0
  for s in stages:
   require(last<s['through_week'] and s['work_seconds']<=s['max_work_seconds'],'interval stage')
   last=s['through_week']
  require(last==weeks,'interval coverage')
 alts={e['id'] for e in p['alternatives']}
 require(set(p['timed_targets'])<={e['id'] for e in es},'timed target')
 for e in es:
  t=e['type']; rule=e['rule']; k=e['id']; a=e['alternative']
  require(not a or (a in alts and k not in alts),'alternative')
  require(not set(e['zones']['primary'])&set(e['zones']['secondary']),'zones')
  if e['target_reps']:
   r=list(map(int,e['target_reps'].split('-')))
   require(r[0]<=r[-1],'rep range')
  require((e['interval'] is not None)==(rule=='interval'),'interval ref')
  require(t in {'double':['wt'],'reps':['bw'],'carry':['time'],'hold':['time'],'assistance':['bw'],'interval':['cardio'],'power':['bw'],'fixed':['wt','time','cardio','bw']}[rule],'rule')
  require((t=='wt' or rule=='carry')==(e['load_unit'] is not None),'load')
  if e['equipment']=='kurzhantel' and t=='wt':require(e['default_weight_kg'] in p['dumbbells_kg'],'dumbbell')
  if rule=='interval':
   require(e['interval'] in p['intervals'],'unknown interval')
   s=p['intervals'][e['interval']][0]
   require(e['target_seconds']==s['rounds']*(s['work_seconds']+s['recovery_seconds']),'interval seconds')
  z=p['timed_targets'].get(k)
  if rule in ('carry','hold'):require(z,'missing timed target')
  if z:
   require(t in ('time','cardio') and z['max_seconds']>=e['target_seconds'],'timed range')
   require(z['weight_kg'] in p['dumbbells_kg'] if rule=='carry' else z['weight_kg'] is None,'carry weight')
def schedule(p):
 start=date.fromisoformat(p['start_date'])
 return [(start+timedelta(days=i*7+'mon tue wed thu fri sat sun'.split().index(d['weekday'])),i+1,d['key']) for i in range(p['weeks']) for d in p['days']]
def resolve(p,key,w,mode='normal'):
 require(mode in ['normal','light','short'],'mode')
 d=p['short_day'] if mode=='short' else next(d for d in p['days'] if d['key']==key)
 b=next(b for b in p['blocks'] if b['first']<=w<=b['last'])
 result=[]
 for e in copy.deepcopy(d['exercises']):
  if mode=='light' and e['interval']=='samstag':continue
  if e['phase']=='main' and mode!='short':
   e['sets']=max(1,min(e['sets'],b['set_cap'] or 20)-int(mode=='light'))
   if e['rule'] in ['double','reps','assistance']:e['rir']=[3,4] if mode=='light' else b['rir']
  if e['interval']:
   s=next(s for s in p['intervals'][e['interval']] if w<=s['through_week'])
   e['target_seconds']=s['rounds']*(s['work_seconds']+s['recovery_seconds'])
  result.append(e)
 return result
if __name__=='__main__':
 p=read(sys.argv[1] if len(sys.argv)>1 else 'foundation.v2.json')
 validate(p)
 if len(sys.argv)>1:print('Valid');sys.exit()
 slots=schedule(p)
 assert len(slots)==48 and slots[0][0]==date(2026,12,28) and slots[-1][0]==date(2027,3,20)
 assert slots[4][0]==date(2027,1,4)
 assert datetime.fromisoformat('2026-12-27T23:00:00+00:00').astimezone(ZoneInfo(p['timezone'])).date()==slots[0][0]
 for _,w,k in slots:
  for mode in ('normal','light','short'):
   a=resolve(p,k,w,mode)
   assert a and (mode!='short' or len(a)==5)
   assert mode!='light' or all(e['interval']!='samstag' for e in a)
   assert mode=='short' or w>2 or all(e['sets']<=2 for e in a)
 assert resolve(p,'kraft',3)[1]['sets']==3
 assert [resolve(p,'ausdauer',w)[1]['target_seconds'] for w in (1,3,5,7,9,11)]==[1800,1800,1800,1200,1500,1800]
 bad=[('schema_version',1),('extra',1),('days.0.exercises.0.id','bank'),('days.1.weekday','mon'),('start_date','2026-12-29'),('blocks.1.first',4),('days.0.exercises.1.target_seconds',1),('days.0.exercises.3.default_weight_kg',12.5),('days.2.exercises.1.alternative','missing'),('days.0.exercises.9.sets',2),('intervals.lauf.0.rounds',6),('timed_targets.koffer.weight_kg',None)]
 for path,value in bad:
  q=copy.deepcopy(p);at=q;*prefix,last=path.split('.')
  for x in prefix:at=at[int(x) if x.isdigit() else x]
  at[last]=value
  try:validate(q)
  except ValueError:continue
  raise AssertionError(path)
 print('OK: 48 slots, 144 mode resolutions, 12 invalid fixtures rejected')
